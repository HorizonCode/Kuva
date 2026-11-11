<script lang="ts">
	import { CalendarClock, Download, EyeOff, KeyRound, Link2, Loader2 } from '@lucide/svelte';
	import { MAX_DOWNLOAD_LIMIT, type UploadDTO } from '@kuva/shared';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Switch } from '$lib/components/ui/switch';
	import { gallery } from '$lib/realtime/gallery.svelte';
	import { toasts } from '$lib/toasts.svelte';

	let {
		open = false,
		target,
		onclose,
	}: {
		open?: boolean;
		target: UploadDTO | null;
		onclose: () => void;
	} = $props();

	let shareEnabled = $state(true);
	let expireEnabled = $state(false);
	let expiresAt = $state('');
	let downloadLimitEnabled = $state(false);
	let maxDownloads = $state('10');
	let previewDisabled = $state(false);
	let newPassword = $state('');
	let currentPassword = $state('');
	let removePassword = $state(false);
	let tags = $state('');
	let saving = $state(false);
	let error = $state('');

	function localDateTimeValue(date: Date): string {
		return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
	}

	const minExpiry = localDateTimeValue(new Date(Date.now() + 60_000));
	const expiryValid = $derived(
		!expireEnabled ||
			(expiresAt !== '' &&
				!Number.isNaN(new Date(expiresAt).getTime()) &&
				new Date(expiresAt).getTime() > Date.now()),
	);
	const passwordValid = $derived(
		removePassword || newPassword === '' || (newPassword.length >= 8 && newPassword.length <= 200),
	);
	const downloadLimitValid = $derived(
		!downloadLimitEnabled ||
			(/^\d+$/.test(maxDownloads) &&
				Number(maxDownloads) >= 1 &&
				Number(maxDownloads) <= MAX_DOWNLOAD_LIMIT),
	);
	const previewDescription = $derived(
		target?.kind === 'link'
			? 'Visitors skip the share page and go straight to the destination.'
			: target?.kind === 'text'
				? 'Visitors skip the paste viewer and download the raw text.'
				: 'Visitors skip the share page and the file downloads immediately.',
	);
	const needsCurrentPassword = $derived(
		target?.passwordProtected === true && (removePassword || newPassword.length > 0),
	);
	const canSave = $derived(
		!saving &&
			expiryValid &&
			passwordValid &&
			downloadLimitValid &&
			(!downloadLimitEnabled || Number(maxDownloads) > (target?.downloads ?? 0)) &&
			(!needsCurrentPassword || currentPassword.length > 0),
	);

	$effect(() => {
		if (!open || !target) return;
		shareEnabled = !target.shareDisabled;
		expireEnabled = target.expiresAt !== null;
		expiresAt = target.expiresAt ? localDateTimeValue(new Date(target.expiresAt)) : '';
		downloadLimitEnabled = target.maxDownloads !== null;
		maxDownloads = target.maxDownloads !== null ? String(target.maxDownloads) : '10';
		previewDisabled = target.previewDisabled;
		newPassword = '';
		currentPassword = '';
		removePassword = false;
		tags = target.tags.join(', ');
		error = '';
	});

	function resetRemoval(): void {
		if (!target?.passwordProtected) removePassword = false;
	}

	async function save(): Promise<void> {
		if (!target || !canSave) return;
		if (!expiryValid) {
			error = 'Choose an expiry in the future, or turn expiry off.';
			return;
		}
		if (!passwordValid) {
			error = 'A new password must be between 8 and 200 characters.';
			return;
		}
		if (!downloadLimitValid) {
			error = `Use a download limit from 1 to ${MAX_DOWNLOAD_LIMIT}.`;
			return;
		}
		if (needsCurrentPassword && !currentPassword) {
			error = 'Enter the current share password.';
			return;
		}

		saving = true;
		error = '';
		const result = await gallery.updateShare(target.id, {
			shareDisabled: !shareEnabled,
			previewDisabled,
			expiresAt: expireEnabled ? new Date(expiresAt).toISOString() : null,
			...(target.kind === 'link'
				? {}
				: { maxDownloads: downloadLimitEnabled ? Number(maxDownloads) : null }),
			...(removePassword
				? { sharePassword: null }
				: newPassword
					? { sharePassword: newPassword }
					: {}),
			...(needsCurrentPassword ? { currentSharePassword: currentPassword } : {}),
			tags: tags
				.split(',')
				.map((tag) => tag.trim())
				.filter(Boolean),
		});
		saving = false;
		if ('error' in result) {
			error = result.error;
			return;
		}
		toasts.success('Share settings saved');
		onclose();
	}
</script>

