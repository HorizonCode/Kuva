import type { AdminActivityDTO, AdminSystemDTO, AdminUserDTO } from '@kuva/shared';
import { UPLOAD_KINDS, UPLOAD_SOURCES, UPLOAD_STATUSES } from '@kuva/shared';
import { desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@kuva/lib';
import { uploads, users } from '@kuva/lib';
import { toAdminActivityDTO, toAdminUserDTO } from '../lib/dto';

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

export async function listAdminActivity(
	limit = 50,
): Promise<{ uploads: AdminActivityDTO[]; total: number }> {
	const [rows, totals] = await Promise.all([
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
				status: uploads.status,
				source: uploads.source,
				createdAt: uploads.createdAt,
			})
			.from(uploads)
			.innerJoin(users, eq(uploads.userId, users.id))
			.where(isNull(uploads.deletedAt))
			.orderBy(desc(uploads.createdAt))
			.limit(limit),
		db
			.select({ total: sql<number>`count(*)::int` })
			.from(uploads)
			.where(isNull(uploads.deletedAt)),
	]);

	return {
		uploads: rows.map(toAdminActivityDTO),
		total: Number(totals[0]?.total ?? 0),
	};
}

export async function collectAdminSystemSnapshot(): Promise<AdminSystemSnapshot> {
	const [kindRows, statusRows, sourceRows, totals] = await Promise.all([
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
			})
			.from(uploads),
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
	};
}
