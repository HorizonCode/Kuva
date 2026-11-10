import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { config } from '@kuva/lib';

const MAGIC = Buffer.from('KUVA1');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const TOKEN_TTL_SECONDS = 30 * 60;
const COOKIE_PREFIX = 'kuva_share_';

export function createShareSalt(): string {
	return randomBytes(16).toString('base64');
}

/** Password-derived key; the password itself is never stored. */
export function deriveShareKey(password: string, salt: string): Buffer {
	return scryptSync(password, Buffer.from(salt, 'base64'), KEY_BYTES, {
		N: 16_384,
		r: 8,
		p: 1,
		maxmem: 32 * 1024 * 1024,
	});
}

export function encryptShareContent(data: Uint8Array, key: Buffer): Uint8Array {
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
	return new Uint8Array(Buffer.concat([MAGIC, iv, cipher.getAuthTag(), encrypted]));
}

export function decryptShareContent(data: Uint8Array, key: Buffer): Uint8Array {
	const buffer = Buffer.from(data);
	const minimumLength = MAGIC.length + IV_BYTES + TAG_BYTES;
	if (buffer.length < minimumLength || !buffer.subarray(0, MAGIC.length).equals(MAGIC)) {
		throw new Error('Not an encrypted Kuva share.');
	}
	const ivStart = MAGIC.length;
	const tagStart = ivStart + IV_BYTES;
	const contentStart = tagStart + TAG_BYTES;
	const decipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(ivStart, tagStart));
	decipher.setAuthTag(buffer.subarray(tagStart, contentStart));
	return new Uint8Array(
		Buffer.concat([decipher.update(buffer.subarray(contentStart)), decipher.final()]),
	);
}

export function encryptSharePayload(text: string, key: Buffer): string {
	return Buffer.from(encryptShareContent(new TextEncoder().encode(text), key)).toString('base64');
}

export function decryptSharePayload(payload: string, key: Buffer): string {
	return Buffer.from(decryptShareContent(Buffer.from(payload, 'base64'), key)).toString('utf8');
}

function tokenWrappingKey(): Buffer {
	return createHmac('sha256', config.sessionSecret).update('kuva:share-unlock:v1').digest();
}

/**
 * The unlock cookie carries the password-derived content key, encrypted with
 * SESSION_SECRET and bound to this share. The key is never stored in the DB.
 */
export function createUnlockToken(shortId: string, key: Buffer, salt: string): string {
	const expires = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv('aes-256-gcm', tokenWrappingKey(), iv);
	cipher.setAAD(Buffer.from(`${shortId}:${expires}:${salt}`));
	const wrapped = Buffer.concat([cipher.update(key), cipher.final()]);
	return `${expires}.${Buffer.concat([iv, cipher.getAuthTag(), wrapped]).toString('base64url')}`;
}

export function readUnlockToken(
	shortId: string,
	token: string,
	salt: string | null,
): Buffer | null {
	const [expiresRaw, body] = token.split('.', 2);
	const expires = Number(expiresRaw);
	if (!Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000) || !body) {
		return null;
	}
	const raw = Buffer.from(body, 'base64url');
	if (raw.length < IV_BYTES + TAG_BYTES) return null;

	try {
		const decipher = createDecipheriv('aes-256-gcm', tokenWrappingKey(), raw.subarray(0, IV_BYTES));
		decipher.setAAD(Buffer.from(`${shortId}:${expires}:${salt ?? ''}`));
		decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
		const key = Buffer.concat([
			decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
			decipher.final(),
		]);
		return key.length === KEY_BYTES ? key : null;
	} catch {
		return null;
	}
}

export function unlockCookieName(shortId: string): string {
	return `${COOKIE_PREFIX}${shortId}`;
}

export function unlockCookie(shortId: string, token: string): string {
	const attrs = [
		`${unlockCookieName(shortId)}=${encodeURIComponent(token)}`,
		'Path=/',
		'HttpOnly',
		'SameSite=Lax',
		`Max-Age=${TOKEN_TTL_SECONDS}`,
	];
	if (config.cookieSecure) attrs.push('Secure');
	return attrs.join('; ');
}

export function readCookie(request: Request, name: string): string | undefined {
	const header = request.headers.get('cookie');
	if (!header) return undefined;
	for (const part of header.split(';')) {
		const [rawName, ...rawValue] = part.trim().split('=');
		if (rawName !== name) continue;
		const value = rawValue.join('=').trim();
		if (!value) return undefined;
		try {
			return decodeURIComponent(value);
		} catch {
			return undefined;
		}
	}
	return undefined;
}

export function readUnlockKey(
	request: Request,
	shortId: string,
	salt: string | null,
): Buffer | null {
	const token = readCookie(request, unlockCookieName(shortId));
	return token ? readUnlockToken(shortId, token, salt) : null;
}
