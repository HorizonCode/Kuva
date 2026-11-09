# `@kuva/captcha`

Self-contained proof-of-work captcha for Kuva. No third-party services, trackers or runtime dependencies.

- `@kuva/captcha/server` — creates signed, expiring challenges and verifies one-time solved proofs.
- `@kuva/captcha/browser` — runs canvas/WebGL/automation checks, collects interaction signals and solves a challenge with the browser's built-in Web Crypto API.
- `@kuva/captcha` — shared types and defaults.

```ts
import { CaptchaVerifier } from '@kuva/captcha/server';

const captcha = new CaptchaVerifier(secret);
const challenge = captcha.createChallenge();
const ok = captcha.verify({ captchaToken, captchaNonce, signals });
```

```ts
import { collectCaptchaSignals, solveCaptchaChallenge } from '@kuva/captcha/browser';

const startedAt = performance.now();
const captchaNonce = await solveCaptchaChallenge(challenge);
const signals = collectCaptchaSignals({ startedAt, pointerMoves, interacted });
```

The verifier rejects proofs that report automation, no real pointer/keyboard interaction, a shortcut under 1.2 seconds, or no working canvas/WebGL renderer. The browser signals are lightweight friction, not a trusted hardware attestation, so keep server-side rate limits in place.

The verifier keeps its consumed-challenge cache in memory. Use one verifier per API process; in a multi-replica deployment each process enforces its own replay cache.
