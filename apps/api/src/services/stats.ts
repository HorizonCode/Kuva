import { createEvent, type SystemStats } from '@kuva/shared';
import { and, gt, isNull, sql } from 'drizzle-orm';
import { db } from '@kuva/lib';
import { uploadDeletionTombstones, uploadFileDeletions, uploads, users } from '@kuva/lib';
import { toSystemStats } from '../lib/dto';
import type { RealtimeHub } from '@kuva/realtime';

export async function collectSystemStats(activeConnections: number): Promise<SystemStats> {
	const [uploadAggregate] = await db
		.select({
			count: sql<number>`count(*)::int`,
			storage: sql<number>`coalesce(sum(${uploads.sizeBytes}), 0)::double precision`,
		})
		.from(uploads);
	const [userAggregate] = await db.select({ count: sql<number>`count(*)::int` }).from(users);
	const [tombstoneAggregate] = await db
		.select({
			pending: sql<number>`count(*)::int`,
			oldest: sql<Date | null>`min(${uploadDeletionTombstones.createdAt})`,
		})
		.from(uploadDeletionTombstones)
		.where(
			and(
				isNull(uploadDeletionTombstones.replayedAt),
				gt(uploadDeletionTombstones.expiresAt, new Date()),
			),
		);
	const [fileDeletionAggregate] = await db
		.select({
			pending: sql<number>`count(*)::int`,
			failed: sql<number>`count(*) filter (where ${uploadFileDeletions.attempts} > 0)::int`,
		})
		.from(uploadFileDeletions);

	return toSystemStats(
		Number(uploadAggregate?.count ?? 0),
		Number(uploadAggregate?.storage ?? 0),
		Number(userAggregate?.count ?? 0),
		activeConnections,
		{
			pendingTombstones: Number(tombstoneAggregate?.pending ?? 0),
			oldestPendingDeletionAt: tombstoneAggregate?.oldest ?? null,
			pendingFileDeletions: Number(fileDeletionAggregate?.pending ?? 0),
			failedFileDeletions: Number(fileDeletionAggregate?.failed ?? 0),
		},
	);
}

export async function getSystemStats(activeConnections: number): Promise<SystemStats> {
	return collectSystemStats(activeConnections);
}

/** Broadcasts stats every 10s while admins are connected, plus after mutations. */
export class SystemStatsBroadcaster {
	private interval: ReturnType<typeof setInterval> | null = null;
	private debounce: ReturnType<typeof setTimeout> | null = null;
	private running = false;

	constructor(private readonly hub: RealtimeHub) {}

	start(): void {
		this.interval = setInterval(() => void this.publish(), 10_000);
		this.interval.unref?.();
	}

	publishSoon(): void {
		if (this.debounce) clearTimeout(this.debounce);
		this.debounce = setTimeout(() => {
			this.debounce = null;
			void this.publish();
		}, 350);
		this.debounce.unref?.();
	}

	async publish(): Promise<void> {
		if (this.running || this.hub.adminConnections() === 0) return;
		this.running = true;
		try {
			const stats = await collectSystemStats(this.hub.activeConnections());
			await this.hub.publishToAdmins(createEvent('system.stats', { stats }));
		} catch (error) {
			console.error('[kuva] failed to publish system stats', error);
		} finally {
			this.running = false;
		}
	}

	stop(): void {
		if (this.interval) clearInterval(this.interval);
		if (this.debounce) clearTimeout(this.debounce);
		this.interval = null;
		this.debounce = null;
	}
}
