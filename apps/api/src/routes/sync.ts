import type { SyncResponse } from '@kuva/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { Elysia } from 'elysia';
import { db } from '@kuva/lib';
import { uploads, users } from '@kuva/lib';
import { config } from '@kuva/lib';
import { toUploadDTO, toUserDTO } from '../lib/dto';
import { authPlugin } from '../realtime/auth';
import type { RealtimeHub } from '@kuva/realtime';
import { collectSystemStats } from '../services/stats';

export interface SyncRouteDeps {
	hub: RealtimeHub;
}

/** Reconnect snapshot: complete current state, so offline changes cannot be missed. */
export function createSyncRoute(deps: SyncRouteDeps) {
	return new Elysia({ name: 'kuva-sync-route' }).use(authPlugin).get(
		'/api/realtime/sync',
		async ({ user }) => {
			const [freshUser] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
			if (!freshUser) throw new Error('User disappeared during sync');

			const rows = await db
				.select()
				.from(uploads)
				.where(and(eq(uploads.userId, user.id), isNull(uploads.deletedAt)))
				.orderBy(desc(uploads.createdAt))
				.limit(1000);

			const response: SyncResponse = {
				user: toUserDTO(freshUser),
				quota: {
					usedBytes: Number(freshUser.storageUsedBytes),
					quotaBytes: Number(freshUser.quotaBytes),
				},
				uploads: rows.map((row) => toUploadDTO(row, config.baseUrl)),
				serverTime: new Date().toISOString(),
				adminStats:
					freshUser.role === 'admin'
						? await collectSystemStats(deps.hub.activeConnections())
						: null,
			};
			return response;
		},
		{ kuvaAuth: true, detail: { tags: ['Realtime'], summary: 'Get a realtime sync snapshot' } },
	);
}
