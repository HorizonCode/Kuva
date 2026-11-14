<script lang="ts">
	import { KeyRound, ShieldCheck, ShieldOff } from '@lucide/svelte';
	import QRCode from 'qrcode';
	import { auth } from '#lib/auth.svelte.ts';
	import Button from '#lib/components/Button.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { copyText } from '#lib/utils.ts';

	let setupSecret = $state('');
	let qr = $state('');
	let code = $state('');
	let password = $state('');
	let recoveryCodes = $state<string[]>([]);
	let working = $state(false);
	let error = $state('');

	const enabled = $derived(auth.user?.twoFactorEnabled === true);

	async function begin(): Promise<void> {
		working = true;
		error = '';
		try {
			const data = await auth.beginTwoFactorSetup();
			setupSecret = data.secret;
			qr = await QRCode.toDataURL(data.uri, {
				width: 220,
				margin: 1,
				color: { dark: '#1e1e2e', light: '#ffffff' },
			});
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not start setup.';
		} finally {
			working = false;
		}
	}

	async function enable(): Promise<void> {
		working = true;
		error = '';
		try {
			const data = await auth.enableTwoFactor(code.trim());
			recoveryCodes = data.recoveryCodes;
			code = '';
			setupSecret = '';
			qr = '';
		} catch (cause) {
			error =
				cause instanceof Error ? cause.message : 'Could not enable two-factor authentication.';
		} finally {
			working = false;
		}
	}

	async function disable(): Promise<void> {
		working = true;
		error = '';
		try {
			await auth.disableTwoFactor(password, code.trim());
			password = '';
			code = '';
			recoveryCodes = [];
		} catch (cause) {
			error =
				cause instanceof Error ? cause.message : 'Could not disable two-factor authentication.';
		} finally {
			working = false;
		}
	}

	async function copyRecovery(): Promise<void> {
		await copyText(recoveryCodes.join('\n'));
	}
</script>

<div class="card overflow-hidden">
	<div class="border-b border-white/[0.055] p-5 sm:p-6">
		<div class="flex items-start gap-3">
			<span
				class="border-mauve/20 bg-mauve/8 text-mauve grid size-10 shrink-0 place-items-center rounded-xl border"
			>
				<ShieldCheck class="size-4" aria-hidden="true" />
			</span>
			<div>
				<h2 class="text-sm font-semibold">Two-factor authentication</h2>
				<p class="text-subtext0 mt-1 text-[11px] leading-5">
					Protect your account with a time-based code from an authenticator app. Recovery codes are
					shown once when you enable it.
				</p>
			</div>
			<span
				class={enabled
					? 'border-green/25 bg-green/8 text-green ml-auto rounded-md border px-2 py-1 text-[9px] font-semibold uppercase'
					: 'border-surface1/50 text-overlay0 ml-auto rounded-md border px-2 py-1 text-[9px] font-semibold uppercase'}
			>
				<MorphText text={enabled ? 'On' : 'Off'} scale={false} />
			</span>
		</div>
	</div>

	<div class="space-y-4 p-5 sm:p-6">
		{#if error}
			<p class="text-red text-[11px]" role="alert">{error}</p>
		{/if}

		{#if recoveryCodes.length > 0}
			<div class="border-green/20 bg-green/[0.045] rounded-xl border p-4">
				<p class="text-[12px] font-semibold">Save these recovery codes</p>
				<p class="text-subtext0 mt-1 text-[10px] leading-4">
					Each code works once if you lose your authenticator. They will not be shown again.
				</p>
				<div class="mt-3 grid grid-cols-2 gap-1.5 font-mono text-[11px]">
					{#each recoveryCodes as recoveryCode (recoveryCode)}
						<span class="bg-surface0/60 rounded px-2 py-1">{recoveryCode}</span>
					{/each}
				</div>
				<div class="mt-3 flex gap-2">
					<Button variant="secondary" size="sm" onclick={() => void copyRecovery()}
						>Copy codes</Button
					>
					<Button variant="ghost" size="sm" onclick={() => (recoveryCodes = [])}
						>I saved them</Button
					>
				</div>
			</div>
		{:else if enabled}
			<div class="flex flex-col gap-3 sm:flex-row sm:items-end">
				<div class="flex-1 space-y-1.5">
					<Label for="2fa-disable-password">Current password</Label>
					<Input
						id="2fa-disable-password"
						type="password"
						bind:value={password}
						autocomplete="current-password"
					/>
				</div>
				<div class="flex-1 space-y-1.5">
					<Label for="2fa-disable-code">Authenticator or recovery code</Label>
					<Input
						id="2fa-disable-code"
						bind:value={code}
						autocomplete="one-time-code"
						maxlength={64}
					/>
				</div>
				<Button
					variant="danger"
					loading={working}
					disabled={!password || code.trim().length < 6}
					onclick={() => void disable()}
				>
					<ShieldOff class="size-3.5" aria-hidden="true" />
					Disable
				</Button>
			</div>
		{:else if setupSecret}
			<div class="grid gap-5 lg:grid-cols-[220px_1fr] lg:items-start">
				<img
					src={qr}
					alt="Two-factor setup QR code"
					class="rounded-xl bg-white p-2"
					width="220"
					height="220"
				/>
				<div class="space-y-3">
					<p class="text-[11px] leading-5">
						Scan the QR code, or enter this secret manually in your authenticator app.
					</p>
					<code
						class="bg-surface0/60 block rounded-lg px-3 py-2 font-mono text-[11px] tracking-wider break-all"
						>{setupSecret}</code
					>
					<div class="space-y-1.5">
						<Label for="2fa-enable-code">Code from your app</Label>
						<Input
							id="2fa-enable-code"
							bind:value={code}
							autocomplete="one-time-code"
							inputmode="numeric"
							maxlength={6}
						/>
					</div>
					<Button loading={working} disabled={code.trim().length < 6} onclick={() => void enable()}>
						Enable two-factor
					</Button>
				</div>
			</div>
		{:else}
			<Button loading={working} onclick={() => void begin()}>
				<KeyRound class="size-3.5" aria-hidden="true" />
				Set up authenticator
			</Button>
		{/if}
	</div>
</div>
