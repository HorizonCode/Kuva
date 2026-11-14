import type {
	AdminActivityDTO,
	AdminStatusBreakdown,
	AdminSystemDTO,
	AdminUploadEvent,
	AdminUserDTO,
	UploadKind,
	UploadSource,
	UploadStatus,
	VirusScanStatus,
} from '@kuva/shared';
import { UPLOAD_KINDS, UPLOAD_SOURCES, UPLOAD_STATUSES, createEvent } from '@kuva/shared';
import {
	and,
	desc,
	eq,
	gte,
	ilike,
	isNotNull,
	isNull,
	lt,
	lte,
	or,
	sql,
	type SQL,
} from 'drizzle-orm';
import { config, db } from '@kuva/lib';
import { folders, uploadEvents, uploads, users } from '@kuva/lib';
import type { RealtimeHub } from '@kuva/realtime';
import { toAdminActivityDTO, toAdminUserDTO } from '../lib/dto';
import { ApiError } from '../lib/errors';
import { inspectUploadDisk } from './storage-health';
import type { SmartHealthMonitor } from './smart-health';

export type AdminSystemSnapshot = Omit<
	AdminSystemDTO,
	'invitationStore' | 'databaseLatencyMs' | 'activeConnections' | 'uptimeSeconds'
>;

export async function listAdminUsers(): Promise<AdminUserDTO[]> {
	const rows = await db
		.select({
			user: users,
			uploadCount: sql<number>`count(${uploads.id})::int`,
			lastUploadAt: sql<Date | null>`max(${uploads.createdAt})`,
		})
		.from(users)
		.leftJoin(uploads, eq(uploads.userId, users.id))
		.where(isNull(uploads.deletedAt))
		.groupBy(users.id)
		.orderBy(desc(users.createdAt));

	return rows.map((row) =>
		toAdminUserDTO(row.user, Number(row.uploadCount), row.lastUploadAt ?? null),
	);
}

export async function getAdminUser(userId: string): Promise<AdminUserDTO | null> {
	const [row] = await db
		.select({
			user: users,
			uploadCount: sql<number>`count(${uploads.id})::int`,
			lastUploadAt: sql<Date | null>`max(${uploads.createdAt})`,
		})
		.from(users)
		.leftJoin(uploads, eq(uploads.userId, users.id))
		.where(eq(users.id, userId))
		.groupBy(users.id)
		.limit(1);

	return row ? toAdminUserDTO(row.user, Number(row.uploadCount), row.lastUploadAt ?? null) : null;
}

/** Broadcast a fresh user snapshot to admins and the affected user's open tabs. */
export async function publishUserUpdate(hub: RealtimeHub, userId: string): Promise<void> {
	const user = await getAdminUser(userId);
	if (!user) return;
	const event = createEvent('user.updated', { user });
	await hub.publishToAdmins(event);
	await hub.publishToUser(userId, event);
}

export interface AdminActivityOptions {
	limit?: number;
	offset?: number;
	cursor?: string;
	search?: string;
	kind?: UploadKind;
	status?: UploadStatus;
	scanStatus?: VirusScanStatus;
	source?: UploadSource;
	failureCode?: string;
	owner?: string;
	from?: string;
	to?: string;
	tzOffset?: number;
	attention?: boolean;
	deleted?: 'active' | 'trash' | 'all';
}

interface ActivityCursor {
	createdAt: Date;
	id: string;
}

function encodeActivityCursor(row: ActivityCursor): string {
	return Buffer.from(JSON.stringify([row.createdAt.toISOString(), row.id])).toString('base64url');
}

function decodeActivityCursor(value: string): ActivityCursor | null {
	try {
		const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
		if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') {
			return null;
		}
		const createdAt = new Date(parsed[0]);
		if (Number.isNaN(createdAt.getTime()) || parsed[1].length === 0) return null;
		return { createdAt, id: parsed[1] };
	} catch {
		return null;
	}
}

