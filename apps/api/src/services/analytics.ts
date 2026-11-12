import { createHmac } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { config, db, uploads, uploadVisitors, type UploadRow } from '@kuva/lib';
import type { UploadAnalyticsDTO } from '@kuva/shared';
import { notFound } from '../lib/errors';
import { getInstanceSettings } from './instance';

export interface ShareAccess {
	ip: string | null;
	userAgent: string | null;
	referrer: string | null;
}

/**
 * Referrers are reduced to a hostname and same-site navigation is dropped, so
 * the owner learns where traffic came from without storing full URLs.
 */
function referrerHost(referrer: string | null, selfHosts: Set<string>): string | null {
	if (!referrer) return null;
	try {
		const url = new URL(referrer);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		const host = url.hostname.toLowerCase();
		if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1') return null;
		if (selfHosts.has(host)) return null;
		return host.slice(0, 255);
	} catch {
		return null;
	}
}

function siteHosts(publicUrl: string | null): Set<string> {
	const hosts = new Set<string>();
	for (const value of [publicUrl, config.baseUrl, config.webOrigin]) {
		if (!value) continue;
		try {
			hosts.add(new URL(value).hostname.toLowerCase());
		} catch {
			// An invalid configured origin is ignored; it cannot match a referrer.
		}
	}
	return hosts;
}

/** Salted, truncated HMAC of network + browser fingerprint. Raw addresses never leave memory. */
function visitorHash(access: ShareAccess): string {
	const identity = `${access.ip ?? 'unknown'}\n${access.userAgent ?? ''}`;
	return createHmac('sha256', config.sessionSecret).update(identity).digest('hex').slice(0, 32);
}

/**
 * Record one share visit. Errors are swallowed at the route boundary so a
 * metrics failure can never take a public share offline.
 */
export async function recordShareAccess(upload: UploadRow, access: ShareAccess): Promise<void> {
	const settings = await getInstanceSettings();
	if (!settings.analyticsEnabled) return;

	const now = new Date();
	const referrer = referrerHost(access.referrer, siteHosts(settings.publicUrl));
	const hash = visitorHash(access);

	await db.transaction(async (tx) => {
		await tx
			.insert(uploadVisitors)
			.values({ uploadId: upload.id, visitorHash: hash, lastSeenAt: now })
			.onConflictDoUpdate({
				target: [uploadVisitors.uploadId, uploadVisitors.visitorHash],
				set: { lastSeenAt: now },
			});
		await tx
			.update(uploads)
			.set({
				lastAccessedAt: now,
				...(referrer ? { lastReferrer: referrer } : {}),
			})
			.where(eq(uploads.id, upload.id));
	});
}

/** Owner-facing metrics for one share. */
export async function getShareAnalytics(uploadId: string): Promise<UploadAnalyticsDTO> {
	const [upload] = await db.select().from(uploads).where(eq(uploads.id, uploadId)).limit(1);
	if (!upload) throw notFound('Upload not found.');

	const [visitors] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(uploadVisitors)
		.where(eq(uploadVisitors.uploadId, upload.id));
	const settings = await getInstanceSettings();

	return {
		id: upload.id,
		views: Number(upload.views),
		downloads: Number(upload.downloads),
		uniqueVisitors: settings.analyticsEnabled ? Number(visitors?.count ?? 0) : 0,
		lastAccessedAt:
			settings.analyticsEnabled && upload.lastAccessedAt
				? upload.lastAccessedAt.toISOString()
				: null,
		lastReferrer: settings.analyticsEnabled ? upload.lastReferrer : null,
		expiresAt: upload.expiresAt?.toISOString() ?? null,
		expired: upload.expiresAt !== null && upload.expiresAt.getTime() <= Date.now(),
		trackingEnabled: settings.analyticsEnabled,
	};
}

/** Turning analytics off also erases the data already collected. */
export async function clearShareAnalytics(): Promise<void> {
	await db.transaction(async (tx) => {
		await tx.delete(uploadVisitors);
		await tx.update(uploads).set({ lastAccessedAt: null, lastReferrer: null });
	});
}
