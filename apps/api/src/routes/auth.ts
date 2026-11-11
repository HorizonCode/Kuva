import {
	CAPTCHA_VISUAL_HEIGHT,
	CAPTCHA_VISUAL_WIDTH,
	CAPTCHA_WASM_HASH_LENGTH,
	CAPTCHA_WASM_PROOF_PATTERN,
	MAX_CAPTCHA_INPUT_EVENTS,
	type CaptchaProof,
	type CaptchaPurpose,
} from '@kuva/captcha';
import { CaptchaVerifier } from '@kuva/captcha/server';
import {
	InstanceSettingsSchema,
	createEvent,
	type AuthResponse,
	type SessionDTO,
} from '@kuva/shared';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { Elysia, t } from 'elysia';
import {
	applyPublicUrl,
	consumeCaptchaChallenge,
	consumeInvitation,
	db,
	getInvitationByCode,
} from '@kuva/lib';
import { instanceSettings, sessions, users } from '@kuva/lib';
import { config } from '@kuva/lib';
import type { UserRow } from '@kuva/lib';
import {
	clearedSessionCookie,
	createSession,
	findUserByUsername,
	getClientIp,
	hashPassword,
	normalizeUsername,
	revokeOtherSessions,
	revokeSession,
	sessionCookie,
	validatePassword,
	validateUsername,
	verifyPassword,
} from '../lib/auth';
import { toSessionDTO, toUserDTO } from '../lib/dto';
import { ApiError, isUniqueViolation, unauthorized } from '../lib/errors';
import { authPlugin } from '../realtime/auth';
import { normalizeInstanceSettings } from '../services/instance';
import type { RealtimeHub } from '@kuva/lib';
import type { RateLimiter } from '../lib/rate-limit';

export interface AuthRouteDeps {
	hub: RealtimeHub;
	limiter: RateLimiter;
}

const CAPTCHA_CHALLENGE_WINDOW_MS = 60_000;
const CAPTCHA_CHALLENGE_LIMIT = Math.max(60, config.loginRateLimit * 3);
const captchaPurposeSchema = t.Union([
	t.Literal('login'),
	t.Literal('invitation'),
	t.Literal('register'),
]);

const captchaSignalFields = t.Object({
	canvas: t.Boolean(),
	webgl: t.Boolean(),
	environment: t.Boolean(),
	webdriver: t.Boolean(),
	headless: t.Boolean(),
	interacted: t.Boolean(),
	pointerMoves: t.Number({ minimum: 0, maximum: 100_000 }),
	pointerDowns: t.Number({ minimum: 0, maximum: MAX_CAPTCHA_INPUT_EVENTS }),
	keyPresses: t.Number({ minimum: 0, maximum: MAX_CAPTCHA_INPUT_EVENTS }),
	elapsedMs: t.Number({ minimum: 0, maximum: 86_400_000 }),
	cores: t.Number({ minimum: 0, maximum: 1024 }),
	memoryGb: t.Union([t.Number({ minimum: 0, maximum: 1024 }), t.Null()]),
	touch: t.Boolean(),
});

const captchaProofFields = {
	captchaToken: t.String({ minLength: 16, maxLength: 2048 }),
	captchaNonce: t.String({ minLength: 1, maxLength: 20 }),
	wasmProof: t.String({
		minLength: CAPTCHA_WASM_HASH_LENGTH * 2,
		maxLength: CAPTCHA_WASM_HASH_LENGTH * 2,
		pattern: CAPTCHA_WASM_PROOF_PATTERN.source,
	}),
	signals: captchaSignalFields,
	visualAnswer: t.Optional(
		t.Object({
			x: t.Number({ minimum: 0, maximum: CAPTCHA_VISUAL_WIDTH }),
			y: t.Number({ minimum: 0, maximum: CAPTCHA_VISUAL_HEIGHT }),
		}),
	),
};

