<script lang="ts">
	import type {
		CaptchaProof,
		CaptchaStatus,
		CaptchaVisualAnswer,
		CaptchaVisualChallenge,
	} from '@kuva/captcha';
	import CaptchaBox from '@kuva/captcha/CaptchaBox.svelte';
	import type { TwoFactorChallenge } from '@kuva/shared';
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Eye, EyeOff, FileText, Fingerprint, Radio, ShieldCheck } from '@lucide/svelte';
	import { auth } from '#lib/auth.svelte.ts';
	import { solveCaptcha } from '#lib/captcha.ts';
	import Button from '#lib/components/Button.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import Logo from '#lib/components/Logo.svelte';
	import { instance } from '#lib/instance.svelte.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';

	let username = $state('');
	let password = $state('');
	let showPassword = $state(false);
	let error = $state<string | null>(null);
	let submitting = $state(false);
	let checking = $state(true);
	let needsSetup = $state(false);
	let captchaStatus = $state<CaptchaStatus>('idle');
	let captchaError = $state<string | null>(null);
	let captchaProof = $state<CaptchaProof | null>(null);
	let captchaVisual = $state<CaptchaVisualChallenge | null>(null);
	let visualResolver: ((answer: CaptchaVisualAnswer | null) => void) | null = null;
	let challenge = $state<TwoFactorChallenge | null>(null);
	let code = $state('');
	let passkeyLoading = $state(false);
	let passkeySupported = $state(false);

	function nextPath(): string {
		const raw = page.url.searchParams.get('next');
		if (raw && raw.startsWith('/') && !raw.startsWith('//')) return raw;
		return '/files';
	}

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

	async function runCaptcha(): Promise<CaptchaProof | null> {
		error = null;
		captchaProof = null;
		captchaError = null;
		captchaStatus = 'checking';
		await tick();
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

		try {
			const proof = await solveCaptcha('login', { onVisual: requestVisualCheck });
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

	onMount(() => {
		void (async () => {
			const user = await auth.init(true);
			if (user) {
				await goto(user.mustChangePassword ? '/change-password' : nextPath(), {
					replace: true,
				});
				return;
			}
			needsSetup = await auth.needsSetup();
			if (needsSetup) {
				await goto('/setup', { replace: true });
				return;
			}
			passkeySupported =
				window.isSecureContext && typeof window.PublicKeyCredential !== 'undefined';
			checking = false;
		})();
	});

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (submitting || captchaStatus === 'checking') return;
		error = null;
		submitting = true;
		try {
			const captcha = captchaProof ?? (await runCaptcha());
			if (!captcha) return;
			const result = await auth.login(username.trim(), password, captcha);
			if ('twoFactorRequired' in result) {
				challenge = result;
				password = '';
				captchaProof = null;
				captchaStatus = 'idle';
				return;
			}
			await goto(auth.user?.mustChangePassword ? '/change-password' : nextPath(), {
				replace: true,
			});
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Unable to sign in.';
			resetCaptcha();
		} finally {
			submitting = false;
		}
	}

	async function signInWithPasskey(): Promise<void> {
		if (passkeyLoading) return;
		error = null;
		passkeyLoading = true;
		try {
			await auth.loginWithPasskey();
			await goto(auth.user?.mustChangePassword ? '/change-password' : nextPath(), {
				replace: true,
			});
		} catch (cause) {
			const name = cause instanceof DOMException ? cause.name : '';
			error =
				name === 'NotAllowedError'
					? 'No passkey was available, or the request was cancelled.'
					: cause instanceof Error
						? cause.message
						: 'Unable to sign in with a passkey.';
		} finally {
			passkeyLoading = false;
		}
	}

	async function verify(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (!challenge || submitting || code.trim().length < 6) return;
		error = null;
		submitting = true;
		try {
			await auth.verifyTwoFactor(challenge.challengeToken, code.trim());
			await goto(auth.user?.mustChangePassword ? '/change-password' : nextPath(), {
				replace: true,
			});
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Unable to verify that code.';
		} finally {
			submitting = false;
		}
	}
</script>

<svelte:head>
	<title>Sign in · {instance.settings.name}</title>
	<meta
		name="description"
		content={`Sign in to your ${instance.settings.name} hosting workspace.`}
	/>
</svelte:head>

<div class="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
	<section
		class="border-surface1/30 bg-mantle relative hidden overflow-hidden border-r lg:flex lg:flex-col lg:justify-between lg:p-12"
	>
		<div
			class="pointer-events-none absolute inset-0"
			style="background:radial-gradient(60% 55% at 25% 10%, rgba(201,184,255,.13), transparent 70%), radial-gradient(45% 40% at 90% 90%, rgba(185,199,255,.055), transparent 70%)"
		></div>
		<div
			class="pointer-events-none absolute inset-0 opacity-[0.16]"
			style="background-image:linear-gradient(rgba(205,214,244,.14) 1px, transparent 1px), linear-gradient(90deg, rgba(205,214,244,.14) 1px, transparent 1px); background-size:48px 48px; mask-image:radial-gradient(70% 60% at 40% 40%, black, transparent)"
		></div>

		<div class="relative z-10">
			<Logo size={32} />
		</div>

		<div class="relative z-10 max-w-md">
			<p class="eyebrow">A quiet home for everything you share</p>
			<h1 class="heading text-text mt-4 text-[clamp(2.5rem,4.6vw,4.25rem)]">
				{instance.settings.headline}
				<br />
				<span class="text-mauve">{instance.settings.headlineAccent}</span>
			</h1>
			<p class="text-subtext0 mt-5 max-w-sm text-[15px] leading-7">
				{instance.settings.description}
			</p>

			<div class="mt-8 grid gap-2.5">
				{#each [{ icon: ShieldCheck, text: 'Private by default — every upload belongs to you' }, { icon: Radio, text: 'Live updates across every tab and device' }, { icon: FileText, text: 'Images, files, text and links — one private home' }] as item (item.text)}
					{@const Icon = item.icon}
					<div class="text-subtext0 flex items-center gap-3 text-[13px]">
						<span
							class="border-surface1/50 bg-surface0/50 text-mauve grid size-7 place-items-center rounded-lg border"
						>
							<Icon class="size-3.5" aria-hidden="true" />
						</span>
						{item.text}
					</div>
				{/each}
			</div>
		</div>

		<div class="relative z-10 flex items-center gap-3">
			<div class="flex -space-x-1.5" aria-hidden="true">
				{#each ['#c9b8ff', '#b9c7ff', '#ffb59a'] as color (color)}
					<span class="border-mantle size-6 rounded-full border-2" style={`background:${color}`}
					></span>
				{/each}
			</div>
			<p class="text-overlay0 text-[11px]">Self-hosted. Open. Yours.</p>
		</div>
	</section>

	<section class="relative flex flex-col justify-center px-5 py-10 sm:px-10">
		<div class="absolute top-5 left-5 lg:hidden">
			<Logo size={28} />
		</div>
		<div class="mx-auto w-full max-w-[380px]">
			<div class="mb-8">
				<p class="eyebrow">Welcome back</p>
				<h2 class="text-text mt-2 text-[28px] font-semibold tracking-[-0.035em]">
					Sign in to {instance.settings.name}
				</h2>
				<p class="text-subtext0 mt-2 text-[13px] leading-6">
					Sign in, or redeem an invitation code to create your account.
				</p>
			</div>

			{#if checking}
				<div class="space-y-4" aria-busy="true" aria-label="Checking session">
					<div class="skeleton h-11 w-full rounded-xl"></div>
					<div class="skeleton h-11 w-full rounded-xl"></div>
					<div class="skeleton h-11 w-full rounded-xl"></div>
				</div>
			{:else}
				<form class="space-y-4" onsubmit={challenge ? verify : submit} novalidate>
					{#if error}
						<div
							class="border-red/25 bg-red/8 text-red rounded-xl border px-3.5 py-3 text-[12px] leading-5"
							role="alert"
						>
							{error}
						</div>
					{/if}
					{#if challenge}
						<div class="space-y-2">
							<div
								class="border-mauve/20 bg-mauve/8 text-mauve flex items-center gap-2 rounded-xl border px-3.5 py-3 text-[11px] leading-5"
							>
								<ShieldCheck class="size-4 shrink-0" aria-hidden="true" />
								Two-factor authentication is required for this account.
							</div>
							<Label for="two-factor-code">Authenticator or recovery code</Label>
							<Input
								id="two-factor-code"
								class="h-11 font-mono tracking-[0.12em]"
								bind:value={code}
								autocomplete="one-time-code"
								placeholder="123 456"
								maxlength={64}
								data-autofocus
							/>
							<button
								type="button"
								class="text-overlay0 hover:text-text text-[10px] underline-offset-2 hover:underline"
								onclick={() => {
									challenge = null;
									code = '';
									error = null;
								}}
							>
								Use a different account
							</button>
						</div>
					{:else}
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
						<div>
							<div class="mb-1.5 flex items-center justify-between">
								<Label class="mb-0" for="password">Password</Label>
							</div>
							<div class="relative">
								<Input
									id="password"
									class="h-11 pr-11"
									bind:value={password}
									type={showPassword ? 'text' : 'password'}
									autocomplete="current-password"
									placeholder="••••••••"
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
						<CaptchaBox
							status={captchaStatus}
							error={captchaError}
							disabled={submitting}
							visual={captchaVisual}
							onverify={() => void runCaptcha()}
							onvisualanswer={answerVisualCheck}
						/>
					{/if}
					{#if challenge}
						<Button
							type="submit"
							class="w-full"
							loading={submitting}
							disabled={submitting || code.trim().length < 6}
						>
							Verify code
						</Button>
					{:else}
						<Button
							type="submit"
							class="w-full"
							loading={submitting}
							disabled={submitting || captchaStatus === 'checking' || !username || !password}
						>
							Sign in
						</Button>
					{/if}
				</form>

				{#if !challenge && passkeySupported}
					<div class="mt-3">
						<Button
							variant="secondary"
							class="w-full"
							loading={passkeyLoading}
							onclick={() => void signInWithPasskey()}
						>
							<Fingerprint class="size-4" aria-hidden="true" />
							Sign in with a passkey
						</Button>
					</div>
				{/if}

				<div class="mt-6 flex items-center gap-3">
					<div class="bg-surface1/40 h-px flex-1"></div>
					<span class="text-overlay0 text-[10px] tracking-wider uppercase">First time?</span>
					<div class="bg-surface1/40 h-px flex-1"></div>
				</div>
				<p class="text-subtext0 mt-4 text-center text-xs">
					{#if needsSetup}
						This instance needs an administrator.
						<a class="text-mauve hover:text-lavender font-semibold" href="/setup">Run setup</a>
					{:else}
						Ask your administrator for an invite.
						<a class="text-mauve hover:text-lavender font-semibold" href="/register"
							>Redeem an invite</a
						>
					{/if}
				</p>
			{/if}
		</div>
	</section>
</div>