function activityDate(
	value: string | undefined,
	endOfDay: boolean,
	tzOffsetMinutes = 0,
): Date | null {
	if (!value?.trim()) return null;
	const text = value.trim();
	const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(text);
	if (dateOnly) {
		const [year, month, day] = text.split('-').map(Number);
		const startOfDay = Date.UTC(year!, month! - 1, day!) + tzOffsetMinutes * 60_000;
		return new Date(endOfDay ? startOfDay + 86_400_000 - 1 : startOfDay);
	}
	const parsed = new Date(text);
	if (Number.isNaN(parsed.getTime())) {
		throw new ApiError(422, 'The activity date filter is invalid.', 'validation_error');
	}
	return parsed;
}

function adminActivityConditions(options: AdminActivityOptions): {
	baseConditions: SQL[];
	conditions: SQL[];
} {
	const search = options.search?.trim();
	const owner = options.owner?.trim();
	const baseConditions: SQL[] = [];
	const deleted = options.deleted ?? 'active';
	if (deleted === 'active') baseConditions.push(isNull(uploads.deletedAt));
	else if (deleted === 'trash') baseConditions.push(isNotNull(uploads.deletedAt));
	if (options.kind) baseConditions.push(eq(uploads.kind, options.kind));
	if (options.source) baseConditions.push(eq(uploads.source, options.source));
	if (options.failureCode?.trim()) {
		baseConditions.push(eq(uploads.failureCode, options.failureCode.trim()));
	}
	if (owner) baseConditions.push(ilike(users.username, `%${owner}%`));
	if (search) {
		const condition = or(
			ilike(uploads.name, `%${search}%`),
			ilike(uploads.originalName, `%${search}%`),
			ilike(uploads.shortId, `%${search}%`),
			ilike(users.username, `%${search}%`),
		);
		if (condition) baseConditions.push(condition);
	}
	const from = activityDate(options.from, false, options.tzOffset);
	const to = activityDate(options.to, true, options.tzOffset);
	if (from) baseConditions.push(gte(uploads.createdAt, from));
	if (to) baseConditions.push(lte(uploads.createdAt, to));

	const conditions = [...baseConditions];
	if (options.status) conditions.push(eq(uploads.status, options.status));
	if (options.scanStatus) conditions.push(eq(uploads.scanStatus, options.scanStatus));
	if (options.attention) {
		const attention = or(
			eq(uploads.status, 'failed'),
			eq(uploads.status, 'quarantined'),
			and(eq(uploads.status, 'ready'), eq(uploads.scanStatus, 'unscanned')),
		);
		if (attention) conditions.push(attention);
	}
	return { baseConditions, conditions };
}

export async function getAdminActivityCounts(options: AdminActivityOptions = {}): Promise<{
	total: number;
	activeTotal: number;
	statusCounts: AdminStatusBreakdown[];
	attentionCount: number;
}> {
	const { baseConditions, conditions } = adminActivityConditions(options);
	const [totals, counts, activeTotals] = await db.transaction(
		async (tx) =>
			Promise.all([
				tx
					.select({ total: sql<number>`count(*)::int` })
					.from(uploads)
					.innerJoin(users, eq(uploads.userId, users.id))
					.where(and(...conditions)),
				tx
					.select({
						ready: sql<number>`count(*) filter (where ${uploads.status} = 'ready')::int`,
						processing: sql<number>`count(*) filter (where ${uploads.status} = 'processing')::int`,
						failed: sql<number>`count(*) filter (where ${uploads.status} = 'failed')::int`,
						quarantined: sql<number>`count(*) filter (where ${uploads.status} = 'quarantined')::int`,
						attention: sql<number>`count(*) filter (where ${uploads.status} in ('failed', 'quarantined') or (${uploads.status} = 'ready' and ${uploads.scanStatus} = 'unscanned'))::int`,
					})
					.from(uploads)
					.innerJoin(users, eq(uploads.userId, users.id))
					.where(and(...baseConditions)),
				tx
					.select({ total: sql<number>`count(*)::int` })
					.from(uploads)
					.where(isNull(uploads.deletedAt)),
			]),
		{ isolationLevel: 'repeatable read', accessMode: 'read only' },
	);
	const countRow = counts[0];
	return {
		total: Number(totals[0]?.total ?? 0),
		activeTotal: Number(activeTotals[0]?.total ?? 0),
		statusCounts: UPLOAD_STATUSES.map((status) => ({
			status,
			count: Number(countRow?.[status] ?? 0),
		})),
		attentionCount: Number(countRow?.attention ?? 0),
	};
}

