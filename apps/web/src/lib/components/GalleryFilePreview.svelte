<script lang="ts">
	import { onMount } from 'svelte';
	import { Archive, Folder, Lock, Music, Play } from '@lucide/svelte';
	import { formatBytes, type ArchivePreviewDTO, type UploadDTO } from '@kuva/shared';
	import DocViewer from '@kuva/doc-viewer/DocViewer.svelte';
	import { PUBLIC_DOC_VIEWER_COLORS } from '@kuva/doc-viewer';
	import CodePreview from '#lib/components/CodePreview.svelte';
	import { fileTypeMeta } from '#lib/file-icons.ts';
	import { galleryFilePreviewKind, TEXT_FILE_PREVIEW_MAX_BYTES } from '#lib/file-preview.ts';
	import { viewerPath } from '#lib/upload-links.ts';

	let { upload, rawSrc: rawSrcProp }: { upload: UploadDTO; rawSrc?: string } = $props();

	type ArchiveRootFolder = { type: 'folder'; name: string; fileCount: number };
	type ArchiveRootFile = { type: 'file'; entry: ArchivePreviewDTO['entries'][number] };
	type ArchiveRootRow = ArchiveRootFolder | ArchiveRootFile;

	const previewKind = $derived(galleryFilePreviewKind(upload));
	const fileMeta = $derived(fileTypeMeta(upload));
	const FileTypeIcon = $derived(fileMeta.icon);
	const rawSrc = $derived(rawSrcProp ?? `${viewerPath(upload)}/raw?preview=1`);
	const videoSrc = $derived(`${rawSrc}${rawSrc.includes('?') ? '&' : '?'}stream=1`);
	const archiveRootRows = $derived.by(() => buildArchiveRootRows(archivePreview?.entries ?? []));
	const archiveVisibleRows = $derived(archiveRootRows.slice(0, 5));

	let host = $state<HTMLDivElement>();
	let visible = $state(false);
	let textPreview = $state('');
	let archivePreview = $state<ArchivePreviewDTO | null>(null);
	let documentFailed = $state(false);
	let previewFailed = $state(false);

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
		previewFailed = false;

		void (async () => {
			try {
				if (kind === 'text') {
					const response = await fetch(rawSrc, {
						credentials: 'same-origin',
						signal: controller.signal,
					});
					if (!response.ok) {
						if (!cancelled) previewFailed = true;
						return;
					}
					const buffer = await response.arrayBuffer();
					if (buffer.byteLength > TEXT_FILE_PREVIEW_MAX_BYTES) {
						if (!cancelled) previewFailed = true;
						return;
					}
					const bytes = new Uint8Array(buffer);
					if (bytes.includes(0)) {
						if (!cancelled) previewFailed = true;
						return;
					}
					const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
					if (!cancelled) textPreview = text.slice(0, 1800);
					return;
				}

				const response = await fetch(
					`/api/shares/${encodeURIComponent(upload.shortId)}?preview=1`,
					{
						credentials: 'same-origin',
						headers: { accept: 'application/json' },
						signal: controller.signal,
					},
				);
				if (!response.ok) {
					if (!cancelled) previewFailed = true;
					return;
				}
				const body = (await response.json()) as { archive?: ArchivePreviewDTO };
				if (!cancelled) {
					if (body.archive) archivePreview = body.archive;
					else previewFailed = true;
				}
			} catch (error) {
				if (!cancelled && !(error instanceof DOMException && error.name === 'AbortError')) {
					previewFailed = true;
				}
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
	{:else if previewKind === 'document' && !documentFailed}
		<div class="bg-mantle size-full overflow-hidden p-3">
			<div class="skeleton h-3 w-24 rounded"></div>
			<div class="skeleton mt-3 h-[calc(100%-1.5rem)] rounded-lg"></div>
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
	{:else if previewKind === 'archive' || previewKind === 'text'}
		{#if !previewFailed}
			<div class="bg-mantle size-full overflow-hidden p-3">
				{#if previewKind === 'archive'}
					<div
						class="text-overlay0 flex items-center gap-1.5 font-mono text-[9px] tracking-[0.08em] uppercase"
					>
						<Archive class="text-mauve size-3.5" aria-hidden="true" />
						<span class="skeleton h-2 w-12 rounded"></span>
						<span aria-hidden="true">·</span>
						<span class="skeleton h-2 w-16 rounded"></span>
					</div>
				{:else}
					<div class="skeleton h-2.5 w-24 rounded"></div>
				{/if}
				<div class="mt-3 space-y-2.5">
					{#each [78, 61, 86, 67, 52] as width}
						<div class="skeleton h-2.5 rounded" style={`width:${width}%`}></div>
					{/each}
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
	{:else if previewKind === 'video' && visible}
		<div class="bg-crust relative size-full overflow-hidden">
			<video
				src={videoSrc}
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
	{:else if previewKind === 'video'}
		<div class="skeleton size-full rounded-none"></div>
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
