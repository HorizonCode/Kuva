import { AUDIT_RETENTION_DAYS, TRASH_RETENTION_DAYS, createEvent } from '@kuva/shared';
import { and, eq, inArray, isNotNull, lt, lte, sql } from 'drizzle-orm';
import { db } from './db/client';
import {
	auditEvents,
	instanceSettings,
	uploadEvents,
	uploadSessions,
	uploads,
	users,
	type UploadRow,
} from './db/schema';
import { deleteQueuedUploadFiles } from './file-deletions';
import { deleteUploadsWithMarkers } from './tombstones';
import { publishQuota } from './quota';
import type { RealtimeHub } from '@kuva/realtime';
import {
	removePublishedFiles,
	removeRetainedSource,
	removeUploadFiles,
	removeUploadSessionFile,
} from './storage';

export interface ExpirySweepOptions {
	now?: Date;
	batchSize?: number;
}

export interface ExpirySweepResult {
	deleted: number;
	bytesFreed: number;
}

export interface StaleProcessingSweepResult {
	failed: number;
	bytesFreed: number;
}

export interface RetainedSourceSweepResult {
	cleaned: number;
	bytesFreed: number;
}

export interface TrashSweepOptions extends ExpirySweepOptions {
	retentionDays?: number;
}

const DEFAULT_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 1_000;

/** Reads the owner's retention policy, falling back to the shipped default. */
export async function getTrashRetentionDays(): Promise<number> {
	const [row] = await db
		.select({ days: instanceSettings.trashRetentionDays })
		.from(instanceSettings)
		.where(eq(instanceSettings.id, 1))
		.limit(1);
	return Math.max(0, Number(row?.days ?? TRASH_RETENTION_DAYS));
}

/** Removes audit history beyond the configured retention window. */
export async function sweepAuditEvents(
	options: { now?: Date; retentionDays?: number } = {},
): Promise<number> {
	const days = Math.max(1, Math.trunc(options.retentionDays ?? AUDIT_RETENTION_DAYS));
	const cutoff = new Date((options.now ?? new Date()).getTime() - days * 86_400_000);
	const deleted = await db
		.delete(auditEvents)
		.where(lt(auditEvents.createdAt, cutoff))
		.returning({ id: auditEvents.id });
	return deleted.length;
}

/** Removes abandoned resumable uploads and their temporary chunk files. */
export async function sweepExpiredUploadSessions(
	options: ExpirySweepOptions = {},
): Promise<number> {
	const now = options.now ?? new Date();
	const rows = await db
		.delete(uploadSessions)
		.where(lte(uploadSessions.expiresAt, now))
		.returning({ id: uploadSessions.id });
	for (const row of rows) await removeUploadSessionFile(row.id);
	return rows.length;
}

/**
 * Removes retained failed/quarantined source bytes after their admin retry
 * window. The row and its lifecycle history stay in place; only the isolated
 * source and its quota reservation are released.
 */
