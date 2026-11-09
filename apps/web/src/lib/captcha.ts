import { CAPTCHA_MIN_HUMAN_MS, type CaptchaProof } from '@kuva/captcha';
import { collectCaptchaSignals, solveCaptchaChallenge } from '@kuva/captcha/browser';
import { apiErrorMessage, getApi } from './api';

const MAX_TRACKED_POINTER_MOVES = 100_000;

let pointerMoves = 0;
let interacted = false;

if (typeof window !== 'undefined') {
	const recordPointerMove = (): void => {
		pointerMoves = Math.min(pointerMoves + 1, MAX_TRACKED_POINTER_MOVES);
	};
	const recordInteraction = (): void => {
		interacted = true;
	};

	window.addEventListener('pointermove', recordPointerMove, { passive: true });
	window.addEventListener('pointerdown', recordInteraction, { passive: true });
	window.addEventListener('keydown', recordInteraction, { passive: true });
}

export async function solveCaptcha(): Promise<CaptchaProof> {
	const startedAt = performance.now();
	const { data, error } = await getApi().api.auth.captcha.get();
	if (error || !data) {
		throw new Error(apiErrorMessage(error, 'Could not start the browser check.'));
	}

	const captchaNonce = await solveCaptchaChallenge(data);
	const remaining = CAPTCHA_MIN_HUMAN_MS - (performance.now() - startedAt);
	if (remaining > 0) {
		await new Promise<void>((resolve) => setTimeout(resolve, remaining));
	}

	return {
		captchaToken: data.token,
		captchaNonce,
		signals: collectCaptchaSignals({ startedAt, pointerMoves, interacted }),
	};
}
