import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
	CAPTCHA_MIN_HUMAN_MS,
	DEFAULT_CAPTCHA_DIFFICULTY,
	DEFAULT_CAPTCHA_TTL_MS,
	MAX_CAPTCHA_TOKEN_LENGTH,
	type CaptchaChallenge,
	type CaptchaProof,
	type CaptchaSignals,
	type CaptchaVerifierOptions,
} from './index';

const CHALLENGE_PATTERN = /^[a-f0-9]{32}$/;
const NONCE_PATTERN = /^\d{1,20}$/;
const SIGNATURE_VERSION = 'kuva-captcha:v1:';
const MAX_TRACKED_DEFAULT = 10_000;
const MAX_POINTER_MOVES = 100_000;
const MAX_ELAPSED_MS = 24 * 60 * 60_000;
const MAX_CORES = 1024;
const MAX_MEMORY_GB = 1024;

interface CaptchaPayload {
	challenge: string;
	difficulty: number;
	expiresAt: number;
}

function isPayload(value: unknown): value is CaptchaPayload {
	if (typeof value !== 'object' || value === null) return false;
	const payload = value as Partial<CaptchaPayload>;
	return (
		typeof payload.challenge === 'string' &&
		typeof payload.difficulty === 'number' &&
		Number.isInteger(payload.difficulty) &&
		typeof payload.expiresAt === 'number' &&
		Number.isFinite(payload.expiresAt)
	);
}

function isSignals(value: unknown): value is CaptchaSignals {
	if (typeof value !== 'object' || value === null) return false;
	const signals = value as Partial<CaptchaSignals>;
	return (
		typeof signals.canvas === 'boolean' &&
		typeof signals.webgl === 'boolean' &&
		typeof signals.webdriver === 'boolean' &&
		typeof signals.headless === 'boolean' &&
		typeof signals.interacted === 'boolean' &&
		typeof signals.pointerMoves === 'number' &&
		Number.isInteger(signals.pointerMoves) &&
		signals.pointerMoves >= 0 &&
		signals.pointerMoves <= MAX_POINTER_MOVES &&
		typeof signals.elapsedMs === 'number' &&
		Number.isInteger(signals.elapsedMs) &&
		signals.elapsedMs >= 0 &&
		signals.elapsedMs <= MAX_ELAPSED_MS &&
		typeof signals.cores === 'number' &&
		Number.isInteger(signals.cores) &&
		signals.cores >= 0 &&
		signals.cores <= MAX_CORES &&
		(signals.memoryGb === null ||
			(typeof signals.memoryGb === 'number' &&
				Number.isFinite(signals.memoryGb) &&
				signals.memoryGb >= 0 &&
				signals.memoryGb <= MAX_MEMORY_GB)) &&
		typeof signals.touch === 'boolean'
	);
}

function hasLeadingZeroNibbles(digest: Buffer, difficulty: number): boolean {
	for (let index = 0; index < difficulty; index += 1) {
		const byte = digest[index >> 1] ?? 0;
		const nibble = index % 2 === 0 ? byte >> 4 : byte & 0x0f;
		if (nibble !== 0) return false;
	}
	return true;
}

/**
 * Issues and verifies self-hosted proof-of-work challenges. A verifier keeps a
 * per-instance cache of consumed challenges, so use one verifier per API
 * process and give every process the same signing secret.
 */
export class CaptchaVerifier {
	private readonly secret: string;
	private readonly difficulty: number;
	private readonly ttlMs: number;
	private readonly maxTracked: number;
	private readonly now: () => number;
	private readonly consumed = new Map<string, number>();

	constructor(secret: string, options: CaptchaVerifierOptions = {}) {
		if (!secret) throw new Error('A captcha signing secret is required.');

		const difficulty = options.difficulty ?? DEFAULT_CAPTCHA_DIFFICULTY;
		if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 64) {
			throw new Error('Captcha difficulty must be an integer between 1 and 64.');
		}

		const ttlMs = options.ttlMs ?? DEFAULT_CAPTCHA_TTL_MS;
		if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
			throw new Error('Captcha lifetime must be a positive number of milliseconds.');
		}

		const maxTracked = options.maxTracked ?? MAX_TRACKED_DEFAULT;
		if (!Number.isInteger(maxTracked) || maxTracked < 1) {
			throw new Error('Captcha cache size must be a positive integer.');
		}

		this.secret = secret;
		this.difficulty = difficulty;
		this.ttlMs = ttlMs;
		this.maxTracked = maxTracked;
		this.now = options.now ?? Date.now;
	}

	createChallenge(): CaptchaChallenge {
		const challenge = randomBytes(16).toString('hex');
		const expiresAt = this.now() + this.ttlMs;
		const encoded = Buffer.from(
			JSON.stringify({ challenge, difficulty: this.difficulty, expiresAt }),
		).toString('base64url');
		return {
			challenge,
			difficulty: this.difficulty,
			token: `${encoded}.${this.sign(encoded)}`,
		};
	}

	verify(proof: CaptchaProof): boolean {
		const { captchaToken, captchaNonce, signals } = proof;
		if (
			typeof captchaToken !== 'string' ||
			typeof captchaNonce !== 'string' ||
			captchaToken.length > MAX_CAPTCHA_TOKEN_LENGTH ||
			!NONCE_PATTERN.test(captchaNonce) ||
			!isSignals(signals) ||
			!this.hasHumanSignals(signals)
		) {
			return false;
		}

		const parts = captchaToken.split('.');
		if (parts.length !== 2) return false;
		const [encoded, signature] = parts;
		if (!encoded || !signature || !this.signaturesMatch(this.sign(encoded), signature)) {
			return false;
		}

		let payload: unknown;
		try {
			payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
		} catch {
			return false;
		}
		if (!isPayload(payload)) return false;

		const now = this.now();
		if (payload.expiresAt <= now) return false;
		if (payload.expiresAt > now + this.ttlMs + 60_000) return false;
		if (payload.difficulty !== this.difficulty) return false;
		if (!CHALLENGE_PATTERN.test(payload.challenge)) return false;
		if (this.consumed.has(payload.challenge)) return false;

		const digest = createHash('sha256').update(`${payload.challenge}:${captchaNonce}`).digest();
		if (!hasLeadingZeroNibbles(digest, payload.difficulty)) return false;

		this.prune(now);
		this.consumed.set(payload.challenge, payload.expiresAt);
		return true;
	}

	private hasHumanSignals(signals: CaptchaSignals): boolean {
		if (signals.webdriver || signals.headless) return false;
		if (!signals.interacted) return false;
		if (signals.elapsedMs < CAPTCHA_MIN_HUMAN_MS) return false;
		return signals.canvas || signals.webgl;
	}

	private sign(encoded: string): string {
		return createHmac('sha256', this.secret)
			.update(SIGNATURE_VERSION)
			.update(encoded)
			.digest('base64url');
	}

	private signaturesMatch(expected: string, actual: string): boolean {
		const left = Buffer.from(expected);
		const right = Buffer.from(actual);
		return left.length === right.length && timingSafeEqual(left, right);
	}

	private prune(now: number): void {
		if (this.consumed.size < this.maxTracked) return;
		for (const [challenge, expiresAt] of this.consumed) {
			if (expiresAt <= now) this.consumed.delete(challenge);
		}
	}
}
