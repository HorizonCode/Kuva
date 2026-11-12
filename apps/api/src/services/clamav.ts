import { once } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { config } from '@kuva/lib';
import { ApiError } from '../lib/errors';

export interface ScanResult {
	clean: boolean;
	/** False when scanning is disabled, so the upload is stored as unscanned. */
	scanned: boolean;
	signature: string | null;
}

const CHUNK_SIZE = 64 * 1024;

async function writeChunk(socket: Socket, chunk: Uint8Array): Promise<void> {
	if (!socket.write(chunk)) await once(socket, 'drain');
}

async function streamToClamav(socket: Socket, buffer: Uint8Array): Promise<ScanResult> {
	return new Promise<ScanResult>((resolve, reject) => {
		let response = '';
		let settled = false;
		const finish = (error: Error | null, result?: ScanResult) => {
			if (settled) return;
			settled = true;
			socket.removeAllListeners();
			socket.destroy();
			if (error) reject(error);
			else resolve(result!);
		};

		socket.on('data', (chunk) => {
			response += chunk.toString('utf8');
			// clamd terminates its reply with NUL (or a newline on some builds).
			// Wait for the terminator so a fragmented reply is never parsed early.
			if (!response.includes('\0') && !response.includes('\n')) return;
			const line = response.replaceAll('\0', '').trim();
			if (line.endsWith('OK')) {
				finish(null, { clean: true, scanned: true, signature: null });
				return;
			}
			if (line.includes('FOUND')) {
				const match = /:\s*(.+?)\s+FOUND/.exec(line);
				finish(null, {
					clean: false,
					scanned: true,
					signature: match?.[1] ?? 'Unknown signature',
				});
				return;
			}
			finish(new Error(line || 'ClamAV returned an empty response.'));
		});
		socket.on('error', (error) => finish(error));
		socket.on('timeout', () => finish(new Error('ClamAV timed out.')));
		socket.on('close', () => {
			if (!settled) finish(new Error('ClamAV closed the connection.'));
		});

		void (async () => {
			try {
				await writeChunk(socket, Buffer.from('zINSTREAM\0', 'utf8'));
				for (let offset = 0; offset < buffer.byteLength; offset += CHUNK_SIZE) {
					const chunk = buffer.subarray(offset, Math.min(offset + CHUNK_SIZE, buffer.byteLength));
					const length = Buffer.allocUnsafe(4);
					length.writeUInt32BE(chunk.byteLength, 0);
					await writeChunk(socket, length);
					await writeChunk(socket, chunk);
				}
				await writeChunk(socket, Buffer.alloc(4));
			} catch (error) {
				finish(error instanceof Error ? error : new Error(String(error)));
			}
		})();
	});
}

/**
 * Scan an upload with clamd's zINSTREAM protocol. Disabled instances skip the
 * network entirely; any transport or protocol failure fails closed so an
 * unscanned file is never published.
 */
export async function scanUpload(buffer: Uint8Array): Promise<ScanResult> {
	if (!config.clamavEnabled) return { clean: true, scanned: false, signature: null };

	const socket = createConnection({
		host: config.clamavHost,
		port: config.clamavPort,
	});
	socket.setTimeout(config.clamavTimeoutMs);
	socket.on('error', () => undefined);

	try {
		await once(socket, 'connect');
		return await streamToClamav(socket, buffer);
	} catch (error) {
		socket.destroy();
		console.error('[kuva] ClamAV scan failed', error);
		throw new ApiError(
			503,
			'Virus scanning is temporarily unavailable. The upload was not saved; try again shortly.',
			'scan_unavailable',
		);
	}
}
