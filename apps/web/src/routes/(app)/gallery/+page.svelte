<script lang="ts">
	import {
		ArchiveRestore,
		Check,
		Copy,
		Download,
		ExternalLink,
		Eye,
		EyeOff,
		FileText,
		Image as ImageIcon,
		Link2,
		Loader2,
		Lock,
		Search,
		Settings2,
		Share2,
		Timer,
		Trash2,
		Upload,
		X,
	} from '@lucide/svelte';
	import { UPLOAD_SOURCE_LABELS, formatBytes, relativeTime } from '@kuva/shared';
	import type { UploadDTO, UploadKind } from '@kuva/shared';
	import Button from '$lib/components/Button.svelte';
	import CodePreview from '$lib/components/CodePreview.svelte';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import EmptyState from '$lib/components/EmptyState.svelte';
	import GalleryFilePreview from '$lib/components/GalleryFilePreview.svelte';
	import ManageShareDialog from '$lib/components/ManageShareDialog.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import ShareCodeDialog from '$lib/components/ShareCodeDialog.svelte';
	import Sheet from '$lib/components/Sheet.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button as UiButton } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import { gallery, type GalleryFilter } from '$lib/realtime/gallery.svelte';
	import { toasts } from '$lib/toasts.svelte';
	import { viewerPath } from '$lib/upload-links';
	import { cn } from '$lib/utils';
	import { instance } from '$lib/instance.svelte';

	let confirmBulk = $state(false);
	let deleting = $state(false);
	let trashOpen = $state(false);
	let permanentTarget = $state<UploadDTO | null>(null);
	let permanentBusy = $state(false);
	let emptyTrashOpen = $state(false);
	let emptyTrashBusy = $state(false);
	let trashActionId = $state<string | null>(null);
	let shareTarget = $state<UploadDTO | null>(null);
	let manageTarget = $state<UploadDTO | null>(null);
	const shareCodeTarget = $derived(
		shareTarget
			? {
					name: shareTarget.name,
					kind: shareTarget.kind,
					pageUrl: shareTarget.pageUrl,
					rawUrl: shareTarget.rawUrl,
					targetUrl: shareTarget.targetUrl,
				}
			: null,
	);

	const filters: Array<{ id: GalleryFilter; label: string }> = [
		{ id: 'all', label: 'All' },
		{ id: 'image', label: 'Images' },
		{ id: 'files', label: 'Files' },
		{ id: 'link', label: 'Links' },
	];

	const visible = $derived(gallery.filtered);
	const selectedCount = $derived(gallery.selectedIds.length);
	const selectedImages = $derived(
		gallery.selected.filter(
			(upload) =>
				upload.kind === 'image' &&
				upload.status === 'ready' &&
				!upload.passwordProtected &&
				!upload.deleteOnRead &&
				!upload.shareDisabled &&
				!isExpired(upload),
		),
	);
	const allVisibleSelected = $derived(
		visible.length > 0 && visible.every((upload) => gallery.selectedIds.includes(upload.id)),
	);
	const anyUploads = $derived(gallery.uploads.length > 0);

	async function confirmBulkDelete(): Promise<void> {
		deleting = true;
		await gallery.deleteSelected();
		deleting = false;
		confirmBulk = false;
	}

	function openTrash(): void {
		trashOpen = true;
		void gallery.loadTrash();
	}

	async function restoreUpload(id: string): Promise<void> {
		trashActionId = id;
		await gallery.restoreFromTrash(id);
		trashActionId = null;
	}

	async function deleteForever(): Promise<void> {
		const target = permanentTarget;
		if (!target) return;
		permanentBusy = true;
		const deleted = await gallery.deletePermanently(target.id);
		permanentBusy = false;
		if (deleted) permanentTarget = null;
	}

	async function emptyTrash(): Promise<void> {
		emptyTrashBusy = true;
		const emptied = await gallery.emptyTrash();
		emptyTrashBusy = false;
		if (emptied) emptyTrashOpen = false;
	}

	function toggleAll(): void {
		if (allVisibleSelected) gallery.clearSelection();
		else gallery.selectAllVisible();
	}

	async function copySelected(): Promise<void> {
		const links = gallery.selected.map((upload) => upload.url).join('\n');
		if (!links) return;
		toasts.success(
			`${gallery.selected.length} ${gallery.selected.length === 1 ? 'link' : 'links'} copied`,
		);
		await gallery.copyLink(links);
	}

	function imageMarkdown(name: string, url: string): string {
		const safeName = name.replaceAll('[', '\\[').replaceAll(']', '\\]');
		return `![${safeName}](${url})`;
	}

	function copyMarkdown(url: string, name: string): void {
		void gallery.copyLink(imageMarkdown(name, url), 'Markdown copied');
	}

	async function copySelectedMarkdown(): Promise<void> {
		if (selectedImages.length === 0) return;
		const markdown = selectedImages
			.map((upload) => imageMarkdown(upload.name, upload.rawUrl))
			.join('\n');
		await gallery.copyLink(
			markdown,
			`${selectedImages.length} Markdown ${selectedImages.length === 1 ? 'link' : 'links'} copied`,
		);
	}

	function kindBadge(kind: UploadKind): string {
		return kind === 'image'
			? 'Image'
			: kind === 'file'
				? 'File'
				: kind === 'text'
					? 'Text'
					: 'Link';
	}

	function hostOf(upload: UploadDTO): string {
		try {
			return new URL(upload.targetUrl ?? '').hostname;
		} catch {
			return upload.targetUrl ?? '';
		}
	}

	function isExpired(upload: UploadDTO): boolean {
		return upload.expiresAt !== null && new Date(upload.expiresAt).getTime() <= Date.now();
	}
