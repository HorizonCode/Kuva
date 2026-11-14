import { createEvent, type UploadLifecycleEvent } from '@kuva/shared';
import {
	and,
	asc,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNull,
	lt,
	lte,
	or,
	sql,
	type SQL,
} from 'drizzle-orm';
import {
	config,
	db,
	publishQuota,
	uploadDeletionTombstones,
	uploadEvents,
	uploads,
	users,
	type UploadRow,
} from '@kuva/lib';
import type { RealtimeHub } from '@kuva/realtime';
import { toUploadDTO } from '../lib/dto';
import type { SystemStatsBroadcaster } from './stats';

interface UploadReconcilerDeps {
	hub: RealtimeHub;
	stats: SystemStatsBroadcaster;
}

export interface UploadReconcilerOptions {
	intervalMs?: number;
	batchSize?: number;
	/** Re-send the last few minutes so a failed publish gets another attempt. */
	replayOverlapMs?: number;
	/** Initial catch-up window after the API starts. */
	initialLookbackMs?: number;
}

export interface UploadReconciliationResult {
	storageCountsRepaired: number;
	lifecycleEventsRepaired: number;
	uploadsReplayed: number;
	deletionEventsReplayed: number;
}

interface LatestLifecycleEvent {
	uploadId: string;
	event: UploadLifecycleEvent;
	status: UploadRow['status'];
	scanStatus: UploadRow['scanStatus'];
	failureCode: string | null;
}

function needsLifecycleRepair(row: UploadRow, latest: LatestLifecycleEvent | undefined): boolean {
	if (!latest) return true;
	if (
		latest.status !== row.status ||
		latest.scanStatus !== row.scanStatus ||
		latest.failureCode !== row.failureCode
	) {
		return true;
	}
	// The event table does not have its own deleted_at column, so the latest
	// event type is the only durable indication of whether trash was recorded.
	if (row.deletedAt !== null) return latest.event !== 'trashed';
	return latest.event === 'trashed';
}

function repairedEventType(
	row: UploadRow,
	latest: LatestLifecycleEvent | undefined,
): UploadLifecycleEvent {
	if (row.deletedAt !== null) return 'trashed';
	if (latest?.event === 'trashed') return 'restored';
	return 'reconciled';
}

/**
 * Keeps derived upload state in sync even when a realtime publish was lost.
 *
 * This deliberately does not persist an outbox. Recent rows are replayed for a
 * short overlap window, lifecycle history is repaired from the authoritative
 * upload row, recent deletion markers are replayed once, and stored quota
 * counters are recomputed. Every operation is idempotent: clients upsert by
 * upload id, remove by upload id, and lifecycle repair locks the row and
 * rechecks the newest event before inserting anything.
 */
export class UploadReconciler {
	private timer: ReturnType<typeof setInterval> | null = null;
	private running = false;
	private lastReplayAt: Date | null = null;
	private readonly pendingQuotaUserIds = new Set<string>();
	private readonly intervalMs: number;
	private readonly batchSize: number;
	private readonly replayOverlapMs: number;
	private readonly initialLookbackMs: number;
	private readonly claimId = crypto.randomUUID();

	constructor(
		private readonly deps: UploadReconcilerDeps,
		options: UploadReconcilerOptions = {},
	) {
		this.intervalMs = Math.max(options.intervalMs ?? config.uploadReconcileIntervalMs, 10_000);
		this.batchSize = Math.min(Math.max(options.batchSize ?? 250, 1), 1_000);
		this.replayOverlapMs = Math.max(
			options.replayOverlapMs ?? this.intervalMs * 2,
			this.intervalMs,
		);
		this.initialLookbackMs = Math.max(
			options.initialLookbackMs ?? this.intervalMs * 5,
			this.replayOverlapMs,
		);
	}

