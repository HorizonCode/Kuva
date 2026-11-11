# `@kuva/captcha`

Self-contained proof-of-work captcha for Kuva. No third-party services or trackers; the only runtime dependency is a local WebAssembly hash module.

- `@kuva/captcha/server` — creates signed, expiring challenges and verifies one-time solved proofs.
- `@kuva/captcha/browser` — runs canvas/WebGL/environment/automation checks, collects interaction signals and solves a challenge with the browser's built-in Web Crypto API. The shared score helpers decide when the visual fallback is required.
- `@kuva/captcha` — shared types and defaults.

```ts
import { CaptchaVerifier } from '@kuva/captcha/server';

const captcha = new CaptchaVerifier(secret);
const challenge = captcha.createChallenge('login');
const ok = await captcha.verify({ captchaToken, captchaNonce, wasmProof, signals }, 'login');
```

```ts
import {
	collectCaptchaSignals,
	solveCaptchaChallenge,
	solveCaptchaWasm,
} from '@kuva/captcha/browser';

const startedAt = performance.now();
const captchaNonce = await solveCaptchaChallenge(challenge);
const wasmProof = await solveCaptchaWasm(challenge);
const signals = collectCaptchaSignals({
	startedAt,
	pointerMoves,
	pointerDowns,
	keyPresses,
	interacted,
});
```

The browser also computes an Argon2id proof through `hash-wasm`'s WebAssembly module, bound to the signed challenge. The verifier recomputes the same 8 MiB, two-pass hash, so a solved challenge must include a valid WASM proof. This is a memory-hard check, not proof that the client is human.

Challenges are bound to a purpose (`login`, `invitation` or `register`), so a proof minted for one flow cannot be replayed on another. The verifier computes a local 0–1 human-confidence score from canvas/WebGL rendering, environment sanity, pointer/keyboard events, timing and automation flags. A score below `CAPTCHA_VISUAL_THRESHOLD` (0.5) triggers a signed visual fallback chosen at random: click the star, click the named-color circle, or click the shape that is different. The proof must include a click within the signed target's hit area. A low-confidence result therefore does not fail automatically; it gets one visual check instead.

Visual variants are randomized from `star`, `color-match` and `odd-shape`. Pass `visualVariants` to restrict the set:

```ts
const captcha = new CaptchaVerifier(secret, { visualVariants: ['star', 'odd-shape'] });
```

The verifier still rejects a challenge submitted less than 250 ms after it was issued, independent of the elapsed time the client claims, and every challenge is signed and single-use. The browser signals and visual answer are lightweight friction, not a trusted hardware attestation, so keep server-side rate limits in place.

The verifier keeps a fallback cache in memory. Pass `consumeChallenge` to atomically claim each solved challenge in a shared store; Kuva uses Dragonfly so replay protection also holds across API replicas:

```ts
const captcha = new CaptchaVerifier(secret, {
	consumeChallenge: async (challenge, expiresAt) => {
		// Return false when the challenge was already consumed.
		return await store.claim(challenge, expiresAt);
	},
});
```
