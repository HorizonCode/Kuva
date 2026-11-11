import {
	CAPTCHA_MIN_HUMAN_MS,
	MAX_CAPTCHA_INPUT_EVENTS,
	captchaNeedsVisualCheck,
	type CaptchaProof,
	type CaptchaPurpose,
	type CaptchaVisualAnswer,
	type CaptchaVisualChallenge,
} from '@kuva/captcha';
import {
	collectCaptchaSignals,
	solveCaptchaChallenge,
	solveCaptchaWasm,
} from '@kuva/captcha/browser';
import { apiErrorMessage, getApi } from './api';

const MAX_TRACKED_POINTER_MOVES = 100_000;

let pointerMoves = 0;
let pointerDowns = 0;
let keyPresses = 0;
let interacted = false;

if (typeof window !== 'undefined') {
	const recordPointerMove = (): void => {
		pointerMoves = Math.min(pointerMoves + 1, MAX_TRACKED_POINTER_MOVES);
	};
	const recordPointerDown = (): void => {
		pointerDowns = Math.min(pointerDowns + 1, MAX_CAPTCHA_INPUT_EVENTS);
		interacted = true;
	};
	const recordKeyPress = (): void => {
		keyPresses = Math.min(keyPresses + 1, MAX_CAPTCHA_INPUT_EVENTS);
		interacted = true;
	};

	window.addEventListener('pointermove', recordPointerMove, { passive: true });
	window.addEventListener('pointerdown', recordPointerDown, { passive: true });
	window.addEventListener('keydown', recordKeyPress, { passive: true });
}

export interface SolveCaptchaOptions {
	/** Called only when the local score is below 0.5. */
	onVisual?: (challenge: CaptchaVisualChallenge) => Promise<CaptchaVisualAnswer | null | undefined>;
}

export async function solveCaptcha(
	purpose: CaptchaPurpose,
	options: SolveCaptchaOptions = {},
): Promise<CaptchaProof> {
	const startedAt = performance.now();
	const { data, error } = await getApi().api.auth.captcha.get({ query: { purpose } });
	if (error || !data) {
		throw new Error(apiErrorMessage(error, 'Could not start the browser check.'));
	}

	const captchaNonce = await solveCaptchaChallenge(data);
	const wasmProof = await solveCaptchaWasm(data);
	const remaining = CAPTCHA_MIN_HUMAN_MS - (performance.now() - startedAt);
	if (remaining > 0) {
		await new Promise<void>((resolve) => setTimeout(resolve, remaining));
	}

	const signals = collectCaptchaSignals({
		startedAt,
		pointerMoves,
		pointerDowns,
		keyPresses,
		interacted,
	});
	let visualAnswer: CaptchaVisualAnswer | undefined;
	if (captchaNeedsVisualCheck(signals)) {
		if (!options.onVisual) {
			throw new Error('This browser needs an additional visual check.');
		}
		const answer = await options.onVisual(data.visual);
		if (!answer) {
			throw new Error('The visual check was not completed. Please try again.');
		}
		visualAnswer = answer;
	}

	return {
		captchaToken: data.token,
		captchaNonce,
		wasmProof,
		signals,
		...(visualAnswer ? { visualAnswer } : {}),
	};
}
