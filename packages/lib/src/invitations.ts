import { closeRedisClient, createRedisClient } from '@kuva/redis';
import { INVITATION_STATUSES, randomToken, uuidv7, type InvitationDTO } from '@kuva/shared';
import { config } from './env';

const PREFIX = 'kuva:invite:';
const INDEX_KEY = `${PREFIX}index`;
const CODE_PREFIX = `${PREFIX}code:`;
const ID_PREFIX = `${PREFIX}id:`;
const HOUR_MS = 3_600_000;

const redis = createRedisClient(config.redisUrl);

function codeKey(hash: string): string {
	return `${CODE_PREFIX}${hash}`;
}

function idKey(id: string): string {
	return `${ID_PREFIX}${id}`;
}

function hashCode(code: string): string {
	return new Bun.CryptoHasher('sha256')
		.update(`${config.sessionSecret}:invitation:${code.trim()}`)
		.digest('hex');
}

function parseInvitation(data: Record<string, string>): InvitationDTO | null {
	if (!data.id || !data.createdAt || !data.expiresAt) return null;
	const status = data.revokedAt
		? INVITATION_STATUSES[2]
		: data.usedAt
			? INVITATION_STATUSES[1]
			: INVITATION_STATUSES[0];
	return {
		id: data.id,
		codeHint: data.codeHint ?? '',
		status,
		createdAt: data.createdAt,
		expiresAt: data.expiresAt,
		createdByUsername: data.createdByUsername ?? 'Unknown',
		usedAt: data.usedAt ?? null,
		usedByUsername: data.usedByUsername ?? null,
		revokedAt: data.revokedAt ?? null,
	};
}

export interface CreateInvitationInput {
	createdByUserId: string;
	createdByUsername: string;
	expiresInHours: number;
}

export async function createInvitation(
	input: CreateInvitationInput,
): Promise<{ invitation: InvitationDTO; code: string }> {
	const now = Date.now();
	const expiresAtMs = now + input.expiresInHours * HOUR_MS;
	const expiresAt = new Date(expiresAtMs).toISOString();
	const expiresAtSeconds = Math.ceil(expiresAtMs / 1000);
	const ttlSeconds = Math.max(1, Math.ceil((expiresAtMs - now) / 1000));
	const id = uuidv7();
	const code = `kuva_invite_${randomToken(24)}`;
	const codeHash = hashCode(code);
	const data: Record<string, string> = {
		id,
		codeHash,
		codeHint: `…${code.slice(-8)}`,
		createdByUserId: input.createdByUserId,
		createdByUsername: input.createdByUsername,
		createdAt: new Date(now).toISOString(),
		expiresAt,
		expiresAtMs: String(expiresAtMs),
	};

	const result = await redis
		.multi()
		.hset(codeKey(codeHash), data)
		.expireat(codeKey(codeHash), expiresAtSeconds)
		.set(idKey(id), codeHash, 'EX', ttlSeconds)
		.zadd(INDEX_KEY, expiresAtSeconds, codeHash)
		.exec();

	if (!result || result.some(([error]) => error)) {
		throw new Error('Could not store the invitation code in Dragonfly.');
	}

	const invitation = parseInvitation(data);
	if (!invitation) throw new Error('Could not read the created invitation.');
	return { invitation, code };
}

export async function listInvitations(): Promise<InvitationDTO[]> {
	const nowSeconds = Math.floor(Date.now() / 1000);
	await redis.zremrangebyscore(INDEX_KEY, '-inf', nowSeconds);
	const codeHashes = await redis.zrevrange(INDEX_KEY, 0, 99);
	if (codeHashes.length === 0) return [];

	const invitations = await Promise.all(
		codeHashes.map(async (codeHash) => {
			const invitation = parseInvitation(await redis.hgetall(codeKey(codeHash)));
			if (!invitation) {
				await redis.zrem(INDEX_KEY, codeHash);
				return null;
			}
			return invitation;
		}),
	);

	return invitations
		.filter((invitation): invitation is InvitationDTO => invitation !== null)
		.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function getInvitationByCode(code: string): Promise<InvitationDTO | null> {
	const hash = hashCode(code);
	const invitation = parseInvitation(await redis.hgetall(codeKey(hash)));
	if (!invitation) return null;

	if (Date.parse(invitation.expiresAt) <= Date.now()) {
		await redis.del(codeKey(hash));
		await redis.zrem(INDEX_KEY, hash);
		return null;
	}

	return invitation.status === 'active' ? invitation : null;
}

const CONSUME_SCRIPT = `
local expiresAt = redis.call('HGET', KEYS[1], 'expiresAtMs')
if not expiresAt or tonumber(expiresAt) <= tonumber(ARGV[1]) then return '' end
if redis.call('HEXISTS', KEYS[1], 'usedAt') == 1 or redis.call('HEXISTS', KEYS[1], 'revokedAt') == 1 then return '' end

redis.call('HSET', KEYS[1], 'usedAt', ARGV[2], 'usedByUserId', ARGV[3], 'usedByUsername', ARGV[4])
return redis.call('HGET', KEYS[1], 'id')
`;

export async function consumeInvitation(
	code: string,
	user: { id: string; username: string },
): Promise<boolean> {
	const now = new Date();
	const result = await redis.eval(
		CONSUME_SCRIPT,
		1,
		codeKey(hashCode(code)),
		String(now.getTime()),
		now.toISOString(),
		user.id,
		user.username,
	);
	return typeof result === 'string' && result.length > 0;
}

export type RevokeInvitationResult =
	{ ok: true; invitation: InvitationDTO } | { ok: false; reason: 'not_found' | 'used' };

export async function revokeInvitation(id: string): Promise<RevokeInvitationResult> {
	const codeHash = await redis.get(idKey(id));
	if (!codeHash) return { ok: false, reason: 'not_found' };

	const invitation = parseInvitation(await redis.hgetall(codeKey(codeHash)));
	if (!invitation) return { ok: false, reason: 'not_found' };
	if (invitation.usedAt) return { ok: false, reason: 'used' };
	if (invitation.revokedAt) return { ok: true, invitation };

	const revokedAt = new Date().toISOString();
	await redis.hset(codeKey(codeHash), 'revokedAt', revokedAt);
	return {
		ok: true,
		invitation: { ...invitation, status: 'revoked', revokedAt },
	};
}

/** Verify the Dragonfly connection early with a readable startup error. */
export async function pingInvitationStore(): Promise<void> {
	await redis.ping();
}

/** Remove invitation keys; used by the integration test suite. */
export async function clearInvitations(): Promise<void> {
	let cursor = '0';
	do {
		const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', `${PREFIX}*`, 'COUNT', 200);
		cursor = nextCursor;
		if (keys.length > 0) await redis.del(...keys);
	} while (cursor !== '0');
}

export async function closeInvitationStore(): Promise<void> {
	await closeRedisClient(redis);
}
