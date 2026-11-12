<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import {
		ArrowRight,
		CalendarClock,
		CloudUpload,
		Code2,
		Download,
		EyeOff,
		FileText,
		HardDrive,
		Image as ImageIcon,
		KeyRound,
		Link2,
		Lock,
		Settings2,
		ShieldCheck,
		Sparkles,
		Timer,
		Zap,
	} from '@lucide/svelte';
	import { MAX_DOWNLOAD_LIMIT, formatBytes, relativeTime, type UploadDTO } from '@kuva/shared';
	import Button from '$lib/components/Button.svelte';
	import MorphText from '$lib/components/MorphText.svelte';
	import CodeEditor from '@kuva/code-editor/CodeEditor.svelte';
	import CodeLanguageSelect from '$lib/components/CodeLanguageSelect.svelte';
	import ManageShareDialog from '$lib/components/ManageShareDialog.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import QuotaBar from '$lib/components/QuotaBar.svelte';
	import UploadDropzone from '$lib/components/UploadDropzone.svelte';
	import UploadQueue from '$lib/components/UploadQueue.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button as UiButton } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { detectCodeLanguage, languageName, type CodeLanguage } from '@kuva/code-editor';
	import { gallery } from '$lib/realtime/gallery.svelte';
	import { consumeShareTarget } from '$lib/share-target';
	import { toasts } from '$lib/toasts.svelte';
	import { viewerPath } from '$lib/upload-links';
	import { instance } from '$lib/instance.svelte';

	type Mode = 'image' | 'file' | 'text' | 'link';

	let mode = $state<Mode>('image');
	let text = $state('');
	let languageChoice = $state('auto');
	let editorLanguage = $state('plaintext');
	let detectedLanguage = $state<CodeLanguage | null>(null);
	let url = $state('');
	let submitting = $state(false);
	let protect = $state(false);
	let sharePassword = $state('');
	let deleteOnRead = $state(false);
	let expireEnabled = $state(false);
	let expiresAt = $state('');
	let downloadLimitEnabled = $state(false);
	let maxDownloads = $state('10');
	let previewDisabled = $state(false);
	let shareDefaultsOpen = $state(false);
	let manageTarget = $state<UploadDTO | null>(null);

	const modes: Array<{ id: Mode; label: string; icon: typeof ImageIcon; hint: string }> = [
		{
			id: 'image',
			label: 'Images',
			icon: ImageIcon,
			hint: 'Drop multiple images at once. Each gets its own link and upload status.',
		},
		{
			id: 'file',
			label: 'Files',
			icon: FileText,
			hint: 'Send any file type with a private download link.',
		},
		{
			id: 'text',
			label: 'Text',
			icon: Code2,
			hint: 'Paste text or code; the language is detected automatically.',
		},
		{
			id: 'link',
			label: 'Links',
			icon: Link2,
			hint: 'Share a destination with a preview before it opens.',
		},
	];

	const kindMeta: Record<Mode, { label: string; icon: typeof ImageIcon; chipClass: string }> = {
		image: {
			label: 'Image',
			icon: ImageIcon,
			chipClass: 'border-mauve/15 bg-mauve/[0.06] text-mauve',
		},
		file: {
			label: 'File',
			icon: FileText,
			chipClass: 'border-yellow/15 bg-yellow/[0.06] text-yellow',
		},
		text: {
			label: 'Text',
			icon: Code2,
			chipClass: 'border-lavender/15 bg-lavender/[0.06] text-lavender',
		},
		link: {
			label: 'Link',
			icon: Link2,
			chipClass: 'border-peach/15 bg-peach/[0.06] text-peach',
		},
	};

	const recent = $derived(gallery.recentUploads);
	const activeMode = $derived(modes.find((item) => item.id === mode) ?? modes[0]!);
	const activeLanguageName = $derived(
		languageChoice === 'auto'
			? (detectedLanguage?.name ?? 'Plain text')
			: languageName(languageChoice),
	);
	const languageSource = $derived(
		languageChoice === 'auto' ? (detectedLanguage ? 'detected' : 'auto') : 'manual',
	);
	const urlHost = $derived.by(() => {
		if (!url.trim()) return null;
		try {
			return new URL(url.trim()).hostname;
		} catch {
			return null;
		}
	});
	const activeShareCount = $derived(
		Number(protect) +
			Number(deleteOnRead) +
			Number(expireEnabled) +
			Number(downloadLimitEnabled) +
			Number(previewDisabled),
	);
	const remainingBytes = $derived(
		gallery.quota ? Math.max(0, gallery.quota.quotaBytes - gallery.quota.usedBytes) : null,
	);

	$effect(() => {
		const source = text;
		const choice = languageChoice;

		if (choice !== 'auto') {
			editorLanguage = choice;
			return;
		}

		if (!source.trim()) {
			detectedLanguage = null;
			editorLanguage = 'plaintext';
			return;
		}

		const timer = window.setTimeout(() => {
			const detected = detectCodeLanguage(source);
			detectedLanguage = detected;
			if (languageChoice === 'auto') editorLanguage = detected?.id ?? 'plaintext';
		}, 180);

		return () => window.clearTimeout(timer);
	});

	function localDateTimeValue(date: Date): string {
		return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
	}

	const minExpiry = localDateTimeValue(new Date(Date.now() + 60_000));
	const passwordValid = $derived(sharePassword.length >= 8 && sharePassword.length <= 200);
	const expiryValid = $derived(
		!expireEnabled ||
			(expiresAt !== '' &&
				!Number.isNaN(new Date(expiresAt).getTime()) &&
				new Date(expiresAt).getTime() > Date.now()),
	);
	const protectionValid = $derived((!protect || passwordValid) && expiryValid);
	const downloadLimitValid = $derived(
		!downloadLimitEnabled ||
			(/^\d+$/.test(maxDownloads) &&
				Number(maxDownloads) >= 1 &&
				Number(maxDownloads) <= MAX_DOWNLOAD_LIMIT),
	);
	const shareOptions = $derived({
		password: protect && passwordValid ? sharePassword : undefined,
		deleteOnRead,
		previewDisabled,
		expiresAt: expireEnabled && expiryValid ? new Date(expiresAt).toISOString() : undefined,
		maxDownloads: downloadLimitEnabled && downloadLimitValid ? Number(maxDownloads) : undefined,
	});

	function toggleProtection(checked: boolean): void {
		protect = checked;
		if (!checked) sharePassword = '';
	}

	function toggleExpiry(checked: boolean): void {
		expireEnabled = checked;
		if (!checked) expiresAt = '';
	}

	function toggleDownloadLimit(checked: boolean): void {
		downloadLimitEnabled = checked;
	}

	const previewDescription = $derived(
		mode === 'link'
			? 'Visitors skip the share page and go straight to the destination.'
			: mode === 'text'
				? 'Visitors skip the paste viewer and download the raw text.'
				: 'Visitors skip the share page and the file downloads immediately.',
	);

	function modeFormatHint(): string {
		if (mode === 'image') return 'PNG, JPEG, GIF, WebP, AVIF';
		if (mode === 'file') return 'Any file type · 25 MiB max · large files resume automatically';
		if (mode === 'text') return 'Plain text or code · 1 MiB max';
		return previewDisabled
			? 'Share link redirects straight to the destination'
			: 'Share link with destination preview';
	}

	async function submitText(): Promise<void> {
		if (!text.trim() || !protectionValid || !downloadLimitValid || submitting) return;
		submitting = true;
		try {
			const ok = await gallery.uploadText(text, shareOptions);
			if (ok) {
				text = '';
				languageChoice = 'auto';
				detectedLanguage = null;
			}
		} finally {
			submitting = false;
		}
	}

	async function submitLink(): Promise<void> {
		if (!url.trim() || !protectionValid || !downloadLimitValid || submitting) return;
		submitting = true;
		try {
			const ok = await gallery.createLink(url.trim(), shareOptions);
			if (ok) url = '';
		} finally {
			submitting = false;
		}
	}

	onMount(() => {
		void gallery.loadRecent();
		if (page.url.searchParams.has('shareError')) {
			toasts.error('Shared files could not be received', 'Pick them from your device instead.');
			history.replaceState(null, '', '/upload');
			return;
		}
		const id = page.url.searchParams.get('share');
		if (!id) return;
		void (async () => {
			try {
				const shared = await consumeShareTarget(id);
				if (!shared) {
					toasts.error(
						'Shared files are no longer available',
						'Pick them from your device instead.',
					);
					return;
				}
				if (shared.files.length > 0) {
					await gallery.uploadFiles(shared.files);
				} else if (shared.url) {
					mode = 'link';
					url = shared.url;
				} else if (shared.text.trim()) {
					mode = 'text';
					text = shared.text;
				} else {
					toasts.error('Nothing to upload', 'The shared item did not include a file, URL or text.');
				}
			} catch {
				toasts.error('Could not receive shared files', 'Pick them from your device instead.');
			} finally {
				history.replaceState(null, '', '/upload');
			}
		})();
	});
