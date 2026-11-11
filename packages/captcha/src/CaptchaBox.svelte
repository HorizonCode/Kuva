<script lang="ts">
	import type { CaptchaStatus, CaptchaVisualAnswer, CaptchaVisualChallenge } from './index';

	let {
		status = 'idle',
		error = null,
		disabled = false,
		visual = null,
		onverify,
		onvisualanswer,
		class: className = '',
	}: {
		status?: CaptchaStatus;
		error?: string | null;
		disabled?: boolean;
		visual?: CaptchaVisualChallenge | null;
		onverify: () => void;
		onvisualanswer?: (answer: CaptchaVisualAnswer) => void;
		class?: string;
	} = $props();

	let startTime = $state(0);
	let time = $state(0);

	const msToFormat = (ms: number): string => {
		const seconds = Math.floor(ms / 1000);
		const milliseconds = ms % 1000;
		if (seconds > 0) {
			return `${seconds}.${Math.floor(milliseconds / 100)}s`;
		}
		return `${milliseconds}ms`;
	};

	$effect(() => {
		if (status === 'checking') {
			startTime = performance.now();
		} else if (status === 'success') {
			time = performance.now() - startTime;
		} else {
			time = 0;
		}
	});

	const title = $derived(
		status === 'checking'
			? 'Checking your browser…'
			: status === 'success'
				? 'Verified'
				: status === 'error'
					? 'Check failed'
					: "I'm human",
	);
	const hint = $derived(
		status === 'checking'
			? visual
				? 'Complete the visual check below.'
				: 'Please wait…'
			: status === 'success'
				? `Success — took ${msToFormat(time)}`
				: status === 'error'
					? (error ?? 'Click to try again')
					: 'Click to verify you are human',
	);
	const announcement = $derived(
		status === 'checking' && visual
			? `Additional visual check required. ${visual.prompt}`
			: status === 'checking'
				? 'Running canvas, WebGL, environment, input and timing checks.'
				: status === 'success'
					? 'Browser checks passed.'
					: status === 'error'
						? `Browser check failed. ${error ?? 'Click to try again.'}`
						: 'Browser check required.',
	);
	const locked = $derived(disabled || status === 'checking' || status === 'success');

	function handleClick(): void {
		if (locked) return;
		onverify();
	}

	function handleVisualClick(event: MouseEvent): void {
		if (!visual || !onvisualanswer) return;
		const target = event.currentTarget;
		if (!(target instanceof HTMLElement)) return;
		const rect = target.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		onvisualanswer({
			x: ((event.clientX - rect.left) / rect.width) * visual.width,
			y: ((event.clientY - rect.top) / rect.height) * visual.height,
		});
	}
</script>

