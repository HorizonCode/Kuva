<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { KeyRound } from '@lucide/svelte';
	import { auth } from '#lib/auth.svelte.ts';
	import Button from '#lib/components/Button.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import Logo from '#lib/components/Logo.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { instance } from '#lib/instance.svelte.ts';

	let checking = $state(true);
	let saving = $state(false);
	let signingOut = $state(false);
	let currentPassword = $state('');
	let newPassword = $state('');
	let confirmPassword = $state('');
	let error = $state<string | null>(null);

	onMount(() => {
		void (async () => {
			const user = await auth.init();
			if (!user) {
				await goto('/login?next=%2Fchange-password', { replace: true });
				return;
			}
			if (!user.mustChangePassword) {
				await goto('/files', { replace: true });
				return;
			}
			checking = false;
		})();
	});

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		error = null;
		if (newPassword !== confirmPassword) {
			error = 'The new passwords do not match.';
			return;
		}
		if (newPassword === currentPassword) {
			error = 'Choose a password that is different from your temporary password.';
			return;
		}
		saving = true;
		try {
			const revoked = await auth.changePassword(currentPassword, newPassword);
			toasts.success(
				'Password changed',
				revoked > 0
					? `${revoked} other ${revoked === 1 ? 'session was' : 'sessions were'} signed out.`
					: 'You are still signed in on this device.',
			);
			await goto('/files', { replace: true });
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not change your password.';
		} finally {
			saving = false;
		}
	}

	async function signOut(): Promise<void> {
		signingOut = true;
		try {
			await auth.logout();
		} catch (cause) {
			signingOut = false;
			error = cause instanceof Error ? cause.message : 'Could not sign out.';
		}
	}
</script>

<svelte:head>
	<title>Choose a new password · {instance.settings.name}</title>
</svelte:head>

<div class="bg-page grid min-h-screen place-items-center px-4 py-10">
	<div class="w-full max-w-[430px]">
		<div class="mb-6 flex justify-center">
			<Logo size={30} />
		</div>

		<div class="card p-5 sm:p-6">
			<div class="flex items-start gap-3">
				<span
					class="border-mauve/20 bg-mauve/8 text-mauve grid size-10 shrink-0 place-items-center rounded-xl border"
				>
					<KeyRound class="size-4" aria-hidden="true" />
				</span>
				<div class="min-w-0">
					<p class="text-overlay0 text-[9px] font-semibold tracking-[0.14em] uppercase">
						Account security
					</p>
					<h1 class="mt-1 text-lg font-semibold tracking-[-0.03em]">Choose a new password</h1>
					<p class="text-subtext0 mt-1 text-[11px] leading-5">
						Your password was set by an administrator. Choose a new one before continuing.
					</p>
				</div>
			</div>

			{#if checking}
				<div class="mt-5 space-y-3" aria-busy="true" aria-label="Checking your session">
					<div class="skeleton h-11 w-full rounded-xl"></div>
					<div class="skeleton h-11 w-full rounded-xl"></div>
					<div class="skeleton h-11 w-full rounded-xl"></div>
					<div class="skeleton h-10 w-full rounded-xl"></div>
				</div>
			{:else}
				<form class="mt-5 space-y-4" onsubmit={submit}>
					<div class="space-y-1.5">
						<Label for="current-password">Current password</Label>
						<Input
							id="current-password"
							type="password"
							bind:value={currentPassword}
							autocomplete="current-password"
							maxlength={200}
							required
						/>
					</div>
					<div class="space-y-1.5">
						<Label for="new-password">New password</Label>
						<Input
							id="new-password"
							type="password"
							bind:value={newPassword}
							autocomplete="new-password"
							minlength={8}
							maxlength={200}
							required
						/>
						<p class="text-overlay0 text-[9.5px] leading-4">Use at least 8 characters.</p>
					</div>
					<div class="space-y-1.5">
						<Label for="confirm-password">Confirm new password</Label>
						<Input
							id="confirm-password"
							type="password"
							bind:value={confirmPassword}
							autocomplete="new-password"
							minlength={8}
							maxlength={200}
							required
						/>
					</div>

					{#if error}
						<p
							class="border-red/20 bg-red/5 text-red rounded-xl border px-3 py-2 text-[11px] leading-5"
							role="alert"
						>
							{error}
						</p>
					{/if}

					<Button
						type="submit"
						class="w-full"
						loading={saving}
						disabled={!currentPassword || newPassword.length < 8 || !confirmPassword}
					>
						Update password
					</Button>
				</form>
			{/if}
		</div>

		{#if !checking && auth.user}
			<div class="mt-4 flex items-center justify-between gap-3 px-1">
				<p class="text-overlay0 text-[10px]">
					Signed in as <span class="text-subtext0 font-medium">{auth.user.username}</span>
				</p>
				<UiButton
					variant="ghost"
					size="sm"
					class="text-overlay0 hover:text-text h-7 px-2 text-[10px]"
					disabled={signingOut || saving}
					onclick={signOut}
				>
					{signingOut ? 'Signing out…' : 'Sign out'}
				</UiButton>
			</div>
		{/if}

		<p class="text-overlay0 mt-3 px-1 text-center text-[10px] leading-5">
			Changing your password signs out every other browser.
		</p>
	</div>
</div>
