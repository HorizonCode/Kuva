import {
	API_KEY_SCOPES,
	SESSION_COOKIE_NAME,
	randomToken,
	safeFilename,
	type ApiKeyScope,
	type UserRole,
} from '@kuva/shared';
import { and, eq, gt, isNull, ne, or } from 'drizzle-orm';
import { db } from '@kuva/lib';
import { apiKeys, sessions, users, type ApiKeyRow, type SessionRow, type UserRow } from '@kuva/lib';
import { config } from '@kuva/lib';
import { ApiError, unauthorized } from './errors';

export interface SessionAuth {
	user: UserRow;
	session: SessionRow;
}

export interface ApiKeyAuth {
	user: UserRow;
	key: ApiKeyRow;
}

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/;

export function normalizeUsername(value: string): string {
	return value.trim().toLowerCase();
}

export function validateUsername(value: string): string {
	const username = normalizeUsername(value);
	if (!USERNAME_RE.test(username)) {
		throw new ApiError(
			422,
			'Username must be 3–32 characters, begin with a letter or number, and use only letters, numbers, dashes or underscores.',
			'validation_error',
		);
	}
	return username;
}

export function validatePassword(value: string): string {
	if (value.length < 8 || value.length > 200) {
		throw new ApiError(422, 'Password must be between 8 and 200 characters.', 'validation_error');
	}
	return value;
}

export function assertPasswordChangeComplete(user: Pick<UserRow, 'mustChangePassword'>): void {
	if (user.mustChangePassword) {
		throw new ApiError(403, 'Choose a new password before continuing.', 'password_change_required');
	}
}

export function hashToken(value: string): string {
	return new Bun.CryptoHasher('sha256').update(`${config.sessionSecret}:${value}`).digest('hex');
}

export function hashDeleteToken(value: string): string {
	return hashToken(`delete:${value}`);
}

export async function hashPassword(password: string): Promise<string> {
	return Bun.password.hash(password, { algorithm: 'argon2id' });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
	try {
		return await Bun.password.verify(password, hash);
	} catch {
		return false;
	}
}

export function readSessionTokenFromRequest(request: Request): string | undefined {
	const header = request.headers.get('cookie');
	if (!header) return undefined;
	for (const part of header.split(';')) {
		const [rawName, ...rawValue] = part.trim().split('=');
		if (rawName === SESSION_COOKIE_NAME) {
			const value = rawValue.join('=').trim();
			return value.length > 0 ? decodeURIComponent(value) : undefined;
		}
	}
	return undefined;
}

