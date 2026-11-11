export const DEFAULT_CAPTCHA_DIFFICULTY = 4;
export const DEFAULT_CAPTCHA_TTL_MS = 10 * 60_000;
export const CAPTCHA_MIN_HUMAN_MS = 1200;
export const CAPTCHA_MIN_CHALLENGE_AGE_MS = 250;
export const CAPTCHA_VISUAL_THRESHOLD = 0.5;
export const CAPTCHA_VISUAL_WIDTH = 320;
export const CAPTCHA_VISUAL_HEIGHT = 180;
export const MAX_CAPTCHA_INPUT_EVENTS = 10_000;
export const MAX_CAPTCHA_TOKEN_LENGTH = 2048;
export const CAPTCHA_WASM_MEMORY_KIB = 8 * 1024;
export const CAPTCHA_WASM_ITERATIONS = 2;
export const CAPTCHA_WASM_HASH_LENGTH = 32;
export const CAPTCHA_WASM_PROOF_PATTERN = /^[a-f0-9]{64}$/;
export const CAPTCHA_PURPOSES = ['login', 'invitation', 'register'] as const;

export type CaptchaPurpose = (typeof CAPTCHA_PURPOSES)[number];

export function isCaptchaPurpose(value: unknown): value is CaptchaPurpose {
	return typeof value === 'string' && (CAPTCHA_PURPOSES as readonly string[]).includes(value);
}

export const CAPTCHA_VISUAL_VARIANTS = ['star', 'color-match', 'odd-shape'] as const;

export type CaptchaVisualVariant = (typeof CAPTCHA_VISUAL_VARIANTS)[number];

export function isCaptchaVisualVariant(value: unknown): value is CaptchaVisualVariant {
	return (
		typeof value === 'string' && (CAPTCHA_VISUAL_VARIANTS as readonly string[]).includes(value)
	);
}

export function captchaWasmPassword(challenge: string): string {
	return `kuva-captcha-wasm:v1:${challenge}`;
}

export function captchaWasmSalt(challenge: string): Uint8Array {
	return new TextEncoder().encode(challenge);
}

export type CaptchaStatus = 'idle' | 'checking' | 'success' | 'error';

/** A server-generated image used when the local confidence score is low. */
export interface CaptchaVisualChallenge {
	/** A data URI for the image; the target coordinates stay in the signed token. */
	image: string;
	prompt: string;
	width: number;
	height: number;
}

/** A click in the visual challenge's image coordinate space. */
export interface CaptchaVisualAnswer {
	x: number;
	y: number;
}

export interface CaptchaChallenge {
	challenge: string;
	difficulty: number;
	purpose: CaptchaPurpose;
	token: string;
	visual: CaptchaVisualChallenge;
}

/**
 * Local browser checks collected alongside the proof of work. These make
 * simple scripted submissions harder without adding a third-party service.
 * They are not a substitute for server-side rate limiting.
 */
export interface CaptchaSignals {
	canvas: boolean;
	webgl: boolean;
	/** Basic browser environment values are present and plausible. */
	environment: boolean;
	webdriver: boolean;
	headless: boolean;
	interacted: boolean;
	pointerMoves: number;
	pointerDowns: number;
	keyPresses: number;
	elapsedMs: number;
	cores: number;
	memoryGb: number | null;
	touch: boolean;
}

export interface CaptchaProof {
	captchaToken: string;
	captchaNonce: string;
	/** Argon2id WASM proof bound to the signed challenge. */
	wasmProof: string;
	signals: CaptchaSignals;
	/** Required only when the server-side confidence score is below 0.5. */
	visualAnswer?: CaptchaVisualAnswer;
}

/**
 * Heuristic 0-1 confidence that the signals came from a real browser. Strong
 * automation or missing visual/interaction signals push the score below 0.5,
 * which requests the visual fallback rather than rejecting the proof outright.
 * Every input is client-reported, so this is friction, not attestation.
 */
export function scoreCaptchaSignals(signals: CaptchaSignals): number {
	let score = 0;
	if (signals.canvas) score += 0.2;
	if (signals.webgl) score += 0.12;
	if (signals.environment) score += 0.15;
	if (!signals.webdriver) score += 0.15;
	if (!signals.headless) score += 0.1;
	if (signals.interacted) score += 0.06;
	if (signals.pointerDowns + signals.keyPresses > 0) score += 0.06;
	if (signals.elapsedMs >= CAPTCHA_MIN_HUMAN_MS) score += 0.06;
	if (signals.pointerMoves > 0) score += 0.04;
	if (signals.cores > 0) score += 0.03;
	if (signals.memoryGb !== null) score += 0.03;

	if (signals.webdriver) score -= 0.55;
	if (signals.headless) score -= 0.55;
	if (!signals.environment) score -= 0.55;
	if (!signals.canvas && !signals.webgl) score -= 0.55;
	if (!signals.interacted || signals.pointerDowns + signals.keyPresses < 1) score -= 0.55;
	if (signals.elapsedMs < CAPTCHA_MIN_HUMAN_MS) score -= 0.55;

	return Math.min(1, Math.max(0, Math.round(score * 1000) / 1000));
}

export function captchaNeedsVisualCheck(signals: CaptchaSignals): boolean {
	return scoreCaptchaSignals(signals) < CAPTCHA_VISUAL_THRESHOLD;
}

export interface CaptchaVerifierOptions {
	/** Number of leading zero hex nibbles a valid proof must produce. */
	difficulty?: number;
	/** How long a challenge remains valid. */
	ttlMs?: number;
	/** Soft cap for the consumed-challenge cache before pruning. */
	maxTracked?: number;
	/**
	 * Atomically claim a solved challenge and return false when it was already
	 * used. When omitted, the verifier falls back to its in-memory cache.
	 */
	consumeChallenge?: (challenge: string, expiresAt: number) => boolean | Promise<boolean>;
	/** Visual challenge variants to choose from. Defaults to all variants. */
	visualVariants?: readonly CaptchaVisualVariant[];
	/** Injectable clock for tests. */
	now?: () => number;
}
