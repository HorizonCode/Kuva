<script lang="ts">
	import { onMount } from 'svelte';
	import { Archive, Folder, Lock, Music, Play } from '@lucide/svelte';
	import { formatBytes, type ArchivePreviewDTO, type UploadDTO } from '@kuva/shared';
	import DocViewer from '@kuva/doc-viewer/DocViewer.svelte';
	import { PUBLIC_DOC_VIEWER_COLORS } from '@kuva/doc-viewer';
	import CodePreview from '$lib/components/CodePreview.svelte';
	import { fileTypeMeta } from '$lib/file-icons';
	import { galleryFilePreviewKind, TEXT_FILE_PREVIEW_MAX_BYTES } from '$lib/file-preview';
	import { viewerPath } from '$lib/upload-links';

	let { upload, rawSrc: rawSrcProp }: { upload: UploadDTO; rawSrc?: string } = $props();

	type ArchiveRootFolder = { type: 'folder'; name: string; fileCount: number };
	type ArchiveRootFile = { type: 'file'; entry: ArchivePreviewDTO['entries'][number] };
	type ArchiveRootRow = ArchiveRootFolder | ArchiveRootFile;

	const previewKind = $derived(galleryFilePreviewKind(upload));
	const fileMeta = $derived(fileTypeMeta(upload));
	const FileTypeIcon = $derived(fileMeta.icon);
	const rawSrc = $derived(rawSrcProp ?? `${viewerPath(upload)}/raw`);
	const archiveRootRows = $derived.by(() => buildArchiveRootRows(archivePreview?.entries ?? []));
	const archiveVisibleRows = $derived(archiveRootRows.slice(0, 5));

	let host = $state<HTMLDivElement>();
	let visible = $state(false);
	let textPreview = $state('');
	let archivePreview = $state<ArchivePreviewDTO | null>(null);
	let documentFailed = $state(false);

	onMount(() => {
		if (!host) return;

		const rect = host.getBoundingClientRect();
		const nearViewport = rect.bottom >= -200 && rect.top <= window.innerHeight + 200;
		if (typeof IntersectionObserver === 'undefined' || nearViewport) {
			visible = true;
			return;
		}

		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				visible = true;
				observer.disconnect();
			},
			{ rootMargin: '200px' },
		);
		observer.observe(host);
		return () => observer.disconnect();
	});

	$effect(() => {
		const kind = previewKind;
		if (!visible || kind === null || kind === 'document' || kind === 'video' || kind === 'audio') {
			return;
		}

		let cancelled = false;
		const controller = new AbortController();
		textPreview = '';
		archivePreview = null;

		void (async () => {
			try {
				if (kind === 'text') {
					const response = await fetch(rawSrc, {
						credentials: 'same-origin',
						signal: controller.signal,
					});
					if (!response.ok) return;
					const buffer = await response.arrayBuffer();
					if (buffer.byteLength > TEXT_FILE_PREVIEW_MAX_BYTES) return;
					const bytes = new Uint8Array(buffer);
					if (bytes.includes(0)) return;
					const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
					if (!cancelled) textPreview = text.slice(0, 1800);
					return;
				}

				const response = await fetch(`/api/shares/${encodeURIComponent(upload.shortId)}`, {
					credentials: 'same-origin',
					headers: { accept: 'application/json' },
					signal: controller.signal,
				});
				if (!response.ok) return;
				const body = (await response.json()) as { archive?: ArchivePreviewDTO };
				if (!cancelled && body.archive) archivePreview = body.archive;
			} catch {
				// Keep the file tile when a preview cannot be loaded.
			}
		})();

		return () => {
			cancelled = true;
			controller.abort();
		};
	});

	function buildArchiveRootRows(entries: ArchivePreviewDTO['entries']): ArchiveRootRow[] {
		const folders = new Map<string, ArchiveRootFolder>();
		const files: ArchiveRootFile[] = [];

		for (const entry of entries) {
			const segments = entry.path.split('/').filter(Boolean);
			if (segments.length > 1) {
				const name = segments[0];
				if (!name) continue;
				const folder = folders.get(name) ?? { type: 'folder', name, fileCount: 0 };
				if (!entry.directory) folder.fileCount += 1;
				folders.set(name, folder);
			} else if (!entry.directory) {
				files.push({ type: 'file', entry });
			}
		}

		const folderRows = [...folders.values()].sort((a, b) =>
			a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
		);
		files.sort((a, b) =>
			a.entry.path.localeCompare(b.entry.path, undefined, { numeric: true, sensitivity: 'base' }),
		);

		return [...folderRows, ...files];
	}
