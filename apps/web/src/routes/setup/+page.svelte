<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { Check, Eye, EyeOff, ShieldCheck } from '@lucide/svelte';
	import {
		DEFAULT_INSTANCE_SETTINGS,
		normalizeHttpOrigin,
		type InstanceSettingsDTO,
	} from '@kuva/shared';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import { auth } from '#lib/auth.svelte.ts';
	import Button from '#lib/components/Button.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import InstanceAppearanceFields from '#lib/components/InstanceAppearanceFields.svelte';
	import InstanceCopyFields from '#lib/components/InstanceCopyFields.svelte';
	import InstanceIdentityFields from '#lib/components/InstanceIdentityFields.svelte';
	import InstanceNetworkFields from '#lib/components/InstanceNetworkFields.svelte';
	import InstanceShapeFields from '#lib/components/InstanceShapeFields.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { Separator } from '#lib/components/ui/separator/index.ts';
	import { instance, isHexColor } from '#lib/instance.svelte.ts';

	const steps = [
		{
			id: 'account',
			label: 'Account',
			description: 'Create the first administrator account.',
		},
		{
			id: 'identity',
			label: 'Identity',
			description: 'Choose the name and logo people will see.',
		},
		{
			id: 'appearance',
			label: 'Appearance',
			description: 'Set the palette, type, and corner geometry.',
		},
		{
			id: 'content',
			label: 'Content',
			description: 'Write the public copy and set the address used in links.',
		},
	] as const;

	const colorKeys = ['accentColor', 'backgroundColor', 'surfaceColor', 'textColor'] as const;

	let stepIndex = $state(0);
	let username = $state('');
	let password = $state('');
	let confirmPassword = $state('');
	let showPassword = $state(false);
	let error = $state<string | null>(null);
	let creating = $state(false);
	let saving = $state(false);
	let checking = $state(true);
	let alreadySetUp = $state(false);
	let branding = $state<InstanceSettingsDTO>({ ...DEFAULT_INSTANCE_SETTINGS });

	const step = $derived(steps[stepIndex] ?? steps[0]);
	const isAccount = $derived(stepIndex === 0);
	const isLast = $derived(stepIndex === steps.length - 1);
	const validPublicUrl = $derived(
		!branding.publicUrl?.trim() || normalizeHttpOrigin(branding.publicUrl) !== null,
	);
	const passwordMismatch = $derived(confirmPassword.length > 0 && password !== confirmPassword);
	const accountValid = $derived(
		username.trim().length >= 3 && password.length >= 8 && password === confirmPassword,
	);
	const colorsValid = $derived(colorKeys.every((key) => isHexColor(branding[key])));
	const canContinue = $derived(
		step.id === 'identity'
			? branding.name.trim().length >= 2
			: step.id === 'appearance'
				? colorsValid
				: step.id === 'content'
					? validPublicUrl
					: true,
	);
	const instanceName = $derived(branding.name.trim() || 'Kuva');

	onMount(() => {
		void (async () => {
			const user = await auth.init(true);
			if (user) {
				await goto('/files', { replace: true });
				return;
			}
			const needed = await auth.needsSetup();
			alreadySetUp = !needed;
			checking = false;
		})();
	});

	async function createAdmin(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		error = null;
		if (!accountValid) {
			error = 'Check the username and password.';
			return;
		}
		creating = true;
		try {
			await auth.setup(username.trim(), password, { ...DEFAULT_INSTANCE_SETTINGS });
			password = '';
			confirmPassword = '';
			showPassword = false;
			showStep(1);
		} catch (cause) {
			error = apiErrorMessage(cause, 'Setup failed.');
		} finally {
			creating = false;
		}
	}

	async function submitSettings(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		error = null;
		if (step.id === 'identity' && branding.name.trim().length < 2) {
			error = 'Instance name must be at least 2 characters.';
			return;
		}
		if (step.id === 'appearance' && !colorsValid) return;
		if (step.id === 'content') {
			if (!validPublicUrl) {
				error = 'Enter a full http:// or https:// public origin, without a path.';
				return;
			}
			await finishSetup();
			return;
		}
		showStep(stepIndex + 1);
	}

	function showStep(index: number): void {
		stepIndex = index;
		if (typeof window !== 'undefined') {
			requestAnimationFrame(() => window.scrollTo({ top: 0 }));
		}
	}

	async function finishSetup(): Promise<void> {
		saving = true;
		error = null;
		try {
			const { data, error: requestError } = await getApi().api.admin.instance.patch(branding);
			if (requestError || !data) {
				throw new Error(apiErrorMessage(requestError, 'Could not save instance settings.'));
			}
			instance.apply(data);
			await goto('/files', { replace: true });
		} catch (cause) {
			error = apiErrorMessage(cause, 'Could not save instance settings.');
		} finally {
			saving = false;
		}
	}

	function back(): void {
		error = null;
		if (stepIndex > 1) showStep(stepIndex - 1);
	}

	async function skipSettings(): Promise<void> {
		await instance.load(true).catch(() => {});
		await goto('/files', { replace: true });
	}
</script>

<svelte:head>
	<title>Set up {instanceName}</title>
	<meta
		name="description"
		content={`Create the first administrator account for ${instanceName}.`}
	/>
</svelte:head>

