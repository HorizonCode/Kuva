import {
	closeDatabase,
	config,
	ensureStorage,
	getTrashRetentionDays,
	sweepAuditEvents,
	sweepExpiredUploads,
	sweepExpiredUploadSessions,
	sweepTrashedUploads,
} from '@kuva/lib';
import { NotifyBridge, RealtimeHub } from '@kuva/realtime';

/**
 * Dedicated container/process that reclaims expired uploads. Expired links stop
 * serving immediately in the API; this worker removes their rows, files and
 * quota usage shortly afterwards.
 */
const hub = new RealtimeHub(`${config.instanceId}-cleanup`);
const bridge = new NotifyBridge(
	(topics, event) => hub.deliverLocal(event, topics),
	hub.instanceId,
	{ databaseUrl: config.databaseUrl, channel: config.notifyChannel },
);
hub.setBridge(bridge);

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let stopping = false;

async function runCycle(): Promise<void> {
	if (running || stopping) return;
	running = true;
	try {
		let deleted = 0;
		let bytesFreed = 0;
		let trashed = 0;
		// Drain a bounded number of full batches each cycle so a large backlog
		// cannot monopolise the worker, while still catching up promptly.
		for (let batch = 0; batch < 10; batch += 1) {
			const result = await sweepExpiredUploads(
				{ hub },
				{ batchSize: config.expiredCleanupBatchSize },
			);
			deleted += result.deleted;
			bytesFreed += result.bytesFreed;
			if (result.deleted < config.expiredCleanupBatchSize) break;
		}
		const retentionDays = await getTrashRetentionDays();
		if (retentionDays > 0) {
			for (let batch = 0; batch < 10; batch += 1) {
				const result = await sweepTrashedUploads(
					{ hub },
					{ batchSize: config.expiredCleanupBatchSize, retentionDays },
				);
				trashed += result.deleted;
				bytesFreed += result.bytesFreed;
				if (result.deleted < config.expiredCleanupBatchSize) break;
			}
		}
		await sweepAuditEvents();
		const sessions = await sweepExpiredUploadSessions();
		if (deleted > 0 || trashed > 0 || sessions > 0) {
			console.log(
				`[kuva-cleanup] removed ${deleted} expired and ${trashed} trashed upload(s), ${sessions} abandoned upload session(s), freed ${bytesFreed} bytes`,
			);
		}
	} catch (error) {
		console.error('[kuva-cleanup] sweep failed; will retry', error);
	} finally {
		running = false;
	}
}

async function shutdown(signal: string): Promise<void> {
	if (stopping) return;
	stopping = true;
	console.log(`[kuva-cleanup] ${signal} received; shutting down.`);
	if (timer) clearInterval(timer);
	await bridge.stop();
	await closeDatabase();
	process.exit(0);
}

async function main(): Promise<void> {
	await ensureStorage();
	await bridge.start();
	console.log(
		`[kuva-cleanup] sweeping every ${config.expiredCleanupIntervalMs}ms in batches of ${config.expiredCleanupBatchSize}`,
	);

	await runCycle();
	timer = setInterval(() => void runCycle(), config.expiredCleanupIntervalMs);

	process.once('SIGINT', () => void shutdown('SIGINT'));
	process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

try {
	await main();
} catch (error) {
	console.error('[kuva-cleanup] failed to start', error);
	await bridge.stop().catch(() => undefined);
	await closeDatabase().catch(() => undefined);
	process.exit(1);
}
