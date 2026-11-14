<script lang="ts">
	import { onMount } from 'svelte';
	import { Fingerprint, Loader2, Plus, Trash2 } from '@lucide/svelte';
	import type { PasskeyDTO } from '@kuva/shared';
	import { relativeTime } from '@kuva/shared';
	import { auth } from '#lib/auth.svelte.ts';
	import Button from '#lib/components/Button.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { toasts } from '#lib/toasts.svelte.ts';

	let passkeys = $state<PasskeyDTO[]>([]);
	let name = $state('Passkey');
	let loading = $state(true);
	let registering = $state(false);
	let removing = $state<string | null>(null);
	let error = $state('');
	let supported = $state<boolean | null>(null);

	async function load(): Promise<void> {
		loading = true;
		error = '';
		try {
			passkeys = await auth.listPasskeys();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not load passkeys.';
		} finally {
			loading = false;
		}
	}

	async function register(): Promise<void> {
		registering = true;
		error = '';
		try {
			const created = await auth.registerPasskey(name);
			passkeys = [created, ...passkeys];
			toasts.success('Passkey added', `${created.name} can now be used to sign in.`);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not register this passkey.';
		} finally {
			registering = false;
		}
	}

	async function remove(passkey: PasskeyDTO): Promise<void> {
		if (!window.confirm(`Remove “${passkey.name}”? You can register it again later.`)) return;
		removing = passkey.id;
		try {
			await auth.removePasskey(passkey.id);
			passkeys = passkeys.filter((item) => item.id !== passkey.id);
			toasts.success('Passkey removed', `${passkey.name} can no longer be used to sign in.`);
		} catch (cause) {
			toasts.error(
				'Could not remove passkey',
				cause instanceof Error ? cause.message : 'Please try again.',
			);
		} finally {
			removing = null;
		}
	}

	onMount(() => {
		supported = window.isSecureContext && typeof window.PublicKeyCredential !== 'undefined';
		void load();
	});
</script>

<div class="card overflow-hidden">
	<div class="border-b border-white/[0.055] p-5 sm:p-6">
		<div class="flex items-start gap-3">
			<span
				class="border-lavender/20 bg-lavender/8 text-lavender grid size-10 shrink-0 place-items-center rounded-xl border"
			>
				<Fingerprint class="size-4" aria-hidden="true" />
			</span>
			<div>
				<h2 class="text-sm font-semibold">Passkeys</h2>
				<p class="text-subtext0 mt-1 text-[11px] leading-5">
					Sign in without a password using Face ID, Touch ID, Windows Hello or a security key.
					Passkeys are phishing-resistant and stay on your devices.
				</p>
			</div>
		</div>
	</div>

	<div class="p-5 sm:p-6">
		{#if supported === null}
			<div class="text-overlay0 flex items-center gap-2 py-2 text-[10px]">
				<Loader2 class="size-3 animate-spin" aria-hidden="true" /> Checking browser support…
			</div>
		{:else if supported === false}
			<p class="text-overlay0 text-[11px] leading-5">
				This browser does not support passkeys. Try a current version of Safari, Chrome, Edge or
				Firefox over HTTPS.
			</p>
		{:else}
			{#if error}
				<p class="text-red mb-3 text-[11px]" role="alert">{error}</p>
			{/if}
			<div class="flex flex-col gap-2 sm:flex-row sm:items-end">
				<div class="flex-1 space-y-1.5">
					<Label for="passkey-name">Name this passkey</Label>
					<Input
						id="passkey-name"
						bind:value={name}
						maxlength={64}
						placeholder="MacBook, phone, security key…"
					/>
				</div>
				<Button loading={registering} disabled={!name.trim()} onclick={() => void register()}>
					<Plus class="size-3.5" aria-hidden="true" />
					Add passkey
				</Button>
			</div>

			<div class="mt-4 border-t border-white/[0.055] pt-3">
				{#if loading}
					<div class="text-overlay0 flex items-center gap-2 py-2 text-[10px]">
						<Loader2 class="size-3 animate-spin" aria-hidden="true" /> Loading passkeys…
					</div>
				{:else if passkeys.length === 0}
					<p class="text-overlay0 py-2 text-[10.5px]">No passkeys registered yet.</p>
				{:else}
					<ul class="divide-y divide-white/[0.045]">
						{#each passkeys as passkey (passkey.id)}
							<li class="flex items-center gap-3 py-2.5">
								<span
									class="bg-surface0/50 text-overlay0 grid size-8 place-items-center rounded-lg"
								>
									<Fingerprint class="size-3.5" aria-hidden="true" />
								</span>
								<div class="min-w-0 flex-1">
									<p class="truncate text-[11.5px] font-medium">{passkey.name}</p>
									<p class="text-overlay0 mt-0.5 text-[9.5px]">
										{passkey.deviceType === 'multiDevice' ? 'Synced passkey' : 'Device passkey'} · added
										{relativeTime(passkey.createdAt)}{passkey.lastUsedAt
											? ` · last used ${relativeTime(passkey.lastUsedAt)}`
											: ''}
									</p>
								</div>
								<button
									type="button"
									class="text-overlay0 hover:text-red rounded p-1.5 transition-colors"
									aria-label={`Remove ${passkey.name}`}
									disabled={removing === passkey.id}
									onclick={() => void remove(passkey)}
								>
									<Trash2 class="size-3.5" />
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	</div>
</div>