export async function sweepRetainedUploadSources(
	deps: { hub: RealtimeHub },
	options: ExpirySweepOptions = {},
): Promise<RetainedSourceSweepResult> {
	const now = options.now ?? new Date();
	const batchSize = Math.min(
		Math.max(Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE), 1),
		MAX_BATCH_SIZE,
	);

	const result = await db.transaction(async (tx) => {
		const candidates = tx
			.select({ id: uploads.id, userId: uploads.userId, sizeBytes: uploads.sizeBytes })
			.from(uploads)
			.where(
				and(
					inArray(uploads.status, ['failed', 'quarantined']),
					isNotNull(uploads.retainedUntil),
					lte(uploads.retainedUntil, now),
				),
			)
			.orderBy(uploads.retainedUntil)
			.limit(batchSize)
			.for('update', { skipLocked: true });
		const candidateRows = await candidates;
		if (candidateRows.length === 0) return { rows: [], bytesFreed: 0 };

		const cleared = await tx
			.update(uploads)
			.set({ sizeBytes: 0, retainedUntil: null, updatedAt: now })
			.where(
				inArray(
					uploads.id,
					candidateRows.map((row) => row.id),
				),
			)
			.returning();

		const totals = new Map<string, number>();
		let bytesFreed = 0;
		for (const row of candidateRows) {
			const bytes = Number(row.sizeBytes);
			bytesFreed += bytes;
			if (bytes > 0) totals.set(row.userId, (totals.get(row.userId) ?? 0) + bytes);
		}
		for (const [userId, bytes] of totals) {
			await tx
				.update(users)
				.set({
					storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${bytes})`,
					updatedAt: now,
				})
				.where(eq(users.id, userId));
		}
		return { rows: cleared, bytesFreed };
	});

	if (result.rows.length === 0) return { cleaned: 0, bytesFreed: 0 };
	for (const row of result.rows) {
		await removeRetainedSource(row.shortId);
		await removePublishedFiles(row.shortId, row.extension);
		await db
			.insert(uploadEvents)
			.values({
				uploadId: row.id,
				event: 'retention_expired',
				status: row.status,
				scanStatus: row.scanStatus,
				failureCode: row.failureCode,
				reason: 'The retained source expired and was removed.',
			})
			.catch((error) => console.error('[kuva] failed to record retention expiry', error));
	}
	for (const userId of new Set(result.rows.map((row) => row.userId))) {
		await publishQuota(deps.hub, userId);
	}

	return { cleaned: result.rows.length, bytesFreed: result.bytesFreed };
}

/**
 * Converts uploads left in `processing` by an interrupted worker into durable
 * failed records. Ordinary rows release their reserved quota and partial files;
 * an interrupted retry keeps its retained source so an admin can try again.
 */
export async function sweepStaleProcessingUploads(
	deps: { hub: RealtimeHub },
	options: ExpirySweepOptions & { staleAfterMs?: number } = {},
): Promise<StaleProcessingSweepResult> {
	const now = options.now ?? new Date();
	const staleAfterMs = Math.max(Math.trunc(options.staleAfterMs ?? 30 * 60_000), 60_000);
	const batchSize = Math.min(
		Math.max(Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE), 1),
		MAX_BATCH_SIZE,
	);
	const cutoff = new Date(now.getTime() - staleAfterMs);
	const reason = 'Processing timed out before the upload was completed.';

	const result = await db.transaction(async (tx) => {
		const candidates = tx
			.select({
				id: uploads.id,
				userId: uploads.userId,
				sizeBytes: uploads.sizeBytes,
				retainedUntil: uploads.retainedUntil,
			})
			.from(uploads)
			.where(and(eq(uploads.status, 'processing'), lt(uploads.updatedAt, cutoff)))
			.orderBy(uploads.updatedAt)
			.limit(batchSize)
			.for('update', { skipLocked: true });
		const candidateRows = await candidates;
		if (candidateRows.length === 0)
			return { rows: [], retainedIds: new Set<string>(), bytesFreed: 0 };

		const failedRows = await tx
			.update(uploads)
			.set({
				status: 'failed',
				statusReason: reason,
				failureCode: 'processing_timeout',
				updatedAt: now,
			})
			.where(
				inArray(
					uploads.id,
					candidateRows.map((row) => row.id),
				),
			)
			.returning();
		if (failedRows.length === 0) return { rows: [], retainedIds: new Set<string>(), bytesFreed: 0 };

		const retainedIds = new Set(
			candidateRows
				.filter((row) => row.retainedUntil !== null && Number(row.sizeBytes) > 0)
				.map((row) => row.id),
		);
		const releasedRows = candidateRows.filter(
			(row) => !retainedIds.has(row.id) && Number(row.sizeBytes) > 0,
		);
		if (releasedRows.length > 0) {
			await tx
				.update(uploads)
				.set({ sizeBytes: 0 })
				.where(
					inArray(
						uploads.id,
						releasedRows.map((row) => row.id),
					),
				);
		}

		const totals = new Map<string, number>();
		let bytesFreed = 0;
		for (const row of releasedRows) {
			const bytes = Number(row.sizeBytes);
			bytesFreed += bytes;
			totals.set(row.userId, (totals.get(row.userId) ?? 0) + bytes);
		}
		for (const [userId, bytes] of totals) {
			if (bytes === 0) continue;
			await tx
				.update(users)
				.set({
					storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${bytes})`,
					updatedAt: now,
				})
				.where(eq(users.id, userId));
		}
		return { rows: failedRows, retainedIds, bytesFreed };
	});
	const rows = result.rows;

	if (rows.length === 0) return { failed: 0, bytesFreed: 0 };

	for (const row of rows) {
		const hasRetainedSource = result.retainedIds.has(row.id);
		// A retry that was interrupted must keep its isolated source so an admin
		// can try again; ordinary stale processing rows still release their bytes.
		// Published derivatives are never safe to keep for either kind of failure.
		if (hasRetainedSource) await removePublishedFiles(row.shortId, row.extension);
		else await removeUploadFiles(row.shortId, row.extension);
		await db
			.insert(uploadEvents)
			.values({
				uploadId: row.id,
				event: 'failed',
				status: row.status,
				scanStatus: row.scanStatus,
				failureCode: row.failureCode,
				reason,
			})
			.catch((error) => console.error('[kuva] failed to record stale upload event', error));
		if (!hasRetainedSource) {
			await deps.hub.publishToUser(
				row.userId,
				createEvent('upload.deleted', { id: row.id, shortId: row.shortId }),
			);
		}
		await deps.hub.publishToAdmins(
			createEvent('upload.failed', {
				id: row.id,
				status: 'failed',
				statusReason: reason,
				failureCode: 'processing_timeout',
				updatedAt: now.toISOString(),
			}),
		);
	}
	for (const userId of new Set(rows.map((row) => row.userId))) {
		await publishQuota(deps.hub, userId);
	}

	return { failed: rows.length, bytesFreed: result.bytesFreed };
}

