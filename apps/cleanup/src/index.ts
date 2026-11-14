import {
	closeDatabase,
	config,
	ensureStorage,
	getTrashRetentionDays,
	sweepAuditEvents,
	sweepExpiredUploads,
	sweepExpiredUploadSessions,
	sweepRetainedUploadSources,
	sweepStaleProcessingUploads,
	sweepTrashedUploads,
	sweepUploadDeletionTombstones,
	sweepUploadFileDeletions,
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
		let retained = 0;
		let failed = 0;
		let tombstones = 0;
		let pendingTombstonesTrimmed = 0;
		let filesDeleted = 0;
		let fileDeletionFailures = 0;

		const safely = async (label: string, run: () => Promise<void>): Promise<void> => {
			try {
				await run();
			} catch (error) {
				console.error(`[kuva-cleanup] ${label} failed; continuing other stages`, error);
			}
		};

		// Drain a bounded number of full batches each cycle so a large backlog
		// cannot monopolise the worker, while still catching up promptly.
		await safely('expired upload sweep', async () => {
			for (let batch = 0; batch < 10; batch += 1) {
				const result = await sweepExpiredUploads(
					{ hub },
					{ batchSize: config.expiredCleanupBatchSize },
				);
				deleted += result.deleted;
				bytesFreed += result.bytesFreed;
				if (result.deleted < config.expiredCleanupBatchSize) break;
			}
		});
		await safely('trash sweep', async () => {
			const retentionDays = await getTrashRetentionDays();
			if (retentionDays <= 0) return;
			for (let batch = 0; batch < 10; batch += 1) {
				const result = await sweepTrashedUploads(
					{ hub },
					{ batchSize: config.expiredCleanupBatchSize, retentionDays },
				);
				trashed += result.deleted;
				bytesFreed += result.bytesFreed;
				if (result.deleted < config.expiredCleanupBatchSize) break;
			}
		});
		await safely('retained source sweep', async () => {
			for (let batch = 0; batch < 10; batch += 1) {
				const result = await sweepRetainedUploadSources(
					{ hub },
					{ batchSize: config.expiredCleanupBatchSize },
				);
				retained += result.cleaned;
				bytesFreed += result.bytesFreed;
				if (result.cleaned < config.expiredCleanupBatchSize) break;
			}
		});
		await safely('deletion tombstone cleanup', async () => {
			const result = await sweepUploadDeletionTombstones({
				batchSize: config.expiredCleanupBatchSize,
			});
			tombstones += result.expired + result.trimmed;
			pendingTombstonesTrimmed += result.pendingTrimmed;
		});
		await safely('durable file deletion retry', async () => {
			for (let batch = 0; batch < 10; batch += 1) {
				const result = await sweepUploadFileDeletions({
					batchSize: config.expiredCleanupBatchSize,
				});
				filesDeleted += result.deleted;
				fileDeletionFailures += result.failed;
				if (result.deleted + result.failed < config.expiredCleanupBatchSize) break;
			}
		});
		await safely('audit sweep', async () => {
			await sweepAuditEvents();
		});
		let sessions = 0;
		await safely('upload session sweep', async () => {
			sessions = await sweepExpiredUploadSessions();
		});
		await safely('stale processing sweep', async () => {
			for (let batch = 0; batch < 10; batch += 1) {
				const result = await sweepStaleProcessingUploads(
					{ hub },
					{
						batchSize: config.expiredCleanupBatchSize,
						staleAfterMs: config.processingStaleMinutes * 60_000,
					},
				);
				failed += result.failed;
				bytesFreed += result.bytesFreed;
				if (result.failed < config.expiredCleanupBatchSize) break;
			}
		});

		if (
			deleted > 0 ||
			trashed > 0 ||
			retained > 0 ||
			failed > 0 ||
			sessions > 0 ||
			tombstones > 0 ||
			filesDeleted > 0 ||
			fileDeletionFailures > 0
		) {
			console.log(
				`[kuva-cleanup] removed ${deleted} expired and ${trashed} trashed upload(s), cleared ${retained} retained source(s), failed ${failed} stale processing upload(s), ${sessions} abandoned upload session(s), ${tombstones} deletion tombstone(s) (${pendingTombstonesTrimmed} pending), ${filesDeleted} file deletion(s), ${fileDeletionFailures} file deletion failure(s), freed ${bytesFreed} bytes`,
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
