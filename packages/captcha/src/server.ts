import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { argon2id } from 'hash-wasm';
import {
	CAPTCHA_MIN_CHALLENGE_AGE_MS,
	CAPTCHA_VISUAL_HEIGHT,
	CAPTCHA_VISUAL_VARIANTS,
	CAPTCHA_VISUAL_THRESHOLD,
	CAPTCHA_VISUAL_WIDTH,
	CAPTCHA_WASM_HASH_LENGTH,
	CAPTCHA_WASM_ITERATIONS,
	CAPTCHA_WASM_MEMORY_KIB,
	CAPTCHA_WASM_PROOF_PATTERN,
	MAX_CAPTCHA_INPUT_EVENTS,
	captchaWasmPassword,
	captchaWasmSalt,
	DEFAULT_CAPTCHA_DIFFICULTY,
	DEFAULT_CAPTCHA_TTL_MS,
	MAX_CAPTCHA_TOKEN_LENGTH,
	isCaptchaPurpose,
	isCaptchaVisualVariant,
	scoreCaptchaSignals,
	type CaptchaChallenge,
	type CaptchaProof,
	type CaptchaPurpose,
	type CaptchaSignals,
	type CaptchaVisualAnswer,
	type CaptchaVisualChallenge,
	type CaptchaVisualVariant,
	type CaptchaVerifierOptions,
} from './index';

const CHALLENGE_PATTERN = /^[a-f0-9]{32}$/;
const NONCE_PATTERN = /^\d{1,20}$/;
const SIGNATURE_VERSION = 'kuva-captcha:v2:';
const MAX_TRACKED_DEFAULT = 10_000;
const MAX_POINTER_MOVES = 100_000;
const MAX_ELAPSED_MS = 24 * 60 * 60_000;
const MAX_CORES = 1024;
const MAX_MEMORY_GB = 1024;
const VISUAL_TARGET_RADIUS = 16;
const VISUAL_HIT_RADIUS = 28;
const VISUAL_MARGIN = 28;
const VISUAL_GOLD = '#f9e2af';
const VISUAL_COLORS = [
	{ name: 'pink', hex: '#f5c2e7' },
	{ name: 'blue', hex: '#89b4fa' },
	{ name: 'green', hex: '#a6e3a1' },
	{ name: 'orange', hex: '#fab387' },
	{ name: 'purple', hex: '#cba6f7' },
] as const;

interface CaptchaVisualTarget {
	x: number;
	y: number;
	radius: number;
}

type VisualShapeKind = 'circle' | 'star' | 'triangle';

interface VisualShape {
	x: number;
	y: number;
	radius: number;
	shape: VisualShapeKind;
	color: string;
}

interface VisualPlan {
	target: CaptchaVisualTarget;
	prompt: string;
	shapes: VisualShape[];
}

interface CaptchaPayload {
	challenge: string;
	difficulty: number;
	expiresAt: number;
	purpose: CaptchaPurpose;
	visual: CaptchaVisualTarget;
}

function isPayload(value: unknown): value is CaptchaPayload {
	if (typeof value !== 'object' || value === null) return false;
	const payload = value as Partial<CaptchaPayload>;
	const visual = payload.visual;
	return (
		typeof payload.challenge === 'string' &&
		typeof payload.difficulty === 'number' &&
		Number.isInteger(payload.difficulty) &&
		typeof payload.expiresAt === 'number' &&
		Number.isFinite(payload.expiresAt) &&
		isCaptchaPurpose(payload.purpose) &&
		typeof visual === 'object' &&
		visual !== null &&
		typeof visual.x === 'number' &&
		Number.isFinite(visual.x) &&
		visual.x >= 0 &&
		visual.x <= CAPTCHA_VISUAL_WIDTH &&
		typeof visual.y === 'number' &&
		Number.isFinite(visual.y) &&
		visual.y >= 0 &&
		visual.y <= CAPTCHA_VISUAL_HEIGHT &&
		typeof visual.radius === 'number' &&
		Number.isFinite(visual.radius) &&
		visual.radius > 0 &&
		visual.radius <= 64
	);
}