export function createAuthRoutes(deps: AuthRouteDeps) {
	const captcha = new CaptchaVerifier(config.sessionSecret, {
		consumeChallenge: consumeCaptchaChallenge,
	});
	const requireCaptcha = async (proof: CaptchaProof, purpose: CaptchaPurpose): Promise<void> => {
		let valid: boolean;
		try {
			valid = await captcha.verify(proof, purpose);
		} catch (error) {
			console.error('[kuva] captcha verification store failed', error);
			throw new ApiError(
				503,
				'The browser check is temporarily unavailable. Please try again.',
				'captcha_unavailable',
			);
		}
		if (!valid) {
			throw new ApiError(403, 'The browser check failed. Please try again.', 'captcha_failed');
		}
	};

	return new Elysia({ name: 'kuva-auth-routes' })
		.use(authPlugin)
		.get(
			'/api/setup/status',
			async () => {
				const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(users);
				return { needsSetup: Number(row?.count ?? 0) === 0 };
			},
			{ detail: { tags: ['Auth'], summary: 'Get setup status' } },
		)
		.post(
			'/api/setup',
			async ({ body, request, set }) => {
				const username = validateUsername(body.username);
				validatePassword(body.password);
				const passwordHash = await hashPassword(body.password);
				const instance = normalizeInstanceSettings(body.instance);

				const created = await db.transaction(async (tx) => {
					await tx.execute(sql`select pg_advisory_xact_lock(78234123)`);
					const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(users);
					if (Number(row?.count ?? 0) > 0) {
						throw new ApiError(409, 'Setup has already been completed.', 'setup_complete');
					}
					const [user] = await tx
						.insert(users)
						.values({
							username,
							passwordHash,
							role: 'admin',
							quotaBytes: config.defaultQuotaBytes,
						})
						.returning();
					if (!user) throw new Error('Failed to create the administrator account');
					await tx
						.insert(instanceSettings)
						.values({ id: 1, ...instance, updatedAt: new Date() })
						.onConflictDoUpdate({
							target: instanceSettings.id,
							set: { ...instance, updatedAt: new Date() },
						});
					return user;
				});

				const session = await createSession(created.id, request);
				set.headers['set-cookie'] = sessionCookie(session.token);
				// The setup cookie was just issued; applying the new origin afterwards avoids
				// making that first cookie Secure while the admin is still on an HTTP origin.
				if (instance.publicUrl) applyPublicUrl(instance.publicUrl);
				set.status = 201;
				const response: AuthResponse = {
					user: toUserDTO(created),
					sessionId: session.session.id,
				};
				return response;
			},
			{
				detail: { tags: ['Auth'], summary: 'Create the first administrator' },
				body: t.Object({
					username: t.String({ minLength: 3, maxLength: 32 }),
					password: t.String({ minLength: 8, maxLength: 200 }),
					instance: t.Optional(InstanceSettingsSchema),
				}),
			},
		)
		.get(
			'/api/auth/captcha',
			({ query, request, set }) => {
				const ip = getClientIp(request) ?? 'unknown';
				const limit = deps.limiter.check(
					`captcha:${ip}`,
					CAPTCHA_CHALLENGE_LIMIT,
					CAPTCHA_CHALLENGE_WINDOW_MS,
				);
				if (!limit.allowed) {
					set.headers['retry-after'] = String(limit.retryAfterSeconds);
					throw new ApiError(429, 'Too many browser checks. Please wait a minute.', 'rate_limited');
				}
				set.headers['cache-control'] = 'no-store';
				return captcha.createChallenge(query.purpose ?? 'login');
			},
			{
				detail: { tags: ['Auth'], summary: 'Request a browser check challenge' },
				query: t.Object({ purpose: t.Optional(captchaPurposeSchema) }),
			},
		)
		.post(
			'/api/auth/login',
			async ({ body, request, set }) => {
				await requireCaptcha(body, 'login');
				const username = normalizeUsername(body.username);
				const ip = getClientIp(request) ?? 'unknown';
				const limit = deps.limiter.check(
					`login:${ip}:${username}`,
					config.loginRateLimit,
					5 * 60_000,
				);
				if (!limit.allowed) {
					set.headers['retry-after'] = String(limit.retryAfterSeconds);
					throw new ApiError(
						429,
						'Too many sign-in attempts. Please wait a few minutes.',
						'rate_limited',
					);
				}

				const user = await findUserByUsername(username);
				const valid = user ? await verifyPassword(body.password, user.passwordHash) : false;
				if (!user || !valid || user.disabled) {
					throw unauthorized('Incorrect username or password.');
				}

				const session = await createSession(user.id, request);
				set.headers['set-cookie'] = sessionCookie(session.token);
				const response: AuthResponse = {
					user: toUserDTO(user),
					sessionId: session.session.id,
				};
				return response;
			},
			{
				detail: { tags: ['Auth'], summary: 'Sign in' },
				body: t.Object({
					username: t.String({ minLength: 1, maxLength: 64 }),
					password: t.String({ minLength: 1, maxLength: 200 }),
					...captchaProofFields,
				}),
			},
		)
		.post(
			'/api/auth/invitation',
			async ({ body, request, set }) => {
				await requireCaptcha(body, 'invitation');
				const ip = getClientIp(request) ?? 'unknown';
				const limit = deps.limiter.check(
					`invitation:${ip}`,
					config.invitationRateLimit,
					5 * 60_000,
				);
				if (!limit.allowed) {
					set.headers['retry-after'] = String(limit.retryAfterSeconds);
					throw new ApiError(
						429,
						'Too many invitation checks. Please wait a few minutes.',
						'rate_limited',
					);
				}

				const invitation = await getInvitationByCode(body.invitationCode);
				if (!invitation) {
					throw new ApiError(
						403,
						'That invitation code is invalid, expired, or already used.',
						'invalid_invitation',
					);
				}
				return { valid: true };
			},
			{
				detail: { tags: ['Auth'], summary: 'Validate an invitation' },
				body: t.Object({
					invitationCode: t.String({ minLength: 1, maxLength: 200 }),
					...captchaProofFields,
				}),
			},
		)
		.post(
			'/api/auth/register',
			async ({ body, request, set }) => {
				await requireCaptcha(body, 'register');
				const ip = getClientIp(request) ?? 'unknown';
				const limit = deps.limiter.check(`register:${ip}`, config.loginRateLimit, 5 * 60_000);
				if (!limit.allowed) {
					set.headers['retry-after'] = String(limit.retryAfterSeconds);
					throw new ApiError(
						429,
						'Too many registration attempts. Please wait a few minutes.',
						'rate_limited',
					);
				}

				const invitation = await getInvitationByCode(body.invitationCode);
				if (!invitation) {
					throw new ApiError(
						403,
						'That invitation code is invalid, expired, or already used.',
						'invalid_invitation',
					);
				}

				const username = validateUsername(body.username);
				validatePassword(body.password);
				if (await findUserByUsername(username)) {
					throw new ApiError(409, 'That username is already taken.', 'username_taken');
				}
				const passwordHash = await hashPassword(body.password);

				let created: UserRow | undefined;
				try {
					[created] = await db
						.insert(users)
						.values({
							username,
							passwordHash,
							role: 'user',
							quotaBytes: config.defaultQuotaBytes,
						})
						.returning();
				} catch (error) {
					if (isUniqueViolation(error)) {
						throw new ApiError(409, 'That username is already taken.', 'username_taken');
					}
					throw error;
				}
				if (!created) throw new Error('Failed to create the account');

				const userId = created.id;
				try {
					const consumed = await consumeInvitation(body.invitationCode, {
						id: userId,
						username: created.username,
					});
					if (!consumed) {
						throw new ApiError(
							403,
							'That invitation code is no longer available.',
							'invalid_invitation',
						);
					}
				} catch (error) {
					await db
						.delete(users)
						.where(eq(users.id, userId))
						.catch((cleanupError: unknown) => {
							console.error(
								'[kuva] failed to roll back an account after an invitation failure',
								cleanupError,
							);
						});
					throw error;
				}

				const session = await createSession(userId, request);
				set.headers['set-cookie'] = sessionCookie(session.token);
				set.status = 201;
				const response: AuthResponse = {
					user: toUserDTO(created),
					sessionId: session.session.id,
				};
				return response;
			},
			{
				detail: { tags: ['Auth'], summary: 'Register with an invitation' },
				body: t.Object({
					username: t.String({ minLength: 3, maxLength: 32 }),
					password: t.String({ minLength: 8, maxLength: 200 }),
					invitationCode: t.String({ minLength: 1, maxLength: 200 }),
					...captchaProofFields,
				}),
			},
		)
		.get(
			'/api/auth/me',
			({ user, session }) => {
				const response: AuthResponse = {
					user: toUserDTO(user),
					sessionId: session.id,
				};
				return response;
			},
			{ kuvaAuth: true, detail: { tags: ['Auth'], summary: 'Get the current user' } },
		)
		.post(
			'/api/auth/password',
			async ({ user, session, body }) => {
				if (!(await verifyPassword(body.currentPassword, user.passwordHash))) {
					throw new ApiError(403, 'Current password is incorrect.', 'invalid_password');
				}
				validatePassword(body.newPassword);
				if (body.currentPassword === body.newPassword) {
					throw new ApiError(422, 'Choose a password you have not used here.', 'validation_error');
				}
				const passwordHash = await hashPassword(body.newPassword);
				await db
					.update(users)
					.set({ passwordHash, mustChangePassword: false, updatedAt: new Date() })
					.where(eq(users.id, user.id));
				const revoked = await revokeOtherSessions(user.id, session.id);
				for (const row of revoked) {
					await deps.hub.publishToUser(
						user.id,
						createEvent('session.revoked', { sessionId: row.id }),
					);
				}
				return { ok: true, revoked: revoked.length };
			},
			{
				kuvaAuth: true,
				detail: { tags: ['Auth'], summary: 'Change the current password' },
				body: t.Object({
					currentPassword: t.String({ minLength: 1, maxLength: 200 }),
					newPassword: t.String({ minLength: 8, maxLength: 200 }),
				}),
			},
		)
		.post(
			'/api/auth/logout',
			async ({ user, session, set }) => {
				await revokeSession(session.id);
				await deps.hub.publishToUser(
					user.id,
					createEvent('session.revoked', { sessionId: session.id }),
				);
				set.headers['set-cookie'] = clearedSessionCookie();
				return { ok: true };
			},
			{ kuvaAuth: true, detail: { tags: ['Auth'], summary: 'Sign out' } },
		)
		.get(
			'/api/auth/sessions',
			async ({ user, session }) => {
				const rows = await db
					.select()
					.from(sessions)
					.where(
						and(
							eq(sessions.userId, user.id),
							isNull(sessions.revokedAt),
							gt(sessions.expiresAt, new Date()),
						),
					);
				const result: SessionDTO[] = rows
					.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
					.map((row) => toSessionDTO(row, session.id));
				return { sessions: result };
			},
			{ kuvaAuth: true, detail: { tags: ['Auth'], summary: 'List active sessions' } },
		)
		.delete(
			'/api/auth/sessions',
			async ({ user, session }) => {
				const revoked = await revokeOtherSessions(user.id, session.id);
				for (const row of revoked) {
					await deps.hub.publishToUser(
						user.id,
						createEvent('session.revoked', { sessionId: row.id }),
					);
				}
				return { revoked: revoked.length };
			},
			{ kuvaAuth: true, detail: { tags: ['Auth'], summary: 'Revoke other sessions' } },
		)
		.delete(
			'/api/auth/sessions/:id',
			async ({ user, session, params, set }) => {
				const [row] = await db
					.select()
					.from(sessions)
					.where(and(eq(sessions.id, params.id), eq(sessions.userId, user.id)))
					.limit(1);
				if (!row) throw new ApiError(404, 'Session not found.', 'not_found');
				await revokeSession(row.id);
				await deps.hub.publishToUser(
					user.id,
					createEvent('session.revoked', { sessionId: row.id }),
				);
				if (row.id === session.id) set.headers['set-cookie'] = clearedSessionCookie();
				return { ok: true };
			},
			{
				kuvaAuth: true,
				detail: { tags: ['Auth'], summary: 'Revoke a session' },
				params: t.Object({ id: t.String() }),
			},
		);
}
