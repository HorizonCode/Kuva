<script lang="ts">
	import type {
		CaptchaProof,
		CaptchaPurpose,
		CaptchaStatus,
		CaptchaVisualAnswer,
		CaptchaVisualChallenge,
	} from '@kuva/captcha';
	import CaptchaBox from '@kuva/captcha/CaptchaBox.svelte';
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { Check, Eye, EyeOff, Ticket } from '@lucide/svelte';
	import { auth } from '#lib/auth.svelte.ts';
	import { solveCaptcha } from '#lib/captcha.ts';
	import Button from '#lib/components/Button.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import Logo from '#lib/components/Logo.svelte';
	import { instance } from '#lib/instance.svelte.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { cn } from '#lib/utils.ts';

	let username = $state('');
	let invitationCode = $state('');
	let password = $state('');
	let confirmPassword = $state('');
	let showPassword = $state(false);
	let error = $state<string | null>(null);
	let submitting = $state(false);
	let checkingCode = $state(false);
	let inviteVerified = $state(false);
	let checking = $state(true);
	let captchaStatus = $state<CaptchaStatus>('idle');
	let captchaError = $state<string | null>(null);
	let captchaProof = $state<CaptchaProof | null>(null);
	let captchaVisual = $state<CaptchaVisualChallenge | null>(null);
	let visualResolver: ((answer: CaptchaVisualAnswer | null) => void) | null = null;

	const rules = $derived([
		{ label: 'Username at least 3 characters', met: username.trim().length >= 3 },
		{ label: 'Password at least 8 characters', met: password.length >= 8 },
		{ label: 'Passwords match', met: password.length > 0 && password === confirmPassword },
	]);
	const valid = $derived(rules.every((rule) => rule.met));

	onMount(() => {
		void (async () => {
			const user = await auth.init(true);
			if (user) {
				await goto('/files', { replace: true });
				return;
			}
			if (await auth.needsSetup()) {
				await goto('/setup', { replace: true });
				return;
			}
			checking = false;
		})();
	});

	function cancelVisualCheck(): void {
		const resolve = visualResolver;
		visualResolver = null;
		captchaVisual = null;
		resolve?.(null);
	}

	function resetCaptcha(): void {
		cancelVisualCheck();
		captchaProof = null;
		captchaError = null;
		captchaStatus = 'idle';
	}

	function requestVisualCheck(
		challenge: CaptchaVisualChallenge,
	): Promise<CaptchaVisualAnswer | null> {
		captchaVisual = challenge;
		return new Promise((resolve) => {
			visualResolver = resolve;
		});
	}

	function answerVisualCheck(answer: CaptchaVisualAnswer): void {
		const resolve = visualResolver;
		visualResolver = null;
		captchaVisual = null;
		resolve?.(answer);
	}

	async function runCaptcha(purpose: CaptchaPurpose): Promise<CaptchaProof | null> {
		error = null;
		captchaProof = null;
		captchaError = null;
		captchaStatus = 'checking';
		await tick();
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

		try {
			const proof = await solveCaptcha(purpose, { onVisual: requestVisualCheck });
			captchaProof = proof;
			captchaVisual = null;
			visualResolver = null;
			captchaStatus = 'success';
			return proof;
		} catch (cause) {
			cancelVisualCheck();
			captchaError =
				cause instanceof Error ? cause.message : 'The browser check failed. Please try again.';
			captchaStatus = 'error';
			return null;
		}
	}

	async function submitCode(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (checkingCode || captchaStatus === 'checking') return;
		error = null;
		const code = invitationCode.trim();
		if (!code) {
			error = 'Enter your invitation code to continue.';
			return;
		}

		checkingCode = true;
		try {
			const captcha = captchaProof ?? (await runCaptcha('invitation'));
			if (!captcha) return;
			await auth.verifyInvitation(code, captcha);
			invitationCode = code;
			inviteVerified = true;
			resetCaptcha();
			await tick();
			document.getElementById('username')?.focus();
		} catch (cause) {
			error =
				cause instanceof Error ? cause.message : 'That invitation code could not be verified.';
			resetCaptcha();
		} finally {
			checkingCode = false;
		}
	}

	async function useAnotherCode(): Promise<void> {
		inviteVerified = false;
		error = null;
		resetCaptcha();
		await tick();
		const input = document.querySelector<HTMLInputElement>('#invitation-code');
		input?.focus();
		input?.select();
	}

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (submitting || captchaStatus === 'checking') return;
		error = null;
		if (!inviteVerified) {
			error = 'Verify your invitation code first.';
			return;
		}
		if (!valid) {
			error = 'Please complete every requirement below.';
			return;
		}
		submitting = true;
		try {
			const captcha = captchaProof ?? (await runCaptcha('register'));
			if (!captcha) return;
			await auth.register(username.trim(), password, invitationCode.trim(), captcha);
			await goto('/files', { replace: true });
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Registration failed.';
			resetCaptcha();
		} finally {
			submitting = false;
		}
	}
