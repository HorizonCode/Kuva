import { createEvent } from '@kuva/shared';
import { eq, sql } from 'drizzle-orm';
import { db } from '@kuva/lib';
import { uploads } from '@kuva/lib';
import type { RealtimeHub } from '@kuva/realtime';

interface ViewEntry {
	ownerId: string;
	baseViews: number;
	pending: number;
	lastBroadcastAt: number;
	broadcastTimer: ReturnType<typeof setTimeout> | null;
}

const BROADCAST_THROTTLE_MS = 1_000;
const FLUSH_INTERVAL_MS = 5_000;

/**
 * Views are accumulated in memory, broadcast at most once per second per image,
 * and written to Postgres in batches every five seconds.
 */
export class ViewCounter {
	private readonly entries = new Map<string, ViewEntry>();
	private readonly flushTimer: ReturnType<typeof setInterval>;
	private stopped = false;

	constructor(private readonly hub: RealtimeHub) {
		this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
		this.flushTimer.unref?.();
	}

	record(uploadId: string, ownerId: string, views: number): void {
		let entry = this.entries.get(uploadId);
		if (!entry) {
			entry = {
				ownerId,
				baseViews: views,
				pending: 0,
				lastBroadcastAt: 0,
				broadcastTimer: null,
			};
			this.entries.set(uploadId, entry);
		}
		entry.baseViews = Math.max(entry.baseViews, views);
		entry.pending += 1;
		this.scheduleBroadcast(uploadId, entry);
	}

	private scheduleBroadcast(uploadId: string, entry: ViewEntry): void {
		if (entry.broadcastTimer) return;
		const elapsed = Date.now() - entry.lastBroadcastAt;
		const delay = Math.max(0, BROADCAST_THROTTLE_MS - elapsed);
		entry.broadcastTimer = setTimeout(() => {
			entry.broadcastTimer = null;
			this.broadcast(uploadId, entry);
		}, delay);
		entry.broadcastTimer.unref?.();
	}

	private broadcast(uploadId: string, entry: ViewEntry): void {
		if (entry.pending === 0 && entry.baseViews === 0) return;
		entry.lastBroadcastAt = Date.now();
		const event = createEvent('upload.views', {
			id: uploadId,
			views: entry.baseViews + entry.pending,
		});
		void this.hub.publishToUser(entry.ownerId, event);
		void this.hub.publishToAdmins(event);
	}

	async flush(): Promise<void> {
		if (this.stopped) return;
		for (const [uploadId, entry] of this.entries) {
			if (entry.pending === 0) continue;
			const count = entry.pending;
			entry.pending = 0;
			try {
				const [row] = await db
					.update(uploads)
					.set({ views: sql`${uploads.views} + ${count}` })
					.where(eq(uploads.id, uploadId))
					.returning({ views: uploads.views });
				if (row) {
					entry.baseViews = Number(row.views);
					this.broadcast(uploadId, entry);
				} else {
					this.entries.delete(uploadId);
				}
			} catch (error) {
				entry.pending += count;
				console.error('[kuva] failed to flush view count', error);
			}
		}
	}

	async stop(): Promise<void> {
		this.stopped = true;
		clearInterval(this.flushTimer);
		for (const entry of this.entries.values()) {
			if (entry.broadcastTimer) clearTimeout(entry.broadcastTimer);
		}
		await this.flush();
		this.entries.clear();
	}
}