</script>

<svelte:head>
	<title>Gallery · {instance.settings.name}</title>
	<meta
		name="description"
		content={`Your private ${instance.settings.name} library: images, files, pastes and share links.`}
	/>
</svelte:head>

<div>
	<PageHeader
		eyebrow="Your library"
		title="Gallery"
		description="Images, files, text pastes and share links — updating live across your devices."
	>
		{#snippet badge()}
			{#if anyUploads}
				<Badge variant="secondary" class="h-6 px-2.5 text-[10px] tabular-nums">
					{visible.length}{gallery.search || gallery.kindFilter !== 'all'
						? ` / ${gallery.uploads.length}`
						: ''}
				</Badge>
			{/if}
		{/snippet}
		{#snippet actions()}
			<Button variant="secondary" class="shrink-0" onclick={openTrash}>
				<Trash2 class="size-4" aria-hidden="true" />
				Trash
				{#if gallery.trashCount > 0}
					<span class="bg-mauve/15 text-mauve rounded-full px-1.5 py-0.5 text-[9px] tabular-nums">
						{gallery.trashCount}
					</span>
				{/if}
			</Button>
			<Button class="shrink-0" onclick={() => (window.location.href = '/upload')}>
				<Upload class="size-4" aria-hidden="true" />
				Upload
			</Button>
		{/snippet}
	</PageHeader>

	<div class="mt-1 flex flex-col gap-3">
		<div class="segmented hide-scrollbar max-w-full overflow-x-auto">
			{#each filters as filter (filter.id)}
				<button
					type="button"
					class="segment shrink-0"
					data-active={gallery.kindFilter === filter.id}
					aria-pressed={gallery.kindFilter === filter.id}
					onclick={() => (gallery.kindFilter = filter.id)}
				>
					{filter.label}
					<span class="segment-count">{gallery.kindCounts[filter.id]}</span>
				</button>
			{/each}
		</div>

		<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
			<div class="relative w-full sm:max-w-xs">
				<Search
					class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
					aria-hidden="true"
				/>
				<Input
					class="h-10 pr-9 pl-9 text-[12px]"
					type="search"
					placeholder="Search name, short ID or URL…"
					aria-label="Search uploads"
					bind:value={gallery.search}
				/>
				{#if gallery.search}
					<UiButton
						variant="ghost"
						size="icon-sm"
						class="absolute top-1/2 right-1 -translate-y-1/2"
						aria-label="Clear search"
						onclick={() => (gallery.search = '')}
					>
						<X class="size-3.5" />
					</UiButton>
				{/if}
			</div>
			{#if anyUploads}
				<UiButton
					variant="ghost"
					size="sm"
					class="text-overlay0 hover:text-text self-start text-[11px] sm:self-auto"
					onclick={toggleAll}
				>
					{allVisibleSelected ? 'Clear selection' : 'Select all'}
				</UiButton>
			{/if}
		</div>
	</div>

	{#if selectedCount > 0}
		<div
			class="selection-bar glass flex flex-wrap items-center gap-2 rounded-[var(--radius-xl)] border border-white/[0.09] p-2"
			role="region"
			aria-label="Bulk actions"
		>
			<span class="bg-mauve/15 text-mauve grid size-7 place-items-center rounded-lg">
				<Check class="size-3.5" aria-hidden="true" />
			</span>
			<span class="text-text text-[12px] font-medium">{selectedCount} selected</span>
			<span class="text-overlay0 text-[10px]">{formatBytes(gallery.selectedBytes)}</span>
			<div class="ml-auto flex items-center gap-1.5">
				<Button variant="ghost" size="sm" onclick={copySelected}>
					<Copy class="size-3.5" aria-hidden="true" />
					Copy links
				</Button>
				<Button
					variant="ghost"
					size="sm"
					disabled={selectedImages.length === 0}
					onclick={() => void copySelectedMarkdown()}
				>
					<FileText class="size-3.5" aria-hidden="true" />
					Markdown
				</Button>
				<Button variant="danger" size="sm" onclick={() => (confirmBulk = true)}>
					<Trash2 class="size-3.5" aria-hidden="true" />
					Move to trash
				</Button>
				<UiButton
					variant="ghost"
					size="icon-sm"
					aria-label="Clear selection"
					onclick={() => gallery.clearSelection()}
				>
					<X class="size-3.5" />
				</UiButton>
			</div>
		</div>
	{/if}

	<div class={cn('mt-5 transition-[padding] duration-300', selectedCount > 0 && 'pb-44 lg:pb-24')}>
		{#if gallery.error && !anyUploads}
			<Card class="items-center px-6 py-16 text-center">
				<CardContent class="items-center">
					<p class="text-sm font-semibold">Could not load your gallery</p>
					<p class="text-subtext0 mt-1.5 max-w-sm text-xs leading-5">{gallery.error}</p>
					<Button class="mt-2" loading={gallery.loading} onclick={() => void gallery.load(true)}>
						Try again
					</Button>
				</CardContent>
			</Card>
		{:else if !anyUploads}
			<EmptyState
				title="Your gallery is waiting"
				description="Drop a screenshot, upload a file, paste text, or share a link. Everything you host shows up here instantly."
			>
				<UiButton href="/upload">
					<Upload class="size-4" aria-hidden="true" />
					Upload something
				</UiButton>
				<UiButton variant="secondary" href="/settings#sharex">Set up uploaders</UiButton>
			</EmptyState>
		{:else if visible.length === 0}
			<EmptyState
				title="Nothing matches"
				description={gallery.search
					? `Nothing matches “${gallery.search}” in this view. Try another search.`
					: 'You have no uploads of this kind yet.'}
			>
				<Button
					variant="secondary"
					onclick={() => {
						gallery.search = '';
						gallery.kindFilter = 'all';
					}}
				>
					Show everything
				</Button>
			</EmptyState>
		{:else}
			<div class="stagger-grid grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4">
				{#each visible as upload, index (upload.id)}
					{@const selected = gallery.selectedIds.includes(upload.id)}
					<Card
						class={cn(
							'card-lift group relative gap-0 overflow-hidden py-0',
							selected &&
								'border-mauve/45 shadow-[0_0_0_1px_rgba(201,184,255,0.22),0_18px_44px_rgba(0,0,0,0.3)]',
						)}
						style={`animation-delay:${Math.min(index * 35, 280)}ms`}
					>
						<div class="bg-crust relative aspect-[4/3] overflow-hidden">
							<a
								href={viewerPath(upload)}
								class="block size-full"
								aria-label={`View ${upload.name}`}
								tabindex="-1"
							>
								{#if upload.kind === 'image' && upload.status === 'ready' && upload.thumbnailUrl}
									<img
										src={upload.thumbnailUrl}
										alt={upload.name}
										class="size-full object-cover transition-transform duration-300 group-hover:scale-[1.025]"
										loading="lazy"
										decoding="async"
									/>
								{:else if upload.kind === 'file'}
									<GalleryFilePreview {upload} />
								{:else if upload.kind === 'text'}
									{#if upload.passwordProtected || upload.deleteOnRead}
										<div class="bg-surface0/25 grid size-full place-items-center">
											<div class="text-center">
												<div class="flex items-center justify-center gap-2">
													{#if upload.passwordProtected}
														<Lock class="text-mauve size-7" aria-hidden="true" />
													{/if}
													{#if upload.deleteOnRead}
														<Timer class="text-yellow size-7" aria-hidden="true" />
													{/if}
												</div>
												<span
													class="text-subtext0 mt-2 block font-mono text-[9px] tracking-[0.08em] uppercase"
												>
													{#if upload.passwordProtected && upload.deleteOnRead}
														Password protected · one-time
													{:else if upload.passwordProtected}
														Password protected
													{:else}
														One-time
													{/if}
												</span>
											</div>
										</div>
									{:else}
										<div class="bg-mantle size-full overflow-hidden p-3">
											<CodePreview
												code={upload.textPreview ?? ''}
												class="text-subtext0 line-clamp-7 font-mono text-[9px] leading-4 whitespace-pre-wrap"
											/>
										</div>
									{/if}
								{:else if upload.kind === 'link'}
									<div class="grid size-full place-items-center p-4">
										<div class="text-center">
											<Link2 class="text-lavender mx-auto size-7" aria-hidden="true" />
											<p class="text-text mt-2 truncate text-[11px] font-semibold">
												{hostOf(upload)}
											</p>
											<p class="text-overlay0 mt-1 line-clamp-2 text-[9px] break-all">
												{upload.targetUrl}
											</p>
										</div>
									</div>
								{:else if upload.status === 'processing'}
									<div class="skeleton size-full"></div>
								{:else}
									<div class="bg-surface0/40 text-overlay0 grid size-full place-items-center">
										<ImageIcon class="size-8" aria-hidden="true" />
									</div>
								{/if}
							</a>

							<div
								class="from-crust/75 via-crust/0 to-crust/10 pointer-events-none absolute inset-0 bg-gradient-to-t opacity-75"
							></div>

							<Checkbox
								checked={selected}
								onCheckedChange={() => gallery.toggleSelected(upload.id)}
								class={cn(
									'absolute top-2.5 left-2.5 size-6 rounded-md border transition-all duration-150',
									selected
										? 'border-mauve bg-mauve text-crust dark:bg-mauve'
										: 'bg-crust/45 border-white/25 opacity-0 backdrop-blur-sm group-hover:opacity-100 focus-visible:opacity-100',
								)}
								aria-label={`Select ${upload.name}`}
							/>

							{#if upload.status !== 'ready'}
								<Badge
									variant="outline"
									class="border-yellow/20 bg-crust/75 text-yellow absolute top-2.5 right-2.5 gap-1 backdrop-blur-sm"
								>
									{#if upload.status === 'processing'}
										<Loader2 class="size-2.5 animate-spin" aria-hidden="true" />
									{/if}
									{upload.status}
								</Badge>
							{:else if upload.source === 'sharex' || upload.source === 'xerahs'}
								<Badge
									variant="outline"
									class="bg-crust/70 absolute top-2.5 right-2.5 backdrop-blur-sm"
								>
									{UPLOAD_SOURCE_LABELS[upload.source]}
								</Badge>
							{/if}

							<div
								class="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-2.5"
							>
								<span
									class="bg-crust/65 text-subtext0 flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] backdrop-blur-sm"
								>
									{formatBytes(upload.sizeBytes)}
								</span>
								{#if upload.width && upload.height}
									<span
										class="bg-crust/65 text-subtext0 rounded px-1.5 py-0.5 text-[9px] tabular-nums backdrop-blur-sm"
									>
										{upload.width}×{upload.height}
									</span>
								{:else}
									<span
										class="bg-crust/65 text-subtext0 rounded px-1.5 py-0.5 text-[9px] uppercase backdrop-blur-sm"
									>
										{kindBadge(upload.kind)}
									</span>
								{/if}
							</div>

							{#if upload.status === 'ready'}
								<div
									class="absolute top-2.5 right-2.5 flex gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100"
								>
									{#if !upload.shareDisabled && !isExpired(upload)}
										<UiButton
											variant="secondary"
											size="icon-sm"
											class="bg-crust/65 hover:bg-surface1 text-subtext0 hover:text-text border border-white/10 backdrop-blur-sm"
											title="Copy link"
											aria-label={`Copy link for ${upload.name}`}
											onclick={() => void gallery.copyLink(upload.url, 'Link copied')}
										>
											<Copy class="size-3.5" />
										</UiButton>
										<UiButton
											variant="secondary"
											size="icon-sm"
											href={upload.rawUrl}
											class="bg-crust/65 hover:bg-surface1 text-subtext0 hover:text-text border border-white/10 backdrop-blur-sm"
											title="Open"
											aria-label={`Open ${upload.name} in a new tab`}
										>
											<ExternalLink class="size-3.5" />
										</UiButton>
										<UiButton
											variant="secondary"
											size="icon-sm"
											class="bg-crust/65 hover:bg-surface1 text-subtext0 hover:text-text border border-white/10 backdrop-blur-sm"
											title="Share / QR code"
											aria-label={`Share ${upload.name}`}
											onclick={() => (shareTarget = upload)}
										>
											<Share2 class="size-3.5" />
										</UiButton>
									{/if}
									<UiButton
										variant="secondary"
										size="icon-sm"
										class="bg-crust/65 hover:bg-surface1 text-subtext0 hover:text-text border border-white/10 backdrop-blur-sm"
										title="Manage share"
										aria-label={`Manage share for ${upload.name}`}
										onclick={() => (manageTarget = upload)}
									>
										<Settings2 class="size-3.5" />
									</UiButton>
								</div>
							{/if}
						</div>

						<CardContent class="gap-1 p-3">
							<div class="flex items-start justify-between gap-2">
								<a
									href={viewerPath(upload)}
									class="text-text hover:text-mauve min-w-0 truncate text-[12px] font-semibold tracking-[-0.01em] transition-colors"
									title={upload.name}
								>
									{upload.name}
								</a>
								<span class="text-overlay0 mt-0.5 flex shrink-0 items-center gap-0.5 text-[9px]">
									<Link2 class="size-2.5" aria-hidden="true" />
									{upload.shortId}
								</span>
							</div>
							<div
								class="text-overlay0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[9.5px]"
							>
								<Badge variant="secondary" class="px-1.5 py-0 text-[8px] uppercase">
									{kindBadge(upload.kind)}
								</Badge>
								{#if upload.passwordProtected}
									<Badge
										variant="outline"
										class="border-mauve/25 bg-mauve/8 text-mauve gap-1 px-1.5 py-0 text-[8px] uppercase"
										title="This upload requires a password"
									>
										<Lock class="size-2.5" aria-hidden="true" />
										Protected
									</Badge>
								{/if}
								{#if upload.deleteOnRead}
									<Badge
										variant="outline"
										class="border-yellow/25 bg-yellow/8 text-yellow gap-1 px-1.5 py-0 text-[8px] uppercase"
										title="This upload can only be opened once"
									>
										<Timer class="size-2.5" aria-hidden="true" />
										One-time
									</Badge>
								{/if}
								{#if upload.previewDisabled}
									<Badge
										variant="outline"
										class="border-peach/25 bg-peach/8 text-peach gap-1 px-1.5 py-0 text-[8px] uppercase"
										title="Previews are disabled; this share opens as a download or redirect"
									>
										<EyeOff class="size-2.5" aria-hidden="true" />
										Direct
									</Badge>
								{/if}
								{#if isExpired(upload)}
									<Badge
										variant="outline"
										class="border-red/25 bg-red/8 text-red px-1.5 py-0 text-[8px] uppercase"
									>
										expired
									</Badge>
								{/if}
								{#if upload.shareDisabled}
									<Badge
										variant="outline"
										class="border-red/25 bg-red/8 text-red gap-1 px-1.5 py-0 text-[8px] uppercase"
										title="The public link is disabled"
									>
										<Link2 class="size-2.5" aria-hidden="true" />
										Link off
									</Badge>
								{/if}
								{#if upload.maxDownloads !== null}
									<Badge
										variant="outline"
										class={cn(
											'gap-1 px-1.5 py-0 text-[8px] uppercase',
											upload.downloads >= upload.maxDownloads
												? 'border-red/25 bg-red/8 text-red'
												: 'border-lavender/25 bg-lavender/8 text-lavender',
										)}
										title={`${upload.downloads} of ${upload.maxDownloads} downloads used`}
									>
										<Download class="size-2.5" aria-hidden="true" />
										{upload.downloads}/{upload.maxDownloads}
									</Badge>
								{/if}
								<span>{relativeTime(upload.createdAt)}</span>
								<span class="bg-surface2 size-0.5 rounded-full"></span>
								<span class="inline-flex items-center gap-0.5 tabular-nums" title="Views">
									<Eye class="size-2.5" aria-hidden="true" />
									{upload.views}
								</span>
								{#if upload.kind === 'image' && !upload.passwordProtected && !upload.deleteOnRead && !isExpired(upload)}
									<button
										type="button"
										class="hover:text-mauve ml-auto rounded px-1 text-[9px] opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
										aria-label={`Copy markdown for ${upload.name}`}
										onclick={() => copyMarkdown(upload.rawUrl, upload.name)}
									>
										MD
									</button>
								{/if}
							</div>
						</CardContent>
					</Card>
				{/each}
			</div>
		{/if}
	</div>
</div>

<ConfirmDialog
	open={confirmBulk}
	title={`Move ${selectedCount} ${selectedCount === 1 ? 'upload' : 'uploads'} to trash?`}
	description="Their links stop working immediately. You can restore them from Trash for 30 days before they are permanently removed."
	confirmLabel="Move to trash"
	loading={deleting}
	onconfirm={confirmBulkDelete}
	onclose={() => (confirmBulk = false)}
/>

<ShareCodeDialog
	open={shareTarget !== null}
	target={shareCodeTarget}
	onclose={() => (shareTarget = null)}
/>

<ManageShareDialog
	open={manageTarget !== null}
	target={manageTarget}
	onclose={() => (manageTarget = null)}
/>

<Sheet
	open={trashOpen}
	title="Trash"
	description="Items keep counting toward storage until they are permanently deleted. Trash is emptied automatically after 30 days."
	onclose={() => (trashOpen = false)}
>
	<div class="sheet-body min-h-0 flex-1 overflow-y-auto">
		{#if gallery.trashLoading && gallery.trashUploads.length === 0}
			<div class="space-y-2">
				{#each Array(3) as _, index (index)}
					<div class="skeleton h-16 rounded-xl"></div>
				{/each}
			</div>
		{:else if gallery.trashUploads.length === 0}
			<div class="flex min-h-[45vh] flex-col items-center justify-center text-center">
				<div
					class="border-surface1/50 bg-surface0/50 text-overlay0 grid size-12 place-items-center rounded-2xl border"
				>
					<Trash2 class="size-5" aria-hidden="true" />
				</div>
				<p class="text-text mt-4 text-sm font-semibold">Trash is empty</p>
				<p class="text-overlay0 mt-1 max-w-xs text-[11px] leading-5">
					Uploads you move to trash appear here for 30 days.
				</p>
			</div>
		{:else}
			<ul class="space-y-2">
				{#each gallery.trashUploads as upload (upload.id)}
					<li class="border-surface1/45 bg-surface0/25 rounded-xl border p-3">
						<div class="flex items-start gap-3">
							<span
								class="bg-crust text-overlay0 grid size-9 shrink-0 place-items-center rounded-lg"
							>
								{#if upload.kind === 'image'}
									<ImageIcon class="size-4" aria-hidden="true" />
								{:else if upload.kind === 'link'}
									<Link2 class="size-4" aria-hidden="true" />
								{:else}
									<FileText class="size-4" aria-hidden="true" />
								{/if}
							</span>
							<div class="min-w-0 flex-1">
								<p class="text-text truncate text-[11.5px] font-medium">{upload.name}</p>
								<p class="text-overlay0 mt-0.5 text-[9.5px]">
									{kindBadge(upload.kind)} · {formatBytes(upload.sizeBytes)} · deleted
									{relativeTime(upload.deletedAt ?? upload.updatedAt)}
								</p>
							</div>
						</div>
						<div class="mt-2 flex justify-end gap-1.5">
							<Button
								variant="secondary"
								size="sm"
								disabled={trashActionId === upload.id}
								onclick={() => void restoreUpload(upload.id)}
							>
								{#if trashActionId === upload.id}
									<Loader2 class="size-3.5 animate-spin" aria-hidden="true" />
								{:else}
									<ArchiveRestore class="size-3.5" aria-hidden="true" />
								{/if}
								Restore
							</Button>
							<Button variant="danger" size="sm" onclick={() => (permanentTarget = upload)}>
								<Trash2 class="size-3.5" aria-hidden="true" />
								Delete forever
							</Button>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
	<div class="sheet-foot">
		<Button variant="ghost" onclick={() => (trashOpen = false)}>Close</Button>
		<Button
			variant="danger"
			disabled={gallery.trashUploads.length === 0}
			onclick={() => (emptyTrashOpen = true)}
		>
			<Trash2 class="size-3.5" aria-hidden="true" />
			Empty trash
		</Button>
	</div>
</Sheet>

<ConfirmDialog
	open={permanentTarget !== null}
	title="Delete forever?"
	description={permanentTarget
		? `${permanentTarget.name} and its links will be removed permanently. This cannot be undone.`
		: ''}
	confirmLabel="Delete forever"
	loading={permanentBusy}
	onconfirm={deleteForever}
	onclose={() => (permanentTarget = null)}
/>

<ConfirmDialog
	open={emptyTrashOpen}
	title="Empty the trash?"
	description={`${gallery.trashUploads.length} ${gallery.trashUploads.length === 1 ? 'upload' : 'uploads'} will be permanently deleted. This cannot be undone.`}
	confirmLabel="Empty trash"
	loading={emptyTrashBusy}
	onconfirm={emptyTrash}
	onclose={() => (emptyTrashOpen = false)}
/>
