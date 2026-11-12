import { MAX_API_KEYS_PER_USER, createEvent, type AuditAction } from '@kuva/shared';
import { and, count, eq, isNull } from 'drizzle-orm';
import { Elysia, t } from 'elysia';
import {
	createInvitation,
	db,
	listInvitations,
	pingInvitationStore,
	publishQuota,
	revokeInvitation,
} from '@kuva/lib';
import { apiKeys, sessions, twoFactorRecoveryCodes, users } from '@kuva/lib';
import { config } from '@kuva/lib';
import {
	createApiKey,
	hashPassword,
	revokeAllSessions,
	validatePassword,
	validateUsername,
} from '../lib/auth';
import { toApiKeyDTO } from '../lib/dto';
import { ApiError, notFound } from '../lib/errors';
import { authPlugin } from '../realtime/auth';
import type { RealtimeHub } from '@kuva/realtime';
import {
	collectAdminSystemSnapshot,
	getAdminUser,
	listAdminActivity,
	listAdminUsers,
	publishUserUpdate,
} from '../services/admin';
import { listAuditEvents, recordAudit } from '../services/audit';
import { collectSystemStats, type SystemStatsBroadcaster } from '../services/stats';
import {
	getStorageSettings,
	inspectStorageHealth,
	saveStorageSettings,
} from '../services/storage-health';
import { cleanupUploadsForDeletedUser, uploadsForUser } from '../services/uploads';
import type { SmartHealthMonitor } from '../services/smart-health';

export interface AdminRouteDeps {
	hub: RealtimeHub;
	stats: SystemStatsBroadcaster;
	smart: SmartHealthMonitor;
}