<Dialog.Root {open} onOpenChange={(value) => !value && onclose()}>
	<Dialog.Content
		class="h-[min(90dvh,860px)] w-[calc(100%-1.5rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-2xl"
	>
		<Dialog.Header class="border-border/70 border-b px-6 py-5 pr-14">
			<div class="flex items-start gap-3">
				<span
					class="bg-primary/10 text-primary mt-0.5 grid size-9 shrink-0 place-items-center rounded-[var(--radius-control-sm)]"
				>
					<Link2 class="size-4" aria-hidden="true" />
				</span>
				<div class="min-w-0">
					<Dialog.Title class="text-[19px] tracking-[-0.03em]">Manage share</Dialog.Title>
					<Dialog.Description class="text-muted-foreground mt-1 text-[12px] leading-5">
						{target
							? `Control the public link, previews, expiry and password for ${target.name}.`
							: 'Control the public link, previews, expiry and password.'}
					</Dialog.Description>
				</div>
			</div>
		</Dialog.Header>

		{#if target}
			<div class="min-h-0 overflow-y-auto px-6 py-5">
				<div class="grid gap-3 md:grid-cols-2">
					<section
						class="border-border/70 bg-muted/25 rounded-[var(--radius-2xl)] border p-4 md:col-span-2"
					>
						<div class="flex items-start gap-3">
							<div class="min-w-0 flex-1">
								<p class="text-foreground text-[12px] font-semibold">Public link</p>
								<p class="text-muted-foreground mt-1 text-[10px] leading-4">
									{shareEnabled
										? 'Anyone with the link can open this share.'
										: 'The link returns not found until you enable it again.'}
								</p>
								<p class="text-muted-foreground/70 mt-2 truncate font-mono text-[9px]">
									{target.pageUrl}
								</p>
							</div>
							<Switch
								bind:checked={shareEnabled}
								class="mt-0.5 self-start"
								aria-label="Enable public link"
							/>
						</div>
					</section>

					<section class="border-border/70 bg-muted/25 rounded-[var(--radius-2xl)] border p-4">
						<div class="flex items-center gap-2">
							<EyeOff class="text-peach size-3.5" aria-hidden="true" />
							<p class="text-foreground text-[12px] font-semibold">Disable previews</p>
						</div>
						<p class="text-muted-foreground mt-1.5 text-[10px] leading-4">
							{previewDescription} Password and expiry still apply.
						</p>
						<div class="mt-3 flex items-center gap-2">
							<Checkbox id="manage-disable-preview" bind:checked={previewDisabled} />
							<Label
								for="manage-disable-preview"
								class="text-muted-foreground text-[11px] font-normal"
							>
								Open as download or redirect
							</Label>
						</div>
					</section>

					<section class="border-border/70 bg-muted/25 rounded-[var(--radius-2xl)] border p-4 md:col-span-2">
						<p class="text-foreground text-[12px] font-semibold">Tags</p>
						<p class="text-muted-foreground mt-1.5 text-[10px] leading-4">Comma-separated tags, up to 12. Tags make filtering the gallery easier.</p>
						<Input class="mt-3" bind:value={tags} placeholder="design, screenshots, work" maxlength={300} />
					</section>

					<section class="border-border/70 bg-muted/25 rounded-[var(--radius-2xl)] border p-4">
						<div class="flex items-center gap-2">
							<CalendarClock class="text-yellow size-3.5" aria-hidden="true" />
							<p class="text-foreground text-[12px] font-semibold">Expiry</p>
						</div>
						<p class="text-muted-foreground mt-1.5 text-[10px] leading-4">
							Choose when this share should stop working. It stays in your gallery.
						</p>
						<div class="mt-3 flex items-center gap-2">
							<Checkbox
								id="manage-expiry"
								bind:checked={expireEnabled}
								onCheckedChange={() => {
									if (!expireEnabled) expiresAt = '';
								}}
							/>
							<Label for="manage-expiry" class="text-muted-foreground text-[11px] font-normal">
								Expire this share
							</Label>
						</div>
						{#if expireEnabled}
							<Input
								type="datetime-local"
								bind:value={expiresAt}
								min={minExpiry}
								class="mt-3"
								aria-label="Expiry date and time"
							/>
						{/if}
					</section>

					{#if target.kind !== 'link'}
						<section class="border-border/70 bg-muted/25 rounded-[var(--radius-2xl)] border p-4">
							<div class="flex items-center gap-2">
								<Download class="text-lavender size-3.5" aria-hidden="true" />
								<p class="text-foreground text-[12px] font-semibold">Download limit</p>
							</div>
							<p class="text-muted-foreground mt-1.5 text-[10px] leading-4">
								Stop serving the share after a lifetime number of downloads. The upload stays in
								your gallery until you delete it. {target.downloads}
								{target.downloads === 1 ? 'download has' : 'downloads have'} been used.
							</p>
							{#if target.maxDownloads !== null && target.downloads >= target.maxDownloads}
								<p
									class="text-destructive border-destructive/20 bg-destructive/5 mt-2 rounded-lg border px-2.5 py-1.5 text-[10px]"
								>
									The download limit is reached. Increase it or turn the limit off to reopen the
									public link.
								</p>
							{/if}
							<div class="mt-3 flex items-center gap-2">
								<Checkbox id="manage-download-limit" bind:checked={downloadLimitEnabled} />
								<Label
									for="manage-download-limit"
									class="text-muted-foreground text-[11px] font-normal"
								>
									Limit downloads
								</Label>
							</div>
							{#if downloadLimitEnabled}
								<Input
									type="text"
									inputmode="numeric"
									bind:value={maxDownloads}
									maxlength={7}
									class="mt-3"
									aria-label="Maximum downloads"
									aria-invalid={!downloadLimitValid}
								/>
								{#if !downloadLimitValid}
									<p class="text-destructive mt-1.5 text-[10px]">
										Use a whole number from 1 to {MAX_DOWNLOAD_LIMIT}.
									</p>
								{:else if Number(maxDownloads) <= target.downloads}
									<p class="text-destructive mt-1.5 text-[10px]">
										Choose a number greater than the {target.downloads} downloads already used.
									</p>
								{/if}
							{/if}
						</section>
					{/if}

					<section
						class="border-border/70 bg-muted/25 rounded-[var(--radius-2xl)] border p-4 md:col-span-2"
					>
						<div class="flex items-center gap-2">
							<KeyRound class="text-mauve size-3.5" aria-hidden="true" />
							<p class="text-foreground text-[12px] font-semibold">Password</p>
						</div>
						{#if target.passwordProtected}
							<p class="text-muted-foreground mt-1.5 text-[10px] leading-4">
								This share is protected. Enter its current password before changing or removing it.
							</p>
							<div class="mt-3 space-y-2">
								<Label
									for="manage-current-password"
									class="text-muted-foreground text-[10px] font-normal"
								>
									Current password
								</Label>
								<Input
									id="manage-current-password"
									type="password"
									bind:value={currentPassword}
									autocomplete="current-password"
									maxlength={200}
									disabled={saving}
								/>
							</div>
							<div class="mt-3 flex items-center gap-2">
								<Checkbox
									id="manage-remove-password"
									bind:checked={removePassword}
									onCheckedChange={resetRemoval}
								/>
								<Label
									for="manage-remove-password"
									class="text-muted-foreground text-[11px] font-normal"
								>
									Remove password
								</Label>
							</div>
							{#if !removePassword}
								<div class="mt-3 space-y-2">
									<Label
										for="manage-new-password"
										class="text-muted-foreground text-[10px] font-normal"
									>
										New password (optional)
									</Label>
									<Input
										id="manage-new-password"
										type="password"
										bind:value={newPassword}
										autocomplete="new-password"
										minlength={8}
										maxlength={200}
										placeholder="Leave blank to keep the current password"
										disabled={saving}
									/>
								</div>
							{/if}
						{:else}
							<p class="text-muted-foreground mt-1.5 text-[10px] leading-4">
								Add a password to encrypt this share. It must be at least 8 characters.
							</p>
							<div class="mt-3 space-y-2">
								<Label
									for="manage-new-password"
									class="text-muted-foreground text-[10px] font-normal"
								>
									New password
								</Label>
								<Input
									id="manage-new-password"
									type="password"
									bind:value={newPassword}
									autocomplete="new-password"
									minlength={8}
									maxlength={200}
									placeholder="At least 8 characters"
									disabled={saving}
								/>
							</div>
						{/if}
					</section>

					{#if error}
						<p
							class="text-destructive border-destructive/20 bg-destructive/5 rounded-xl border px-3 py-2 text-[11px] md:col-span-2"
						>
							{error}
						</p>
					{/if}
				</div>
			</div>

			<Dialog.Footer class="border-border/70 bg-muted/15 border-t px-6 py-4">
				<Button variant="ghost" onclick={onclose} disabled={saving}>Cancel</Button>
				<Button disabled={!canSave || saving} onclick={() => void save()}>
					{#if saving}
						<Loader2 class="size-4 animate-spin" aria-hidden="true" />
						Saving…
					{:else}
						Save changes
					{/if}
				</Button>
			</Dialog.Footer>
		{:else}
			<div class="text-muted-foreground px-6 py-12 text-center text-xs">No share selected.</div>
			<Dialog.Footer class="border-border/70 border-t px-6 py-4">
				<Button variant="outline" onclick={onclose}>Close</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