function isSignals(value: unknown): value is CaptchaSignals {
	if (typeof value !== 'object' || value === null) return false;
	const signals = value as Partial<CaptchaSignals>;
	return (
		typeof signals.canvas === 'boolean' &&
		typeof signals.webgl === 'boolean' &&
		typeof signals.environment === 'boolean' &&
		typeof signals.webdriver === 'boolean' &&
		typeof signals.headless === 'boolean' &&
		typeof signals.interacted === 'boolean' &&
		typeof signals.pointerMoves === 'number' &&
		Number.isInteger(signals.pointerMoves) &&
		signals.pointerMoves >= 0 &&
		signals.pointerMoves <= MAX_POINTER_MOVES &&
		typeof signals.pointerDowns === 'number' &&
		Number.isInteger(signals.pointerDowns) &&
		signals.pointerDowns >= 0 &&
		signals.pointerDowns <= MAX_CAPTCHA_INPUT_EVENTS &&
		typeof signals.keyPresses === 'number' &&
		Number.isInteger(signals.keyPresses) &&
		signals.keyPresses >= 0 &&
		signals.keyPresses <= MAX_CAPTCHA_INPUT_EVENTS &&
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

function isVisualAnswer(value: unknown): value is CaptchaVisualAnswer {
	if (typeof value !== 'object' || value === null) return false;
	const answer = value as Partial<CaptchaVisualAnswer>;
	return (
		typeof answer.x === 'number' &&
		Number.isFinite(answer.x) &&
		answer.x >= 0 &&
		answer.x <= CAPTCHA_VISUAL_WIDTH &&
		typeof answer.y === 'number' &&
		Number.isFinite(answer.y) &&
		answer.y >= 0 &&
		answer.y <= CAPTCHA_VISUAL_HEIGHT
	);
}

function visualAnswerMatches(target: CaptchaVisualTarget, answer: CaptchaVisualAnswer): boolean {
	return Math.hypot(answer.x - target.x, answer.y - target.y) <= VISUAL_HIT_RADIUS;
}

function starPoints(centerX: number, centerY: number, outerRadius: number): string {
	const points: string[] = [];
	const innerRadius = outerRadius * 0.44;
	for (let index = 0; index < 10; index += 1) {
		const angle = -Math.PI / 2 + (index * Math.PI) / 5;
		const radius = index % 2 === 0 ? outerRadius : innerRadius;
		points.push(
			`${(centerX + Math.cos(angle) * radius).toFixed(2)},${(
				centerY +
				Math.sin(angle) * radius
			).toFixed(2)}`,
		);
	}
	return points.join(' ');
}

function trianglePoints(centerX: number, centerY: number, outerRadius: number): string {
	const points: string[] = [];
	for (let index = 0; index < 3; index += 1) {
		const angle = -Math.PI / 2 + (index * 2 * Math.PI) / 3;
		points.push(
			`${(centerX + Math.cos(angle) * outerRadius).toFixed(2)},${(
				centerY +
				Math.sin(angle) * outerRadius
			).toFixed(2)}`,
		);
	}
	return points.join(' ');
}

function createVisualTarget(): CaptchaVisualTarget {
	return {
		x: randomInt(VISUAL_MARGIN, CAPTCHA_VISUAL_WIDTH - VISUAL_MARGIN),
		y: randomInt(VISUAL_MARGIN, CAPTCHA_VISUAL_HEIGHT - VISUAL_MARGIN),
		radius: VISUAL_TARGET_RADIUS,
	};
}

function createDistractor(
	target: CaptchaVisualTarget,
	existing: { x: number; y: number; radius: number }[],
): { x: number; y: number; radius: number } {
	let candidate = { x: VISUAL_MARGIN, y: VISUAL_MARGIN, radius: 11 };
	for (let attempt = 0; attempt < 50; attempt += 1) {
		const radius = randomInt(9, 15);
		const x = randomInt(VISUAL_MARGIN, CAPTCHA_VISUAL_WIDTH - VISUAL_MARGIN);
		const y = randomInt(VISUAL_MARGIN, CAPTCHA_VISUAL_HEIGHT - VISUAL_MARGIN);
		candidate = { x, y, radius };
		if (Math.hypot(x - target.x, y - target.y) < target.radius + radius + 12) continue;
		if (
			existing.some((other) => Math.hypot(x - other.x, y - other.y) < radius + other.radius + 8)
		) {
			continue;
		}
		return candidate;
	}
	return candidate;
}

function renderShape(shape: VisualShape): string {
	const fill = `fill="${shape.color}" opacity="0.92"`;
	if (shape.shape === 'circle') {
		return `<circle cx="${shape.x}" cy="${shape.y}" r="${shape.radius}" ${fill}/>`;
	}
	const points =
		shape.shape === 'star'
			? starPoints(shape.x, shape.y, shape.radius)
			: trianglePoints(shape.x, shape.y, shape.radius);
	return `<polygon points="${points}" ${fill} stroke="#0b0b10" stroke-width="2" stroke-linejoin="round"/>`;
}

function createVisualPlan(variant: CaptchaVisualVariant): VisualPlan {
	const target = createVisualTarget();
	const shapes: VisualShape[] = [];

	if (variant === 'star') {
		shapes.push({ ...target, shape: 'star', color: VISUAL_GOLD });
		for (const color of VISUAL_COLORS) {
			shapes.push({ ...createDistractor(target, shapes), shape: 'circle', color: color.hex });
		}
		return { target, prompt: 'Click the star.', shapes };
	}

	if (variant === 'color-match') {
		const targetColor = VISUAL_COLORS[randomInt(0, VISUAL_COLORS.length)]!;
		shapes.push({ ...target, shape: 'circle', color: targetColor.hex });
		for (const color of VISUAL_COLORS.filter((entry) => entry !== targetColor)) {
			shapes.push({ ...createDistractor(target, shapes), shape: 'circle', color: color.hex });
		}
		return { target, prompt: `Click the ${targetColor.name} circle.`, shapes };
	}

	const distractorColor = VISUAL_COLORS.find((color) => color.name === 'blue') ?? VISUAL_COLORS[0];
	shapes.push({ ...target, shape: 'triangle', color: VISUAL_GOLD });
	for (let index = 0; index < 3; index += 1) {
		shapes.push({
			...createDistractor(target, shapes),
			shape: 'circle',
			color: distractorColor.hex,
		});
	}
	return { target, prompt: 'Click the shape that is different.', shapes };
}

function renderVisualChallenge(plan: VisualPlan): CaptchaVisualChallenge {
	const shapes = plan.shapes.map(renderShape).join('');
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CAPTCHA_VISUAL_WIDTH}" height="${CAPTCHA_VISUAL_HEIGHT}" viewBox="0 0 ${CAPTCHA_VISUAL_WIDTH} ${CAPTCHA_VISUAL_HEIGHT}">
<rect width="100%" height="100%" rx="18" fill="#0b0b10"/>
${shapes}
</svg>`;

	return {
		image: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
		prompt: plan.prompt,
		width: CAPTCHA_VISUAL_WIDTH,
		height: CAPTCHA_VISUAL_HEIGHT,
	};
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
 * per-instance cache of consumed challenges. Pass `consumeChallenge` to use an
 * atomic shared store; every process must use the same signing secret.
 */
export class CaptchaVerifier {
	private readonly secret: string;
	private readonly difficulty: number;
	private readonly ttlMs: number;
	private readonly maxTracked: number;
	private readonly visualVariants: readonly CaptchaVisualVariant[];
	private readonly now: () => number;
	private readonly consumeChallenge: CaptchaVerifierOptions['consumeChallenge'];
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

		const visualVariants = options.visualVariants ?? CAPTCHA_VISUAL_VARIANTS;
		if (visualVariants.length === 0) {
			throw new Error('At least one visual challenge variant is required.');
		}
		if (visualVariants.some((variant) => !isCaptchaVisualVariant(variant))) {
			throw new Error('Unknown captcha visual challenge variant.');
		}

		this.secret = secret;
		this.difficulty = difficulty;
		this.ttlMs = ttlMs;
		this.maxTracked = maxTracked;
		this.visualVariants = [...visualVariants];
		this.now = options.now ?? Date.now;
		this.consumeChallenge = options.consumeChallenge;
	}

	createChallenge(purpose: CaptchaPurpose): CaptchaChallenge {
		if (!isCaptchaPurpose(purpose)) throw new Error('A valid captcha purpose is required.');

		const variant = this.visualVariants[randomInt(0, this.visualVariants.length)]!;
		const visualPlan = createVisualPlan(variant);
		const challenge = randomBytes(16).toString('hex');
		const expiresAt = this.now() + this.ttlMs;
		const encoded = Buffer.from(
			JSON.stringify({
				challenge,
				difficulty: this.difficulty,
				expiresAt,
				purpose,
				visual: visualPlan.target,
			}),
		).toString('base64url');
		return {
			challenge,
			difficulty: this.difficulty,
			purpose,
			token: `${encoded}.${this.sign(encoded)}`,
			visual: renderVisualChallenge(visualPlan),
		};
	}

	async verify(proof: CaptchaProof, purpose: CaptchaPurpose): Promise<boolean> {
		if (!isCaptchaPurpose(purpose)) return false;

		const { captchaToken, captchaNonce, wasmProof, signals, visualAnswer } = proof;
		if (
			typeof captchaToken !== 'string' ||
			typeof captchaNonce !== 'string' ||
			typeof wasmProof !== 'string' ||
			captchaToken.length > MAX_CAPTCHA_TOKEN_LENGTH ||
			!NONCE_PATTERN.test(captchaNonce) ||
			!CAPTCHA_WASM_PROOF_PATTERN.test(wasmProof) ||
			!isSignals(signals)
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
		if (payload.purpose !== purpose) return false;
		if (!CHALLENGE_PATTERN.test(payload.challenge)) return false;

		const issuedAt = payload.expiresAt - this.ttlMs;
		if (issuedAt > now || now - issuedAt < CAPTCHA_MIN_CHALLENGE_AGE_MS) return false;

		if (scoreCaptchaSignals(signals) < CAPTCHA_VISUAL_THRESHOLD) {
			if (!isVisualAnswer(visualAnswer) || !visualAnswerMatches(payload.visual, visualAnswer)) {
				return false;
			}
		}

		if (this.consumed.has(payload.challenge)) return false;

		const digest = createHash('sha256').update(`${payload.challenge}:${captchaNonce}`).digest();
		if (!hasLeadingZeroNibbles(digest, payload.difficulty)) return false;
		if (!(await this.hasValidWasmProof(payload.challenge, wasmProof))) return false;

		this.prune(now);
		if (this.consumeChallenge) {
			const accepted = await this.consumeChallenge(payload.challenge, payload.expiresAt);
			if (!accepted) return false;
		}
		this.consumed.set(payload.challenge, payload.expiresAt);
		return true;
	}

	private async hasValidWasmProof(challenge: string, proof: string): Promise<boolean> {
		const expected = await argon2id({
			password: captchaWasmPassword(challenge),
			salt: captchaWasmSalt(challenge),
			parallelism: 1,
			iterations: CAPTCHA_WASM_ITERATIONS,
			memorySize: CAPTCHA_WASM_MEMORY_KIB,
			hashLength: CAPTCHA_WASM_HASH_LENGTH,
			outputType: 'hex',
		});
		if (typeof expected !== 'string') return false;

		const actualBytes = Buffer.from(proof, 'hex');
		const expectedBytes = Buffer.from(expected, 'hex');
		return (
			actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes)
		);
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