</script>

<svelte:head>
	<title>Upload · {instance.settings.name}</title>
	<meta
		name="description"
		content={`Upload images, files, text and links to your ${instance.settings.name} gallery.`}
	/>
</svelte:head>

<div>
	<PageHeader
		eyebrow="Workspace"
		title="New upload"
		description="Bring an image, file, paste or link into your library — each gets its own private link."
	>
		{#snippet actions()}
			<UiButton variant="secondary" href="/gallery" class="shrink-0">
				Open gallery
				<ArrowRight class="size-4" aria-hidden="true" />
			</UiButton>
		{/snippet}
	</PageHeader>

	<section class="hero-panel overflow-hidden" aria-labelledby="upload-stage-title">
		<div
			class="flex flex-col gap-4 border-b border-white/[0.055] p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5"
		>
			<div class="flex min-w-0 items-center gap-3">
				<span
					class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
				>
					<CloudUpload class="size-4" aria-hidden="true" />
				</span>
				<div class="min-w-0">
					<h2
						id="upload-stage-title"
						class="text-text text-[14px] font-semibold tracking-[-0.025em]"
					>
						Choose a source
					</h2>
					<p class="text-overlay0 mt-0.5 truncate text-[10.5px] leading-5">
						{activeMode.hint}
					</p>
				</div>
			</div>

			<div
				class="segmented hide-scrollbar max-w-full self-start overflow-x-auto sm:self-auto"
				aria-label="Upload type"
			>
				{#each modes as item (item.id)}
					{@const Icon = item.icon}
					<button
						type="button"
						class="segment shrink-0"
						data-active={mode === item.id}
						aria-pressed={mode === item.id}
						onclick={() => (mode = item.id)}
					>
						<Icon class="size-3.5" aria-hidden="true" />
						{item.label}
					</button>
				{/each}
			</div>
		</div>

		<div class="p-3 sm:p-5">
			{#if mode === 'image'}
				<UploadDropzone
					kind="image"
					sharePassword={shareOptions.password}
					{deleteOnRead}
					previewDisabled={shareOptions.previewDisabled}
					expiresAt={shareOptions.expiresAt}
					maxDownloads={shareOptions.maxDownloads}
					disabled={!protectionValid || !downloadLimitValid}
				/>
			{:else if mode === 'file'}
				<UploadDropzone
					kind="file"
					sharePassword={shareOptions.password}
					{deleteOnRead}
					previewDisabled={shareOptions.previewDisabled}
					expiresAt={shareOptions.expiresAt}
					maxDownloads={shareOptions.maxDownloads}
					disabled={!protectionValid || !downloadLimitValid}
				/>
			{:else if mode === 'text'}
				<div
					class="bg-crust/25 overflow-hidden rounded-[var(--radius-xl)] border border-white/[0.07]"
				>
					<div
						class="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.055] px-4 py-3"
					>
						<div class="flex min-w-0 items-center gap-2.5">
							<span
								class="border-lavender/15 bg-lavender/[0.06] text-lavender grid size-8 shrink-0 place-items-center rounded-lg border"
							>
								<Code2 class="size-3.5" aria-hidden="true" />
							</span>
							<div class="min-w-0">
								<p class="text-text text-[11.5px] font-medium">Paste text or code</p>
								<p class="text-overlay0 mt-0.5 text-[9.5px]">
									Language is detected while you type.
								</p>
							</div>
						</div>
						<div class="flex min-w-0 items-center gap-2">
							<span
								class="text-overlay0 hidden max-w-44 items-center gap-1.5 truncate rounded-full border border-white/[0.06] bg-white/[0.025] px-2 py-1 text-[9px] sm:inline-flex"
							>
								<span class="text-subtext0 truncate">{activeLanguageName}</span>
								<span class="text-overlay0/70">·</span>
								<span class="capitalize">{languageSource}</span>
							</span>
							<CodeLanguageSelect bind:value={languageChoice} />
						</div>
					</div>

					<CodeEditor
						bind:value={text}
						language={editorLanguage}
						height="clamp(300px, 42vh, 440px)"
						ariaLabel="Paste content"
					/>

					<div
						class="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.055] px-4 py-3"
					>
						<div class="flex items-center gap-2">
							<Badge variant="secondary" class="text-[9px]">1 MiB max</Badge>
							<span class="text-overlay0 text-[10px] tabular-nums">
								{formatBytes(text.length)}
							</span>
						</div>
						<Button
							onclick={submitText}
							loading={submitting}
							disabled={!text.trim() || !protectionValid || !downloadLimitValid || submitting}
						>
							<FileText class="size-4" aria-hidden="true" />
							Create paste
						</Button>
					</div>
				</div>
			{:else}
				<div class="grid gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
					<div
						class="bg-crust/25 flex flex-col rounded-[var(--radius-xl)] border border-white/[0.07] p-4"
					>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<Label for="share-url">Destination URL</Label>
							{#if urlHost}
								<Badge
									variant="secondary"
									class="max-w-48 truncate font-mono text-[9px] normal-case"
								>
									{urlHost}
								</Badge>
							{/if}
						</div>
						<Input
							id="share-url"
							bind:value={url}
							type="url"
							class="mt-2 h-11 text-[12px]"
							placeholder="https://example.com/a/very/long/link"
							autocomplete="off"
						/>
						<p class="text-overlay0 mt-3 max-w-lg text-[10.5px] leading-5">
							{previewDisabled
								? 'Visitors will be redirected straight to the destination.'
								: 'Create a share link that presents the destination before opening it.'}
						</p>

						{#if urlHost}
							<div
								class="border-mauve/12 bg-mauve/[0.035] text-subtext0 mt-4 flex items-center gap-2 rounded-xl border px-3 py-2.5 text-[10px]"
							>
								<Link2 class="text-mauve size-3.5 shrink-0" aria-hidden="true" />
								<span class="truncate">
									A new share link will point to <span class="text-text">{urlHost}</span>
								</span>
							</div>
						{/if}
					</div>

					<div class="grid gap-3">
						<div
							class="flex flex-col rounded-[var(--radius-xl)] border border-white/[0.07] bg-white/[0.018] p-4"
						>
							<div class="flex items-center gap-2">
								<span
									class="border-lavender/15 bg-lavender/[0.06] text-lavender grid size-8 place-items-center rounded-lg border"
								>
									<Link2 class="size-3.5" aria-hidden="true" />
								</span>
								<p class="text-text text-[11.5px] font-medium">Share link</p>
							</div>
							<p class="text-overlay0 mt-2 flex-1 text-[10px] leading-5">
								{previewDisabled
									? 'Redirects straight to the destination, with a deletion URL included.'
									: 'Previews the destination before the viewer continues, with a deletion URL included.'}
							</p>
							<Button
								size="sm"
								class="mt-3 w-full justify-between"
								onclick={() => void submitLink()}
								loading={submitting}
								disabled={!url.trim() || !protectionValid || !downloadLimitValid || submitting}
							>
								Create share link
								<ArrowRight class="size-3.5" aria-hidden="true" />
							</Button>
						</div>
					</div>
				</div>
			{/if}
		</div>

		<div
			class="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.055] px-4 py-3 sm:px-5"
		>
			<div class="text-overlay0 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[9.5px]">
				<span class="flex items-center gap-1.5">
					<ShieldCheck class="text-green size-3" aria-hidden="true" />
					{modeFormatHint()}
				</span>
				{#if mode === 'image' || mode === 'file'}
					<span class="bg-surface2 size-0.5 rounded-full"></span>
					<span>Multiple files supported</span>
				{:else if mode === 'text'}
					<span class="bg-surface2 size-0.5 rounded-full"></span>
					<span>Shareable with safe download headers</span>
				{:else}
					<span class="bg-surface2 size-0.5 rounded-full"></span>
					<span>Every share link gets a deletion URL</span>
				{/if}
			</div>
			<span class="text-overlay0 flex items-center gap-1.5 text-[9.5px]">
				{#if mode === 'image' || mode === 'file'}
					<kbd class="rounded border border-white/[0.08] bg-white/[0.045] px-1 font-mono text-[9px]"
						>⌘V</kbd
					>
					paste from clipboard
				{:else if mode === 'text'}
					Capacity updates as you paste
				{:else}
					HTTPS destinations recommended
				{/if}
			</span>
		</div>
	</section>

	<section
		class="card mt-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
		aria-labelledby="share-settings-summary-title"
	>
		<div class="flex min-w-0 items-center gap-3">
			<span
				class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-10 shrink-0 place-items-center rounded-xl border"
			>
				<Settings2 class="size-4" aria-hidden="true" />
			</span>
			<div class="min-w-0">
				<div class="flex flex-wrap items-center gap-2">
					<h2
						id="share-settings-summary-title"
						class="text-text text-[12.5px] font-semibold tracking-[-0.02em]"
					>
						Share settings
					</h2>
					<Badge variant="secondary">
						<MorphText
							text={activeShareCount > 0 ? `${activeShareCount} active` : 'No defaults'}
							scale={false}
						/>
					</Badge>
				</div>
				<p class="text-overlay0 mt-1 text-[10px] leading-5">
					Defaults for new uploads. Each uploaded file can be adjusted separately.
				</p>
			</div>
		</div>
		<UiButton
			variant="secondary"
			size="sm"
			class="w-full shrink-0 sm:w-auto"
			onclick={() => (shareDefaultsOpen = true)}
		>
			<Settings2 class="size-3.5" aria-hidden="true" />
			Edit share settings
		</UiButton>
	</section>

	{#if gallery.tasks.length > 0}
		<UploadQueue onmanageshare={(upload) => (manageTarget = upload)} />
	{/if}

	<div class="mt-4">
		<Dialog.Root bind:open={shareDefaultsOpen}>
			<Dialog.Content
				showCloseButton={false}
				class="max-h-[min(90dvh,820px)] w-[calc(100%-1.5rem)] overflow-y-auto p-0 sm:max-w-xl"
			>
				<div
					class="flex items-start justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5"
				>
					<div class="flex items-start gap-3">
						<span
							class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
						>
							<Lock class="size-4" aria-hidden="true" />
						</span>
						<div class="min-w-0">
							<Dialog.Title
								id="share-settings-title"
								class="text-[15px] font-semibold tracking-[-0.02em]"
							>
								Share settings
							</Dialog.Title>
							<Dialog.Description class="text-overlay0 mt-1 text-[10.5px] leading-5">
								Applied to new uploads while enabled. Fine-tune each file after it uploads.
							</Dialog.Description>
						</div>
					</div>
					<Badge variant="secondary">
						<MorphText
							text={activeShareCount > 0 ? `${activeShareCount} active` : 'No defaults'}
							scale={false}
						/>
					</Badge>
				</div>

				<div class="divide-y divide-white/[0.045]">
					<div class="flex items-start gap-3 p-4 sm:px-5">
						<Checkbox
							id="protect-share"
							checked={protect}
							onCheckedChange={(checked) => toggleProtection(checked === true)}
							class="mt-0.5"
							aria-describedby="protect-share-help"
						/>
						<div class="min-w-0 flex-1">
							<Label
								for="protect-share"
								class="flex items-center gap-1.5 text-[11.5px] font-medium"
							>
								<Lock class="text-mauve size-3.5" aria-hidden="true" />
								Password protect
							</Label>
							<p id="protect-share-help" class="text-overlay0 mt-1 text-[10px] leading-5">
								Content is encrypted server-side with AES-256-GCM. Viewers need the password to
								decrypt it.
							</p>
							{#if protect}
								<div class="mt-3 space-y-1.5">
									<Label for="share-password" class="sr-only">Share password</Label>
									<Input
										id="share-password"
										type="password"
										bind:value={sharePassword}
										autocomplete="new-password"
										placeholder="At least 8 characters"
										maxlength={200}
										aria-invalid={sharePassword.length > 0 && !passwordValid}
									/>
									{#if sharePassword.length > 0 && !passwordValid}
										<p class="text-red text-[10px]">Use at least 8 characters.</p>
									{:else}
										<p class="text-overlay0 text-[10px]">
											Share the password separately — it is never stored in plain text.
										</p>
									{/if}
								</div>
							{/if}
						</div>
					</div>

					<div class="flex items-start gap-3 p-4 sm:px-5">
						<Checkbox
							id="delete-on-read"
							checked={deleteOnRead}
							onCheckedChange={(checked) => (deleteOnRead = checked === true)}
							class="mt-0.5"
							aria-describedby="delete-on-read-help"
						/>
						<div>
							<Label
								for="delete-on-read"
								class="flex items-center gap-1.5 text-[11.5px] font-medium"
							>
								<Timer class="text-yellow size-3.5" aria-hidden="true" />
								Delete after first read
							</Label>
							<p id="delete-on-read-help" class="text-overlay0 mt-1 text-[10px] leading-5">
								One-time share: the upload is removed the moment it is opened or downloaded, and
								every link stops working.
							</p>
						</div>
					</div>

					<div class="flex items-start gap-3 p-4 sm:px-5">
						<Checkbox
							id="download-limit"
							checked={downloadLimitEnabled}
							onCheckedChange={(checked) => toggleDownloadLimit(checked === true)}
							class="mt-0.5"
							aria-describedby="download-limit-help"
						/>
						<div class="min-w-0 flex-1">
							<Label
								for="download-limit"
								class="flex items-center gap-1.5 text-[11.5px] font-medium"
							>
								<Download class="text-lavender size-3.5" aria-hidden="true" />
								Download limit
							</Label>
							<p id="download-limit-help" class="text-overlay0 mt-1 text-[10px] leading-5">
								Stop serving this share after a number of downloads. The upload stays in your
								gallery until you delete it.
							</p>
							{#if downloadLimitEnabled}
								<div class="mt-3 space-y-1.5">
									<Label for="share-max-downloads" class="sr-only">Maximum downloads</Label>
									<Input
										id="share-max-downloads"
										type="text"
										inputmode="numeric"
										bind:value={maxDownloads}
										maxlength={7}
										aria-invalid={!downloadLimitValid}
									/>
									{#if !downloadLimitValid}
										<p class="text-red text-[10px]">
											Use a whole number from 1 to {MAX_DOWNLOAD_LIMIT}.
										</p>
									{:else}
										<p class="text-overlay0 text-[10px]">
											Images, files and pastes count each raw download. Links do not have downloads.
										</p>
									{/if}
								</div>
							{/if}
						</div>
					</div>

					<div class="flex items-start gap-3 p-4 sm:px-5">
						<Checkbox
							id="disable-preview"
							checked={previewDisabled}
							onCheckedChange={(checked) => (previewDisabled = checked === true)}
							class="mt-0.5"
							aria-describedby="disable-preview-help"
						/>
						<div>
							<Label
								for="disable-preview"
								class="flex items-center gap-1.5 text-[11.5px] font-medium"
							>
								<EyeOff class="text-peach size-3.5" aria-hidden="true" />
								Disable previews
							</Label>
							<p id="disable-preview-help" class="text-overlay0 mt-1 text-[10px] leading-5">
								{previewDescription} Password and expiry still apply.
							</p>
						</div>
					</div>

					<div class="flex items-start gap-3 p-4 sm:px-5">
						<Checkbox
							id="expire-share"
							checked={expireEnabled}
							onCheckedChange={(checked) => toggleExpiry(checked === true)}
							class="mt-0.5"
							aria-describedby="expire-share-help"
						/>
						<div class="min-w-0 flex-1">
							<Label for="expire-share" class="flex items-center gap-1.5 text-[11.5px] font-medium">
								<CalendarClock class="text-lavender size-3.5" aria-hidden="true" />
								Expire share
							</Label>
							<p id="expire-share-help" class="text-overlay0 mt-1 text-[10px] leading-5">
								Public links stop working at this date and time. The upload stays in your gallery.
							</p>
							{#if expireEnabled}
								<div class="mt-3 space-y-1.5">
									<Label for="share-expiry" class="sr-only">Expiry date and time</Label>
									<Input
										id="share-expiry"
										type="datetime-local"
										bind:value={expiresAt}
										min={minExpiry}
										aria-invalid={expiresAt !== '' && !expiryValid}
									/>
									{#if expiresAt === ''}
										<p class="text-overlay0 text-[10px]">
											Choose when this share should stop working.
										</p>
									{:else if !expiryValid}
										<p class="text-red text-[10px]">Pick a date and time in the future.</p>
									{:else}
										<p class="text-overlay0 text-[10px]">
											Expiry is enforced by the server on every public link.
										</p>
									{/if}
								</div>
							{/if}
						</div>
					</div>
				</div>
				<Dialog.Footer
					class="text-overlay0 flex flex-row items-center justify-between gap-3 border-t border-white/[0.045] px-4 py-3 text-[9.5px] sm:px-5"
				>
					<span class="flex items-center gap-2">
						<ShieldCheck class="text-green size-3 shrink-0" aria-hidden="true" />
						Applied to new uploads only.
					</span>
					<UiButton
						variant="default"
						size="sm"
						class="h-7 px-3 text-[10px]"
						onclick={() => (shareDefaultsOpen = false)}
					>
						Done
					</UiButton>
				</Dialog.Footer>
			</Dialog.Content>
		</Dialog.Root>

		<div class="grid gap-4 sm:grid-cols-2">
			<section class="card p-4 sm:p-5" aria-labelledby="storage-title">
				<div class="flex items-center justify-between gap-3">
					<div class="flex items-center gap-2.5">
						<span
							class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-8 place-items-center rounded-lg border"
						>
							<HardDrive class="size-3.5" aria-hidden="true" />
						</span>
						<div>
							<h2 id="storage-title" class="text-[12px] font-semibold">Capacity</h2>
							<p class="text-overlay0 mt-0.5 text-[9.5px]">Storage available to you</p>
						</div>
					</div>
					<span class="text-overlay0 text-[9.5px] tabular-nums">
						{gallery.quota ? formatBytes(gallery.quota.quotaBytes) : '—'} cap
					</span>
				</div>
				<div class="mt-4">
					<QuotaBar quota={gallery.quota} />
				</div>
				<div class="mt-4 grid grid-cols-2 gap-2">
					<div class="border-surface1/35 bg-surface0/30 rounded-lg border p-2.5">
						<p class="text-overlay0 text-[9px] tracking-wide uppercase">Used</p>
						<p class="mt-1 text-xs font-semibold tabular-nums">
							{gallery.quota ? formatBytes(gallery.quota.usedBytes) : '—'}
						</p>
					</div>
					<div class="border-surface1/35 bg-surface0/30 rounded-lg border p-2.5">
						<p class="text-overlay0 text-[9px] tracking-wide uppercase">Remaining</p>
						<p class="mt-1 text-xs font-semibold tabular-nums">
							{remainingBytes !== null ? formatBytes(remainingBytes) : '—'}
						</p>
					</div>
				</div>
			</section>

			<a
				href="/settings#sharex"
				class="card group flex items-center gap-3 p-4 transition-colors hover:border-white/[0.11]"
			>
				<span
					class="border-lavender/15 bg-lavender/[0.06] text-lavender grid size-9 shrink-0 place-items-center rounded-xl border"
				>
					<KeyRound class="size-4" aria-hidden="true" />
				</span>
				<div class="min-w-0 flex-1">
					<p class="text-text text-[11.5px] font-semibold">ShareX &amp; XerahS</p>
					<p class="text-overlay0 mt-0.5 text-[9.5px]">Four prefilled destinations</p>
				</div>
				<ArrowRight
					class="text-overlay0 group-hover:text-text size-3.5 shrink-0 transition-colors"
					aria-hidden="true"
				/>
			</a>
		</div>
	</div>

	{#if recent.length > 0}
		<section class="mt-6" aria-labelledby="recent-uploads-title">
			<div class="mb-3 flex items-end justify-between gap-3">
				<div>
					<h2 id="recent-uploads-title" class="text-[14px] font-semibold tracking-[-0.025em]">
						Recently uploaded
					</h2>
					<p class="text-overlay0 mt-1 text-[10px]">
						Your {recent.length === 1 ? 'latest upload' : `last ${recent.length} uploads`} across this
						library.
					</p>
				</div>
				<a
					href="/gallery"
					class="text-overlay0 hover:text-text inline-flex shrink-0 items-center gap-1.5 text-[10.5px] font-medium transition-colors"
				>
					Open gallery
					<ArrowRight class="size-3" aria-hidden="true" />
				</a>
			</div>

			<div class="card overflow-hidden">
				<ul class="divide-y divide-white/[0.045]">
					{#each recent as upload (upload.id)}
						{@const meta = kindMeta[upload.kind]}
						{@const Icon = meta.icon}
						<li class="group flex items-center gap-1 px-2">
							<a
								href={viewerPath(upload)}
								class="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 transition-colors hover:bg-white/[0.025]"
							>
								<div
									class="bg-crust relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg border border-white/[0.07]"
								>
									{#if upload.kind === 'image' && upload.status === 'ready' && upload.thumbnailUrl}
										<img
											src={upload.thumbnailUrl}
											alt=""
											class="size-full object-cover"
											loading="lazy"
											decoding="async"
										/>
									{:else}
										<Icon class="text-overlay0 size-4" aria-hidden="true" />
									{/if}
								</div>
								<div class="min-w-0 flex-1">
									<p class="text-text truncate text-[11.5px] font-medium">{upload.name}</p>
									<p class="text-overlay0 mt-0.5 truncate text-[9.5px]">
										{meta.label} · {formatBytes(upload.sizeBytes)} · {relativeTime(
											upload.createdAt,
										)}
									</p>
								</div>
								<div class="flex shrink-0 items-center gap-2">
									{#if upload.passwordProtected}
										<Lock class="text-mauve size-3" aria-label="Password protected" />
									{/if}
									{#if upload.deleteOnRead}
										<Timer class="text-yellow size-3" aria-label="One-time upload" />
									{/if}
									<span class="text-overlay0 hidden font-mono text-[9px] sm:inline"
										>{upload.shortId}</span
									>
									<ArrowRight
										class="text-overlay0 group-hover:text-text size-3 transition-colors"
										aria-hidden="true"
									/>
								</div>
							</a>
							<UiButton
								variant="ghost"
								size="icon-sm"
								class="text-overlay0 hover:text-text mr-1 shrink-0"
								aria-label={`Share settings for ${upload.name}`}
								title="Share settings"
								onclick={() => (manageTarget = upload)}
							>
								<Settings2 class="size-3.5" />
							</UiButton>
						</li>
					{/each}
				</ul>
			</div>
		</section>
	{/if}

	<div
		class="text-overlay0 mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/[0.045] pt-4 text-[9.5px]"
	>
		<span class="flex items-center gap-1.5">
			<ShieldCheck class="text-green size-3" aria-hidden="true" />
			Byte-level validation
		</span>
		<span class="flex items-center gap-1.5">
			<Sparkles class="text-mauve size-3" aria-hidden="true" />
			EXIF stripped automatically
		</span>
		<span class="flex items-center gap-1.5">
			<Zap class="text-yellow size-3" aria-hidden="true" />
			Share link and deletion URL included
		</span>
	</div>

	<ManageShareDialog
		open={manageTarget !== null}
		target={manageTarget}
		onclose={() => (manageTarget = null)}
	/>
</div>