export async function listAdminActivity(options: AdminActivityOptions = {}): Promise<{
	uploads: AdminActivityDTO[];
	total: number;
	activeTotal: number;
	nextCursor: string | null;
	statusCounts: AdminStatusBreakdown[];
	attentionCount: number;
}> {
	const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 100);
	const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
	const { conditions } = adminActivityConditions(options);
	if (options.cursor) {
		const cursor = decodeActivityCursor(options.cursor);
		if (!cursor) {
			throw new ApiError(422, 'The activity cursor is invalid.', 'validation_error');
		}
		const afterCursor = or(
			lt(uploads.createdAt, cursor.createdAt),
			and(eq(uploads.createdAt, cursor.createdAt), lt(uploads.id, cursor.id)),
		);
		if (afterCursor) conditions.push(afterCursor);
	}

	const where = and(...conditions);
	const [rows, counts] = await Promise.all([
		db
			.select({
				id: uploads.id,
				shortId: uploads.shortId,
				userId: uploads.userId,
				username: users.username,
				kind: uploads.kind,
				name: uploads.name,
				originalName: uploads.originalName,
				mimeType: uploads.mimeType,
				sizeBytes: uploads.sizeBytes,
				views: uploads.views,
				downloads: uploads.downloads,
				maxDownloads: uploads.maxDownloads,
				status: uploads.status,
				scanStatus: uploads.scanStatus,
				statusReason: uploads.statusReason,
				failureCode: uploads.failureCode,
				retainedUntil: uploads.retainedUntil,
				source: uploads.source,
				folderId: uploads.folderId,
				folderName: folders.name,
				passwordHash: uploads.passwordHash,
				expiresAt: uploads.expiresAt,
				deletedAt: uploads.deletedAt,
				createdAt: uploads.createdAt,
				updatedAt: uploads.updatedAt,
			})
			.from(uploads)
			.innerJoin(users, eq(uploads.userId, users.id))
			.leftJoin(folders, eq(uploads.folderId, folders.id))
			.where(where)
			.orderBy(desc(uploads.createdAt), desc(uploads.id))
			.limit(limit + 1)
			.offset(options.cursor ? 0 : offset),
		getAdminActivityCounts(options),
	]);
	const hasMore = rows.length > limit;
	const pageRows = hasMore ? rows.slice(0, limit) : rows;
	const last = pageRows.at(-1);

	return {
		uploads: pageRows.map(toAdminActivityDTO),
		total: counts.total,
		activeTotal: counts.activeTotal,
		nextCursor: hasMore && last ? encodeActivityCursor(last) : null,
		statusCounts: counts.statusCounts,
		attentionCount: counts.attentionCount,
	};
}

export async function listAdminUploadEvents(
	uploadId: string,
	limit = 50,
): Promise<AdminUploadEvent[]> {
	const rows = await db
		.select({
			event: uploadEvents,
			actorUsername: users.username,
		})
		.from(uploadEvents)
		.leftJoin(users, eq(uploadEvents.actorUserId, users.id))
		.where(eq(uploadEvents.uploadId, uploadId))
		.orderBy(desc(uploadEvents.createdAt))
		.limit(Math.min(Math.max(Math.trunc(limit), 1), 100));

	return rows.map(({ event, actorUsername }) => ({
		id: event.id,
		uploadId: event.uploadId,
		event: event.event as AdminUploadEvent['event'],
		status: event.status,
		scanStatus: event.scanStatus,
		failureCode: event.failureCode,
		reason: event.reason,
		actorUsername,
		createdAt: event.createdAt.toISOString(),
	}));
}