</script>

<div bind:this={host} class="size-full" aria-hidden="true">
	{#if previewKind === 'document' && visible && !documentFailed}
		<div class="pointer-events-none size-full select-none" inert>
			<DocViewer
				src={rawSrc}
				filename={upload.originalName}
				height="100%"
				theme="dark"
				minimal
				cssVariables={PUBLIC_DOC_VIEWER_COLORS}
				onError={() => (documentFailed = true)}
			/>
		</div>
	{:else if previewKind === 'text' && textPreview}
		<div class="bg-mantle size-full overflow-hidden p-3">
			<CodePreview
				code={textPreview}
				filename={upload.originalName}
				class="text-subtext0 line-clamp-8 font-mono text-[9px] leading-4 break-words whitespace-pre-wrap"
			/>
		</div>
	{:else if previewKind === 'archive' && archivePreview}
		<div class="bg-mantle flex size-full flex-col overflow-hidden p-3">
			<div
				class="text-overlay0 flex items-center gap-1.5 font-mono text-[9px] tracking-[0.08em] uppercase"
			>
				<Archive class="text-mauve size-3.5" aria-hidden="true" />
				<span>{archivePreview.format}</span>
				<span aria-hidden="true">·</span>
				<span>
					{archivePreview.entries.length}{archivePreview.truncated ? '+' : ''}
					{archivePreview.entries.length === 1 ? 'entry' : 'entries'}
				</span>
			</div>
			<ul class="mt-2.5 space-y-1.5 overflow-hidden">
				{#each archiveVisibleRows as row (row.type === 'folder' ? `folder:${row.name}` : `file:${row.entry.path}`)}
					{@const rowMeta =
						row.type === 'file' ? fileTypeMeta({ originalName: row.entry.path }) : null}
					{@const RowIcon = rowMeta?.icon}
					<li
						class="text-subtext0 flex min-w-0 items-center gap-1.5 font-mono text-[9px] leading-4"
						title={row.type === 'folder' ? row.name : row.entry.path}
					>
						{#if row.type === 'folder'}
							<Folder class="text-lavender size-2.5 shrink-0" aria-hidden="true" />
							<span class="truncate">{row.name}</span>
							<span class="text-overlay0 ml-auto shrink-0">
								{row.fileCount === 0
									? 'Empty'
									: `${row.fileCount} ${row.fileCount === 1 ? 'file' : 'files'}`}
							</span>
						{:else if RowIcon && rowMeta}
							<RowIcon class={`${rowMeta.tone} size-2.5 shrink-0`} aria-hidden="true" />
							<span class="truncate">{row.entry.path}</span>
							<span class="text-overlay0 ml-auto shrink-0">{formatBytes(row.entry.size)}</span>
						{/if}
					</li>
				{/each}
			</ul>
		</div>
	{:else if previewKind === 'video' && visible}
		<div class="bg-crust relative size-full overflow-hidden">
			<video
				src={`${rawSrc}?stream=1`}
				preload="metadata"
				muted
				playsinline
				class="size-full object-cover opacity-80"
				aria-hidden="true"
				tabindex="-1"
			></video>
			<span
				class="bg-crust/70 absolute top-1/2 left-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-white/20 text-white shadow-lg backdrop-blur-sm"
			>
				<Play class="ml-0.5 size-4" fill="currentColor" aria-hidden="true" />
			</span>
		</div>
	{:else if previewKind === 'audio'}
		<div class="bg-mantle grid size-full place-items-center">
			<div class="text-center">
				<span
					class="border-lavender/20 bg-lavender/10 text-lavender mx-auto grid size-12 place-items-center rounded-2xl border"
				>
					<Music class="size-5" aria-hidden="true" />
				</span>
				<span class="text-subtext0 mt-2 block font-mono text-[9px] uppercase">
					{upload.extension}
				</span>
			</div>
		</div>
	{:else if upload.passwordProtected}
		<div class="bg-surface0/25 grid size-full place-items-center">
			<div class="text-center">
				<Lock class="text-mauve mx-auto size-8" aria-hidden="true" />
				<span class="text-subtext0 mt-2 block font-mono text-[10px] uppercase">
					{upload.extension}
				</span>
			</div>
		</div>
	{:else}
		<div class="bg-surface0/25 grid size-full place-items-center">
			<div class="text-center">
				<FileTypeIcon class={`${fileMeta.tone} mx-auto size-8`} aria-hidden="true" />
				<span class="text-subtext0 mt-2 block font-mono text-[10px] uppercase">
					{upload.extension}
				</span>
			</div>
		</div>
	{/if}
</div>
