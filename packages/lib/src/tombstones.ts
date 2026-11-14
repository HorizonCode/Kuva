import { asc, inArray, lte, sql } from 'drizzle-orm';
import { config } from './env';
import { db, type Database } from './db/client';
import {
	uploadDeletionTombstones,
	uploadFileDeletions,
	uploads,
	type NewUploadDeletionTombstoneRow,
	type NewUploadFileDeletionRow,
	type UploadRow,
} from './db/schema';

const DEFAULT_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 1_000;
const MAX_CLEANUP_PAGES = 10;

type DeletionWriter = Pick<Database, 'insert' | 'delete'>;

export interface DeletionTombstoneSweepOptions {
	now?: Date;
	batchSize?: number;
	/** Override the configured row cap, mainly for tests and maintenance. */
	maxRows?: number;
}

export interface DeletionTombstoneSweepResult {
	expired: number;
	trimmed: number;
	/** Unreplayed markers removed only because acknowledged rows could not free enough space. */
	pendingTrimmed: number;
}

export interface UploadDeletionOptions {
	now?: Date;
	/** Account deletion has no owner left to notify; only admins need the event. */
	owner?: 'keep' | 'none';
}

/**
 * Values for the bounded marker written atomically with a permanent upload
 * delete. `ownerUserId` is historical routing information, not a reference, so
 * tombstones survive account deletion.
 */
export function uploadDeletionTombstoneValues(
	rows: Pick<UploadRow, 'id' | 'shortId' | 'userId'>[],
	options: UploadDeletionOptions = {},
): NewUploadDeletionTombstoneRow[] {
	const now = options.now ?? new Date();
	const expiresAt = new Date(now.getTime() + config.uploadTombstoneTtlMinutes * 60_000);
	return rows.map((row) => ({
		uploadId: row.id,
		shortId: row.shortId,
		ownerUserId: options.owner === 'none' ? null : row.userId,
		createdAt: now,
		expiresAt,
	}));
}

/** Durable filesystem cleanup intent paired with every permanent delete. */
export function uploadFileDeletionValues(
	rows: Pick<UploadRow, 'id' | 'shortId' | 'extension'>[],
	options: { now?: Date } = {},
): NewUploadFileDeletionRow[] {
	const now = options.now ?? new Date();
	return rows.map((row) => ({
		uploadId: row.id,
		shortId: row.shortId,
		extension: row.extension,
		createdAt: now,
		nextAttemptAt: now,
	}));
}

/**
 * Records both durable consequences of a permanent upload delete. Callers use
 * this inside the same transaction as the row removal so a missing marker or
 * file-cleanup intent cannot be committed independently.
 */
export async function recordUploadDeletion(
	writer: DeletionWriter,
	rows: Pick<UploadRow, 'id' | 'shortId' | 'userId' | 'extension'>[],
	options: UploadDeletionOptions = {},
): Promise<void> {
	if (rows.length === 0) return;
	await writer
		.insert(uploadDeletionTombstones)
		.values(uploadDeletionTombstoneValues(rows, options))
		.onConflictDoNothing();
	await writer
		.insert(uploadFileDeletions)
		.values(uploadFileDeletionValues(rows, { now: options.now }))
		.onConflictDoNothing();
}

/** Deletes rows and records their durable markers in one transaction step. */
export async function deleteUploadsWithMarkers(
	writer: DeletionWriter,
	uploadIds: string[],
	options: UploadDeletionOptions = {},
): Promise<UploadRow[]> {
	if (uploadIds.length === 0) return [];
	const deleted = await writer.delete(uploads).where(inArray(uploads.id, uploadIds)).returning();
	await recordUploadDeletion(writer, deleted, options);
	return deleted;
}

/**
 * Removes expired tombstones and trims the oldest acknowledged rows above the
 * configured cap. Pending rows are trimmed only if acknowledged rows cannot
 * free enough space, and that loss is reported separately.
 */
export async function sweepUploadDeletionTombstones(
	options: DeletionTombstoneSweepOptions = {},
): Promise<DeletionTombstoneSweepResult> {
	const now = options.now ?? new Date();
	const batchSize = Math.min(
		Math.max(Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE), 1),
		MAX_BATCH_SIZE,
	);
	const maxRows = Math.max(0, Math.trunc(options.maxRows ?? config.uploadTombstoneMaxRows));

	// Expiry deletion and the count-based trim must share one transaction.
	// Otherwise a stale count can make the trim phase remove rows the expiry
	// phase already deleted, taking the table below its intended bound.
	return db.transaction(async (tx) => {
		let expired = 0;
		for (let page = 0; page < MAX_CLEANUP_PAGES; page += 1) {
			const candidates = await tx
				.select({ uploadId: uploadDeletionTombstones.uploadId })
				.from(uploadDeletionTombstones)
				.where(lte(uploadDeletionTombstones.expiresAt, now))
				.orderBy(asc(uploadDeletionTombstones.expiresAt), asc(uploadDeletionTombstones.uploadId))
				.limit(batchSize)
				.for('update', { skipLocked: true });
			if (candidates.length === 0) break;
			// Delete by the locked ids rather than embedding a limited subquery in
			// DELETE; the planner can flatten that form and exceed the batch bound.
			const removed = await tx
				.delete(uploadDeletionTombstones)
				.where(
					inArray(
						uploadDeletionTombstones.uploadId,
						candidates.map((row) => row.uploadId),
					),
				)
				.returning({ uploadId: uploadDeletionTombstones.uploadId });
			expired += removed.length;
			if (candidates.length < batchSize) break;
		}

		let trimmed = 0;
		let pendingTrimmed = 0;
		for (let page = 0; page < MAX_CLEANUP_PAGES; page += 1) {
			const [totalRow] = await tx
				.select({ total: sql<number>`count(*)::int` })
				.from(uploadDeletionTombstones);
			const overflow = Number(totalRow?.total ?? 0) - maxRows;
			if (overflow <= 0) break;

			const limit = Math.min(overflow, batchSize);
			const candidates = await tx
				.select({
					uploadId: uploadDeletionTombstones.uploadId,
					replayedAt: uploadDeletionTombstones.replayedAt,
				})
				.from(uploadDeletionTombstones)
				// Acknowledged rows are safe to discard first. Active replay leases are
				// retained until unacknowledged rows must be sacrificed to meet the cap.
				.orderBy(
					sql`${uploadDeletionTombstones.replayedAt} IS NULL`,
					sql`coalesce(${uploadDeletionTombstones.claimedUntil} > ${now}, false)`,
					asc(uploadDeletionTombstones.createdAt),
					asc(uploadDeletionTombstones.uploadId),
				)
				.limit(limit)
				.for('update', { skipLocked: true });
			if (candidates.length === 0) break;
			const removed = await tx
				.delete(uploadDeletionTombstones)
				.where(
					inArray(
						uploadDeletionTombstones.uploadId,
						candidates.map((row) => row.uploadId),
					),
				)
				.returning({ uploadId: uploadDeletionTombstones.uploadId });
			trimmed += removed.length;
			pendingTrimmed += candidates.filter((row) => row.replayedAt === null).length;
			if (candidates.length < limit) break;
		}

		return { expired, trimmed, pendingTrimmed };
	});
}
