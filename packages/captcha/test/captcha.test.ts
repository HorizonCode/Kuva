import { describe, expect, test } from 'bun:test';
import {
	CAPTCHA_MIN_CHALLENGE_AGE_MS,
	CAPTCHA_VISUAL_THRESHOLD,
	CAPTCHA_VISUAL_VARIANTS,
	captchaNeedsVisualCheck,
	scoreCaptchaSignals,
	type CaptchaChallenge,
	type CaptchaSignals,
	type CaptchaVisualAnswer,
	type CaptchaVisualVariant,
} from '../src/index';
import { solveCaptchaChallenge, solveCaptchaWasm } from '../src/browser';
import { CaptchaVerifier } from '../src/server';

const humanSignals: CaptchaSignals = {
	canvas: true,
	webgl: true,
	environment: true,
	webdriver: false,
	headless: false,
	interacted: true,
	pointerMoves: 12,
	pointerDowns: 1,
	keyPresses: 0,
	elapsedMs: 1500,
	cores: 8,
	memoryGb: 8,
	touch: false,
};

const lowConfidenceSignals: CaptchaSignals = {
	...humanSignals,
	webdriver: true,
};

function createClock(start = 1_000_000) {
	let value = start;
	return {
		now: () => value,
		advance: (ms: number) => {
			value += ms;
		},
	};
}

function createVerifier(
	now?: () => number,
	visualVariants: readonly CaptchaVisualVariant[] = ['star'],
): CaptchaVerifier {
	return new CaptchaVerifier('captcha-test-secret', {
		difficulty: 2,
		ttlMs: 60_000,
		now,
		visualVariants,
	});
}

function visualAnswer(challenge: CaptchaChallenge): CaptchaVisualAnswer {
	const [encoded] = challenge.token.split('.');
	if (!encoded) throw new Error('Malformed test token');

	const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
		visual?: CaptchaVisualAnswer;
	};
	if (!payload.visual) throw new Error('Missing visual challenge target');
	return payload.visual;
}

async function createProof(
	challenge: CaptchaChallenge,
	signals: CaptchaSignals = humanSignals,
	visual?: CaptchaVisualAnswer,
) {
	const [captchaNonce, wasmProof] = await Promise.all([
		solveCaptchaChallenge(challenge),
		solveCaptchaWasm(challenge),
	]);
	return {
		captchaToken: challenge.token,
		captchaNonce,
		wasmProof,
		signals,
		...(visual ? { visualAnswer: visual } : {}),
	};
}

