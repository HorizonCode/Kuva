import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from 'node:crypto';
import { TWO_FACTOR_RECOVERY_CODE_COUNT } from '@kuva/shared';
import { config } from '@kuva/lib';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1;

function base32Encode(bytes: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let result = '';
	for (const byte of bytes) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			result += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) result += BASE32_ALPHABET[(value << (5 - bits)) & 31];
	return result;
}

function base32Decode(value: string): Buffer {
	const normalized = value.toUpperCase().replace(/[^A-Z2-7]/g, '');
	let bits = 0;
	let accumulator = 0;
	const output: number[] = [];
	for (const char of normalized) {
		const index = BASE32_ALPHABET.indexOf(char);
		if (index < 0) continue;
		accumulator = (accumulator << 5) | index;
		bits += 5;
		if (bits >= 8) {
			output.push((accumulator >>> (bits - 8)) & 255);
			bits -= 8;
		}
	}
	return Buffer.from(output);
}

function hotp(key: Buffer, counter: number): string {
	const buffer = Buffer.alloc(8);
	buffer.writeBigUInt64BE(BigInt(counter));
	const digest = createHmac('sha1', key).update(buffer).digest();
	const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
	const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** TOTP_DIGITS;
	return String(code).padStart(TOTP_DIGITS, '0');
}

function stepAt(at = Date.now()): number {
	return Math.floor(at / (TOTP_STEP_SECONDS * 1000));
}

export function generateTotpSecret(): string {
	return base32Encode(randomBytes(20));
}

export function generateTotpCode(secret: string, at = Date.now()): string {
	return hotp(base32Decode(secret), stepAt(at));
}

/** Returns the accepted counter, preventing a previously used code from being replayed. */
export function verifyTotpCode(
	secret: string,
	code: string,
	options: { at?: number; minCounter?: number | null } = {},
): number | null {
	if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(code)) return null;
	const key = base32Decode(secret);
	if (key.length === 0) return null;
	const current = stepAt(options.at);
	for (let delta = -TOTP_WINDOW; delta <= TOTP_WINDOW; delta += 1) {
		const counter = current + delta;
		if (options.minCounter != null && counter <= options.minCounter) continue;
		const expected = hotp(key, counter);
		if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return counter;
	}
	return null;
}

export function totpUri(secret: string, username: string, issuer: string): string {
	const label = encodeURIComponent(`${issuer}:${username}`);
	const params = new URLSearchParams({
		secret,
		issuer,
		algorithm: 'SHA1',
		digits: String(TOTP_DIGITS),
		period: String(TOTP_STEP_SECONDS),
	});
	return `otpauth://totp/${label}?${params.toString()}`;
}

const secretKey = createHash('sha256').update(`kuva-2fa:${config.sessionSecret}`).digest();

export function encryptTwoFactorSecret(secret: string): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
	const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
	return [
		'v1',
		iv.toString('base64url'),
		cipher.getAuthTag().toString('base64url'),
		encrypted.toString('base64url'),
	].join('.');
}

export function decryptTwoFactorSecret(value: string): string {
	const [version, iv, tag, encrypted] = value.split('.');
	if (version !== 'v1' || !iv || !tag || !encrypted) throw new Error('Invalid two-factor secret.');
	const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(iv, 'base64url'));
	decipher.setAuthTag(Buffer.from(tag, 'base64url'));
	return Buffer.concat([
		decipher.update(Buffer.from(encrypted, 'base64url')),
		decipher.final(),
	]).toString('utf8');
}

export function normalizeRecoveryCode(value: string): string {
	return value.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

export function hashRecoveryCode(value: string): string {
	return createHmac('sha256', config.sessionSecret)
		.update(`recovery:${normalizeRecoveryCode(value)}`)
		.digest('hex');
}

export function generateRecoveryCodes(count = TWO_FACTOR_RECOVERY_CODE_COUNT): string[] {
	const codes = new Set<string>();
	while (codes.size < count) {
		const bytes = randomBytes(8);
		let raw = '';
		for (const byte of bytes) raw += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
		codes.add(`${raw.slice(0, 4)}-${raw.slice(4)}`);
	}
	return [...codes];
}

export function hashTwoFactorChallenge(value: string): string {
	return createHmac('sha256', config.sessionSecret).update(`2fa-challenge:${value}`).digest('hex');
}

export function isTotpCode(value: string): boolean {
	return /^\d{6}$/.test(value.trim());
}

export function totpCounter(at = Date.now()): number {
	return stepAt(at);
}