/**
 * Deletes one batch of expired, ready uploads and frees their quota.
 *
 * Candidates are claimed with `FOR UPDATE SKIP LOCKED`, so multiple cleanup
 * replicas can sweep concurrently without deleting the same row or double
 * decrementing quota. Files are removed after the database commit; a failed
 * unlink leaves an orphan rather than a row pointing at missing content.
 */
export async function sweepExpiredUploads(
	deps: { hub: RealtimeHub },
	options: ExpirySweepOptions = {},
): Promise<ExpirySweepResult> {
	const now = options.now ?? new Date();
	const batchSize = Math.min(
		Math.max(Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE), 1),
		MAX_BATCH_SIZE,
	);

	const rows = await db.transaction(async (tx) => {
		const candidates = await tx
			.select({ id: uploads.id })
			.from(uploads)
			.where(
				and(eq(uploads.status, 'ready'), isNotNull(uploads.expiresAt), lte(uploads.expiresAt, now)),
			)
			.orderBy(uploads.expiresAt)
			.limit(batchSize)
			.for('update', { skipLocked: true });

		const deleted = await deleteUploadsWithMarkers(
			tx,
			candidates.map((row) => row.id),
			{ now },
		);
		if (deleted.length === 0) return [];

		const totals = new Map<string, number>();
		for (const row of deleted) {
			totals.set(row.userId, (totals.get(row.userId) ?? 0) + Number(row.sizeBytes));
		}
		for (const [userId, bytes] of totals) {
			await tx
				.update(users)
				.set({
					storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${bytes})`,
					updatedAt: new Date(),
				})
				.where(eq(users.id, userId));
		}
		return deleted;
	});

	if (rows.length === 0) return { deleted: 0, bytesFreed: 0 };

	await deleteQueuedUploadFiles(rows);
	for (const row of rows) {
		await deps.hub.publishToUser(
			row.userId,
			createEvent('upload.deleted', { id: row.id, shortId: row.shortId }),
		);
	}
	for (const userId of new Set(rows.map((row) => row.userId))) {
		await publishQuota(deps.hub, userId);
	}

	return {
		deleted: rows.length,
		bytesFreed: rows.reduce((total, row: UploadRow) => total + Number(row.sizeBytes), 0),
	};
}

/** Permanently deletes uploads that have sat in the owner's trash past retention. */
export async function sweepTrashedUploads(
	deps: { hub: RealtimeHub },
	options: TrashSweepOptions = {},
): Promise<ExpirySweepResult> {
	const now = options.now ?? new Date();
	const batchSize = Math.min(
		Math.max(Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE), 1),
		MAX_BATCH_SIZE,
	);
	const retentionDays = Math.max(Math.trunc(options.retentionDays ?? TRASH_RETENTION_DAYS), 1);
	const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);

	const rows = await db.transaction(async (tx) => {
		const candidates = await tx
			.select({ id: uploads.id })
			.from(uploads)
			.where(and(isNotNull(uploads.deletedAt), lte(uploads.deletedAt, cutoff)))
			.orderBy(uploads.deletedAt)
			.limit(batchSize)
			.for('update', { skipLocked: true });

		const deleted = await deleteUploadsWithMarkers(
			tx,
			candidates.map((row) => row.id),
			{ now },
		);
		if (deleted.length === 0) return [];

		const totals = new Map<string, number>();
		for (const row of deleted) {
			totals.set(row.userId, (totals.get(row.userId) ?? 0) + Number(row.sizeBytes));
		}
		for (const [userId, bytes] of totals) {
			await tx
				.update(users)
				.set({
					storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${bytes})`,
					updatedAt: new Date(),
				})
				.where(eq(users.id, userId));
		}
		return deleted;
	});

	if (rows.length === 0) return { deleted: 0, bytesFreed: 0 };

	await deleteQueuedUploadFiles(rows);
	for (const row of rows) {
		await deps.hub.publishToUser(
			row.userId,
			createEvent('upload.deleted', { id: row.id, shortId: row.shortId }),
		);
	}
	for (const userId of new Set(rows.map((row) => row.userId))) {
		await publishQuota(deps.hub, userId);
	}

	return {
		deleted: rows.length,
		bytesFreed: rows.reduce((total, row: UploadRow) => total + Number(row.sizeBytes), 0),
	};
}