export async function collectAdminSystemSnapshot(
	smartMonitor: Pick<SmartHealthMonitor, 'get'>,
): Promise<AdminSystemSnapshot> {
	const [kindRows, statusRows, sourceRows, totals, disk, smartHealth] = await Promise.all([
		db
			.select({
				kind: uploads.kind,
				count: sql<number>`count(*)::int`,
				bytes: sql<number>`coalesce(sum(${uploads.sizeBytes}), 0)::double precision`,
			})
			.from(uploads)
			.groupBy(uploads.kind),
		db
			.select({
				status: uploads.status,
				count: sql<number>`count(*)::int`,
			})
			.from(uploads)
			.groupBy(uploads.status),
		db
			.select({
				source: uploads.source,
				count: sql<number>`count(*)::int`,
			})
			.from(uploads)
			.groupBy(uploads.source),
		db
			.select({
				totalViews: sql<number>`coalesce(sum(${uploads.views}), 0)::double precision`,
				protectedUploads: sql<number>`count(*) filter (where ${uploads.passwordHash} is not null)::int`,
				expiringUploads: sql<number>`count(*) filter (where ${uploads.expiresAt} is not null and ${uploads.expiresAt} > now())::int`,
				activeUploads: sql<number>`count(*) filter (where ${uploads.deletedAt} is null)::int`,
				trashedUploads: sql<number>`count(*) filter (where ${uploads.deletedAt} is not null)::int`,
				attentionCount: sql<number>`count(*) filter (where ${uploads.deletedAt} is null and (${uploads.status} in ('failed', 'quarantined') or (${uploads.status} = 'ready' and ${uploads.scanStatus} = 'unscanned')))::int`,
				processing: sql<number>`count(*) filter (where ${uploads.deletedAt} is null and ${uploads.status} = 'processing')::int`,
				staleProcessing: sql<number>`count(*) filter (where ${uploads.deletedAt} is null and ${uploads.status} = 'processing' and ${uploads.updatedAt} < now() - interval '30 minutes')::int`,
				failedLast24h: sql<number>`count(*) filter (where ${uploads.deletedAt} is null and ${uploads.status} = 'failed' and ${uploads.updatedAt} >= now() - interval '24 hours')::int`,
				quarantinedLast24h: sql<number>`count(*) filter (where ${uploads.deletedAt} is null and ${uploads.status} = 'quarantined' and ${uploads.updatedAt} >= now() - interval '24 hours')::int`,
				oldestProcessingAt: sql<Date | null>`min(${uploads.updatedAt}) filter (where ${uploads.deletedAt} is null and ${uploads.status} = 'processing')`,
			})
			.from(uploads),
		inspectUploadDisk(),
		smartMonitor.get(),
	]);

	const kinds = new Map(kindRows.map((row) => [row.kind, row]));
	const statuses = new Map(statusRows.map((row) => [row.status, row]));
	const sources = new Map(sourceRows.map((row) => [row.source, row]));

	return {
		generatedAt: new Date().toISOString(),
		uploadsByKind: UPLOAD_KINDS.map((kind) => ({
			kind,
			count: Number(kinds.get(kind)?.count ?? 0),
			bytes: Number(kinds.get(kind)?.bytes ?? 0),
		})),
		uploadsByStatus: UPLOAD_STATUSES.map((status) => ({
			status,
			count: Number(statuses.get(status)?.count ?? 0),
		})),
		uploadsBySource: UPLOAD_SOURCES.map((source) => ({
			source,
			count: Number(sources.get(source)?.count ?? 0),
		})),
		totalViews: Number(totals[0]?.totalViews ?? 0),
		protectedUploads: Number(totals[0]?.protectedUploads ?? 0),
		expiringUploads: Number(totals[0]?.expiringUploads ?? 0),
		activeUploads: Number(totals[0]?.activeUploads ?? 0),
		trashedUploads: Number(totals[0]?.trashedUploads ?? 0),
		attentionCount: Number(totals[0]?.attentionCount ?? 0),
		processingHealth: {
			processing: Number(totals[0]?.processing ?? 0),
			staleProcessing: Number(totals[0]?.staleProcessing ?? 0),
			failedLast24h: Number(totals[0]?.failedLast24h ?? 0),
			quarantinedLast24h: Number(totals[0]?.quarantinedLast24h ?? 0),
			oldestProcessingAt: totals[0]?.oldestProcessingAt
				? new Date(totals[0].oldestProcessingAt).toISOString()
				: null,
		},
		disk,
		lowSpaceThresholdPercent: config.storageLowSpacePercent,
		smart: smartHealth,
	};
}