<div class="captcha-shell {className}" data-status={status}>
	<button
		type="button"
		class="captcha-box"
		aria-label={status === 'error'
			? 'Retry browser check'
			: status === 'success'
				? 'Browser check verified'
				: 'Verify you are human'}
		aria-busy={status === 'checking'}
		aria-disabled={locked}
		onclick={handleClick}
	>
		<span class="captcha-check" aria-hidden="true">
			{#if status === 'checking'}
				<span class="captcha-spinner"></span>
			{:else if status === 'success'}
				<svg class="captcha-icon" viewBox="0 0 24 24" fill="none">
					<path
						d="m5 12 4.5 4.5L19 7"
						stroke="currentColor"
						stroke-width="3"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			{:else if status === 'error'}
				<svg class="captcha-icon" viewBox="0 0 24 24" fill="none">
					<path
						d="m6 6 12 12M18 6 6 18"
						stroke="currentColor"
						stroke-width="2.6"
						stroke-linecap="round"
					/>
				</svg>
			{:else}
				<span class="captcha-dot"></span>
			{/if}
		</span>

		<span class="captcha-copy">
			<span class="captcha-title">{title}</span>
			<span class="captcha-hint">{hint}</span>
		</span>

		<span class="captcha-progress" aria-hidden="true">
			<span class="captcha-progress-fill"></span>
		</span>
		<span class="captcha-sheen" aria-hidden="true"></span>
	</button>
	{#if visual && status === 'checking'}
		<div class="captcha-visual" role="group" aria-label="Additional visual check">
			<div class="captcha-visual-copy">
				<span class="captcha-visual-title">One quick visual check</span>
				<span class="captcha-visual-prompt">{visual.prompt}</span>
			</div>
			<button
				type="button"
				class="captcha-visual-target"
				aria-label={visual.prompt}
				onclick={handleVisualClick}
			>
				<img
					class="captcha-visual-image"
					src={visual.image}
					width={visual.width}
					height={visual.height}
					alt=""
					draggable="false"
				/>
			</button>
			<span class="captcha-visual-note">Shown when the browser signals are inconclusive.</span>
		</div>
	{/if}
	<span class="captcha-sr-only" role="status" aria-live="polite">{announcement}</span>
</div>

<style>
	.captcha-shell {
		position: relative;
		animation: captcha-in 420ms var(--ease-out-soft) both;
	}

	.captcha-box {
		position: relative;
		display: flex;
		width: 100%;
		min-height: 64px;
		align-items: center;
		gap: 0.75rem;
		overflow: hidden;
		padding: 0.75rem 0.9rem;
		border: 1px solid rgba(255, 255, 255, 0.075);
		border-radius: 14px;
		background:
			linear-gradient(180deg, rgba(255, 255, 255, 0.025), transparent 46%), rgba(9, 9, 11, 0.3);
		box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.025);
		color: var(--text);
		text-align: left;
		transition:
			border-color 220ms ease,
			background-color 220ms ease,
			box-shadow 240ms ease,
			transform 220ms var(--ease-out-soft);
	}

	.captcha-box:hover:not([aria-disabled='true']) {
		border-color: rgba(201, 184, 255, 0.28);
		background:
			linear-gradient(180deg, rgba(201, 184, 255, 0.045), transparent 46%), rgba(9, 9, 11, 0.32);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.04),
			0 14px 34px -26px rgba(201, 184, 255, 0.5);
		transform: translateY(-1px);
	}

	.captcha-box:active:not([aria-disabled='true']) {
		transform: scale(0.995);
	}

	.captcha-box[aria-disabled='true'] {
		cursor: default;
	}

	.captcha-box:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 3px;
	}

	.captcha-shell[data-status='checking'] .captcha-box {
		border-color: rgba(201, 184, 255, 0.3);
		box-shadow:
			inset 0 1px 0 rgba(255, 255, 255, 0.04),
			0 0 0 1px rgba(201, 184, 255, 0.05),
			0 18px 40px -32px rgba(201, 184, 255, 0.55);
	}

	.captcha-shell[data-status='success'] .captcha-box {
		border-color: rgba(110, 231, 183, 0.26);
		background:
			linear-gradient(180deg, rgba(110, 231, 183, 0.05), transparent 50%), rgba(9, 9, 11, 0.3);
	}

	.captcha-shell[data-status='error'] .captcha-box {
		border-color: rgba(255, 123, 134, 0.3);
		background:
			linear-gradient(180deg, rgba(255, 123, 134, 0.045), transparent 50%), rgba(9, 9, 11, 0.3);
		animation: captcha-shake 420ms var(--ease-out-soft) both;
	}

	.captcha-check {
		position: relative;
		display: grid;
		width: 26px;
		height: 26px;
		flex: none;
		place-items: center;
		border: 1.5px solid rgba(255, 255, 255, 0.16);
		border-radius: 8px;
		background: rgba(9, 9, 11, 0.42);
		color: var(--muted-foreground);
		transition:
			border-color 180ms ease,
			background-color 180ms ease,
			color 180ms ease,
			transform 180ms var(--ease-out-soft),
			box-shadow 180ms ease;
	}

	.captcha-box:hover:not([aria-disabled='true']) .captcha-check {
		border-color: rgba(201, 184, 255, 0.46);
		color: var(--mauve);
		transform: scale(1.06);
	}

	.captcha-icon {
		width: 16px;
		height: 16px;
	}

	.captcha-spinner {
		display: block;
		width: 16px;
		height: 16px;
		border: 2px solid rgba(201, 184, 255, 0.24);
		border-top-color: currentColor;
		border-radius: 999px;
		/* Spinners stay circular regardless of the instance corner shape. */
		corner-shape: round;
		animation: captcha-spin 700ms linear infinite;
		transform-origin: center;
	}

	.captcha-dot {
		width: 7px;
		height: 7px;
		border-radius: 999px;
		background: var(--surface2);
		transition:
			background-color 180ms ease,
			box-shadow 180ms ease,
			transform 180ms var(--ease-spring);
	}

	.captcha-box:hover:not([aria-disabled='true']) .captcha-dot {
		background: var(--mauve);
		box-shadow: 0 0 12px rgba(201, 184, 255, 0.55);
		transform: scale(1.2);
	}

	.captcha-shell[data-status='checking'] .captcha-check {
		border-color: rgba(201, 184, 255, 0.42);
		background: rgba(201, 184, 255, 0.09);
		color: var(--mauve);
	}

	.captcha-shell[data-status='checking'] .captcha-check::after {
		content: '';
		position: absolute;
		inset: -4px;
		border: 1px solid rgba(201, 184, 255, 0.32);
		border-radius: 11px;
		animation: captcha-pulse 1.6s ease-out infinite;
	}

	.captcha-shell[data-status='success'] .captcha-check {
		border-color: rgba(110, 231, 183, 0.45);
		background: rgba(110, 231, 183, 0.11);
		color: var(--green);
		box-shadow: 0 0 18px rgba(110, 231, 183, 0.12);
		animation: captcha-check-pop 440ms var(--ease-spring) both;
	}

	.captcha-shell[data-status='success'] .captcha-check::before {
		content: '';
		position: absolute;
		inset: -6px;
		border: 1px solid rgba(110, 231, 183, 0.32);
		border-radius: 13px;
		animation: captcha-success-ring 700ms var(--ease-out-soft) both;
	}

	.captcha-shell[data-status='error'] .captcha-check {
		border-color: rgba(255, 123, 134, 0.45);
		background: rgba(255, 123, 134, 0.1);
		color: var(--red);
	}

	.captcha-copy {
		display: flex;
		min-width: 0;
		flex: 1;
		flex-direction: column;
		gap: 2px;
	}

	.captcha-title {
		color: var(--text);
		font-size: 12.5px;
		font-weight: 600;
		letter-spacing: -0.01em;
		line-height: 1.35;
		transition: color 180ms ease;
	}

	.captcha-hint {
		display: -webkit-box;
		overflow: hidden;
		color: var(--overlay0);
		font-size: 10.5px;
		line-height: 1.45;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		transition: color 180ms ease;
	}

	.captcha-shell[data-status='success'] .captcha-title {
		color: var(--green);
	}

	.captcha-shell[data-status='success'] .captcha-hint {
		color: rgba(110, 231, 183, 0.62);
	}

	.captcha-shell[data-status='error'] .captcha-title {
		color: var(--red);
	}

	.captcha-shell[data-status='error'] .captcha-hint {
		color: rgba(255, 123, 134, 0.7);
	}

	.captcha-progress {
		position: absolute;
		right: 0;
		bottom: 0;
		left: 0;
		height: 2px;
		overflow: hidden;
		opacity: 0;
		transition: opacity 180ms ease;
	}

	.captcha-shell[data-status='checking'] .captcha-progress,
	.captcha-shell[data-status='success'] .captcha-progress,
	.captcha-shell[data-status='error'] .captcha-progress {
		opacity: 1;
	}

	.captcha-progress-fill {
		position: absolute;
		inset: 0;
		background: linear-gradient(90deg, transparent, var(--mauve), transparent);
		transform: translateX(-100%);
		animation: captcha-scan 1.15s ease-in-out infinite;
	}

	.captcha-shell[data-status='success'] .captcha-progress-fill {
		background: linear-gradient(
			90deg,
			rgba(110, 231, 183, 0),
			var(--green),
			rgba(110, 231, 183, 0)
		);
		animation: none;
		transform: translateX(0);
	}

	.captcha-shell[data-status='error'] .captcha-progress-fill {
		background: linear-gradient(90deg, rgba(255, 123, 134, 0), var(--red), rgba(255, 123, 134, 0));
		animation: none;
		transform: translateX(0);
	}

	.captcha-sheen {
		position: absolute;
		inset: 0;
		background: linear-gradient(
			105deg,
			transparent 30%,
			rgba(255, 255, 255, 0.06) 50%,
			transparent 70%
		);
		pointer-events: none;
		transform: translateX(-130%) skewX(-18deg);
	}

	.captcha-shell[data-status='success'] .captcha-sheen {
		animation: captcha-sheen 850ms var(--ease-out-soft) both;
	}

	.captcha-visual {
		margin-top: 0.6rem;
		padding: 0.85rem;
		border: 1px solid rgba(201, 184, 255, 0.18);
		border-radius: 14px;
		background: rgba(9, 9, 11, 0.32);
		animation: captcha-in 240ms var(--ease-out-soft) both;
	}

	.captcha-visual-copy {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin-bottom: 0.6rem;
	}

	.captcha-visual-title {
		color: var(--text);
		font-size: 11.5px;
		font-weight: 600;
		letter-spacing: -0.01em;
	}

	.captcha-visual-prompt {
		color: var(--overlay0);
		font-size: 10.5px;
	}

	.captcha-visual-target {
		display: block;
		width: 100%;
		padding: 0;
		overflow: hidden;
		border: 0;
		border-radius: 10px;
		background: #0b0b10;
		cursor: crosshair;
	}

	.captcha-visual-target:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 3px;
	}

	.captcha-visual-image {
		display: block;
		width: 100%;
		height: auto;
		user-select: none;
	}

	.captcha-visual-note {
		display: block;
		margin-top: 0.45rem;
		color: var(--overlay0);
		font-size: 9.5px;
		line-height: 1.4;
		opacity: 0.75;
	}

	.captcha-sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		white-space: nowrap;
		border: 0;
		clip: rect(0, 0, 0, 0);
	}

	@keyframes captcha-in {
		from {
			opacity: 0;
			transform: translateY(6px) scale(0.995);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	@keyframes captcha-shake {
		0%,
		100% {
			transform: translateX(0);
		}
		20% {
			transform: translateX(-4px);
		}
		40% {
			transform: translateX(3px);
		}
		60% {
			transform: translateX(-2px);
		}
		80% {
			transform: translateX(1px);
		}
	}

	@keyframes captcha-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@keyframes captcha-pulse {
		0% {
			opacity: 0.65;
			transform: scale(0.92);
		}
		70%,
		100% {
			opacity: 0;
			transform: scale(1.16);
		}
	}

	@keyframes captcha-check-pop {
		0% {
			transform: scale(0.6);
		}
		60% {
			transform: scale(1.12);
		}
		100% {
			transform: scale(1);
		}
	}

	@keyframes captcha-success-ring {
		from {
			opacity: 0.7;
			transform: scale(0.8);
		}
		to {
			opacity: 0;
			transform: scale(1.2);
		}
	}

	@keyframes captcha-scan {
		0% {
			transform: translateX(-100%);
		}
		100% {
			transform: translateX(100%);
		}
	}

	@keyframes captcha-sheen {
		from {
			transform: translateX(-130%) skewX(-18deg);
		}
		to {
			transform: translateX(130%) skewX(-18deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.captcha-shell,
		.captcha-visual,
		.captcha-shell[data-status='error'] .captcha-box,
		.captcha-shell[data-status='checking'] .captcha-check::after,
		.captcha-shell[data-status='success'] .captcha-check,
		.captcha-shell[data-status='success'] .captcha-check::before,
		.captcha-shell[data-status='success'] .captcha-sheen,
		.captcha-progress-fill {
			animation: none !important;
		}

		.captcha-progress-fill {
			opacity: 0.6;
			transform: none;
		}
	}
</style>
