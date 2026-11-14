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
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type AuthenticationResponseJSON,
	type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
	InstanceSettingsSchema,
	TWO_FACTOR_CHALLENGE_TTL_MS,
	TWO_FACTOR_MAX_ATTEMPTS,
	createEvent,
	randomToken,
	type AuthResponse,
	type LoginResponse,
	type SessionDTO,
} from '@kuva/shared';
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { Elysia, t } from 'elysia';
import {
	applyPublicUrl,
	consumeCaptchaChallenge,
	consumeInvitation,
	db,
	getInvitationByCode,
} from '@kuva/lib';
import {
	instanceSettings,
	passkeyChallenges,
	passkeys,
	sessions,
	twoFactorChallenges,
	twoFactorRecoveryCodes,
	users,
} from '@kuva/lib';
import { config } from '@kuva/lib';
import type { UserRow } from '@kuva/lib';
import {
	clearedSessionCookie,
	createSession,
	findUserByUsername,
	getClientIp,
	hashPassword,
	hashToken,
	normalizeUsername,
	revokeOtherSessions,
	revokeSession,
	sessionCookie,
	validatePassword,
	validateUsername,
	verifyPassword,
} from '../lib/auth';
import {
	decryptTwoFactorSecret,
	encryptTwoFactorSecret,
	generateRecoveryCodes,
	generateTotpSecret,
	hashRecoveryCode,
	hashTwoFactorChallenge,
	isTotpCode,
	totpUri,
	verifyTotpCode,
} from '../lib/two-factor';
import { toPasskeyDTO, toSessionDTO, toUserDTO } from '../lib/dto';
import { ApiError, isUniqueViolation, unauthorized } from '../lib/errors';
import { authPlugin } from '../realtime/auth';
import { getInstanceSettings, normalizeInstanceSettings } from '../services/instance';
import { publishUserUpdate } from '../services/admin';
import { recordAudit } from '../services/audit';
import type { RealtimeHub } from '@kuva/realtime';
import type { RateLimiter } from '../lib/rate-limit';

export interface AuthRouteDeps {
	hub: RealtimeHub;
	limiter: RateLimiter;
}

const CAPTCHA_CHALLENGE_WINDOW_MS = 60_000;
const CAPTCHA_CHALLENGE_LIMIT = Math.max(60, config.loginRateLimit * 3);
const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000;

function passkeyRelyingParty(request: Request): { rpID: string; origin: string } {
	const rawOrigin = request.headers.get('origin') ?? config.webOrigin;
	let url: URL;
	try {
		url = new URL(rawOrigin);
	} catch {
		throw new ApiError(403, 'Passkeys require a valid browser origin.', 'forbidden');
	}
	if (!config.apiOrigins.includes(url.origin)) {
		throw new ApiError(403, 'This origin is not allowed for passkeys.', 'forbidden');
	}
	return { rpID: url.hostname, origin: url.origin };
}

async function createPasskeyChallenge(
	userId: string | null,
	challenge: string,
	kind: 'registration' | 'authentication',
): Promise<string> {
	const flowToken = randomToken(32);
	const now = new Date();
	await db.delete(passkeyChallenges).where(lt(passkeyChallenges.expiresAt, now));
	await db.insert(passkeyChallenges).values({
		userId,
		flowHash: hashToken(`passkey:${flowToken}`),
		challenge,
		kind,
		expiresAt: new Date(now.getTime() + PASSKEY_CHALLENGE_TTL_MS),
	});
	return flowToken;
}

