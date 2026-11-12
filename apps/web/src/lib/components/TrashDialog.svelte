<script lang="ts">
	import {
		ArchiveRestore,
		ArrowLeft,
		Eye,
		Image as ImageIcon,
		Link2,
		Loader2,
		Lock,
		Trash2,
	} from '@lucide/svelte';
	import { formatBytes, relativeTime, type UploadDTO } from '@kuva/shared';
	import CodePreview from '$lib/components/CodePreview.svelte';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import GalleryFilePreview from '$lib/components/GalleryFilePreview.svelte';
	import MorphText from '$lib/components/MorphText.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import { gallery } from '$lib/realtime/gallery.svelte';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	let previewTarget = $state<UploadDTO | null>(null);
	let permanentTarget = $state<UploadDTO | null>(null);
	let permanentBusy = $state(false);
	let emptyTrashOpen = $state(false);
	let emptyTrashBusy = $state(false);
	let trashActionId = $state<string | null>(null);
	let previewText = $state('');
	let previewTextLoading = $state(false);
	let previewTextError = $state('');

	const trashCount = $derived(gallery.trashUploads.length);
	const previewLocked = $derived(
		previewTarget !== null && (previewTarget.passwordProtected || previewTarget.deleteOnRead),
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

	function openPreview(upload: UploadDTO): void {
		previewTarget = upload;
	}

	async function restoreUpload(id: string): Promise<void> {
		trashActionId = id;
		const restored = await gallery.restoreFromTrash(id);
		trashActionId = null;
		if (restored && previewTarget?.id === id) previewTarget = null;
	}

	async function deleteForever(): Promise<void> {
		const target = permanentTarget;
		if (!target) return;
		permanentBusy = true;
		const deleted = await gallery.deletePermanently(target.id);
		permanentBusy = false;
		if (!deleted) return;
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
	}

	$effect(() => {
		if (!open) {
			previewTarget = null;
			permanentTarget = null;
			emptyTrashOpen = false;
			previewText = '';
			previewTextError = '';
			return;
		}
		void gallery.loadTrash();
	});

	$effect(() => {
		const target = previewTarget;
		if (
			!open ||
			!target ||
			target.kind !== 'text' ||
			target.passwordProtected ||
			target.deleteOnRead
		) {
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

<Dialog.Root bind:open>
	<Dialog.Content
		class="h-[min(90dvh,880px)] w-[calc(100%-1.5rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-5xl"
	>
		<Dialog.Header class="border-border/70 border-b px-6 py-5 pr-14">
			<Dialog.Title class="flex items-center gap-2.5 text-[19px] tracking-[-0.03em]">
				<span
					class="bg-muted text-subtext0 grid size-8 place-items-center rounded-[var(--radius-control-sm)]"
				>
					<Trash2 class="size-4" aria-hidden="true" />
				</span>
				Trash
				{#if trashCount > 0}
					<Badge variant="secondary" class="ml-1 tabular-nums">
						<MorphText text={String(trashCount)} />
					</Badge>
				{/if}
			</Dialog.Title>
			<Dialog.Description class="text-muted-foreground max-w-2xl text-[12px] leading-5">
				Deleted uploads stay here for 30 days. Preview a file, restore it, or remove it permanently.
			</Dialog.Description>
		</Dialog.Header>

		<div class="min-h-0 overflow-y-auto px-6 py-5">
			{#if previewTarget}
				{@const target = previewTarget}
				<div class="space-y-4">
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

					<div
						class="border-border/70 bg-muted/20 overflow-hidden rounded-[var(--radius-2xl)] border"
					>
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
			{:else if gallery.trashLoading && gallery.trashUploads.length === 0}
				<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
					{#each Array(6) as _, index (index)}
						<div class="skeleton aspect-[4/3] rounded-[var(--radius-2xl)]"></div>
					{/each}
				</div>
			{:else if gallery.trashUploads.length === 0}
				<div class="flex min-h-[42vh] flex-col items-center justify-center px-6 text-center">
					<div
						class="border-border bg-muted/40 text-muted-foreground grid size-12 place-items-center rounded-2xl border"
					>
						<Trash2 class="size-5" aria-hidden="true" />
					</div>
					<p class="text-foreground mt-4 text-sm font-semibold">Trash is empty</p>
					<p class="text-muted-foreground mt-1 max-w-xs text-[11px] leading-5">
						Uploads you move to trash appear here for 30 days.
					</p>
				</div>
			{:else}
				<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
					{#each gallery.trashUploads as upload (upload.id)}
						<article
							class="border-border/70 bg-card/60 group overflow-hidden rounded-[var(--radius-2xl)] border"
						>
							<button
								type="button"
								class="bg-crust relative block aspect-[4/3] w-full overflow-hidden text-left"
								aria-label={`Preview ${upload.name}`}
								onclick={() => openPreview(upload)}
							>
								{#if upload.passwordProtected || upload.deleteOnRead}
									<div class="bg-muted/30 flex size-full flex-col items-center justify-center">
										<Lock class="text-mauve size-7" aria-hidden="true" />
										<span class="text-muted-foreground mt-2 text-[10px]">Preview locked</span>
									</div>
								{:else if upload.kind === 'image' && upload.status === 'ready'}
									<img
										src={previewUrl(upload, true)}
										alt=""
										class="size-full object-cover transition-transform duration-300 group-hover:scale-[1.025]"
										loading="lazy"
										decoding="async"
									/>
								{:else if upload.kind === 'image'}
									<div class="bg-muted/30 flex size-full flex-col items-center justify-center">
										{#if upload.status === 'processing'}
											<Loader2 class="text-yellow size-7 animate-spin" aria-hidden="true" />
										{:else}
											<ImageIcon class="text-overlay0 size-7" aria-hidden="true" />
										{/if}
										<span class="text-muted-foreground mt-2 text-[10px]">{upload.status}</span>
									</div>
								{:else if upload.kind === 'file'}
									<GalleryFilePreview {upload} rawSrc={previewUrl(upload)} />
								{:else if upload.kind === 'text'}
									<div class="bg-mantle size-full overflow-hidden p-3">
										<CodePreview
											code={upload.textPreview ?? ''}
											class="text-subtext0 line-clamp-7 font-mono text-[9px] leading-4 whitespace-pre-wrap"
										/>
									</div>
								{:else}
									<div class="bg-muted/20 grid size-full place-items-center p-4">
										<div class="min-w-0 text-center">
											<Link2 class="text-lavender mx-auto size-7" aria-hidden="true" />
											<p class="text-foreground mt-2 truncate text-[11px] font-semibold">
												{hostOf(upload)}
											</p>
										</div>
									</div>
								{/if}
								<span
									class="bg-crust/80 text-foreground absolute inset-x-3 bottom-3 flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[10px] font-semibold opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100"
								>
									<Eye class="size-3.5" aria-hidden="true" />
									Preview
								</span>
							</button>
							<div class="p-3">
								<div class="flex items-start justify-between gap-2">
									<p class="text-foreground truncate text-[12px] font-semibold" title={upload.name}>
										{upload.name}
									</p>
									<Badge variant="secondary" class="shrink-0">{kindLabel(upload)}</Badge>
								</div>
								<p class="text-muted-foreground mt-1 text-[10px]">
									{formatBytes(upload.sizeBytes)} · deleted
									{relativeTime(upload.deletedAt ?? upload.updatedAt)}
								</p>
								<div class="mt-3 flex items-center gap-2">
									<Button
										variant="secondary"
										size="sm"
										class="flex-1"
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
									<Button
										variant="destructive"
										size="icon-sm"
										aria-label={`Delete ${upload.name} forever`}
										onclick={() => (permanentTarget = upload)}
									>
										<Trash2 class="size-3.5" aria-hidden="true" />
									</Button>
								</div>
							</div>
						</article>
					{/each}
				</div>
			{/if}
		</div>

		<Dialog.Footer
			class="border-border/70 bg-muted/15 flex flex-col-reverse gap-2 border-t px-6 py-4 sm:flex-row sm:justify-between"
		>
			<Button
				variant="destructive"
				size="sm"
				disabled={trashCount === 0 || emptyTrashBusy}
				onclick={() => (emptyTrashOpen = true)}
			>
				<Trash2 class="size-3.5" aria-hidden="true" />
				Empty trash
			</Button>
			<Button variant="outline" size="sm" onclick={() => (open = false)}>Close</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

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
