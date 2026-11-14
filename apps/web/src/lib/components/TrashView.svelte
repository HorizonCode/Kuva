<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArchiveRestore,
		ArrowLeft,
		Check,
		ChevronRight,
		Eye,
		File as FileIcon,
		FileText,
		Image as ImageIcon,
		Link2,
		Loader2,
		Lock,
		MoreHorizontal,
		Search,
		Trash2,
		X,
	} from '@lucide/svelte';
	import { formatBytes, relativeTime, type UploadDTO } from '@kuva/shared';
	import CodePreview from '#lib/components/CodePreview.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import GalleryFilePreview from '#lib/components/GalleryFilePreview.svelte';
	import { Badge } from '#lib/components/ui/badge/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import {
		DropdownMenu,
		DropdownMenuContent,
		DropdownMenuItem,
		DropdownMenuTrigger,
	} from '#lib/components/ui/dropdown-menu/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { gallery } from '#lib/realtime/gallery.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { cn } from '#lib/utils.ts';

	type MenuAction = { label: string; icon: typeof Eye; run: () => void; destructive?: boolean };

	let { onAllFiles }: { onAllFiles: () => void } = $props();

	let previewTarget = $state<UploadDTO | null>(null);
	let permanentTarget = $state<UploadDTO | null>(null);
	let permanentBusy = $state(false);
	let emptyTrashOpen = $state(false);
	let emptyTrashBusy = $state(false);
	let trashActionId = $state<string | null>(null);
	let previewText = $state('');
	let previewTextLoading = $state(false);
	let previewTextError = $state('');
	let trashSearch = $state('');
	let selectedIds = $state<string[]>([]);
	let batchDeleteOpen = $state(false);
	let batchDeleteIds = $state<string[]>([]);
	let batchRestoring = $state(false);
	let batchDeleting = $state(false);
	let contextMenu = $state<{ x: number; y: number; actions: MenuAction[] } | null>(null);

	const trashCount = $derived(gallery.trashUploads.length);
	const visibleTrash = $derived(
		gallery.trashUploads.filter(
			(upload) =>
				!trashSearch.trim() || upload.name.toLowerCase().includes(trashSearch.trim().toLowerCase()),
		),
	);
	const previewLocked = $derived(
		previewTarget !== null && (previewTarget.passwordProtected || previewTarget.deleteOnRead),
	);
	const selectedCount = $derived(selectedIds.length);
	const allVisibleSelected = $derived(
		visibleTrash.length > 0 && visibleTrash.every((upload) => selectedIds.includes(upload.id)),
	);
	const someVisibleSelected = $derived(
		visibleTrash.some((upload) => selectedIds.includes(upload.id)),
	);

	function previewUrl(upload: UploadDTO, thumbnail = false): string {
		return `/api/uploads/${encodeURIComponent(upload.id)}/preview${thumbnail ? '?thumb=1' : ''}`;
	}

	function kindLabel(upload: UploadDTO): string {
		return upload.kind === 'image'
			? 'Image'
			: upload.kind === 'file'
				? 'File'
				: upload.kind === 'text'
					? 'Text'
					: 'Link';
	}

	function hostOf(upload: UploadDTO): string {
		try {
			return new URL(upload.targetUrl ?? '').hostname;
		} catch {
			return upload.targetUrl ?? upload.name;
		}
	}

	function fileIcon(upload: UploadDTO) {
		if (upload.kind === 'image') return ImageIcon;
		if (upload.kind === 'text') return FileText;
		if (upload.kind === 'link') return Link2;
		return FileIcon;
	}

	function openPreview(upload: UploadDTO): void {
		previewTarget = upload;
	}

	function clearSelection(): void {
		selectedIds = [];
	}

	function toggleSelection(id: string): void {
		selectedIds = selectedIds.includes(id)
			? selectedIds.filter((value) => value !== id)
			: [...selectedIds, id];
	}

	function toggleVisibleSelection(): void {
		if (allVisibleSelected) {
			const visibleIds = new Set(visibleTrash.map((upload) => upload.id));
			selectedIds = selectedIds.filter((id) => !visibleIds.has(id));
			return;
		}
		selectedIds = [...new Set([...selectedIds, ...visibleTrash.map((upload) => upload.id)])];
	}

	async function restoreUpload(id: string): Promise<void> {
		trashActionId = id;
		const restored = await gallery.restoreFromTrash(id);
		trashActionId = null;
		if (!restored) return;
		selectedIds = selectedIds.filter((value) => value !== id);
		if (previewTarget?.id === id) previewTarget = null;
	}

	async function restoreSelected(): Promise<void> {
		if (selectedCount === 0 || batchRestoring) return;
		batchRestoring = true;
		const ids = [...selectedIds];
		const failed: string[] = [];
		let restored = 0;
		for (const id of ids) {
			if (await gallery.restoreFromTrash(id, false)) restored += 1;
			else failed.push(id);
		}
		batchRestoring = false;
		selectedIds = failed;
		if (previewTarget && ids.includes(previewTarget.id)) previewTarget = null;
		if (restored > 0) {
			toasts.success(
				restored === 1 ? 'Upload restored' : 'Uploads restored',
				restored === 1
					? 'It is back in your library.'
					: `${restored} uploads are back in your library.`,
			);
		}
		if (failed.length > 0) {
			toasts.error(
				restored > 0
					? 'Some uploads were not restored'
					: failed.length === 1
						? 'Could not restore upload'
						: 'Could not restore uploads',
				`${failed.length} ${failed.length === 1 ? 'upload is' : 'uploads are'} still in the trash.`,
			);
		}
	}

	function openBatchDelete(): void {
		if (selectedCount === 0) return;
		batchDeleteIds = [...selectedIds];
		batchDeleteOpen = true;
	}

	async function deleteSelectedForever(): Promise<void> {
		if (batchDeleteIds.length === 0 || batchDeleting) return;
		batchDeleting = true;
		const ids = [...batchDeleteIds];
		const failed: string[] = [];
		let deleted = 0;
		for (const id of ids) {
			if (await gallery.deletePermanently(id, false)) deleted += 1;
			else failed.push(id);
		}
		batchDeleting = false;
		batchDeleteOpen = false;
		batchDeleteIds = [];
		selectedIds = failed;
		if (previewTarget && ids.includes(previewTarget.id)) previewTarget = null;
		if (deleted > 0) {
			toasts.success(
				deleted === 1 ? 'Upload permanently deleted' : 'Uploads permanently deleted',
				deleted === 1 ? 'It cannot be recovered.' : `${deleted} uploads cannot be recovered.`,
			);
		}
		if (failed.length > 0) {
			toasts.error(
				deleted > 0
					? 'Some uploads were not deleted'
					: failed.length === 1
						? 'Could not delete upload'
						: 'Could not delete uploads',
				`${failed.length} ${failed.length === 1 ? 'upload is' : 'uploads are'} still in the trash.`,
			);
		}
	}

	function batchActions(): MenuAction[] {
		return [
			{
				label: `Restore ${selectedCount} selected`,
				icon: ArchiveRestore,
				run: () => void restoreSelected(),
			},
			{
				label: `Delete ${selectedCount} forever`,
				icon: Trash2,
				destructive: true,
				run: openBatchDelete,
			},
		];
	}

	function singleActions(upload: UploadDTO): MenuAction[] {
		return [
			{ label: 'Preview', icon: Eye, run: () => openPreview(upload) },
			{
				label: 'Restore',
				icon: ArchiveRestore,
				run: () => void restoreUpload(upload.id),
			},
			{
				label: 'Delete forever',
				icon: Trash2,
				destructive: true,
				run: () => (permanentTarget = upload),
			},
		];
	}

	function openRowContextMenu(event: MouseEvent, upload: UploadDTO): void {
		openContextMenu(event, selectedCount > 1 ? batchActions() : singleActions(upload));
	}

	function openContextMenu(event: MouseEvent, actions: MenuAction[]): void {
		event.preventDefault();
		event.stopPropagation();
		const width = 224;
		const height = Math.min(actions.length * 38 + 10, 320);
		contextMenu = {
			x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
			y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
			actions,
		};
	}

	$effect(() => {
		if (!contextMenu) return;
		const close = () => (contextMenu = null);
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') close();
		};
		window.addEventListener('pointerdown', close);
		window.addEventListener('scroll', close, true);
		window.addEventListener('resize', close);
		window.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('pointerdown', close);
			window.removeEventListener('scroll', close, true);
			window.removeEventListener('resize', close);
			window.removeEventListener('keydown', onKey);
		};
	});

	async function deleteForever(): Promise<void> {
		const target = permanentTarget;
		if (!target) return;
		permanentBusy = true;
		const deleted = await gallery.deletePermanently(target.id);
		permanentBusy = false;
		if (!deleted) return;
		selectedIds = selectedIds.filter((id) => id !== target.id);
		if (previewTarget?.id === target.id) previewTarget = null;
		permanentTarget = null;
	}

	async function emptyTrash(): Promise<void> {
		emptyTrashBusy = true;
		const emptied = await gallery.emptyTrash();
		emptyTrashBusy = false;
		if (!emptied) return;
		previewTarget = null;
		emptyTrashOpen = false;
		selectedIds = [];
		batchDeleteIds = [];
		contextMenu = null;
	}

	onMount(() => {
		void gallery.loadTrash(true);
	});

	$effect(() => {
		const target = previewTarget;
		if (!target || target.kind !== 'text' || target.passwordProtected || target.deleteOnRead) {
			previewText = '';
			previewTextError = '';
			previewTextLoading = false;
			return;
		}

		let cancelled = false;
		const controller = new AbortController();
		previewText = '';
		previewTextError = '';
		previewTextLoading = true;

		void (async () => {
			try {
				const response = await fetch(previewUrl(target), {
					credentials: 'same-origin',
					signal: controller.signal,
				});
				if (!response.ok) {
					if (!cancelled) {
						previewTextError =
							response.status === 401 ? 'This preview is locked.' : 'Could not load this preview.';
					}
					return;
				}
				const text = await response.text();
				if (!cancelled) previewText = text;
			} catch (error) {
				if (!cancelled && !(error instanceof DOMException && error.name === 'AbortError')) {
					previewTextError = 'Could not load this preview.';
				}
			} finally {
				if (!cancelled) previewTextLoading = false;
			}
		})();

		return () => {
			cancelled = true;
			controller.abort();
		};
	});