describe('captcha', () => {
	test('accepts a solved challenge exactly once', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('login');

		expect(challenge.challenge).toMatch(/^[a-f0-9]{32}$/);
		expect(challenge.difficulty).toBe(2);
		expect(challenge.purpose).toBe('login');
		expect(challenge.visual.image).toStartWith('data:image/svg+xml;base64,');
		expect(challenge.visual.prompt).toBe('Click the star.');
		expect(challenge.visual.width).toBeGreaterThan(0);
		expect(challenge.visual.height).toBeGreaterThan(0);

		const proof = await createProof(challenge);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);
		expect(await verifier.verify(proof, 'login')).toBe(true);
		expect(await verifier.verify(proof, 'login')).toBe(false);
	});

	test('offers multiple visual challenge variants', async () => {
		const prompts: Record<CaptchaVisualVariant, string | RegExp> = {
			star: 'Click the star.',
			'color-match': /^Click the (pink|blue|green|orange|purple) circle\.$/,
			'odd-shape': 'Click the shape that is different.',
		};

		for (const variant of CAPTCHA_VISUAL_VARIANTS) {
			const clock = createClock();
			const verifier = createVerifier(clock.now, [variant]);
			const challenge = verifier.createChallenge('login');
			const prompt = prompts[variant];
			if (typeof prompt === 'string') {
				expect(challenge.visual.prompt).toBe(prompt);
			} else {
				expect(challenge.visual.prompt).toMatch(prompt);
			}

			const proof = await createProof(challenge, lowConfidenceSignals);
			clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);
			expect(await verifier.verify(proof, 'login')).toBe(false);
			expect(
				await verifier.verify({ ...proof, visualAnswer: visualAnswer(challenge) }, 'login'),
			).toBe(true);
		}
	});

	test('rejects unknown visual challenge variants', () => {
		expect(
			() =>
				new CaptchaVerifier('captcha-test-secret', {
					visualVariants: [],
				}),
		).toThrow('At least one visual challenge variant is required.');
		expect(
			() =>
				new CaptchaVerifier('captcha-test-secret', {
					visualVariants: ['unknown' as CaptchaVisualVariant],
				}),
		).toThrow('Unknown captcha visual challenge variant.');
	});

	test('binds a proof to the flow that requested it', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('register');
		const proof = await createProof(challenge);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);

		expect(await verifier.verify(proof, 'login')).toBe(false);
		expect(await verifier.verify(proof, 'register')).toBe(true);
	});

	test('delegates one-time consumption to an atomic store', async () => {
		let allowed = false;
		const clock = createClock();
		const verifier = new CaptchaVerifier('captcha-test-secret', {
			difficulty: 2,
			ttlMs: 60_000,
			now: clock.now,
			consumeChallenge: async () => allowed,
		});
		const challenge = verifier.createChallenge('login');
		const proof = await createProof(challenge);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);

		expect(await verifier.verify(proof, 'login')).toBe(false);
		allowed = true;
		expect(await verifier.verify(proof, 'login')).toBe(true);
		expect(await verifier.verify(proof, 'login')).toBe(false);
	});

	test('rejects an invalid WASM proof', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('login');
		const proof = await createProof(challenge);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);

		expect(await verifier.verify({ ...proof, wasmProof: '0'.repeat(64) }, 'login')).toBe(false);
		expect(await verifier.verify(proof, 'login')).toBe(true);
	});

	test('enforces a minimum server-side challenge age', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('login');
		const proof = await createProof(challenge);

		expect(await verifier.verify(proof, 'login')).toBe(false);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS - 1);
		expect(await verifier.verify(proof, 'login')).toBe(false);
		clock.advance(1);
		expect(await verifier.verify(proof, 'login')).toBe(true);
	});

	test('accepts keyboard-only interaction', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('login');
		const proof = await createProof(challenge, {
			...humanSignals,
			pointerMoves: 0,
			pointerDowns: 0,
			keyPresses: 1,
		});
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);

		expect(await verifier.verify(proof, 'login')).toBe(true);
	});

	test('scores human signals and flags low confidence', () => {
		expect(scoreCaptchaSignals(humanSignals)).toBeGreaterThanOrEqual(CAPTCHA_VISUAL_THRESHOLD);
		expect(captchaNeedsVisualCheck(humanSignals)).toBe(false);

		const weakSignals: CaptchaSignals[] = [
			lowConfidenceSignals,
			{ ...humanSignals, headless: true },
			{ ...humanSignals, environment: false },
			{ ...humanSignals, interacted: false },
			{ ...humanSignals, pointerDowns: 0, keyPresses: 0 },
			{ ...humanSignals, elapsedMs: 10 },
			{ ...humanSignals, canvas: false, webgl: false },
		];

		for (const signals of weakSignals) {
			expect(scoreCaptchaSignals(signals)).toBeLessThan(CAPTCHA_VISUAL_THRESHOLD);
			expect(captchaNeedsVisualCheck(signals)).toBe(true);
		}
	});

	test('requires a visual check when confidence is low and accepts the correct click', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('login');
		const proof = await createProof(challenge, lowConfidenceSignals);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);

		expect(await verifier.verify(proof, 'login')).toBe(false);
		expect(await verifier.verify({ ...proof, visualAnswer: { x: 0, y: 0 } }, 'login')).toBe(false);
		expect(await verifier.verify({ ...proof, visualAnswer: { x: -1, y: 0 } }, 'login')).toBe(false);
		expect(
			await verifier.verify({ ...proof, visualAnswer: visualAnswer(challenge) }, 'login'),
		).toBe(true);
	});

	test('does not require the visual check when confidence is high', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('login');
		const proof = await createProof(challenge);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);

		expect(await verifier.verify({ ...proof, visualAnswer: { x: 0, y: 0 } }, 'login')).toBe(true);
	});

	test('rejects tampered, malformed and expired proofs', async () => {
		const clock = createClock();
		const verifier = createVerifier(clock.now);
		const challenge = verifier.createChallenge('login');
		const proof = await createProof(challenge);
		clock.advance(CAPTCHA_MIN_CHALLENGE_AGE_MS);
		const parts = challenge.token.split('.');
		const encoded = parts[0];
		const signature = parts[1];
		if (!encoded || !signature) throw new Error('Malformed test token');

		const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
			challenge: string;
			difficulty: number;
			expiresAt: number;
			purpose: string;
		};
		payload.difficulty = 1;
		const tampered = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${signature}`;

		expect(await verifier.verify({ ...proof, captchaToken: tampered }, 'login')).toBe(false);
		expect(await verifier.verify({ ...proof, captchaNonce: 'nope' }, 'login')).toBe(false);

		clock.advance(120_000);
		expect(await verifier.verify(proof, 'login')).toBe(false);
	});
});