<div class="relative flex min-h-screen flex-col items-center justify-center px-5 py-10">
	<div
		class="pointer-events-none absolute inset-0"
		style="background:radial-gradient(50% 45% at 50% -5%, rgba(201,184,255,.1), transparent 75%)"
	></div>

	<div class={`relative z-10 w-full ${isAccount ? 'max-w-[440px]' : 'max-w-[740px]'}`}>
		<div class="mb-6 flex flex-col items-center text-center">
			<Logo size={34} showWordmark={false} />
			<p class="eyebrow mt-4">{isAccount ? 'First run' : 'Instance setup'}</p>
			<h1 class="heading text-text mt-2 text-[28px]">Set up {instanceName}</h1>
			<p class="text-subtext0 mt-2 max-w-[420px] text-[13px] leading-6">{step.description}</p>
		</div>

		{#if !checking && !alreadySetUp}
			<div class="mb-4">
				<div
					class="flex gap-1.5"
					role="progressbar"
					aria-label={`Setup step ${stepIndex + 1} of ${steps.length}`}
					aria-valuemin={1}
					aria-valuemax={steps.length}
					aria-valuenow={stepIndex + 1}
				>
					{#each steps as item, index (item.id)}
						<span
							class={`h-1 flex-1 rounded-full transition-colors ${
								index <= stepIndex ? 'bg-mauve' : 'bg-white/[0.08]'
							}`}
						></span>
					{/each}
				</div>
				<div class="mt-2 flex items-center justify-between gap-3">
					<p class="eyebrow">Step {stepIndex + 1} of {steps.length} · {step.label}</p>
					{#if !isAccount}
						<button
							type="button"
							class="text-overlay0 hover:text-text cursor-pointer text-[10px] font-medium underline-offset-4 transition-colors hover:underline"
							onclick={skipSettings}
						>
							Skip for now
						</button>
					{/if}
				</div>
				<p class="sr-only" aria-live="polite">
					Step {stepIndex + 1} of {steps.length}: {step.label}
				</p>
			</div>
		{/if}

		<div class="card p-5 sm:p-6">
			{#if checking}
				<div class="space-y-4" aria-busy="true" aria-label="Checking setup state">
					<div class="skeleton h-11 w-full rounded-xl"></div>
					<div class="skeleton h-11 w-full rounded-xl"></div>
				</div>
			{:else if alreadySetUp}
				<div class="py-6 text-center">
					<div
						class="bg-green/10 text-green mx-auto mb-4 grid size-12 place-items-center rounded-full"
					>
						<Check class="size-6" aria-hidden="true" />
					</div>
					<h2 class="text-lg font-semibold tracking-[-0.02em]">Setup is already complete</h2>
					<p class="text-subtext0 mt-1.5 text-[13px]">
						This instance already has an administrator.
					</p>
					<Button class="mt-5 w-full" onclick={() => goto('/login')}>Go to sign in</Button>
				</div>
			{:else if isAccount}
				<form class="space-y-4" onsubmit={createAdmin} novalidate>
					{#if error}
						<div
							class="border-red/25 bg-red/8 text-red rounded-xl border px-3.5 py-3 text-[12px] leading-5"
							role="alert"
						>
							{error}
						</div>
					{/if}

					<div class="space-y-3.5">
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
								placeholder="admin"
								minlength={3}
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
									minlength={8}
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
						{#if passwordMismatch}
							<p class="text-red text-[11px]" role="alert">Passwords do not match.</p>
						{:else}
							<p class="text-overlay0 text-[11px] text-balance">
								Username: 3+ characters · Password: 8+ characters
							</p>
						{/if}
					</div>

					<Button type="submit" class="w-full" loading={creating} disabled={!accountValid}>
						<ShieldCheck class="size-4" aria-hidden="true" />
						Create administrator
					</Button>
				</form>
			{:else}
				<form class="space-y-5" onsubmit={submitSettings} novalidate>
					{#if error}
						<div
							class="border-red/25 bg-red/8 text-red rounded-xl border px-3.5 py-3 text-[12px] leading-5"
							role="alert"
						>
							{error}
						</div>
					{/if}

					{#if step.id === 'identity'}
						<InstanceIdentityFields settings={branding} />
					{:else if step.id === 'appearance'}
						<div class="space-y-5">
							<InstanceAppearanceFields settings={branding} />
							<Separator class="bg-white/[0.055]" />
							<InstanceShapeFields settings={branding} />
						</div>
					{:else}
						<div class="space-y-5">
							<InstanceCopyFields settings={branding} />
							<Separator class="bg-white/[0.055]" />
							<InstanceNetworkFields settings={branding} />
						</div>
					{/if}

					{#if step.id === 'appearance' && !colorsValid}
						<p class="text-red text-[11px]" role="alert">
							Use six-digit hex colors, for example #c9b8ff.
						</p>
					{/if}

					<div class="border-surface1/50 flex items-center justify-between gap-3 border-t pt-4">
						<div>
							{#if stepIndex > 1}
								<Button type="button" variant="secondary" onclick={back}>Back</Button>
							{/if}
						</div>
						<Button type="submit" loading={saving} disabled={!canContinue}>
							{isLast ? 'Finish setup' : 'Continue'}
						</Button>
					</div>
				</form>
			{/if}
		</div>

		<p class="text-overlay0 mt-5 text-center text-[11px] leading-5">
			{instanceName} is self-hosted. Your files and credentials stay on your server.
		</p>
	</div>
</div>
