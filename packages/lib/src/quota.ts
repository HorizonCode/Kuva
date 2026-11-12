import { createEvent, type QuotaDTO } from '@kuva/shared';
import { eq } from 'drizzle-orm';
import { db } from './db/client';
import { users } from './db/schema';
import type { RealtimeHub } from '@kuva/realtime';

export async function getQuotaForUser(userId: string): Promise<QuotaDTO | null> {
	const [row] = await db
		.select({ usedBytes: users.storageUsedBytes, quotaBytes: users.quotaBytes })
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);
	if (!row) return null;
	return { usedBytes: Number(row.usedBytes), quotaBytes: Number(row.quotaBytes) };
}

/** Publish the current quota after a mutation so every signed-in tab stays in sync. */
export async function publishQuota(hub: RealtimeHub, userId: string): Promise<QuotaDTO | null> {
	const quota = await getQuotaForUser(userId);
	if (quota) {
		await hub.publishToUser(userId, createEvent('quota.updated', { quota }));
	}
	return quota;
}