</script>

<svelte:head>
	<title>Redeem an invitation · {instance.settings.name}</title>
	<meta
		name="description"
		content={`Create your ${instance.settings.name} account with an invitation code from an administrator.`}
	/>
</svelte:head>

<div class="relative flex min-h-screen flex-col items-center justify-center px-5 py-12">
	<div
		class="pointer-events-none absolute inset-0"
		style="background:radial-gradient(50% 45% at 50% -5%, rgba(201,184,255,.1), transparent 75%)"
	></div>

	<div class="relative z-10 w-full max-w-[460px]">
		<div class="mb-8 flex flex-col items-center text-center">
			<Logo size={36} showWordmark={false} />
			<p class="eyebrow mt-5">Invitation only</p>
			<h1 class="heading text-text mt-2 text-[30px]">
				{inviteVerified ? 'Finish your account' : 'Make yourself at home'}
			</h1>
			<p class="text-subtext0 mt-2 max-w-sm text-[13px] leading-6">
				{inviteVerified
					? 'Choose a username and password, then create your account.'
					: 'Enter the single-use invitation code from your administrator to get started.'}
			</p>
		</div>

		<div class="card p-5 sm:p-6">
			{#if checking}
				<div class="space-y-4" aria-busy="true" aria-label="Checking invitation access">
					<div class="skeleton h-11 w-full rounded-xl"></div>
					<div class="skeleton h-11 w-full rounded-xl"></div>
				</div>
			{:else if !inviteVerified}
				<div class="space-y-4">
					{#if error}
						<div
							class="border-red/25 bg-red/8 text-red rounded-xl border px-3.5 py-3 text-[12px] leading-5"
							role="alert"
						>
							{error}
						</div>
					{/if}

					<form class="space-y-4" onsubmit={submitCode} novalidate>
						<div class="space-y-1.5">
							<Label for="invitation-code">Invitation code</Label>
							<div class="relative">
								<Ticket
									class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
									aria-hidden="true"
								/>
								<Input
									id="invitation-code"
									class="h-11 pl-10 font-mono text-[12px]"
									bind:value={invitationCode}
									type="text"
									autocomplete="off"
									autocapitalize="none"
									spellcheck="false"
									maxlength={200}
									placeholder="kuva_invite_…"
									required
									data-autofocus
								/>
							</div>
						</div>

						<CaptchaBox
							status={captchaStatus}
							error={captchaError}
							disabled={checkingCode}
							visual={captchaVisual}
							onverify={() => void runCaptcha('invitation')}
							onvisualanswer={answerVisualCheck}
						/>
						<Button
							type="submit"
							class="mt-1 w-full"
							loading={checkingCode}
							disabled={checkingCode || captchaStatus === 'checking' || !invitationCode.trim()}
						>
							Verify code
						</Button>
					</form>

					<div class="space-y-1.5">
						<p class="text-overlay0 text-center text-[10.5px] leading-5">
							Codes are single-use. Repeated attempts are rate-limited.
						</p>
					</div>
				</div>
			{:else}
				<div class="space-y-4">
					<div
						class="border-green/20 bg-green/8 flex items-center gap-3 rounded-xl border px-3.5 py-3"
					>
						<span
							class="border-green/25 bg-green/10 text-green grid size-7 shrink-0 place-items-center rounded-full border"
						>
							<Check class="size-3.5" aria-hidden="true" />
						</span>
						<div class="min-w-0 flex-1">
							<p class="text-green text-[12px] font-medium">Invitation accepted</p>
							<p class="text-overlay0 mt-0.5 text-[10.5px]">
								Choose your account details to finish.
							</p>
						</div>
						<button
							type="button"
							class="text-mauve hover:text-lavender shrink-0 text-[11px] font-medium transition-colors"
							onclick={useAnotherCode}
						>
							Change
						</button>
					</div>

					{#if error}
						<div
							class="border-red/25 bg-red/8 text-red rounded-xl border px-3.5 py-3 text-[12px] leading-5"
							role="alert"
						>
							{error}
						</div>
					{/if}

					<form class="space-y-4" onsubmit={submit} novalidate>
						<div class="space-y-1.5">
							<Label for="username">Username</Label>
							<Input
								id="username"
								class="h-11"
								bind:value={username}
								type="text"
								autocomplete="username"
								autocapitalize="none"
								spellcheck="false"
								placeholder="your-username"
								required
							/>
						</div>

						<div class="space-y-1.5">
							<Label for="password">Password</Label>
							<div class="relative">
								<Input
									id="password"
									class="h-11 pr-11"
									bind:value={password}
									type={showPassword ? 'text' : 'password'}
									autocomplete="new-password"
									placeholder="At least 8 characters"
									required
								/>
								<UiButton
									variant="ghost"
									size="icon-sm"
									class="absolute top-1/2 right-1.5 -translate-y-1/2"
									aria-label={showPassword ? 'Hide password' : 'Show password'}
									onclick={() => (showPassword = !showPassword)}
								>
									{#if showPassword}
										<EyeOff class="size-4" />
									{:else}
										<Eye class="size-4" />
									{/if}
								</UiButton>
							</div>
						</div>

						<div class="space-y-1.5">
							<Label for="confirm-password">Confirm password</Label>
							<Input
								id="confirm-password"
								class="h-11"
								bind:value={confirmPassword}
								type={showPassword ? 'text' : 'password'}
								autocomplete="new-password"
								placeholder="Repeat your password"
								required
							/>
						</div>

						<ul class="space-y-1.5 pt-1" aria-label="Registration requirements">
							{#each rules as rule (rule.label)}
								<li
									class="flex items-center gap-2 text-[11px] transition-colors"
									class:text-green={rule.met}
									class:text-overlay0={!rule.met}
								>
									<span
										class={cn(
											'grid size-4 place-items-center rounded-full border transition-colors',
											rule.met ? 'border-green/30 bg-green/10' : 'border-surface2',
										)}
									>
										{#if rule.met}
											<Check class="size-2.5" aria-hidden="true" />
										{/if}
									</span>
									{rule.label}
								</li>
							{/each}
						</ul>

						<CaptchaBox
							status={captchaStatus}
							error={captchaError}
							disabled={submitting}
							visual={captchaVisual}
							onverify={() => void runCaptcha('register')}
							onvisualanswer={answerVisualCheck}
						/>
						<Button
							type="submit"
							class="mt-1 w-full"
							loading={submitting}
							disabled={submitting || captchaStatus === 'checking' || !valid}
						>
							Create account
						</Button>
					</form>
				</div>
			{/if}
		</div>

		<p class="text-overlay0 mt-5 text-center text-[11px] leading-5">
			{inviteVerified
				? 'Your invitation is consumed only when your account is created.'
				: 'Invitation codes are single-use and expire automatically.'}
		</p>
		<div class="mt-3 text-center">
			<a
				href="/login"
				class="text-subtext0 hover:text-mauve text-[11px] font-medium transition-colors"
			>
				Already have an account? Sign in
			</a>
		</div>
	</div>
</div>