export function sessionCookie(token: string): string {
	const attrs = [
		`${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
		'Path=/',
		'HttpOnly',
		'SameSite=Lax',
		`Max-Age=${config.sessionTtlDays * 86_400}`,
	];
	if (config.cookieSecure) attrs.push('Secure');
	return attrs.join('; ');
}

export function clearedSessionCookie(): string {
	const attrs = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
	if (config.cookieSecure) attrs.push('Secure');
	return attrs.join('; ');
}

export function getClientIp(request: Request): string | null {
	const cloudflareIp = request.headers.get('cf-connecting-ip')?.trim();
	if (cloudflareIp) return cloudflareIp.slice(0, 128);
	const forwarded = request.headers.get('x-forwarded-for');
	if (forwarded) {
		const first = forwarded.split(',')[0]?.trim();
		if (first) return first.slice(0, 128);
	}
	const realIp = request.headers.get('x-real-ip')?.trim();
	if (realIp) return realIp.slice(0, 128);
	return null;
}

export async function authenticateSession(token: string | undefined): Promise<SessionAuth | null> {
	if (!token) return null;
	const tokenHash = hashToken(token);
	const [row] = await db
		.select({ user: users, session: sessions })
		.from(sessions)
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(
			and(
				eq(sessions.tokenHash, tokenHash),
				isNull(sessions.revokedAt),
				gt(sessions.expiresAt, new Date()),
				eq(users.disabled, false),
			),
		)
		.limit(1);

	if (!row) return null;

	void db
		.update(sessions)
		.set({ lastSeenAt: new Date() })
		.where(eq(sessions.id, row.session.id))
		.catch((error: unknown) => {
			console.error('[kuva] failed to update session activity', error);
		});

	return row;
}

export async function createSession(
	userId: string,
	request: Request,
): Promise<{ token: string; session: SessionRow }> {
	const token = randomToken(32);
	const expiresAt = new Date(Date.now() + config.sessionTtlDays * 86_400_000);
	const [session] = await db
		.insert(sessions)
		.values({
			userId,
			tokenHash: hashToken(token),
			userAgent: request.headers.get('user-agent')?.slice(0, 500) ?? null,
			ip: getClientIp(request),
			expiresAt,
		})
		.returning();

	if (!session) throw new Error('Failed to create session');
	return { token, session };
}

export async function revokeSession(sessionId: string): Promise<SessionRow | null> {
	const [session] = await db
		.update(sessions)
		.set({ revokedAt: new Date() })
		.where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
		.returning();
	return session ?? null;
}

export async function revokeOtherSessions(
	userId: string,
	currentSessionId: string,
): Promise<SessionRow[]> {
	return db
		.update(sessions)
		.set({ revokedAt: new Date() })
		.where(
			and(
				eq(sessions.userId, userId),
				ne(sessions.id, currentSessionId),
				isNull(sessions.revokedAt),
				gt(sessions.expiresAt, new Date()),
			),
		)
		.returning();
}

export async function revokeAllSessions(userId: string): Promise<SessionRow[]> {
	return db
		.update(sessions)
		.set({ revokedAt: new Date() })
		.where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
		.returning();
}

export function apiKeyScopes(key: Pick<ApiKeyRow, 'scopes'>): ApiKeyScope[] {
	return API_KEY_SCOPES.filter((scope) => key.scopes.includes(scope));
}

export async function createApiKey(
	userId: string,
	name: string,
	options: { scopes?: ApiKeyScope[]; expiresAt?: Date | null } = {},
): Promise<{ secret: string; row: ApiKeyRow }> {
	const secret = `kuva_${randomToken(32)}`;
	const cleanName = safeFilename(name.trim() || 'API key').slice(0, 64);
	const scopes = options.scopes?.length ? [...new Set(options.scopes)] : [...API_KEY_SCOPES];
	const [row] = await db
		.insert(apiKeys)
		.values({
			userId,
			name: cleanName,
			keyHash: hashToken(`apikey:${secret}`),
			prefix: secret.slice(0, 12),
			scopes,
			expiresAt: options.expiresAt ?? null,
		})
		.returning();

	if (!row) throw new Error('Failed to create API key');
	return { secret, row };
}

function readApiKeyCandidate(headers: Headers): string | undefined {
	const direct = headers.get('x-api-key')?.trim();
	if (direct) return direct;
	const authorization = headers.get('authorization')?.trim();
	if (authorization?.toLowerCase().startsWith('bearer ')) {
		const value = authorization.slice(7).trim();
		if (value.startsWith('kuva_')) return value;
	}
	return undefined;
}

export async function authenticateApiKey(headers: Headers): Promise<ApiKeyAuth | null> {
	const secret = readApiKeyCandidate(headers);
	if (!secret) return null;

	const [row] = await db
		.select({ user: users, key: apiKeys })
		.from(apiKeys)
		.innerJoin(users, eq(users.id, apiKeys.userId))
		.where(
			and(
				eq(apiKeys.keyHash, hashToken(`apikey:${secret}`)),
				isNull(apiKeys.revokedAt),
				or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
				eq(users.disabled, false),
			),
		)
		.limit(1);

	if (!row) return null;

	void db
		.update(apiKeys)
		.set({ lastUsedAt: new Date() })
		.where(eq(apiKeys.id, row.key.id))
		.catch((error: unknown) => {
			console.error('[kuva] failed to update API key activity', error);
		});

	return row;
}

export async function authenticateUpload(
	request: Request,
	cookieToken: string | undefined,
): Promise<{ user: UserRow; method: 'session' | 'api_key'; scopes: ApiKeyScope[] }> {
	const apiKey = await authenticateApiKey(request.headers);
	if (apiKey) {
		assertPasswordChangeComplete(apiKey.user);
		return { user: apiKey.user, method: 'api_key', scopes: apiKeyScopes(apiKey.key) };
	}
	const session = await authenticateSession(cookieToken);
	if (session) {
		assertPasswordChangeComplete(session.user);
		return { user: session.user, method: 'session', scopes: [...API_KEY_SCOPES] };
	}
	throw unauthorized('Provide a valid API key or sign in.');
}

export async function findUserByUsername(username: string): Promise<UserRow | null> {
	const [row] = await db
		.select()
		.from(users)
		.where(eq(users.username, normalizeUsername(username)))
		.limit(1);
	return row ?? null;
}

export function assertAdmin(user: UserRow): void {
	if (user.role !== 'admin') {
		throw new ApiError(403, 'Administrator access required.', 'forbidden');
	}
}

export function isRole(value: string): value is UserRole {
	return value === 'admin' || value === 'user';
}