</script>

<div class={cn('transition-[padding] duration-300', selectedCount > 0 && 'pb-48 lg:pb-24')}>
	<div class="flex flex-col gap-3 sm:flex-row sm:items-center">
		<nav
			class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[12px]"
			aria-label="Breadcrumb"
		>
			<button
				type="button"
				class="text-subtext0 hover:text-mauve truncate transition-colors"
				onclick={onAllFiles}
			>
				All files
			</button>
			<ChevronRight class="text-overlay0 size-3.5 shrink-0" aria-hidden="true" />
			<span class="text-text truncate font-semibold">Trash</span>
		</nav>
		<Button
			variant="secondary"
			size="sm"
			class="shrink-0 self-start"
			disabled={trashCount === 0 || emptyTrashBusy}
			onclick={() => (emptyTrashOpen = true)}
		>
			{#if emptyTrashBusy}
				<Loader2 class="size-4 animate-spin" aria-hidden="true" />
			{:else}
				<Trash2 class="size-4" aria-hidden="true" />
			{/if}
			Empty trash
		</Button>
	</div>

	<div class="relative mt-3">
		<Search
			class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
			aria-hidden="true"
		/>
		<Input bind:value={trashSearch} class="h-9 pr-9 pl-9 text-[12px]" placeholder="Search trash…" />
		{#if trashSearch}
			<Button
				variant="ghost"
				size="icon-sm"
				class="absolute top-1/2 right-1 -translate-y-1/2"
				aria-label="Clear search"
				onclick={() => (trashSearch = '')}
			>
				<X class="size-3.5" />
			</Button>
		{/if}
	</div>

	{#if selectedCount > 0}
		<div
			class="selection-bar glass border-mauve/25 bg-mauve/[0.06] flex flex-wrap items-center gap-2 rounded-[var(--radius-xl)] border p-2.5 shadow-[0_24px_70px_-28px_rgba(0,0,0,0.9)]"
			role="region"
			aria-label="Batch actions"
		>
			<span class="text-text flex items-center gap-1.5 px-1 text-[11px] font-medium">
				<Check class="text-mauve size-3.5" aria-hidden="true" />
				{selectedCount} selected
			</span>
			<Button
				variant="secondary"
				size="sm"
				disabled={batchRestoring || batchDeleting}
				onclick={() => void restoreSelected()}
			>
				{#if batchRestoring}
					<Loader2 class="size-3.5 animate-spin" aria-hidden="true" />
				{:else}
					<ArchiveRestore class="size-3.5" aria-hidden="true" />
				{/if}
				Restore
			</Button>
			<Button
				variant="destructive"
				size="sm"
				disabled={batchRestoring || batchDeleting}
				onclick={openBatchDelete}
			>
				{#if batchDeleting}
					<Loader2 class="size-3.5 animate-spin" aria-hidden="true" />
				{:else}
					<Trash2 class="size-3.5" aria-hidden="true" />
				{/if}
				Delete forever
			</Button>
			<Button
				variant="ghost"
				size="icon-sm"
				class="text-overlay0 hover:text-text ml-auto"
				aria-label="Clear selection"
				onclick={clearSelection}
			>
				<X class="size-3.5" />
			</Button>
		</div>
	{/if}

	{#if previewTarget}
		{@const target = previewTarget}
		<div class="mt-3">
			<div class="flex flex-wrap items-center justify-between gap-3">
				<Button
					variant="ghost"
					size="sm"
					class="text-muted-foreground"
					onclick={() => (previewTarget = null)}
				>
					<ArrowLeft class="size-3.5" aria-hidden="true" />
					All trash
				</Button>
				<div class="flex items-center gap-2">
					<Button
						variant="secondary"
						size="sm"
						disabled={trashActionId === target.id}
						onclick={() => void restoreUpload(target.id)}
					>
						{#if trashActionId === target.id}
							<Loader2 class="size-3.5 animate-spin" aria-hidden="true" />
						{:else}
							<ArchiveRestore class="size-3.5" aria-hidden="true" />
						{/if}
						Restore
					</Button>
					<Button variant="destructive" size="sm" onclick={() => (permanentTarget = target)}>
						<Trash2 class="size-3.5" aria-hidden="true" />
						Delete forever
					</Button>
				</div>
			</div>

			<div class="border-border/70 bg-muted/20 mt-3 overflow-hidden rounded-xl border">
				<div
					class="bg-crust/75 flex max-h-[54vh] min-h-[18rem] items-center justify-center overflow-auto"
				>
					{#if previewLocked}
						<div class="px-8 py-16 text-center">
							<Lock class="text-mauve mx-auto size-8" aria-hidden="true" />
							<p class="text-foreground mt-3 text-sm font-semibold">Preview locked</p>
							<p class="text-muted-foreground mt-1 max-w-xs text-[11px] leading-5">
								Restore this upload to unlock its password or one-time share.
							</p>
						</div>
					{:else if target.kind === 'image' && target.status === 'ready'}
						<img
							src={previewUrl(target)}
							alt={target.name}
							class="max-h-[54vh] w-full object-contain"
						/>
					{:else if target.kind === 'image'}
						<div class="px-8 py-16 text-center">
							<ImageIcon class="text-overlay0 mx-auto size-8" aria-hidden="true" />
							<p class="text-muted-foreground mt-2 text-[11px]">
								{target.status === 'processing' ? 'Still processing.' : 'No preview available.'}
							</p>
						</div>
					{:else if target.kind === 'text'}
						{#if previewTextLoading}
							<div class="w-full space-y-2 p-4">
								{#each Array(7) as _, index (index)}
									<div class="skeleton h-3 rounded" style={`width:${90 - index * 6}%`}></div>
								{/each}
							</div>
						{:else if previewTextError}
							<p class="text-muted-foreground px-6 py-12 text-center text-xs">
								{previewTextError}
							</p>
						{:else}
							<CodePreview
								code={previewText || target.textPreview || ''}
								filename={target.originalName}
								class="text-subtext0 max-h-[54vh] w-full overflow-auto p-4 font-mono text-[11px] leading-5 break-words whitespace-pre-wrap"
							/>
						{/if}
					{:else if target.kind === 'file'}
						<div class="h-[54vh] w-full">
							<GalleryFilePreview upload={target} rawSrc={previewUrl(target)} />
						</div>
					{:else}
						<div class="px-8 py-16 text-center">
							<Link2 class="text-lavender mx-auto size-9" aria-hidden="true" />
							<p class="text-foreground mt-3 text-sm font-semibold">{hostOf(target)}</p>
							<p class="text-muted-foreground mt-1 max-w-md truncate font-mono text-[10px]">
								{target.targetUrl ?? 'The link destination is hidden.'}
							</p>
						</div>
					{/if}
				</div>
				<div
					class="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.06] px-4 py-3"
				>
					<p class="text-foreground min-w-0 flex-1 truncate text-[12px] font-semibold">
						{target.name}
					</p>
					<Badge variant="secondary">{kindLabel(target)}</Badge>
					<span class="text-muted-foreground text-[10px] tabular-nums">
						{formatBytes(target.sizeBytes)}
					</span>
					<span class="text-muted-foreground text-[10px]">
						Deleted {relativeTime(target.deletedAt ?? target.updatedAt)}
					</span>
				</div>
			</div>
		</div>
	{:else}
		<div class="border-surface1/45 bg-mantle/35 mt-3 overflow-hidden rounded-xl border">
			<div
				class="text-overlay0 hidden grid-cols-[16px_minmax(0,1fr)_110px_150px_72px] items-center gap-3 border-b border-white/[0.06] px-4 py-2.5 text-[10px] font-semibold tracking-[0.12em] uppercase sm:grid"
			>
				<Checkbox
					checked={allVisibleSelected}
					indeterminate={!allVisibleSelected && someVisibleSelected}
					onCheckedChange={toggleVisibleSelection}
					aria-label="Select all visible trash items"
					class="size-4"
				/>
				<span>Name</span>
				<span>Size</span>
				<span>Deleted</span>
				<span class="text-right">Actions</span>
			</div>

			{#if gallery.trashLoading && gallery.trashUploads.length === 0}
				{#each Array(4) as _, index (index)}
					<div class="border-b border-white/[0.045] px-4 py-3 last:border-0">
						<div class="skeleton h-9 rounded-lg"></div>
					</div>
				{/each}
			{:else if visibleTrash.length === 0}
				<div class="flex flex-col items-center px-6 py-16 text-center">
					<div
						class="border-border bg-muted/40 text-muted-foreground grid size-12 place-items-center rounded-2xl border"
					>
						<Trash2 class="size-5" aria-hidden="true" />
					</div>
					<p class="text-foreground mt-4 text-sm font-semibold">
						{trashSearch.trim() ? 'Nothing matches' : 'Trash is empty'}
					</p>
					<p class="text-muted-foreground mt-1 max-w-xs text-[11px] leading-5">
						{trashSearch.trim()
							? `Nothing matches “${trashSearch.trim()}”.`
							: 'Uploads you move to trash appear here for 30 days.'}
					</p>
				</div>
			{:else}
				{#each visibleTrash as upload (upload.id)}
					<div
						class="group hover:bg-surface0/35 flex items-center gap-3 border-b border-white/[0.045] px-3 py-3 transition-colors last:border-0 sm:px-4"
						role="row"
						tabindex="-1"
						oncontextmenu={(event) => openRowContextMenu(event, upload)}
					>
						<Checkbox
							checked={selectedIds.includes(upload.id)}
							onCheckedChange={() => toggleSelection(upload.id)}
							aria-label={`Select ${upload.name}`}
							class="size-4 shrink-0"
						/>
						<button
							type="button"
							class="flex min-w-0 flex-1 items-center gap-3 text-left"
							aria-label={`Preview ${upload.name}`}
							onclick={() => openPreview(upload)}
						>
							<span
								class="bg-surface0/50 text-subtext0 grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg"
							>
								{#if upload.passwordProtected || upload.deleteOnRead}
									<Lock class="text-mauve size-4" aria-hidden="true" />
								{:else if upload.kind === 'image' && upload.status === 'ready'}
									<img
										src={previewUrl(upload, true)}
										alt=""
										class="size-full object-cover"
										loading="lazy"
										decoding="async"
									/>
								{:else}
									{@const Icon = fileIcon(upload)}
									<Icon class="size-4.5" aria-hidden="true" />
								{/if}
							</span>
							<span class="min-w-0 flex-1">
								<span class="flex items-center gap-2">
									<span class="text-text truncate text-[12.5px] font-medium">{upload.name}</span>
									{#if upload.passwordProtected || upload.deleteOnRead}
										<Lock class="text-mauve size-3 shrink-0" aria-label="Protected upload" />
									{/if}
								</span>
								<span class="text-overlay0 mt-0.5 block truncate text-[10px]">
									{upload.kind === 'link' ? hostOf(upload) : kindLabel(upload)}
								</span>
							</span>
						</button>
						<span class="text-overlay0 hidden w-[110px] shrink-0 text-[10px] tabular-nums sm:block">
							{upload.kind === 'link' ? '—' : formatBytes(upload.sizeBytes)}
						</span>
						<span class="text-overlay0 hidden w-[150px] shrink-0 text-[10px] sm:block">
							{relativeTime(upload.deletedAt ?? upload.updatedAt)}
						</span>
						<span class="flex w-auto shrink-0 items-center justify-end sm:w-[72px]">
							<DropdownMenu>
								<DropdownMenuTrigger
									class="text-subtext0 hover:bg-surface1/60 hover:text-text grid size-8 place-items-center rounded-lg transition-colors"
									aria-label={`Actions for ${upload.name}`}
								>
									<MoreHorizontal class="size-4" aria-hidden="true" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" class="w-52">
									<DropdownMenuItem onSelect={() => openPreview(upload)}>
										<Eye class="size-3.5" aria-hidden="true" />
										Preview
									</DropdownMenuItem>
									<DropdownMenuItem
										disabled={trashActionId === upload.id}
										onSelect={() => void restoreUpload(upload.id)}
									>
										{#if trashActionId === upload.id}
											<Loader2 class="size-3.5 animate-spin" aria-hidden="true" />
										{:else}
											<ArchiveRestore class="size-3.5" aria-hidden="true" />
										{/if}
										Restore
									</DropdownMenuItem>
									<DropdownMenuItem
										variant="destructive"
										onSelect={() => (permanentTarget = upload)}
									>
										<Trash2 class="size-3.5" aria-hidden="true" />
										Delete forever
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</span>
					</div>
				{/each}
			{/if}
		</div>
	{/if}
</div>

{#if contextMenu}
	<div
		class="border-surface1/60 bg-mantle fixed z-[100] w-56 overflow-hidden rounded-lg border p-1 shadow-[0_20px_60px_-20px_rgba(0,0,0,0.95)]"
		style={`left:${contextMenu.x}px; top:${contextMenu.y}px`}
		role="menu"
		tabindex="-1"
		aria-label="Trash actions"
		onpointerdown={(event) => event.stopPropagation()}
	>
		{#each contextMenu.actions as action (action.label)}
			{@const Icon = action.icon}
			<button
				type="button"
				role="menuitem"
				class={cn(
					'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px] transition-colors',
					action.destructive
						? 'text-red hover:bg-red/10'
						: 'text-subtext0 hover:bg-surface0/70 hover:text-text',
				)}
				onclick={() => {
					const run = action.run;
					contextMenu = null;
					run();
				}}
			>
				<Icon class="size-3.5 shrink-0" aria-hidden="true" />
				{action.label}
			</button>
		{/each}
	</div>
{/if}

<ConfirmDialog
	open={batchDeleteOpen}
	title={`Delete ${batchDeleteIds.length} ${batchDeleteIds.length === 1 ? 'upload' : 'uploads'} forever?`}
	description={`${batchDeleteIds.length} selected ${batchDeleteIds.length === 1 ? 'upload and its links' : 'uploads and their links'} will be removed permanently. This cannot be undone.`}
	confirmLabel="Delete forever"
	loading={batchDeleting}
	onconfirm={deleteSelectedForever}
	onclose={() => {
		batchDeleteOpen = false;
		batchDeleteIds = [];
	}}
/>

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
	description={`${trashCount} ${trashCount === 1 ? 'upload' : 'uploads'} will be permanently deleted. This cannot be undone.`}
	confirmLabel="Empty trash"
	loading={emptyTrashBusy}
	onconfirm={emptyTrash}
	onclose={() => (emptyTrashOpen = false)}
/>