function assertPasskeyRate(
	deps: AuthRouteDeps,
	key: string,
	set: { headers: Record<string, string | number> },
): void {
	const limit = deps.limiter.check(`passkey:${key}`, 30, 5 * 60_000);
	if (!limit.allowed) {
		set.headers['retry-after'] = String(limit.retryAfterSeconds);
		throw new ApiError(
			429,
			'Too many passkey attempts. Please wait a few minutes.',
			'rate_limited',
		);
	}
}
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
					await recordAudit({
						action: 'auth.login_failed',
						targetType: 'user',
						targetId: user?.id ?? null,
						targetLabel: username,
						metadata: {
							reason: !user ? 'unknown_user' : user.disabled ? 'disabled' : 'bad_password',
						},
						request,
					});
					throw unauthorized('Incorrect username or password.');
				}

				if (user.twoFactorEnabledAt) {
					await db
						.delete(twoFactorChallenges)
						.where(
							and(
								eq(twoFactorChallenges.userId, user.id),
								lt(twoFactorChallenges.expiresAt, new Date()),
							),
						);
					const challengeToken = randomToken(32);
					const expiresAt = new Date(Date.now() + TWO_FACTOR_CHALLENGE_TTL_MS);
					await db.insert(twoFactorChallenges).values({
						userId: user.id,
						tokenHash: hashTwoFactorChallenge(challengeToken),
						expiresAt,
					});
					const response: LoginResponse = {
						twoFactorRequired: true,
						challengeToken,
						expiresAt: expiresAt.toISOString(),
					};
					return response;
				}

				const session = await createSession(user.id, request);
				set.headers['set-cookie'] = sessionCookie(session.token);
				const response: AuthResponse = {
					user: toUserDTO(user),
					sessionId: session.session.id,
				};
				await recordAudit({ actor: user, action: 'auth.login', request });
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
			'/api/auth/2fa/verify',
			async ({ body, request, set }) => {
				const [challenge] = await db
					.select()
					.from(twoFactorChallenges)
					.where(
						and(
							eq(twoFactorChallenges.tokenHash, hashTwoFactorChallenge(body.challengeToken)),
							isNull(twoFactorChallenges.consumedAt),
							gt(twoFactorChallenges.expiresAt, new Date()),
						),
					)
					.limit(1);
				if (!challenge) {
					throw unauthorized('This sign-in challenge expired. Sign in again.');
				}
				if (challenge.attempts >= TWO_FACTOR_MAX_ATTEMPTS) {
					throw unauthorized('Too many authentication attempts. Sign in again.');
				}

				const [user] = await db.select().from(users).where(eq(users.id, challenge.userId)).limit(1);
				if (!user || user.disabled || !user.twoFactorEnabledAt || !user.twoFactorSecret) {
					throw unauthorized('This account can no longer complete two-factor authentication.');
				}

				const code = body.code.trim();
				let acceptedCounter: number | null = null;
				let recoveryCodeId: string | null = null;
				if (isTotpCode(code)) {
					try {
						acceptedCounter = verifyTotpCode(decryptTwoFactorSecret(user.twoFactorSecret), code, {
							minCounter: user.twoFactorLastUsedCounter,
						});
					} catch {
						acceptedCounter = null;
					}
				} else {
					const [recoveryCode] = await db
						.select({ id: twoFactorRecoveryCodes.id })
						.from(twoFactorRecoveryCodes)
						.where(
							and(
								eq(twoFactorRecoveryCodes.userId, user.id),
								eq(twoFactorRecoveryCodes.codeHash, hashRecoveryCode(code)),
								isNull(twoFactorRecoveryCodes.usedAt),
							),
						)
						.limit(1);
					recoveryCodeId = recoveryCode?.id ?? null;
				}

				if (acceptedCounter === null && recoveryCodeId === null) {
					await db
						.update(twoFactorChallenges)
						.set({ attempts: sql`${twoFactorChallenges.attempts} + 1` })
						.where(eq(twoFactorChallenges.id, challenge.id));
					await recordAudit({
						actor: user,
						action: 'auth.login_failed',
						targetType: 'user',
						targetId: user.id,
						targetLabel: user.username,
						metadata: { reason: 'invalid_2fa_code' },
						request,
					});
					throw unauthorized('That authentication code is not valid.');
				}

				const [claimed] = await db
					.update(twoFactorChallenges)
					.set({ consumedAt: new Date() })
					.where(
						and(eq(twoFactorChallenges.id, challenge.id), isNull(twoFactorChallenges.consumedAt)),
					)
					.returning({ id: twoFactorChallenges.id });
				if (!claimed) {
					throw unauthorized('This sign-in challenge was already used. Sign in again.');
				}

				if (acceptedCounter !== null) {
					await db
						.update(users)
						.set({ twoFactorLastUsedCounter: acceptedCounter, updatedAt: new Date() })
						.where(eq(users.id, user.id));
				}
				if (recoveryCodeId) {
					await db
						.update(twoFactorRecoveryCodes)
						.set({ usedAt: new Date() })
						.where(eq(twoFactorRecoveryCodes.id, recoveryCodeId));
				}

				const session = await createSession(user.id, request);
				set.headers['set-cookie'] = sessionCookie(session.token);
				await recordAudit({
					actor: user,
					action: 'auth.login',
					request,
					metadata: { method: recoveryCodeId ? 'recovery_code' : 'totp' },
				});
				const response: AuthResponse = {
					user: toUserDTO(user),
					sessionId: session.session.id,
				};
				return response;
			},
			{
				detail: { tags: ['Auth'], summary: 'Complete a two-factor sign-in' },
				body: t.Object({
					challengeToken: t.String({ minLength: 16, maxLength: 256 }),
					code: t.String({ minLength: 6, maxLength: 64 }),
				}),
			},
		)
		.post(
			'/api/auth/2fa/setup',
			async ({ user }) => {
				if (user.twoFactorEnabledAt) {
					throw new ApiError(409, 'Two-factor authentication is already enabled.', '2fa_enabled');
				}
				const secret = generateTotpSecret();
				await db
					.update(users)
					.set({
						twoFactorSecret: encryptTwoFactorSecret(secret),
						twoFactorEnabledAt: null,
						twoFactorLastUsedCounter: null,
						updatedAt: new Date(),
					})
					.where(eq(users.id, user.id));
				await db.delete(twoFactorRecoveryCodes).where(eq(twoFactorRecoveryCodes.userId, user.id));
				const settings = await getInstanceSettings();
				return { secret, uri: totpUri(secret, user.username, settings.name) };
			},
			{ kuvaAuth: true, detail: { tags: ['Auth'], summary: 'Begin two-factor setup' } },
		)
		.post(
			'/api/auth/2fa/enable',
			async ({ user, body }) => {
				const [fresh] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
				if (!fresh?.twoFactorSecret) {
					throw new ApiError(409, 'Start two-factor setup first.', '2fa_not_started');
				}
				if (fresh.twoFactorEnabledAt) {
					throw new ApiError(409, 'Two-factor authentication is already enabled.', '2fa_enabled');
				}
				let counter: number | null = null;
				try {
					counter = verifyTotpCode(decryptTwoFactorSecret(fresh.twoFactorSecret), body.code.trim());
				} catch {
					counter = null;
				}
				if (counter === null) {
					throw new ApiError(422, 'That authenticator code is not valid.', 'invalid_2fa_code');
				}
				const recoveryCodes = generateRecoveryCodes();
				const updated = await db.transaction(async (tx) => {
					const [row] = await tx
						.update(users)
						.set({
							twoFactorEnabledAt: new Date(),
							twoFactorLastUsedCounter: counter,
							updatedAt: new Date(),
						})
						.where(eq(users.id, user.id))
						.returning();
					if (!row) throw new Error('Could not enable two-factor authentication');
					await tx.delete(twoFactorRecoveryCodes).where(eq(twoFactorRecoveryCodes.userId, user.id));
					await tx.insert(twoFactorRecoveryCodes).values(
						recoveryCodes.map((code) => ({
							userId: user.id,
							codeHash: hashRecoveryCode(code),
						})),
					);
					return row;
				});
				await recordAudit({ actor: updated, action: 'auth.2fa_enabled' });
				await publishUserUpdate(deps.hub, updated.id);
				return { recoveryCodes, user: toUserDTO(updated) };
			},
			{
				kuvaAuth: true,
				detail: { tags: ['Auth'], summary: 'Enable two-factor authentication' },
				body: t.Object({ code: t.String({ minLength: 6, maxLength: 64 }) }),
			},
		)
		.post(
			'/api/auth/2fa/disable',
			async ({ user, body }) => {
				const [fresh] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
				if (!fresh?.twoFactorEnabledAt || !fresh.twoFactorSecret) {
					throw new ApiError(409, 'Two-factor authentication is not enabled.', '2fa_disabled');
				}
				if (!(await verifyPassword(body.password, fresh.passwordHash))) {
					throw new ApiError(403, 'Current password is incorrect.', 'invalid_password');
				}
				const code = body.code.trim();
				let valid = false;
				if (isTotpCode(code)) {
					try {
						valid =
							verifyTotpCode(decryptTwoFactorSecret(fresh.twoFactorSecret), code, {
								minCounter: fresh.twoFactorLastUsedCounter,
							}) !== null;
					} catch {
						valid = false;
					}
				} else {
					const [recoveryCode] = await db
						.select({ id: twoFactorRecoveryCodes.id })
						.from(twoFactorRecoveryCodes)
						.where(
							and(
								eq(twoFactorRecoveryCodes.userId, fresh.id),
								eq(twoFactorRecoveryCodes.codeHash, hashRecoveryCode(code)),
								isNull(twoFactorRecoveryCodes.usedAt),
							),
						)
						.limit(1);
					valid = Boolean(recoveryCode);
				}
				if (!valid) {
					throw new ApiError(422, 'That authentication code is not valid.', 'invalid_2fa_code');
				}
				await db.transaction(async (tx) => {
					await tx
						.update(users)
						.set({
							twoFactorSecret: null,
							twoFactorEnabledAt: null,
							twoFactorLastUsedCounter: null,
							updatedAt: new Date(),
						})
						.where(eq(users.id, fresh.id));
					await tx
						.delete(twoFactorRecoveryCodes)
						.where(eq(twoFactorRecoveryCodes.userId, fresh.id));
				});
				await recordAudit({ actor: fresh, action: 'auth.2fa_disabled' });
				await publishUserUpdate(deps.hub, fresh.id);
				return { ok: true };
			},
			{
				kuvaAuth: true,
				detail: { tags: ['Auth'], summary: 'Disable two-factor authentication' },
				body: t.Object({
					password: t.String({ minLength: 1, maxLength: 200 }),
					code: t.String({ minLength: 6, maxLength: 64 }),
				}),
			},
		)
		.get(
			'/api/auth/passkeys',
			async ({ user }) => {
				const rows = await db
					.select()
					.from(passkeys)
					.where(eq(passkeys.userId, user.id))
					.orderBy(desc(passkeys.createdAt));
				return { passkeys: rows.map(toPasskeyDTO) };
			},
			{ kuvaAuth: true, detail: { tags: ['Auth'], summary: 'List passkeys' } },
		)
		.post(
			'/api/auth/passkeys/options',
			async ({ user, request, set }) => {
				assertPasskeyRate(deps, `register-options:${user.id}`, set);
				const settings = await getInstanceSettings();
				const { rpID } = passkeyRelyingParty(request);
				const existing = await db
					.select({ credentialId: passkeys.credentialId, transports: passkeys.transports })
					.from(passkeys)
					.where(eq(passkeys.userId, user.id));
				const options = await generateRegistrationOptions({
					rpName: settings.name,
					rpID,
					userID: new TextEncoder().encode(user.id),
					userName: user.username,
					userDisplayName: user.username,
					timeout: 60_000,
					attestationType: 'none',
					excludeCredentials: existing.map((row) => ({
						id: row.credentialId,
						transports: row.transports,
					})),
					authenticatorSelection: {
						residentKey: 'required',
						userVerification: 'required',
					},
				});
				const flowToken = await createPasskeyChallenge(user.id, options.challenge, 'registration');
				set.headers['cache-control'] = 'no-store';
				return { flowToken, options };
			},
			{ kuvaAuth: true, detail: { tags: ['Auth'], summary: 'Begin passkey registration' } },
		)
		.post(
			'/api/auth/passkeys',
			async ({ user, body, request, set }) => {
				assertPasskeyRate(deps, `register:${user.id}`, set);
				const [challenge] = await db
					.select()
					.from(passkeyChallenges)
					.where(
						and(
							eq(passkeyChallenges.flowHash, hashToken(`passkey:${body.flowToken}`)),
							eq(passkeyChallenges.userId, user.id),
							eq(passkeyChallenges.kind, 'registration'),
							isNull(passkeyChallenges.consumedAt),
							gt(passkeyChallenges.expiresAt, new Date()),
						),
					)
					.limit(1);
				if (!challenge) {
					throw new ApiError(
						422,
						'This passkey setup expired. Start again.',
						'passkey_challenge_expired',
					);
				}

				const response = body.response as RegistrationResponseJSON;
				const { rpID, origin } = passkeyRelyingParty(request);
				let verification;
				try {
					verification = await verifyRegistrationResponse({
						response,
						expectedChallenge: challenge.challenge,
						expectedOrigin: origin,
						expectedRPID: rpID,
						requireUserVerification: true,
					});
				} catch {
					throw new ApiError(
						422,
						'This passkey could not be verified.',
						'passkey_verification_failed',
					);
				}
				if (!verification.verified) {
					throw new ApiError(
						422,
						'This passkey could not be verified.',
						'passkey_verification_failed',
					);
				}

				const [claimed] = await db
					.update(passkeyChallenges)
					.set({ consumedAt: new Date() })
					.where(and(eq(passkeyChallenges.id, challenge.id), isNull(passkeyChallenges.consumedAt)))
					.returning({ id: passkeyChallenges.id });
				if (!claimed) {
					throw new ApiError(422, 'This passkey setup was already used.', 'passkey_challenge_used');
				}

				const info = verification.registrationInfo;
				const [existing] = await db
					.select({ id: passkeys.id })
					.from(passkeys)
					.where(eq(passkeys.credentialId, info.credential.id))
					.limit(1);
				if (existing) {
					throw new ApiError(409, 'This passkey is already registered.', 'passkey_exists');
				}

				const defaultName =
					info.credentialDeviceType === 'multiDevice' ? 'Synced passkey' : 'Device passkey';
				const [created] = await db
					.insert(passkeys)
					.values({
						userId: user.id,
						credentialId: info.credential.id,
						publicKey: Buffer.from(info.credential.publicKey).toString('base64url'),
						counter: Number(info.credential.counter),
						transports: info.credential.transports ?? [],
						deviceType: info.credentialDeviceType,
						backedUp: info.credentialBackedUp,
						name: body.name?.trim().slice(0, 64) || defaultName,
					})
					.returning();
				if (!created) throw new Error('Failed to save the passkey');
				await recordAudit({
					actor: user,
					action: 'auth.passkey_added',
					targetType: 'passkey',
					targetId: created.id,
					targetLabel: created.name,
					request,
				});
				return toPasskeyDTO(created);
			},
			{
				kuvaAuth: true,
				detail: { tags: ['Auth'], summary: 'Register a passkey' },
				body: t.Object({
					flowToken: t.String({ minLength: 16, maxLength: 256 }),
					response: t.Any(),
					name: t.Optional(t.String({ maxLength: 64 })),
				}),
			},
		)
		.delete(
			'/api/auth/passkeys/:id',
			async ({ user, params, request }) => {
				const [removed] = await db
					.delete(passkeys)
					.where(and(eq(passkeys.id, params.id), eq(passkeys.userId, user.id)))
					.returning();
				if (!removed) throw new ApiError(404, 'Passkey not found.', 'not_found');
				await recordAudit({
					actor: user,
					action: 'auth.passkey_removed',
					targetType: 'passkey',
					targetId: removed.id,
					targetLabel: removed.name,
					request,
				});
				return { ok: true };
			},
			{
				kuvaAuth: true,
				detail: { tags: ['Auth'], summary: 'Remove a passkey' },
				params: t.Object({ id: t.String() }),
			},
		)
		.post(
			'/api/auth/passkey/options',
			async ({ request, set }) => {
				assertPasskeyRate(deps, `login-options:${getClientIp(request) ?? 'unknown'}`, set);
				const { rpID } = passkeyRelyingParty(request);
				const options = await generateAuthenticationOptions({
					rpID,
					timeout: 60_000,
					userVerification: 'required',
				});
				const flowToken = await createPasskeyChallenge(null, options.challenge, 'authentication');
				set.headers['cache-control'] = 'no-store';
				return { flowToken, options };
			},
			{ detail: { tags: ['Auth'], summary: 'Begin passkey sign-in' } },
		)
		.post(
			'/api/auth/passkey/verify',
			async ({ body, request, set }) => {
				assertPasskeyRate(deps, `login:${getClientIp(request) ?? 'unknown'}`, set);
				const response = body.response as AuthenticationResponseJSON;
				if (!response || typeof response.id !== 'string') {
					throw new ApiError(422, 'The passkey response is invalid.', 'invalid_passkey_response');
				}
				const [challenge] = await db
					.select()
					.from(passkeyChallenges)
					.where(
						and(
							eq(passkeyChallenges.flowHash, hashToken(`passkey:${body.flowToken}`)),
							eq(passkeyChallenges.kind, 'authentication'),
							isNull(passkeyChallenges.userId),
							isNull(passkeyChallenges.consumedAt),
							gt(passkeyChallenges.expiresAt, new Date()),
						),
					)
					.limit(1);
				if (!challenge) {
					throw new ApiError(
						401,
						'This sign-in attempt expired. Try again.',
						'passkey_challenge_expired',
					);
				}
				const [credential] = await db
					.select()
					.from(passkeys)
					.where(eq(passkeys.credentialId, response.id))
					.limit(1);
				if (!credential) {
					throw new ApiError(401, 'That passkey is not registered here.', 'passkey_unknown');
				}
				const [user] = await db
					.select()
					.from(users)
					.where(eq(users.id, credential.userId))
					.limit(1);
				if (!user || user.disabled) {
					throw new ApiError(401, 'This account is not available.', 'unauthorized');
				}

				const { rpID, origin } = passkeyRelyingParty(request);
				let verification;
				try {
					verification = await verifyAuthenticationResponse({
						response,
						expectedChallenge: challenge.challenge,
						expectedOrigin: origin,
						expectedRPID: rpID,
						credential: {
							id: credential.credentialId,
							publicKey: new Uint8Array(Buffer.from(credential.publicKey, 'base64url')),
							counter: Number(credential.counter),
							transports: credential.transports,
						},
						requireUserVerification: true,
					});
				} catch {
					throw new ApiError(
						401,
						'That passkey could not be verified.',
						'passkey_verification_failed',
					);
				}
				if (!verification.verified) {
					throw new ApiError(
						401,
						'That passkey could not be verified.',
						'passkey_verification_failed',
					);
				}

				const [claimed] = await db
					.update(passkeyChallenges)
					.set({ consumedAt: new Date() })
					.where(and(eq(passkeyChallenges.id, challenge.id), isNull(passkeyChallenges.consumedAt)))
					.returning({ id: passkeyChallenges.id });
				if (!claimed) {
					throw new ApiError(
						401,
						'This sign-in attempt was already used.',
						'passkey_challenge_used',
					);
				}

				await db
					.update(passkeys)
					.set({
						counter: Number(verification.authenticationInfo.newCounter),
						lastUsedAt: new Date(),
					})
					.where(eq(passkeys.id, credential.id));
				const session = await createSession(user.id, request);
				set.headers['set-cookie'] = sessionCookie(session.token);
				await recordAudit({
					actor: user,
					action: 'auth.passkey_login',
					request,
					metadata: { passkeyId: credential.id },
				});
				const authResponse: AuthResponse = {
					user: toUserDTO(user),
					sessionId: session.session.id,
				};
				return authResponse;
			},
			{
				detail: { tags: ['Auth'], summary: 'Sign in with a passkey' },
				body: t.Object({
					flowToken: t.String({ minLength: 16, maxLength: 256 }),
					response: t.Any(),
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
			async ({ user, session, body, request }) => {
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
				await recordAudit({ actor: user, action: 'auth.password_changed', request });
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
