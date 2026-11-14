import { asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { db } from './db/client';
import { uploadFileDeletions, type UploadRow } from './db/schema';
import { removeUploadFilesStrict } from './storage';

const DEFAULT_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 1_000;
const CLAIM_LEASE_MS = 5 * 60_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 60 * 60_000;

export interface UploadFileDeletionSweepOptions {
	now?: Date;
	batchSize?: number;
}

export interface UploadFileDeletionSweepResult {
	deleted: number;
	failed: number;
}

/**
 * Attempts filesystem cleanup immediately after a committed delete. Failures
 * are left in the durable queue; the cleanup worker retries them later.
 */
export async function deleteQueuedUploadFiles(
	rows: Pick<UploadRow, 'id' | 'shortId' | 'extension'>[],
): Promise<{ deleted: number; failed: number }> {
	let deleted = 0;
	let failed = 0;
	for (const row of rows) {
		try {
			await removeUploadFilesStrict(row.shortId, row.extension);
			await db.delete(uploadFileDeletions).where(eq(uploadFileDeletions.uploadId, row.id));
			deleted += 1;
		} catch (error) {
			failed += 1;
			console.error(`[kuva] could not remove files for upload ${row.id}; queued for retry`, error);
		}
	}
	return { deleted, failed };
}

/**
 * Retries queued file deletions. Claiming moves next_attempt_at forward so
 * concurrent cleanup workers do not all process the same row; a crashed worker's
 * claim becomes available again when that lease expires.
 */
export async function sweepUploadFileDeletions(
	options: UploadFileDeletionSweepOptions = {},
): Promise<UploadFileDeletionSweepResult> {
	const now = options.now ?? new Date();
	const batchSize = Math.min(
		Math.max(Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE), 1),
		MAX_BATCH_SIZE,
	);
	const leaseUntil = new Date(now.getTime() + CLAIM_LEASE_MS);

	const rows = await db.transaction(async (tx) => {
		const candidates = await tx
			.select({ uploadId: uploadFileDeletions.uploadId })
			.from(uploadFileDeletions)
			.where(lte(uploadFileDeletions.nextAttemptAt, now))
			.orderBy(asc(uploadFileDeletions.nextAttemptAt), asc(uploadFileDeletions.uploadId))
			.limit(batchSize)
			.for('update', { skipLocked: true });
		if (candidates.length === 0) return [];
		return tx
			.update(uploadFileDeletions)
			.set({
				nextAttemptAt: leaseUntil,
				attempts: sql`${uploadFileDeletions.attempts} + 1`,
			})
			.where(
				inArray(
					uploadFileDeletions.uploadId,
					candidates.map((row) => row.uploadId),
				),
			)
			.returning();
	});

	let deleted = 0;
	let failed = 0;
	for (const row of rows) {
		try {
			await removeUploadFilesStrict(row.shortId, row.extension);
			await db.delete(uploadFileDeletions).where(eq(uploadFileDeletions.uploadId, row.uploadId));
			deleted += 1;
		} catch (error) {
			failed += 1;
			const delay = Math.min(RETRY_BASE_MS * 2 ** Math.max(row.attempts - 1, 0), RETRY_MAX_MS);
			await db
				.update(uploadFileDeletions)
				.set({
					nextAttemptAt: new Date(now.getTime() + delay),
					lastError: error instanceof Error ? error.message.slice(0, 1_000) : String(error),
				})
				.where(eq(uploadFileDeletions.uploadId, row.uploadId))
				.catch((updateError: unknown) => {
					console.error(
						`[kuva] could not schedule file deletion retry for ${row.uploadId}`,
						updateError,
					);
				});
		}
	}
	return { deleted, failed };
}