export function createAdminRoutes(deps: AdminRouteDeps) {
	return new Elysia({ name: 'kuva-admin-routes' })
		.use(authPlugin)
		.get('/api/admin/users', async () => ({ users: await listAdminUsers() }), {
			kuvaAdmin: true,
			detail: { tags: ['Admin'], summary: 'List users' },
		})
		.post(
			'/api/admin/users',
			async ({ body, set, user: actor }) => {
				const username = validateUsername(body.username);
				validatePassword(body.password);
				const quotaBytes = body.quotaBytes ?? config.defaultQuotaBytes;
				if (quotaBytes < 0)
					throw new ApiError(422, 'Quota cannot be negative.', 'validation_error');

				const passwordHash = await hashPassword(body.password);
				const [user] = await db
					.insert(users)
					.values({
						username,
						passwordHash,
						mustChangePassword: true,
						role: body.role ?? 'user',
						quotaBytes,
					})
					.returning();
				if (!user) throw new Error('Failed to create user');

				const dto = await getAdminUser(user.id);
				if (dto) await deps.hub.publishToAdmins(createEvent('user.created', { user: dto }));
				await recordAudit({
					actor,
					action: 'admin.user_created',
					targetType: 'user',
					targetId: user.id,
					targetLabel: user.username,
					metadata: { role: user.role, quotaBytes: Number(user.quotaBytes) },
				});
				deps.stats.publishSoon();
				set.status = 201;
				return dto;
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Create a user' },
				body: t.Object({
					username: t.String({ minLength: 3, maxLength: 32 }),
					password: t.String({ minLength: 8, maxLength: 200 }),
					role: t.Optional(t.Union([t.Literal('admin'), t.Literal('user')])),
					quotaBytes: t.Optional(t.Number({ minimum: 0 })),
				}),
			},
		)
		.patch(
			'/api/admin/users/:id',
			async ({ body, params, user: actor }) => {
				const [target] = await db.select().from(users).where(eq(users.id, params.id)).limit(1);
				if (!target) throw notFound('User not found.');
				if (target.id === actor.id && (body.disabled === true || body.role === 'user')) {
					throw new ApiError(
						422,
						'You cannot disable or demote your own administrator account.',
						'validation_error',
					);
				}

				const updates: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
				if (body.username !== undefined) updates.username = validateUsername(body.username);
				if (body.role !== undefined) updates.role = body.role;
				if (body.quotaBytes !== undefined) {
					if (body.quotaBytes < 0) {
						throw new ApiError(422, 'Quota cannot be negative.', 'validation_error');
					}
					updates.quotaBytes = body.quotaBytes;
				}
				if (body.disabled !== undefined) updates.disabled = body.disabled;
				if (body.password !== undefined) {
					validatePassword(body.password);
					updates.passwordHash = await hashPassword(body.password);
					updates.mustChangePassword = true;
				}

				const [updated] = await db
					.update(users)
					.set(updates)
					.where(eq(users.id, target.id))
					.returning();
				if (!updated) throw notFound('User not found.');

				if (updated.disabled || body.password !== undefined) {
					const revoked = await revokeAllSessions(updated.id);
					for (const session of revoked) {
						await deps.hub.publishToUser(
							updated.id,
							createEvent('session.revoked', { sessionId: session.id }),
						);
					}
				}

				await publishUserUpdate(deps.hub, updated.id);
				if (body.quotaBytes !== undefined) await publishQuota(deps.hub, updated.id);
				if (body.role !== undefined && body.role !== target.role) {
					// Channel subscriptions are fixed at connect time; reconnect so the
					// user joins or leaves the admin channel under their new role.
					deps.hub.disconnectUser(updated.id);
				}
				await recordAudit({
					actor,
					action: 'admin.user_updated',
					targetType: 'user',
					targetId: updated.id,
					targetLabel: updated.username,
					metadata: { fields: Object.keys(body) },
				});
				deps.stats.publishSoon();
				return await getAdminUser(updated.id);
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Update a user' },
				params: t.Object({ id: t.String() }),
				body: t.Object({
					username: t.Optional(t.String({ minLength: 3, maxLength: 32 })),
					password: t.Optional(t.String({ minLength: 8, maxLength: 200 })),
					role: t.Optional(t.Union([t.Literal('admin'), t.Literal('user')])),
					quotaBytes: t.Optional(t.Number({ minimum: 0 })),
					disabled: t.Optional(t.Boolean()),
				}),
			},
		)
		.delete(
			'/api/admin/users/:id',
			async ({ params, user: actor }) => {
				if (params.id === actor.id) {
					throw new ApiError(422, 'You cannot delete your own account.', 'validation_error');
				}
				const [target] = await db.select().from(users).where(eq(users.id, params.id)).limit(1);
				if (!target) throw notFound('User not found.');

				const [userSessions, userUploads] = await Promise.all([
					db.select().from(sessions).where(eq(sessions.userId, target.id)),
					uploadsForUser(target.id),
				]);
				await db.delete(users).where(eq(users.id, target.id));

				for (const session of userSessions) {
					await deps.hub.publishToUser(
						target.id,
						createEvent('session.revoked', { sessionId: session.id }),
					);
				}
				await deps.hub.publishToAdmins(
					createEvent('user.deleted', { id: target.id, username: target.username }),
				);
				await cleanupUploadsForDeletedUser(userUploads, deps);
				await recordAudit({
					actor,
					action: 'admin.user_deleted',
					targetType: 'user',
					targetId: target.id,
					targetLabel: target.username,
				});
				deps.stats.publishSoon();
				return { ok: true };
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Delete a user' },
				params: t.Object({ id: t.String() }),
			},
		)
		.post(
			'/api/admin/users/:id/keys',
			async ({ params, set, user: actor }) => {
				const [target] = await db.select().from(users).where(eq(users.id, params.id)).limit(1);
				if (!target) throw notFound('User not found.');
				const [keyCount] = await db
					.select({ count: count() })
					.from(apiKeys)
					.where(and(eq(apiKeys.userId, target.id), isNull(apiKeys.revokedAt)));
				if (Number(keyCount?.count ?? 0) >= MAX_API_KEYS_PER_USER) {
					throw new ApiError(409, 'This user has reached the API key limit.', 'key_limit');
				}
				const created = await createApiKey(target.id, 'Created by administrator');
				await deps.hub.publishToUser(
					target.id,
					createEvent('apikey.created', { apiKey: toApiKeyDTO(created.row) }),
				);
				await recordAudit({
					actor,
					action: 'admin.key_created',
					targetType: 'user',
					targetId: target.id,
					targetLabel: target.username,
				});
				set.status = 201;
				return { apiKey: toApiKeyDTO(created.row), secret: created.secret };
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Create an API key for a user' },
				params: t.Object({ id: t.String() }),
			},
		)
		.delete(
			'/api/admin/users/:id/2fa',
			async ({ params, user: actor }) => {
				const [target] = await db.select().from(users).where(eq(users.id, params.id)).limit(1);
				if (!target) throw notFound('User not found.');
				await db.transaction(async (tx) => {
					await tx
						.update(users)
						.set({
							twoFactorSecret: null,
							twoFactorEnabledAt: null,
							twoFactorLastUsedCounter: null,
							updatedAt: new Date(),
						})
						.where(eq(users.id, target.id));
					await tx
						.delete(twoFactorRecoveryCodes)
						.where(eq(twoFactorRecoveryCodes.userId, target.id));
				});
				await recordAudit({
					actor,
					action: 'auth.2fa_reset',
					targetType: 'user',
					targetId: target.id,
					targetLabel: target.username,
				});
				await publishUserUpdate(deps.hub, target.id);
				return await getAdminUser(target.id);
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Reset a user two-factor authentication' },
				params: t.Object({ id: t.String() }),
			},
		)
		.get('/api/admin/stats', async () => collectSystemStats(deps.hub.activeConnections()), {
			kuvaAdmin: true,
			detail: { tags: ['Admin'], summary: 'Get system stats' },
		})
		.get(
			'/api/admin/activity',
			async ({ query }) =>
				listAdminActivity({
					limit: query.limit,
					offset: query.offset,
					search: query.search,
					kind: query.kind,
				}),
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'List admin activity' },
				query: t.Object({
					limit: t.Optional(t.Number({ minimum: 1, maximum: 100 })),
					offset: t.Optional(t.Number({ minimum: 0 })),
					search: t.Optional(t.String({ maxLength: 120 })),
					kind: t.Optional(
						t.Union([
							t.Literal('image'),
							t.Literal('file'),
							t.Literal('text'),
							t.Literal('link'),
						]),
					),
				}),
			},
		)
		.get(
			'/api/admin/audit',
			async ({ query }) =>
				listAuditEvents({
					limit: query.limit,
					offset: query.offset,
					search: query.search,
					action: query.action as AuditAction | undefined,
				}),
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'List security and administration audit events' },
				query: t.Object({
					limit: t.Optional(t.Number({ minimum: 1, maximum: 100 })),
					offset: t.Optional(t.Number({ minimum: 0 })),
					search: t.Optional(t.String({ maxLength: 120 })),
					action: t.Optional(t.String({ maxLength: 64 })),
				}),
			},
		)
		.get('/api/admin/storage', async () => getStorageSettings(), {
			kuvaAdmin: true,
			detail: { tags: ['Admin'], summary: 'Get storage maintenance settings' },
		})
		.patch(
			'/api/admin/storage',
			async ({ body, user: actor }) => {
				const saved = await saveStorageSettings(body);
				await recordAudit({
					actor,
					action: 'instance.storage_updated',
					targetType: 'instance',
					targetLabel: 'Storage retention',
					metadata: { trashRetentionDays: saved.trashRetentionDays },
				});
				return saved;
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Update storage maintenance settings' },
				body: t.Object({ trashRetentionDays: t.Integer({ minimum: 0, maximum: 365 }) }),
			},
		)
		.get('/api/admin/storage/health', async () => inspectStorageHealth(), {
			kuvaAdmin: true,
			detail: { tags: ['Admin'], summary: 'Inspect local storage integrity' },
		})
		.get(
			'/api/admin/system',
			async () => {
				const startedAt = performance.now();
				const [snapshot, invitationStore] = await Promise.all([
					collectAdminSystemSnapshot(deps.smart),
					pingInvitationStore()
						.then(() => true)
						.catch(() => false),
				]);

				return {
					...snapshot,
					invitationStore,
					databaseLatencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
					activeConnections: deps.hub.activeConnections(),
					uptimeSeconds: Math.round(process.uptime()),
				};
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Get system diagnostics' },
			},
		)
		.get('/api/admin/invitations', async () => ({ invitations: await listInvitations() }), {
			kuvaAdmin: true,
			detail: { tags: ['Admin'], summary: 'List invitations' },
		})
		.post(
			'/api/admin/invitations',
			async ({ body, user, set }) => {
				const hours = Math.floor(body.expiresInHours);
				if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
					throw new ApiError(
						422,
						'Invitation validity must be a whole number of hours between 1 and 720.',
						'validation_error',
					);
				}
				const created = await createInvitation({
					createdByUserId: user.id,
					createdByUsername: user.username,
					expiresInHours: hours,
				});
				await deps.hub.publishToAdmins(
					createEvent('invitation.created', { invitation: created.invitation }),
				);
				await recordAudit({
					actor: user,
					action: 'invitation.created',
					targetType: 'invitation',
					targetId: created.invitation.id,
					targetLabel: created.invitation.codeHint,
					metadata: { expiresInHours: hours },
				});
				set.status = 201;
				return created;
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Create an invitation' },
				body: t.Object({
					expiresInHours: t.Number({ minimum: 1, maximum: 720 }),
				}),
			},
		)
		.delete(
			'/api/admin/invitations/:id',
			async ({ params, user: actor }) => {
				const result = await revokeInvitation(params.id);
				if (!result.ok) {
					if (result.reason === 'used') {
						throw new ApiError(
							409,
							'Invitation codes that have already been used cannot be revoked.',
							'invitation_used',
						);
					}
					throw notFound('Invitation not found.');
				}
				await deps.hub.publishToAdmins(
					createEvent('invitation.revoked', { invitation: result.invitation }),
				);
				await recordAudit({
					actor,
					action: 'invitation.revoked',
					targetType: 'invitation',
					targetId: result.invitation.id,
					targetLabel: result.invitation.codeHint,
				});
				return result.invitation;
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Revoke an invitation' },
				params: t.Object({ id: t.String() }),
			},
		);
}
