import type { AuditAction, AuditEventDTO } from '@kuva/shared';
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { auditEvents, db, type UserRow } from '@kuva/lib';
import { getClientIp } from '../lib/auth';

export interface AuditInput {
	actor?: Pick<UserRow, 'id' | 'username'> | null;
	action: AuditAction;
	targetType?: string | null;
	targetId?: string | null;
	targetLabel?: string | null;
	metadata?: Record<string, unknown> | null;
	request?: Request;
	ip?: string | null;
}

/** Audit writes are best-effort so a logging failure never blocks the action itself. */
export async function recordAudit(input: AuditInput): Promise<void> {
	try {
		await db.insert(auditEvents).values({
			actorUserId: input.actor?.id ?? null,
			actorUsername: input.actor?.username ?? null,
			action: input.action,
			targetType: input.targetType ?? null,
			targetId: input.targetId ?? null,
			targetLabel: input.targetLabel ?? null,
			ip: input.ip ?? (input.request ? getClientIp(input.request) : null),
			metadata: input.metadata ?? null,
		});
	} catch (error) {
		console.error('[kuva] failed to write audit event', error);
	}
}

export interface ListAuditOptions {
	limit?: number;
	offset?: number;
	search?: string;
	action?: AuditAction;
	targetId?: string;
}

export async function listAuditEvents(
	options: ListAuditOptions = {},
): Promise<{ events: AuditEventDTO[]; total: number }> {
	const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 100);
	const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
	const query = options.search?.trim().toLowerCase();
	const conditions: SQL[] = [];
	if (options.action) conditions.push(eq(auditEvents.action, options.action));
	if (options.targetId) conditions.push(eq(auditEvents.targetId, options.targetId));
	if (query) {
		const search = or(
			ilike(auditEvents.actorUsername, `%${query}%`),
			ilike(auditEvents.action, `%${query}%`),
			ilike(auditEvents.targetLabel, `%${query}%`),
			ilike(auditEvents.ip, `%${query}%`),
		);
		if (search) conditions.push(search);
	}
	const where = conditions.length > 0 ? and(...conditions) : undefined;
	const [rows, totals] = await Promise.all([
		db
			.select()
			.from(auditEvents)
			.where(where)
			.orderBy(desc(auditEvents.createdAt))
			.limit(limit)
			.offset(offset),
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(auditEvents)
			.where(where),
	]);

	return {
		events: rows.map((row) => ({
			id: row.id,
			actorId: row.actorUserId,
			actorUsername: row.actorUsername,
			action: row.action as AuditAction,
			targetType: row.targetType,
			targetId: row.targetId,
			targetLabel: row.targetLabel,
			ip: row.ip,
			createdAt: row.createdAt.toISOString(),
		})),
		total: Number(totals[0]?.count ?? 0),
	};
}
