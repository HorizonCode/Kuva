import { AUDIT_RETENTION_DAYS, TRASH_RETENTION_DAYS, createEvent } from '@kuva/shared';
import { and, eq, inArray, isNotNull, lt, lte, sql } from 'drizzle-orm';
import { db } from './db/client';
import {
	auditEvents,
	instanceSettings,
	uploadSessions,
	uploads,
	users,
	type UploadRow,
} from './db/schema';
import { publishQuota } from './quota';
import type { RealtimeHub } from './realtime/hub';
import { removeUploadFiles, removeUploadSessionFile } from './storage';

export interface ExpirySweepOptions {
	now?: Date;
	batchSize?: number;
}

export interface ExpirySweepResult {
	deleted: number;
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
export async function sweepAuditEvents(options: { now?: Date; retentionDays?: number } = {}): Promise<number> {
	const days = Math.max(1, Math.trunc(options.retentionDays ?? AUDIT_RETENTION_DAYS));
	const cutoff = new Date((options.now ?? new Date()).getTime() - days * 86_400_000);
	const deleted = await db.delete(auditEvents).where(lt(auditEvents.createdAt, cutoff)).returning({ id: auditEvents.id });
	return deleted.length;
}

/** Removes abandoned resumable uploads and their temporary chunk files. */
export async function sweepExpiredUploadSessions(options: ExpirySweepOptions = {}): Promise<number> {
	const now = options.now ?? new Date();
	const rows = await db
		.delete(uploadSessions)
		.where(lte(uploadSessions.expiresAt, now))
		.returning({ id: uploadSessions.id });
	for (const row of rows) await removeUploadSessionFile(row.id);
	return rows.length;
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
		const candidates = tx
			.select({ id: uploads.id })
			.from(uploads)
			.where(
				and(eq(uploads.status, 'ready'), isNotNull(uploads.expiresAt), lte(uploads.expiresAt, now)),
			)
			.orderBy(uploads.expiresAt)
			.limit(batchSize)
			.for('update', { skipLocked: true });

		const deleted = await tx.delete(uploads).where(inArray(uploads.id, candidates)).returning();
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

	for (const row of rows) {
		await removeUploadFiles(row.shortId, row.extension);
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
		const candidates = tx
			.select({ id: uploads.id })
			.from(uploads)
			.where(and(isNotNull(uploads.deletedAt), lte(uploads.deletedAt, cutoff)))
			.orderBy(uploads.deletedAt)
			.limit(batchSize)
			.for('update', { skipLocked: true });

		const deleted = await tx.delete(uploads).where(inArray(uploads.id, candidates)).returning();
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

	for (const row of rows) {
		await removeUploadFiles(row.shortId, row.extension);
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
