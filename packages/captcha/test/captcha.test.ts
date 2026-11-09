import { describe, expect, test } from 'bun:test';
import type { CaptchaSignals } from '../src/index';
import { solveCaptchaChallenge } from '../src/browser';
import { CaptchaVerifier } from '../src/server';

const humanSignals: CaptchaSignals = {
	canvas: true,
	webgl: true,
	webdriver: false,
	headless: false,
	interacted: true,
	pointerMoves: 12,
	elapsedMs: 1500,
	cores: 8,
	memoryGb: 8,
	touch: false,
};

function createVerifier(now?: () => number): CaptchaVerifier {
	return new CaptchaVerifier('captcha-test-secret', {
		difficulty: 2,
		ttlMs: 60_000,
		now,
	});
}

describe('captcha', () => {
	test('accepts a solved challenge exactly once', async () => {
		const verifier = createVerifier();
		const challenge = verifier.createChallenge();

		expect(challenge.challenge).toMatch(/^[a-f0-9]{32}$/);
		expect(challenge.difficulty).toBe(2);

		const captchaNonce = await solveCaptchaChallenge(challenge);
		const proof = { captchaToken: challenge.token, captchaNonce, signals: humanSignals };
		expect(verifier.verify(proof)).toBe(true);
		expect(verifier.verify(proof)).toBe(false);
	});

	test('rejects automation, missing interaction and shortcuts', async () => {
		const verifier = createVerifier();
		const challenge = verifier.createChallenge();
		const captchaNonce = await solveCaptchaChallenge(challenge);
		const proof = { captchaToken: challenge.token, captchaNonce, signals: humanSignals };

		expect(verifier.verify({ ...proof, signals: { ...humanSignals, webdriver: true } })).toBe(
			false,
		);
		expect(verifier.verify({ ...proof, signals: { ...humanSignals, headless: true } })).toBe(false);
		expect(verifier.verify({ ...proof, signals: { ...humanSignals, interacted: false } })).toBe(
			false,
		);
		expect(verifier.verify({ ...proof, signals: { ...humanSignals, elapsedMs: 10 } })).toBe(false);
		expect(
			verifier.verify({ ...proof, signals: { ...humanSignals, canvas: false, webgl: false } }),
		).toBe(false);
		expect(verifier.verify(proof)).toBe(true);
	});

	test('rejects tampered, malformed and expired proofs', async () => {
		let now = 1_000_000;
		const verifier = createVerifier(() => now);
		const challenge = verifier.createChallenge();
		const captchaNonce = await solveCaptchaChallenge(challenge);
		const parts = challenge.token.split('.');
		const encoded = parts[0];
		const signature = parts[1];
		if (!encoded || !signature) throw new Error('Malformed test token');

		const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
			challenge: string;
			difficulty: number;
			expiresAt: number;
		};
		payload.difficulty = 1;
		const tampered = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${signature}`;

		expect(verifier.verify({ captchaToken: tampered, captchaNonce, signals: humanSignals })).toBe(
			false,
		);
		expect(
			verifier.verify({
				captchaToken: challenge.token,
				captchaNonce: 'nope',
				signals: humanSignals,
			}),
		).toBe(false);

		now += 120_000;
		expect(
			verifier.verify({ captchaToken: challenge.token, captchaNonce, signals: humanSignals }),
		).toBe(false);
	});
});
