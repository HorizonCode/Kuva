export const DEFAULT_CAPTCHA_DIFFICULTY = 4;
export const DEFAULT_CAPTCHA_TTL_MS = 10 * 60_000;
export const CAPTCHA_MIN_HUMAN_MS = 1200;
export const MAX_CAPTCHA_TOKEN_LENGTH = 2048;

export type CaptchaStatus = 'idle' | 'checking' | 'success' | 'error';

export interface CaptchaChallenge {
	challenge: string;
	difficulty: number;
	token: string;
}

/**
 * Local browser checks collected alongside the proof of work. These make
 * simple scripted submissions harder without adding a third-party service.
 * They are not a substitute for server-side rate limiting.
 */
export interface CaptchaSignals {
	canvas: boolean;
	webgl: boolean;
	webdriver: boolean;
	headless: boolean;
	interacted: boolean;
	pointerMoves: number;
	elapsedMs: number;
	cores: number;
	memoryGb: number | null;
	touch: boolean;
}

export interface CaptchaProof {
	captchaToken: string;
	captchaNonce: string;
	signals: CaptchaSignals;
}

export interface CaptchaVerifierOptions {
	/** Number of leading zero hex nibbles a valid proof must produce. */
	difficulty?: number;
	/** How long a challenge remains valid. */
	ttlMs?: number;
	/** Soft cap for the consumed-challenge cache before pruning. */
	maxTracked?: number;
	/** Injectable clock for tests. */
	now?: () => number;
}
