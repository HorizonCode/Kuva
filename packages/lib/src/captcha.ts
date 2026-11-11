import { redis } from './redis';

const CONSUMED_PREFIX = 'kuva:captcha:consumed:';

/**
 * Atomically claim a solved captcha challenge. `SET NX` makes the proof
 * single-use across every API process that shares this Dragonfly instance.
 */
export async function consumeCaptchaChallenge(
	challenge: string,
	expiresAt: number,
): Promise<boolean> {
	const ttlMs = expiresAt - Date.now();
	if (ttlMs <= 0) return false;

	const result = await redis.set(
		`${CONSUMED_PREFIX}${challenge}`,
		'1',
		'EX',
		Math.max(1, Math.ceil(ttlMs / 1000)),
		'NX',
	);
	return result === 'OK';
}