	start(): void {
		if (this.timer) return;
		void this.runOnce().catch((error: unknown) => {
			console.error('[kuva] upload reconciliation failed; will retry', error);
		});
		this.timer = setInterval(() => {
			void this.runOnce().catch((error: unknown) => {
				console.error('[kuva] upload reconciliation failed; will retry', error);
			});
		}, this.intervalMs);
		this.timer.unref?.();
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	async runOnce(): Promise<UploadReconciliationResult> {
		if (this.running) {
			return {
				storageCountsRepaired: 0,
				lifecycleEventsRepaired: 0,
				uploadsReplayed: 0,
				deletionEventsReplayed: 0,
			};
		}
		this.running = true;
		try {
			const now = new Date();
			const recent = await this.runStage(
				'recent upload replay',
				() => this.reconcileRecentUploads(now),
				{ repaired: 0, replayed: 0 },
			);
			const deletionEventsReplayed = await this.runStage(
				'deletion tombstone replay',
				() => this.replayDeletionTombstones(now),
				0,
			);
			const storageCountsRepaired = await this.runStage(
				'storage count reconciliation',
				() => this.reconcileStorageCounts(),
				0,
			);
			await this.runStage('pending quota flush', () => this.flushPendingQuotas(), undefined);
			this.deps.stats.publishSoon();
			return {
				storageCountsRepaired,
				lifecycleEventsRepaired: recent.repaired,
				uploadsReplayed: recent.replayed,
				deletionEventsReplayed,
			};
		} finally {
			this.running = false;
		}
	}

	/**
	 * Replays rows changed during the overlap window. Repeating a snapshot is
	 * safe for clients because upload state is applied by id and updatedAt.
	 */
	private async reconcileRecentUploads(now: Date): Promise<{ repaired: number; replayed: number }> {
		const since = this.lastReplayAt
			? new Date(this.lastReplayAt.getTime() - this.replayOverlapMs)
			: new Date(now.getTime() - this.initialLookbackMs);
		let cursor: Pick<UploadRow, 'updatedAt' | 'id'> | null = null;
		let repaired = 0;
		let replayed = 0;
		let exhausted = false;

		for (let page = 0; page < 20; page += 1) {
			const cursorCondition: SQL | undefined = cursor
				? or(
						gt(uploads.updatedAt, cursor.updatedAt),
						and(eq(uploads.updatedAt, cursor.updatedAt), gt(uploads.id, cursor.id)),
					)
				: undefined;
			const rows: UploadRow[] = await db
				.select()
				.from(uploads)
				.where(and(gte(uploads.updatedAt, since), lt(uploads.updatedAt, now), cursorCondition))
				.orderBy(asc(uploads.updatedAt), asc(uploads.id))
				.limit(this.batchSize);
			if (rows.length === 0) {
				exhausted = true;
				break;
			}

			const latest = await this.latestLifecycleEvents(rows.map((row) => row.id));
			for (const row of rows) {
				let current = row;
				if (needsLifecycleRepair(row, latest.get(row.id))) {
					const repairedRow = await this.repairLifecycleEvent(row);
					if (repairedRow) {
						current = repairedRow;
						repaired += 1;
					}
				}
				if (await this.publishUpload(current)) replayed += 1;
				else console.error(`[kuva] could not replay reconciled upload ${current.id}`);
			}

			if (rows.length < this.batchSize) {
				exhausted = true;
				break;
			}
			const last: UploadRow | undefined = rows.at(-1);
			cursor = last ? { id: last.id, updatedAt: last.updatedAt } : null;
		}

		if (exhausted) this.lastReplayAt = now;
		return { repaired, replayed };
	}

	private async latestLifecycleEvents(
		uploadIds: string[],
	): Promise<Map<string, LatestLifecycleEvent>> {
		if (uploadIds.length === 0) return new Map();
		const rows = await db
			.selectDistinctOn([uploadEvents.uploadId], {
				uploadId: uploadEvents.uploadId,
				event: uploadEvents.event,
				status: uploadEvents.status,
				scanStatus: uploadEvents.scanStatus,
				failureCode: uploadEvents.failureCode,
			})
			.from(uploadEvents)
			.where(inArray(uploadEvents.uploadId, uploadIds))
			.orderBy(uploadEvents.uploadId, desc(uploadEvents.createdAt), desc(uploadEvents.id));
		return new Map(
			rows.map((row) => [
				row.uploadId,
				{
					...row,
					event: row.event as UploadLifecycleEvent,
				},
			]),
		);
	}

	/**
	 * Locks the upload before checking the newest event again. This makes two
	 * API replicas unable to insert duplicate repair events for the same row.
	 */
	private async repairLifecycleEvent(candidate: UploadRow): Promise<UploadRow | null> {
		return db.transaction(async (tx) => {
			const [row] = await tx
				.select()
				.from(uploads)
				.where(eq(uploads.id, candidate.id))
				.for('update')
				.limit(1);
			if (!row) return null;

			const [latest] = await tx
				.selectDistinctOn([uploadEvents.uploadId], {
					uploadId: uploadEvents.uploadId,
					event: uploadEvents.event,
					status: uploadEvents.status,
					scanStatus: uploadEvents.scanStatus,
					failureCode: uploadEvents.failureCode,
				})
				.from(uploadEvents)
				.where(eq(uploadEvents.uploadId, row.id))
				.orderBy(uploadEvents.uploadId, desc(uploadEvents.createdAt), desc(uploadEvents.id))
				.limit(1);

			const currentLatest = latest
				? { ...latest, event: latest.event as UploadLifecycleEvent }
				: undefined;
			if (!needsLifecycleRepair(row, currentLatest)) return null;

			await tx.insert(uploadEvents).values({
				uploadId: row.id,
				event: repairedEventType(row, currentLatest),
				status: row.status,
				scanStatus: row.scanStatus,
				failureCode: row.failureCode,
				reason: 'Reconciled by the server after a missed lifecycle update.',
			});
			return row;
		});
	}

	/**
	 * Replays one leased batch of recent delete markers. Tombstones are written
	 * in the same transaction as the permanent delete, so this covers workers that
	 * committed the row removal but died before their realtime publish.
	 *
	 * A short database lease makes one API replica own a batch. If it crashes or
	 * loses the lease during a slow publish, another replica may replay the same
	 * marker; clients remove uploads by id, so that duplicate is harmless.
	 * Expiry and row trimming stay with the cleanup worker, not this reconciler.
	 */
	private async replayDeletionTombstones(now: Date): Promise<number> {
		const leaseUntil = new Date(now.getTime() + 5 * 60_000);
		const rows = await db.transaction(async (tx) => {
			const candidates = await tx
				.select({ uploadId: uploadDeletionTombstones.uploadId })
				.from(uploadDeletionTombstones)
				.where(
					and(
						isNull(uploadDeletionTombstones.replayedAt),
						gt(uploadDeletionTombstones.expiresAt, now),
						or(
							isNull(uploadDeletionTombstones.claimedUntil),
							lte(uploadDeletionTombstones.claimedUntil, now),
						),
					),
				)
				.orderBy(asc(uploadDeletionTombstones.createdAt), asc(uploadDeletionTombstones.uploadId))
				.limit(this.batchSize)
				.for('update', { skipLocked: true });
			if (candidates.length === 0) return [];
			return tx
				.update(uploadDeletionTombstones)
				.set({ claimedUntil: leaseUntil, claimId: this.claimId })
				.where(
					inArray(
						uploadDeletionTombstones.uploadId,
						candidates.map((row) => row.uploadId),
					),
				)
				.returning({
					uploadId: uploadDeletionTombstones.uploadId,
					shortId: uploadDeletionTombstones.shortId,
					ownerUserId: uploadDeletionTombstones.ownerUserId,
				});
		});

		let replayed = 0;
		try {
			for (let index = 0; index < rows.length; index += 1) {
				const row = rows[index];
				if (!row) continue;
				const event = createEvent('upload.deleted', { id: row.uploadId, shortId: row.shortId });
				const ownerUserId = row.ownerUserId;
				const owner = ownerUserId
					? await this.publishWithRetry('deletion tombstone to owner', () =>
							this.deps.hub.publishToUser(ownerUserId, event),
						)
					: true;
				const admins = await this.publishWithRetry('deletion tombstone to admins', () =>
					this.deps.hub.publishToAdmins(event),
				);
				if (!owner || !admins) {
					console.error(`[kuva] could not replay deletion tombstone ${row.uploadId}`);
					// A failed hub or fanout is usually fleet-wide. Release the rest of
					// this lease instead of spending the batch on retries.
					await this.releaseTombstoneClaims(rows.slice(index).map((item) => item.uploadId));
					return replayed;
				}
				const [marked] = await db
					.update(uploadDeletionTombstones)
					.set({ replayedAt: now, claimedUntil: null, claimId: null })
					.where(
						and(
							eq(uploadDeletionTombstones.uploadId, row.uploadId),
							eq(uploadDeletionTombstones.claimId, this.claimId),
							isNull(uploadDeletionTombstones.replayedAt),
						),
					)
					.returning({ uploadId: uploadDeletionTombstones.uploadId });
				if (marked) replayed += 1;
			}
		} catch (error) {
			await this.releaseTombstoneClaims(rows.map((row) => row.uploadId)).catch(
				(releaseError: unknown) => {
					console.error('[kuva] could not release deletion tombstone claims', releaseError);
				},
			);
			throw error;
		}
		return replayed;
	}

	private async releaseTombstoneClaims(uploadIds: string[]): Promise<void> {
		if (uploadIds.length === 0) return;
		await db
			.update(uploadDeletionTombstones)
			.set({ claimedUntil: null, claimId: null })
			.where(
				and(
					inArray(uploadDeletionTombstones.uploadId, uploadIds),
					eq(uploadDeletionTombstones.claimId, this.claimId),
				),
			);
	}

	private async runStage<T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> {
		try {
			return await run();
		} catch (error) {
			console.error(`[kuva] ${label} failed; other reconciliation stages will continue`, error);
			return fallback;
		}
	}

	private async publishUpload(row: UploadRow): Promise<boolean> {
		const upload = toUploadDTO(row, config.baseUrl);
		const adminEvent = createEvent('upload.updated', { upload });
		// Failed uploads are deliberately hidden from the owner's gallery. Admins
		// still receive their full failed state through upload.updated.
		const ownerEvent =
			row.status === 'failed'
				? createEvent('upload.deleted', { id: row.id, shortId: row.shortId })
				: createEvent('upload.updated', { upload });
		const owner = await this.publishWithRetry('reconciled upload to owner', () =>
			this.deps.hub.publishToUser(row.userId, ownerEvent),
		);
		const admins = await this.publishWithRetry('reconciled upload to admins', () =>
			this.deps.hub.publishToAdmins(adminEvent),
		);
		return owner && admins;
	}

	/** Recomputes derived quota counters from the authoritative upload rows. */
	private async reconcileStorageCounts(): Promise<number> {
		const changedUserIds = await db.transaction(async (tx) => {
			const userRows = await tx
				.select({ id: users.id, used: users.storageUsedBytes })
				.from(users)
				.orderBy(asc(users.id))
				.for('update');
			const totals = await tx
				.select({
					userId: uploads.userId,
					bytes: sql<number>`coalesce(sum(${uploads.sizeBytes}), 0)::double precision`,
				})
				.from(uploads)
				.groupBy(uploads.userId);
			const expected = new Map(totals.map((row) => [row.userId, Number(row.bytes)]));
			const changed: string[] = [];
			for (const user of userRows) {
				const bytes = expected.get(user.id) ?? 0;
				if (Number(user.used) === bytes) continue;
				await tx
					.update(users)
					.set({ storageUsedBytes: bytes, updatedAt: new Date() })
					.where(eq(users.id, user.id));
				changed.push(user.id);
			}
			return changed;
		});

		for (const userId of changedUserIds) this.pendingQuotaUserIds.add(userId);
		for (const userId of changedUserIds) await this.publishQuotaIfNeeded(userId);
		return changedUserIds.length;
	}

	private async flushPendingQuotas(): Promise<void> {
		for (const userId of [...this.pendingQuotaUserIds]) {
			await this.publishQuotaIfNeeded(userId);
		}
	}

	private async publishQuotaIfNeeded(userId: string): Promise<void> {
		const published = await this.publishWithRetry('reconciled quota', () =>
			publishQuota(this.deps.hub, userId).then(() => undefined),
		);
		if (published) this.pendingQuotaUserIds.delete(userId);
	}

	private async publishWithRetry(label: string, publish: () => Promise<unknown>): Promise<boolean> {
		let lastError: unknown = null;
		for (let attempt = 0; attempt < 3; attempt += 1) {
			try {
				const result = await publish();
				if (result === false) throw new Error('realtime fanout failed');
				return true;
			} catch (error) {
				lastError = error;
				if (attempt < 2) {
					await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
				}
			}
		}
		console.error(`[kuva] failed to publish ${label}`, lastError);
		return false;
	}
}
