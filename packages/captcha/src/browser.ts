import { argon2id } from 'hash-wasm';
import {
	CAPTCHA_WASM_HASH_LENGTH,
	CAPTCHA_WASM_ITERATIONS,
	CAPTCHA_WASM_MEMORY_KIB,
	CAPTCHA_WASM_PROOF_PATTERN,
	MAX_CAPTCHA_INPUT_EVENTS,
	captchaWasmPassword,
	captchaWasmSalt,
	type CaptchaChallenge,
	type CaptchaSignals,
} from './index';

const MAX_NONCE = 20_000_000;
const MAX_POINTER_MOVES = 100_000;
const MAX_ELAPSED_MS = 24 * 60 * 60_000;
const MAX_CORES = 1024;
const MAX_MEMORY_GB = 1024;

function hasLeadingZeroNibbles(bytes: Uint8Array, difficulty: number): boolean {
	for (let index = 0; index < difficulty; index += 1) {
		const byte = bytes[index >> 1] ?? 0;
		const nibble = index % 2 === 0 ? byte >> 4 : byte & 0x0f;
		if (nibble !== 0) return false;
	}
	return true;
}

function clampInteger(value: number, max: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.min(Math.max(Math.round(value), 0), max);
}

function canvasRenders(): boolean {
	try {
		const canvas = document.createElement('canvas');
		canvas.width = 32;
		canvas.height = 32;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) return false;

		context.fillStyle = '#101014';
		context.fillRect(0, 0, 32, 32);
		context.fillStyle = '#c9b8ff';
		context.fillRect(4, 4, 12, 12);
		context.fillStyle = '#6ee7b7';
		context.beginPath();
		context.arc(21, 21, 7, 0, Math.PI * 2);
		context.fill();

		const { data } = context.getImageData(0, 0, 32, 32);
		let bright = 0;
		let dark = 0;
		for (let index = 0; index < data.length; index += 4) {
			if (data[index + 3] !== 255) return false;
			if ((data[index] ?? 0) > 150) bright += 1;
			if ((data[index] ?? 255) < 60) dark += 1;
		}
		return bright >= 24 && dark >= 200;
	} catch {
		return false;
	}
}

function webglRenders(): boolean {
	try {
		const canvas = document.createElement('canvas');
		canvas.width = 1;
		canvas.height = 1;
		const context = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
		if (!context) return false;

		context.clearColor(0.25, 0.5, 0.75, 1);
		context.clear(context.COLOR_BUFFER_BIT);
		const pixel = new Uint8Array(4);
		context.readPixels(0, 0, 1, 1, context.RGBA, context.UNSIGNED_BYTE, pixel);
		return pixel[3] === 255 && (pixel[0] ?? 0) > 0;
	} catch {
		return false;
	}
}

function isHeadlessBrowser(): boolean {
	return /HeadlessChrome|PhantomJS|SlimerJS/i.test(navigator.userAgent);
}

function browserEnvironmentLooksReal(): boolean {
	try {
		const languages = navigator.languages;
		const languageCount = Array.isArray(languages) ? languages.length : navigator.language ? 1 : 0;
		const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		return (
			typeof navigator.userAgent === 'string' &&
			navigator.userAgent.trim().length > 0 &&
			languageCount > 0 &&
			typeof timeZone === 'string' &&
			timeZone.length > 0 &&
			typeof screen !== 'undefined' &&
			screen.width > 0 &&
			screen.height > 0 &&
			screen.colorDepth > 0
		);
	} catch {
		return false;
	}
}

/** Options supplied by the page's interaction tracker. */
export interface CaptchaSignalOptions {
	/** `performance.now()` value captured before the challenge request. */
	startedAt: number;
	/** Pointer movements observed while the page was open. */
	pointerMoves?: number;
	/** Pointer-down events observed while the page was open. */
	pointerDowns?: number;
	/** Keyboard events observed while the page was open. */
	keyPresses?: number;
	/** Whether a real pointer or keyboard event was seen. */
	interacted?: boolean;
}

/**
 * Run local canvas/WebGL/environment/automation checks and collect lightweight
 * browser signals. The proof still uses the Web Crypto challenge; these
 * signals are additional friction, not a trusted hardware attestation.
 */
export function collectCaptchaSignals(options: CaptchaSignalOptions): CaptchaSignals {
	if (typeof document === 'undefined' || typeof navigator === 'undefined') {
		throw new Error('Browser checks are only available in a browser.');
	}

	const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
	return {
		canvas: canvasRenders(),
		webgl: webglRenders(),
		environment: browserEnvironmentLooksReal(),
		webdriver: navigator.webdriver === true,
		headless: isHeadlessBrowser(),
		interacted: options.interacted ?? false,
		pointerMoves: clampInteger(options.pointerMoves ?? 0, MAX_POINTER_MOVES),
		pointerDowns: clampInteger(options.pointerDowns ?? 0, MAX_CAPTCHA_INPUT_EVENTS),
		keyPresses: clampInteger(options.keyPresses ?? 0, MAX_CAPTCHA_INPUT_EVENTS),
		elapsedMs: clampInteger(performance.now() - options.startedAt, MAX_ELAPSED_MS),
		cores: clampInteger(navigator.hardwareConcurrency ?? 0, MAX_CORES),
		memoryGb:
			typeof memory === 'number' && Number.isFinite(memory)
				? Math.min(Math.max(memory, 0), MAX_MEMORY_GB)
				: null,
		touch: (navigator.maxTouchPoints ?? 0) > 0,
	};
}

/** Compute the challenge-bound Argon2id proof with hash-wasm's WASM module. */
export async function solveCaptchaWasm(
	challenge: Pick<CaptchaChallenge, 'challenge'>,
): Promise<string> {
	if (typeof WebAssembly === 'undefined') {
		throw new Error('This browser cannot complete the browser check.');
	}

	const proof = await argon2id({
		password: captchaWasmPassword(challenge.challenge),
		salt: captchaWasmSalt(challenge.challenge),
		parallelism: 1,
		iterations: CAPTCHA_WASM_ITERATIONS,
		memorySize: CAPTCHA_WASM_MEMORY_KIB,
		hashLength: CAPTCHA_WASM_HASH_LENGTH,
		outputType: 'hex',
	});
	if (typeof proof !== 'string' || !CAPTCHA_WASM_PROOF_PATTERN.test(proof)) {
		throw new Error('The browser check could not complete.');
	}
	return proof;
}

/**
 * Solve a proof-of-work challenge with the browser's built-in Web Crypto API.
 * The returned nonce is sent back with the signed challenge token.
 */
export async function solveCaptchaChallenge(
	challenge: Pick<CaptchaChallenge, 'challenge' | 'difficulty'>,
): Promise<string> {
	if (
		!Number.isInteger(challenge.difficulty) ||
		challenge.difficulty < 1 ||
		challenge.difficulty > 64
	) {
		throw new Error('Invalid browser challenge.');
	}

	const subtle = globalThis.crypto?.subtle;
	if (!subtle) throw new Error('This browser cannot complete the browser check.');

	const encoder = new TextEncoder();
	for (let nonce = 0; nonce < MAX_NONCE; nonce += 1) {
		const digest = await subtle.digest(
			'SHA-256',
			encoder.encode(`${challenge.challenge}:${nonce}`),
		);
		if (hasLeadingZeroNibbles(new Uint8Array(digest), challenge.difficulty)) {
			return String(nonce);
		}
	}

	throw new Error('The browser check timed out. Please try again.');
}
