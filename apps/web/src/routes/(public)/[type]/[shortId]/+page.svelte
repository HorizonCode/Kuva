<script lang="ts">
	import { goto, refreshAll } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import DOMPurify from 'dompurify';
	import { marked } from 'marked';
	import {
		formatBytes,
		formatDate,
		type ArchiveEntryDTO,
		type ArchiveEntryPreviewDTO,
	} from '@kuva/shared';
	import CodeEditor from '@kuva/code-editor/CodeEditor.svelte';
	import {
		detectCodeLanguage,
		languageName,
		lineHighlightHash,
		parseLineHighlights,
		type LineHighlight,
	} from '@kuva/code-editor';
	import DocViewer from '@kuva/doc-viewer/DocViewer.svelte';
	import { isDocumentViewable, PUBLIC_DOC_VIEWER_COLORS } from '@kuva/doc-viewer';
	import {
		Archive,
		ArrowUpRight,
		Braces,
		ChevronRight,
		Copy,
		Download,
		ExternalLink,
		Eye,
		EyeOff,
		FileText,
		Folder,
		FolderUp,
		Image as ImageIcon,
		Link2,
		Loader2,
		Lock,
		Maximize2,
		Minimize2,
		Music,
		Search,
		Share2,
		Timer,
		X,
	} from '@lucide/svelte';
	import CodeLanguageSelect from '#lib/components/CodeLanguageSelect.svelte';
	import DownloadWarningDialog from '#lib/components/DownloadWarningDialog.svelte';
	import FilePreviewFallback from '#lib/components/FilePreviewFallback.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import PsdPreview from '#lib/components/PsdPreview.svelte';
	import PublicShareHeader from '#lib/components/PublicShareHeader.svelte';
	import ScanStatus from '#lib/components/ScanStatus.svelte';
	import ShareCodeDialog from '#lib/components/ShareCodeDialog.svelte';
	import { Button as UiButton, buttonVariants } from '#lib/components/ui/button/index.ts';
	import { Card } from '#lib/components/ui/card/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { fileTypeMeta } from '#lib/file-icons.ts';
	import { fileMediaKind } from '#lib/file-preview.ts';
	import { isPsdPreviewable } from '#lib/psd-preview.ts';
	import { cn, copyText } from '#lib/utils.ts';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const brand = $derived(data.instance);

	const share = $derived(data.share);
	const label = $derived(
		share.kind === 'text'
			? 'paste'
			: share.kind === 'file'
				? 'file'
				: share.kind === 'link'
					? 'link'
					: 'image',
	);
	const canonicalUrl = $derived(`${page.url.origin}${page.url.pathname}`);
	const rawUrl = $derived(`/${page.params.type}/${share.shortId}/raw`);
	const title = $derived(
		share.locked ? `Protected ${label}` : share.oneTimePreview ? `One-time ${label}` : share.name,
	);
	const description = $derived(
		share.locked
			? `Enter the password to open this ${label} on ${brand.name}.`
			: share.oneTimePreview
				? `This ${label} can only be opened once.`
				: share.kind === 'image'
					? `${share.width ?? '?'} × ${share.height ?? '?'} · ${formatBytes(share.sizeBytes)} on ${brand.name}`
					: share.kind === 'file'
						? `${formatBytes(share.sizeBytes)} ${share.mimeType} file shared on ${brand.name}`
						: share.kind === 'text'
							? `Text paste · ${formatBytes(share.sizeBytes)} on ${brand.name}`
							: (share.targetUrl ?? `Link shared on ${brand.name}`),
	);

	const socialImage = $derived(
		share.kind === 'image' && !share.locked && !share.oneTimePreview
			? `${page.url.origin}${rawUrl}`
			: `${page.url.origin}/og-card.png?kind=${share.kind}`,
	);
	const socialImageType = $derived(
		share.kind === 'image' && !share.locked && !share.oneTimePreview ? share.mimeType : 'image/png',
	);
	const unlockError = $derived(
		form?.error ?? (share.unlockExpired ? 'Unlock expired. Enter the password again.' : ''),
	);
	const code = $derived(share.text ?? '');
	const isSvgImage = $derived(
		share.kind === 'image' && share.mimeType === 'image/svg+xml' && share.status === 'ready',
	);
	let svgView = $state<'image' | 'code'>('image');
	let svgSource = $state('');
	let svgSourceLoaded = $state(false);
	let svgLoading = $state(false);
	let svgLoadError = $state('');
	let svgSourceRequest = 0;

	$effect(() => {
		void share.shortId;
		svgSourceRequest += 1;
		svgView = 'image';
		svgSource = '';
		svgSourceLoaded = false;
		svgLoading = false;
		svgLoadError = '';
	});

	async function selectSvgView(view: 'image' | 'code'): Promise<void> {
		svgView = view;
		if (view === 'code' && !svgSourceLoaded) await loadSvgSource();
	}

	async function loadSvgSource(): Promise<void> {
		if (svgLoading) return;
		const request = ++svgSourceRequest;
		svgLoading = true;
		svgLoadError = '';
		try {
			const response = await fetch(rawUrl, { headers: { accept: 'image/svg+xml' } });
			if (!response.ok) throw new Error(`SVG source could not be loaded (${response.status}).`);
			const source = await response.text();
			if (request !== svgSourceRequest) return;
			svgSource = source;
			svgSourceLoaded = true;
		} catch (error) {
			if (request !== svgSourceRequest) return;
			svgLoadError = error instanceof Error ? error.message : 'SVG source could not be loaded.';
		} finally {
			if (request === svgSourceRequest) svgLoading = false;
		}
	}

	const detectedLanguage = $derived(detectCodeLanguage(code));
	let languageChoice = $state('auto');
	const editorLanguage = $derived(
		languageChoice === 'auto' ? (detectedLanguage?.id ?? 'plaintext') : languageChoice,
	);
	let lineHighlights = $state<LineHighlight[] | undefined>();
	let fullscreenActive = $state(false);
	let fullscreenSupported = $state(false);
	type ArchivePreviewState = {
		entry: ArchiveEntryDTO;
		status: 'loading' | 'text' | 'image' | 'error';
		text?: string;
		imageUrl?: string;
		error?: string;
	};
	let archivePreview = $state<ArchivePreviewState | null>(null);
	let archivePreviewRequest = 0;
	let archiveMarkdownView = $state<'rendered' | 'raw'>('rendered');
	let archiveLineHighlights = $state<LineHighlight[] | undefined>();
	const archivePreviewLanguage = $derived(
		archivePreview?.status === 'text'
			? archiveEntryLanguage(archivePreview.entry.path, archivePreview.text ?? '')
			: 'plaintext',
	);
	const archivePreviewLineCount = $derived(
		archivePreview?.status === 'text' ? archiveTextLineCount(archivePreview.text ?? '') : 0,
	);
	const archiveMarkdownHtml = $derived.by(() => {
		if (
			archivePreview?.status !== 'text' ||
			archivePreviewLanguage !== 'markdown' ||
			archiveMarkdownView !== 'rendered'
		) {
			return '';
		}
		return renderArchiveMarkdown(archivePreview.text ?? '');
	});
	let archiveSearch = $state('');
	let archiveCurrentFolderPath = $state('');
	let shareOpen = $state(false);
	let downloadWarningOpen = $state(false);
	let pendingDownload = $state<{ href: string; filename: string } | null>(null);
	const shareCodeTarget = $derived(
		share.locked || share.oneTimePreview || share.status !== 'ready'
			? null
			: {
					name: share.name,
					kind: share.kind,
					pageUrl: canonicalUrl,
					rawUrl: `${page.url.origin}${rawUrl}`,
					targetUrl: share.targetUrl,
				},
	);
	const ARCHIVE_FILE_PARAM = 'file';
	const ARCHIVE_RAW_PARAM = 'raw';

	onMount(() => {
		fullscreenSupported = document.fullscreenEnabled;
		const update = () => (fullscreenActive = document.fullscreenElement !== null);
		update();
		document.addEventListener('fullscreenchange', update);
		void restoreArchivePreviewFromUrl();
		return () => document.removeEventListener('fullscreenchange', update);
	});

	async function toggleFullscreen(): Promise<void> {
		try {
			if (document.fullscreenElement) await document.exitFullscreen();
			else await document.documentElement.requestFullscreen();
		} catch {
			toasts.error('Fullscreen unavailable', 'Your browser could not enter fullscreen mode.');
		}
	}

	const canPreviewDocument = $derived(
		share.kind === 'file' &&
			share.status === 'ready' &&
			!share.locked &&
			!share.oneTimePreview &&
			isDocumentViewable(share.extension || share.originalName, share.mimeType),
	);
	const mediaKind = $derived(
		share.kind === 'file' && share.status === 'ready' && !share.locked && !share.oneTimePreview
			? fileMediaKind(share)
			: null,
	);
	const mediaSrc = $derived(`${rawUrl}?stream=1`);
	const canPreviewTextFile = $derived(
		share.kind === 'file' &&
			share.status === 'ready' &&
			!share.locked &&
			!share.oneTimePreview &&
			typeof share.text === 'string',
	);
	const textFileContent = $derived(
		share.kind === 'file' && typeof share.text === 'string' ? share.text : '',
	);
	const canPreviewArchive = $derived(
		share.kind === 'file' &&
			share.status === 'ready' &&
			!share.locked &&
			!share.oneTimePreview &&
			share.archive !== undefined,
	);
	const canPreviewPsd = $derived(
		share.kind === 'file' &&
			share.status === 'ready' &&
			!share.locked &&
			!share.oneTimePreview &&
			!share.previewDisabled &&
			isPsdPreviewable(share),
	);
	const archiveEntries = $derived(
		share.archive
			? [...share.archive.entries].sort((a, b) =>
					a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }),
				)
			: [],
	);
	const archiveTotalSize = $derived(
		archiveEntries.reduce((total, entry) => total + (entry.directory ? 0 : entry.size), 0),
	);
	const archiveSearchQuery = $derived(archiveSearch.trim().toLowerCase());
	const archiveTree = $derived(buildArchiveTree(archiveEntries));
	const archiveCurrentFolder = $derived(findArchiveFolder(archiveTree, archiveCurrentFolderPath));
	const archiveBreadcrumbs = $derived.by(() => {
		const segments = archiveCurrentFolderPath.split('/').filter(Boolean);
		return segments.map((name, index) => ({
			name,
			path: segments.slice(0, index + 1).join('/'),
		}));
	});
	const archiveSearchScope = $derived(archiveCurrentFolder?.children ?? archiveTree);
	const archiveFilteredTree = $derived(filterArchiveTree(archiveSearchScope, archiveSearchQuery));
	const archiveSearchFiles = $derived(
		archiveSearchQuery ? collectArchiveFiles(archiveFilteredTree) : [],
	);
	const archiveVisibleFileCount = $derived(archiveSearchFiles.length);
	const archiveRows = $derived.by((): ArchiveBrowserRow[] => {
		if (archiveSearchQuery) {
			return archiveSearchFiles.map((file) => ({ type: 'file', entry: file.entry }));
		}
		return (archiveCurrentFolder?.children ?? archiveTree).map((node) =>
			node.type === 'folder'
				? { type: 'folder', folder: node }
				: { type: 'file', entry: node.entry },
		);
	});
	const directRawUrl = $derived(
		share.kind === 'image' || share.kind === 'text' ? `${rawUrl}?download=1` : rawUrl,
	);
	const oneTimeHref = $derived(
		share.kind === 'image' || share.kind === 'file'
			? share.previewDisabled
				? directRawUrl
				: rawUrl
			: share.kind === 'text' && share.previewDisabled
				? directRawUrl
				: `${page.url.pathname}?open=1`,
	);
	const oneTimeLabel = $derived(
		share.kind === 'image'
			? share.previewDisabled
				? 'Download image'
				: 'Open image'
			: share.kind === 'file'
				? 'Open file'
				: share.kind === 'text'
					? share.previewDisabled
						? 'Download paste'
						: 'Open paste'
					: 'Open link',
	);

	const oneTimeSavesFile = $derived(
		share.kind === 'file' ||
			((share.kind === 'image' || share.kind === 'text') && share.previewDisabled),
	);
	const dimensions = $derived(
		share.width && share.height ? `${share.width} × ${share.height}` : 'Processing',
	);

	const targetHost = $derived.by(() => {
		try {
			return new URL(share.targetUrl ?? '').hostname;
		} catch {
			return 'link';
		}
	});

	$effect(() => {
		lineHighlights = parseLineHighlights(page.url.hash);
	});

	$effect(() => {
		if (share.status !== 'processing') return;
		const timer = window.setInterval(() => void refreshAll(), 2000);
		return () => window.clearInterval(timer);
	});

	function selectLines(start: number, end: number): void {
		lineHighlights = [{ start, end }];
		goto(`${page.url.pathname}${page.url.search}${lineHighlightHash(start, end)}`, {
			shallow: true,
			replace: true,
		});
	}

	function clearLines(): void {
		lineHighlights = undefined;
		goto(`${page.url.pathname}${page.url.search}`, { shallow: true, replace: true });
	}

	function selectArchiveLines(start: number, end: number): void {
		const highlights = [{ start, end }];
		archiveLineHighlights = highlights;
		if (archivePreview) {
			syncArchivePreviewUrl(
				archivePreview.entry.path,
				highlights,
				archivePreviewLanguage === 'markdown' ? true : undefined,
			);
		}
	}

	function clearArchiveLines(): void {
		archiveLineHighlights = undefined;
		if (archivePreview) {
			syncArchivePreviewUrl(
				archivePreview.entry.path,
				undefined,
				archivePreviewLanguage === 'markdown' ? archiveMarkdownView === 'raw' : undefined,
			);
		}
	}

	function setArchiveMarkdownView(view: 'rendered' | 'raw'): void {
		archiveMarkdownView = view;
		if (archivePreview?.status !== 'text' || archivePreviewLanguage !== 'markdown') return;
		syncArchivePreviewUrl(
			archivePreview.entry.path,
			view === 'raw' ? archiveLineHighlights : undefined,
			view === 'raw',
		);
	}

	function archiveEntryName(path: string): string {
		const separator = path.lastIndexOf('/');
		return separator < 0 ? path : path.slice(separator + 1);
	}

	const ARCHIVE_ENTRY_LANGUAGES: Record<string, string> = {
		ts: 'typescript',
		tsx: 'typescript',
		js: 'javascript',
		jsx: 'javascript',
		mjs: 'javascript',
		cjs: 'javascript',
		py: 'python',
		java: 'java',
		cs: 'csharp',
		go: 'go',
		rs: 'rust',
		c: 'cpp',
		h: 'cpp',
		cc: 'cpp',
		cpp: 'cpp',
		hpp: 'cpp',
		rb: 'ruby',
		php: 'php',
		swift: 'swift',
		kt: 'kotlin',
		kts: 'kotlin',
		dart: 'dart',
		scala: 'scala',
		lua: 'lua',
		r: 'r',
		pl: 'perl',
		sh: 'shell',
		bash: 'shell',
		zsh: 'shell',
		ps1: 'powershell',
		sql: 'sql',
		html: 'html',
		htm: 'html',
		vue: 'html',
		svelte: 'html',
		css: 'css',
		scss: 'scss',
		less: 'less',
		json: 'json',
		jsonc: 'json',
		yaml: 'yaml',
		yml: 'yaml',
		xml: 'xml',
		svg: 'xml',
		md: 'markdown',
		markdown: 'markdown',
		graphql: 'graphql',
		gql: 'graphql',
		proto: 'protobuf',
		ini: 'ini',
		toml: 'ini',
		env: 'ini',
		conf: 'ini',
		properties: 'ini',
	};

	const ARCHIVE_ENTRY_FILENAME_LANGUAGES: Record<string, string> = {
		dockerfile: 'dockerfile',
		makefile: 'plaintext',
		'cmakelists.txt': 'plaintext',
	};

	function archiveEntryLanguage(path: string, text: string): string {
		const name = archiveEntryName(path).toLowerCase();
		const byName = ARCHIVE_ENTRY_FILENAME_LANGUAGES[name];
		if (byName) return byName;

		const dot = name.lastIndexOf('.');
		const extension = dot > 0 ? name.slice(dot + 1) : name.startsWith('.') ? name.slice(1) : '';
		const byExtension = ARCHIVE_ENTRY_LANGUAGES[extension];
		if (byExtension) return byExtension;

		return detectCodeLanguage(text)?.id ?? 'plaintext';
	}

	function archiveTextLineCount(text: string): number {
		let lines = 1;
		for (let index = 0; index < text.length; index += 1) {
			const code = text.charCodeAt(index);
			if (code === 10 || (code === 13 && text.charCodeAt(index + 1) !== 10)) lines += 1;
		}
		return lines;
	}

	function renderArchiveMarkdown(source: string): string {
		try {
			const html = marked.parse(source, { async: false, breaks: false, gfm: true });
			return DOMPurify.sanitize(html, {
				USE_PROFILES: { html: true },
				FORBID_TAGS: [
					'style',
					'form',
					'input',
					'button',
					'textarea',
					'select',
					'option',
					'iframe',
					'object',
					'embed',
				],
				FORBID_ATTR: ['style'],
			});
		} catch {
			return '';
		}
	}

	type ArchiveTreeFolder = {
		type: 'folder';
		path: string;
		name: string;
		children: ArchiveTreeNode[];
		fileCount: number;
	};
	type ArchiveTreeFile = {
		type: 'file';
		entry: ArchiveEntryDTO;
		name: string;
	};
	type ArchiveTreeNode = ArchiveTreeFolder | ArchiveTreeFile;
	type ArchiveBrowserRow =
		{ type: 'folder'; folder: ArchiveTreeFolder } | { type: 'file'; entry: ArchiveEntryDTO };

	function makeArchiveFolder(path: string, name: string): ArchiveTreeFolder {
		return { type: 'folder', path, name, children: [], fileCount: 0 };
	}

	function buildArchiveTree(entries: ArchiveEntryDTO[]): ArchiveTreeNode[] {
		const root = makeArchiveFolder('', '');
		const folders = new Map<string, ArchiveTreeFolder>([['', root]]);
		const seenFiles = new Set<string>();

		function ensureFolder(path: string): ArchiveTreeFolder {
			const existing = folders.get(path);
			if (existing) return existing;

			const separator = path.lastIndexOf('/');
			const parentPath = separator < 0 ? '' : path.slice(0, separator);
			const name = separator < 0 ? path : path.slice(separator + 1);
			const folder = makeArchiveFolder(path, name);
			ensureFolder(parentPath).children.push(folder);
			folders.set(path, folder);
			return folder;
		}

		for (const entry of entries) {
			if (!entry.directory) continue;
			const segments = entry.path.split('/').filter(Boolean);
			let path = '';
			for (const segment of segments) {
				path = path ? `${path}/${segment}` : segment;
				ensureFolder(path);
			}
		}

		for (const entry of entries) {
			if (entry.directory || seenFiles.has(entry.path) || folders.has(entry.path)) continue;
			const separator = entry.path.lastIndexOf('/');
			const parentPath = separator < 0 ? '' : entry.path.slice(0, separator);
			const name = separator < 0 ? entry.path : entry.path.slice(separator + 1);
			if (!name) continue;
			seenFiles.add(entry.path);
			ensureFolder(parentPath).children.push({ type: 'file', entry, name });
		}

		sortArchiveTree(root.children);
		setArchiveFileCounts(root);
		return root.children;
	}

	function sortArchiveTree(nodes: ArchiveTreeNode[]): void {
		nodes.sort((a, b) => {
			if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
			return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
		});
		for (const node of nodes) if (node.type === 'folder') sortArchiveTree(node.children);
	}

	function countArchiveFiles(nodes: ArchiveTreeNode[]): number {
		return nodes.reduce(
			(total, node) => total + (node.type === 'folder' ? countArchiveFiles(node.children) : 1),
			0,
		);
	}

	function setArchiveFileCounts(folder: ArchiveTreeFolder): number {
		let count = 0;
		for (const child of folder.children) {
			count += child.type === 'folder' ? setArchiveFileCounts(child) : 1;
		}
		folder.fileCount = count;
		return count;
	}

	function filterArchiveTree(nodes: ArchiveTreeNode[], query: string): ArchiveTreeNode[] {
		if (!query) return nodes;
		const filtered: ArchiveTreeNode[] = [];
		for (const node of nodes) {
			if (node.type === 'file') {
				if (node.name.toLowerCase().includes(query)) filtered.push(node);
				continue;
			}

			const children = filterArchiveTree(node.children, query);
			if (children.length > 0) {
				filtered.push({ ...node, children, fileCount: countArchiveFiles(children) });
			}
		}
		return filtered;
	}

	function findArchiveFolder(
		nodes: ArchiveTreeNode[],
		path: string,
	): ArchiveTreeFolder | undefined {
		const segments = path.split('/').filter(Boolean);
		let level = nodes;
		let folder: ArchiveTreeFolder | undefined;
		for (const segment of segments) {
			folder = level.find(
				(node): node is ArchiveTreeFolder => node.type === 'folder' && node.name === segment,
			);
			if (!folder) return;
			level = folder.children;
		}
		return folder;
	}

	function collectArchiveFiles(nodes: ArchiveTreeNode[]): ArchiveTreeFile[] {
		const files: ArchiveTreeFile[] = [];
		for (const node of nodes) {
			if (node.type === 'file') files.push(node);
			else files.push(...collectArchiveFiles(node.children));
		}
		return files;
	}

	function openArchiveFolder(path: string): void {
		archiveSearch = '';
		archiveCurrentFolderPath = path;
	}

	function archiveParentPath(path: string): string {
		const separator = path.lastIndexOf('/');
		return separator < 0 ? '' : path.slice(0, separator);
	}

	function archiveSearchPath(path: string): string {
		const prefix = archiveCurrentFolderPath ? `${archiveCurrentFolderPath}/` : '';
		return path.startsWith(prefix) ? path.slice(prefix.length) : path;
	}

	function archiveEntryApiUrl(path: string, raw = false): string {
		return `/api/shares/${encodeURIComponent(share.shortId)}/archive/entry${raw ? '/raw' : ''}?path=${encodeURIComponent(path)}`;
	}

	function archivePreviewUrl(
		path: string | null,
		highlights?: LineHighlight[],
		raw?: boolean,
	): string {
		const url = new URL(page.url.href);
		if (path) {
			url.searchParams.set(ARCHIVE_FILE_PARAM, path);
			if (raw) url.searchParams.set(ARCHIVE_RAW_PARAM, '1');
			else url.searchParams.delete(ARCHIVE_RAW_PARAM);
		} else {
			url.searchParams.delete(ARCHIVE_FILE_PARAM);
			url.searchParams.delete(ARCHIVE_RAW_PARAM);
		}
		const query = url.searchParams.toString();
		const search = query ? `?${query.replace(/(^|&)raw=1(?=&|$)/, '$1raw')}` : '';
		const highlight = highlights?.[0];
		url.hash = highlight ? lineHighlightHash(highlight.start, highlight.end) : '';
		return `${url.pathname}${search}${url.hash}`;
	}

	function syncArchivePreviewUrl(
		path: string | null,
		highlights?: LineHighlight[],
		raw?: boolean,
	): void {
		goto(archivePreviewUrl(path, highlights, raw), { shallow: true, replace: true });
	}

	function closeArchivePreview(): void {
		archivePreviewRequest += 1;
		archivePreview = null;
		archiveLineHighlights = undefined;
		syncArchivePreviewUrl(null);
	}

	function archivePreviewErrorMessage(status: number, fallback: string): string {
		if (status === 401) return 'Unlock expired. Reload the page to enter the password again.';
		if (status === 404) return 'That file is no longer available in this archive.';
		if (status === 413)
			return 'This file is too large to preview. Download the archive to open it.';
		if (status === 415) return 'This file type cannot be previewed here.';
		if (status === 429) return 'Too many previews. Try again in a moment.';
		return fallback;
	}

	async function openArchiveEntry(
		entry: ArchiveEntryDTO,
		options?: {
			syncUrl?: boolean;
			highlights?: LineHighlight[];
			raw?: boolean;
		},
	): Promise<void> {
		if (entry.directory || !entry.previewKind) return;
		const request = ++archivePreviewRequest;
		archiveLineHighlights = undefined;
		archiveCurrentFolderPath = archiveParentPath(entry.path);
		if (options?.syncUrl !== false) syncArchivePreviewUrl(entry.path);

		if (entry.previewKind === 'image') {
			archivePreview = {
				entry,
				status: 'image',
				imageUrl: archiveEntryApiUrl(entry.path, true),
			};
			return;
		}

		archiveMarkdownView = 'rendered';
		archivePreview = { entry, status: 'loading' };
		try {
			const response = await fetch(archiveEntryApiUrl(entry.path), {
				headers: { accept: 'application/json' },
				cache: 'no-store',
			});
			if (request !== archivePreviewRequest) return;
			if (!response.ok) {
				let message = archivePreviewErrorMessage(response.status, 'Could not open this file.');
				try {
					const body = (await response.json()) as { error?: string };
					if (body.error) message = body.error;
				} catch {
					// Keep the status-based message when the response is not JSON.
				}
				archivePreview = { entry, status: 'error', error: message };
				return;
			}

			const preview = (await response.json()) as ArchiveEntryPreviewDTO;
			if (request !== archivePreviewRequest) return;
			const markdown = archiveEntryLanguage(entry.path, preview.text) === 'markdown';
			const raw = markdown ? (options?.raw ?? Boolean(options?.highlights)) : false;
			if (markdown) archiveMarkdownView = raw ? 'raw' : 'rendered';
			archivePreview = { entry, status: 'text', text: preview.text };
			if (options?.highlights) archiveLineHighlights = options.highlights;
			if (options?.syncUrl !== false) {
				syncArchivePreviewUrl(
					entry.path,
					raw ? options?.highlights : undefined,
					markdown ? raw : undefined,
				);
			}
		} catch {
			if (request !== archivePreviewRequest) return;
			archivePreview = {
				entry,
				status: 'error',
				error: 'Could not open this file. Try again.',
			};
		}
	}

	async function restoreArchivePreviewFromUrl(): Promise<void> {
		const path = page.url.searchParams.get(ARCHIVE_FILE_PARAM);
		if (!path) return;
		const entry = archiveEntries.find(
			(candidate) => candidate.path === path && !candidate.directory && candidate.previewKind,
		);
		if (!entry) return;
		const raw = page.url.searchParams.has(ARCHIVE_RAW_PARAM);
		await openArchiveEntry(entry, {
			syncUrl: false,
			highlights: raw ? parseLineHighlights(page.url.hash) : undefined,
			raw,
		});
	}

	function archiveImageError(): void {
		if (archivePreview?.status !== 'image') return;
		archivePreview = {
			...archivePreview,
			status: 'error',
			error: 'This image could not be previewed. It may be too large or damaged.',
		};
	}

	function handleArchivePreviewKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && archivePreview) closeArchivePreview();
	}

	function requestDownload(href: string, filename: string): void {
		pendingDownload = {
			href: new URL(href, page.url.origin).href,
			filename,
		};
		downloadWarningOpen = true;
	}

	function interceptDownloads(node: HTMLElement) {
		function handleClick(event: MouseEvent): void {
			if (share.kind !== 'image' && share.kind !== 'file') return;
			if (!(event.target instanceof Element)) return;
			const link = event.target.closest<HTMLAnchorElement>('a[download]');
			if (!link || !node.contains(link)) return;

			event.preventDefault();
			requestDownload(link.href, link.getAttribute('download') || share.originalName);
		}

		node.addEventListener('click', handleClick);
		return {
			destroy: () => node.removeEventListener('click', handleClick),
		};
	}

	function handleOneTimeDownload(event: MouseEvent): void {
		if (!oneTimeSavesFile) return;
		event.preventDefault();
		requestDownload(oneTimeHref, share.originalName);
	}

	function confirmDownload(): void {
		if (!pendingDownload || share.scanStatus === 'infected') return;
		const { href, filename } = pendingDownload;
		downloadWarningOpen = false;
		pendingDownload = null;

		const link = document.createElement('a');
		link.href = href;
		link.download = filename;
		link.style.display = 'none';
		document.body.appendChild(link);
		link.click();
		link.remove();
	}

	function closeDownloadWarning(): void {
		downloadWarningOpen = false;
		pendingDownload = null;
	}

	async function copy(value: string, message: string): Promise<void> {
		try {
			await copyText(value);
			toasts.success(message, 'Ready to paste.');
		} catch {
			toasts.error('Could not copy to clipboard', 'Select the text and copy it manually.');
		}
	}
</script>

<svelte:head>
	<title>{title} · {brand.name}</title>
	<meta name="description" content={description} />
	<meta name="theme-color" content={brand.backgroundColor} />
	<meta name="robots" content="noindex" />
	<link rel="canonical" href={canonicalUrl} />
	<meta property="og:site_name" content={brand.name} />
	<meta property="og:type" content="website" />
	<meta property="og:title" content={title} />
	<meta property="og:description" content={description} />
	<meta property="og:url" content={canonicalUrl} />
	<meta property="og:image" content={socialImage} />
	<meta property="og:image:type" content={socialImageType} />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta property="og:image:alt" content={`${title} on ${brand.name}`} />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={title} />
	<meta name="twitter:description" content={description} />
	<meta name="twitter:image" content={socialImage} />
	<meta name="twitter:image:alt" content={`${title} on ${brand.name}`} />
</svelte:head>

<svelte:window onkeydown={handleArchivePreviewKeydown} />

{#snippet fullscreenControl()}
	{#if fullscreenSupported}
		<UiButton
			variant="ghost"
			size="icon-sm"
			onclick={toggleFullscreen}
			aria-label={fullscreenActive ? 'Exit fullscreen' : 'Enter fullscreen'}
			title={fullscreenActive ? 'Exit fullscreen' : 'Enter fullscreen'}
		>
			{#if fullscreenActive}
				<Minimize2 class="size-4" aria-hidden="true" />
			{:else}
				<Maximize2 class="size-4" aria-hidden="true" />
			{/if}
		</UiButton>
	{/if}
{/snippet}

<div
	class={cn('page-enter', data.fullscreen && 'flex h-full min-h-0 flex-col')}
	use:interceptDownloads
>
	{#if share.private}
		<div class={cn('mb-4 shrink-0', data.fullscreen && 'px-4 pt-4 sm:px-6 lg:px-8')}>
			<div
				class={cn(
					'border-yellow/25 bg-yellow/[0.06] mx-auto flex items-start gap-3 rounded-xl border px-4 py-3',
					data.fullscreen ? 'max-w-6xl' : 'max-w-[1480px]',
				)}
			>
				<Lock class="text-yellow mt-0.5 size-4 shrink-0" aria-hidden="true" />
				<div>
					<p class="text-yellow text-xs font-semibold">Private share</p>
					<p class="text-subtext0 mt-0.5 text-xs">
						Sharing is turned off, so only you can view this page while signed in.
					</p>
				</div>
			</div>
		</div>
	{/if}
	{#if share.kind === 'image' || share.kind === 'file' || shareCodeTarget}
		<div class={cn('mb-4 shrink-0', data.fullscreen && 'px-4 pt-4 sm:px-6 lg:px-8')}>
			<div
				class={cn(
					'mx-auto flex w-full flex-wrap items-center justify-between gap-2',
					data.fullscreen ? 'max-w-6xl' : 'max-w-[1480px]',
				)}
			>
				<div class="flex min-h-8 items-center">
					{#if share.kind === 'image' || share.kind === 'file'}
						<ScanStatus status={share.scanStatus} />
					{:else}
						<p class="text-overlay0 font-mono text-[9px] tracking-[0.12em] uppercase">
							Shared {label}
						</p>
					{/if}
				</div>
				{#if shareCodeTarget}
					<UiButton
						variant="secondary"
						size="sm"
						class="h-9 gap-1.5 rounded-full px-3.5 shadow-lg"
						onclick={() => (shareOpen = true)}
						aria-label="Share this upload"
					>
						<Share2 class="size-3.5" aria-hidden="true" />
						Share / QR
					</UiButton>
				{/if}
			</div>
		</div>
	{/if}
	{#if share.locked}
		<Card class="mx-auto mt-[6vh] w-full max-w-[500px] gap-0 p-6 sm:p-9">
			<div class="bg-mauve/10 text-mauve grid size-14 place-items-center rounded-2xl">
				<Lock class="size-6" aria-hidden="true" />
			</div>
			<p class="text-mauve mt-5 font-mono text-[9px] font-semibold tracking-[0.14em] uppercase">
				Protected share
			</p>
			<h1 class="text-text mt-1 text-2xl font-semibold tracking-[-0.035em]">
				Protected {label}
			</h1>
			<p class="text-subtext0 mt-2 text-[13px] leading-6">
				This {label} is protected. Enter its password to open it.
			</p>
			{#if unlockError}
				<p class="text-red mt-4 text-xs">{unlockError}</p>
			{/if}
			<form method="POST" action="?/unlock" class="mt-6 space-y-3">
				<Label for="share-password">Password</Label>
				<Input
					id="share-password"
					name="password"
					type="password"
					required
					maxlength={200}
					autocomplete="current-password"
					autofocus
				/>
				<UiButton type="submit" class="w-full">Unlock share</UiButton>
			</form>
		</Card>
	{:else if share.status === 'processing'}
		<Card class="p-12 text-center">
			<Loader2 class="text-mauve mx-auto size-8 animate-spin" aria-hidden="true" />
			<h1 class="text-text mt-4 text-lg font-semibold">Processing {label}</h1>
			<p class="text-subtext0 mt-1.5 text-xs">This page refreshes automatically.</p>
		</Card>
	{:else if share.oneTimePreview}
		<Card class="mx-auto mt-[6vh] w-full max-w-[500px] gap-0 p-6 text-center sm:p-9">
			<div class="bg-yellow/10 text-yellow mx-auto grid size-14 place-items-center rounded-2xl">
				<Timer class="size-6" aria-hidden="true" />
			</div>
			<p class="text-yellow mt-5 font-mono text-[9px] font-semibold tracking-[0.14em] uppercase">
				One-time share
			</p>
			<h1 class="text-text mt-1 text-2xl font-semibold tracking-[-0.035em]">
				One-time {label}
			</h1>
			<p class="text-subtext0 mt-2 text-[13px] leading-6">
				This {label} can only be opened once. The share will be deleted after it is downloaded or viewed.
			</p>
			<UiButton
				class="mt-6 w-full"
				href={oneTimeHref}
				onclick={handleOneTimeDownload}
				data-sveltekit-preload-data="off"
				data-sveltekit-reload
			>
				{oneTimeLabel}
				<ArrowUpRight class="size-3.5" aria-hidden="true" />
			</UiButton>
			<p class="text-overlay0 mt-3 text-[10px]">This action cannot be undone.</p>
		</Card>
	{:else if share.kind === 'image'}
		{#if isSvgImage}
			<div class="mb-2 flex justify-end">
				<div
					class="bg-crust/50 flex items-center gap-0.5 rounded-lg border border-white/[0.075] p-0.5"
					role="group"
					aria-label="SVG view"
				>
					<button
						type="button"
						class="flex items-center gap-1 rounded-md px-2.5 py-1 font-mono text-[9px] font-semibold tracking-[0.06em] uppercase transition-colors {svgView ===
						'image'
							? 'text-text bg-white/[0.08]'
							: 'text-overlay0 hover:text-subtext0'}"
						aria-pressed={svgView === 'image'}
						onclick={() => void selectSvgView('image')}
					>
						<ImageIcon class="size-3" aria-hidden="true" />
						Image
					</button>
					<button
						type="button"
						class="flex items-center gap-1 rounded-md px-2.5 py-1 font-mono text-[9px] font-semibold tracking-[0.06em] uppercase transition-colors {svgView ===
						'code'
							? 'text-text bg-white/[0.08]'
							: 'text-overlay0 hover:text-subtext0'}"
						aria-pressed={svgView === 'code'}
						onclick={() => void selectSvgView('code')}
					>
						<Braces class="size-3" aria-hidden="true" />
						Code
					</button>
				</div>
			</div>
		{/if}
		{#if isSvgImage && svgView === 'code'}
			<Card class="gap-0 overflow-hidden rounded-[var(--app-radius)] p-0">
				<div
					class="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.055] px-4 py-3"
				>
					<div class="flex items-center gap-2.5">
						<span class="bg-mauve/10 text-mauve grid size-8 place-items-center rounded-lg">
							<Braces class="size-3.5" aria-hidden="true" />
						</span>
						<div>
							<p class="text-text text-[11.5px] font-medium">SVG source</p>
							<p class="text-overlay0 mt-0.5 text-[9.5px]">Read-only view of the uploaded file.</p>
						</div>
					</div>
				</div>
				{#if svgLoading}
					<div class="grid min-h-[320px] place-items-center p-8">
						<span class="text-overlay0 flex items-center gap-2 text-xs">
							<Loader2 class="text-mauve size-4 animate-spin" aria-hidden="true" />
							Loading SVG source…
						</span>
					</div>
				{:else if svgLoadError}
					<div class="grid min-h-[320px] place-items-center p-8 text-center">
						<div>
							<p class="text-red text-xs">{svgLoadError}</p>
							<UiButton variant="secondary" size="sm" class="mt-3" onclick={loadSvgSource}>
								Retry
							</UiButton>
						</div>
					</div>
				{:else}
					<CodeEditor
						value={svgSource}
						language="xml"
						readonly
						height="clamp(320px, 60vh, 640px)"
						ariaLabel="SVG source"
					/>
				{/if}
			</Card>
		{:else}
			<Card class="gap-0 overflow-hidden rounded-[var(--app-radius)] p-2">
				<div
					class="bg-crust grid min-h-[240px] place-items-center overflow-hidden rounded-[max(0px,calc(var(--app-radius)_-_0.5rem))]"
				>
					<img
						src={rawUrl}
						alt={share.name}
						width={share.width ?? undefined}
						height={share.height ?? undefined}
						class="max-h-[72vh] w-auto max-w-full object-contain"
					/>
				</div>
			</Card>
		{/if}
		<div class="mt-5 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
			<div class="min-w-0">
				<h1 class="text-text text-lg font-semibold tracking-[-0.02em] break-all">
					{share.name}
				</h1>
				<div class="text-overlay0 mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
					<span>{dimensions}</span>
					<span>{formatBytes(share.sizeBytes)}</span>
					<span>{share.mimeType}</span>
					<span>{formatDate(share.createdAt)}</span>
					<MorphText
						text={`${share.views} ${share.views === 1 ? 'view' : 'views'}`}
						scale={false}
					/>
				</div>
			</div>
			<div class="flex flex-wrap gap-2">
				<a
					class={buttonVariants({ variant: 'secondary', size: 'sm' })}
					href={rawUrl}
					download={share.originalName}
				>
					<Download class="size-3.5" aria-hidden="true" />
					Download original
				</a>
				<UiButton variant="secondary" size="sm" onclick={() => copy(canonicalUrl, 'Link copied')}>
					<Copy class="size-3.5" aria-hidden="true" />
					Copy link
				</UiButton>
			</div>
		</div>
	{:else if share.kind === 'file'}
		{#if canPreviewDocument}
			<div class="bg-page relative min-h-0 w-full flex-1 overflow-hidden">
				<DocViewer
					src={rawUrl}
					filename={share.originalName}
					height="100%"
					cssVariables={PUBLIC_DOC_VIEWER_COLORS}
				/>
				<div
					class="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex justify-end p-3 pb-[calc(2.5rem+env(safe-area-inset-bottom))] sm:p-4 sm:pb-[calc(2.75rem+env(safe-area-inset-bottom))]"
				>
					<div class="glass pointer-events-auto flex items-center gap-1 rounded-2xl p-1.5">
						<span class="text-overlay0 flex items-center gap-1 px-1.5 text-[10px]" title="Views">
							<Eye class="size-3.5" aria-hidden="true" />
							<span class="tabular-nums"><MorphText text={String(share.views)} /></span>
						</span>
						<a
							class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
							href={rawUrl}
							download={share.originalName}
							aria-label="Download document"
							title="Download document"
						>
							<Download class="size-4" aria-hidden="true" />
						</a>
						<UiButton
							variant="ghost"
							size="icon-sm"
							onclick={() => copy(canonicalUrl, 'Link copied')}
							aria-label="Copy link"
							title="Copy link"
						>
							<Link2 class="size-4" aria-hidden="true" />
						</UiButton>
						{@render fullscreenControl()}
					</div>
				</div>
			</div>
		{:else if mediaKind === 'video'}
			<div class="bg-page relative min-h-0 w-full flex-1 overflow-hidden">
				<div class="flex size-full items-center justify-center bg-black p-2 sm:p-4">
					<!-- svelte-ignore a11y_media_has_caption (user-uploaded media has no caption track) -->
					<video
						controls
						playsinline
						preload="metadata"
						src={mediaSrc}
						class="max-h-full max-w-full rounded-xl"
						aria-label={share.name}
					></video>
				</div>
				<div
					class="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex justify-end p-3 pb-[calc(2.5rem+env(safe-area-inset-bottom))] sm:p-4 sm:pb-[calc(2.75rem+env(safe-area-inset-bottom))]"
				>
					<div class="glass pointer-events-auto flex items-center gap-1 rounded-2xl p-1.5">
						<span class="text-overlay0 flex items-center gap-1 px-1.5 text-[10px]" title="Views">
							<Eye class="size-3.5" aria-hidden="true" />
							<span class="tabular-nums"><MorphText text={String(share.views)} /></span>
						</span>
						<a
							class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
							href={rawUrl}
							download={share.originalName}
							aria-label="Download video"
							title="Download video"
						>
							<Download class="size-4" aria-hidden="true" />
						</a>
						<UiButton
							variant="ghost"
							size="icon-sm"
							onclick={() => copy(canonicalUrl, 'Link copied')}
							aria-label="Copy link"
							title="Copy link"
						>
							<Link2 class="size-4" aria-hidden="true" />
						</UiButton>
						{@render fullscreenControl()}
					</div>
				</div>
			</div>
		{:else if mediaKind === 'audio'}
			<div
				class="bg-page flex min-h-0 w-full flex-1 items-start justify-center overflow-y-auto p-4 sm:p-8"
			>
				<div
					class="bg-mantle/85 my-auto w-full max-w-xl rounded-[var(--radius-3xl)] border border-white/[0.08] p-6 text-center shadow-[0_24px_80px_rgba(0,0,0,0.28)] sm:p-9"
				>
					<span
						class="border-lavender/20 bg-lavender/10 text-lavender mx-auto grid size-16 place-items-center rounded-2xl border"
					>
						<Music class="size-7" aria-hidden="true" />
					</span>
					<p class="eyebrow mt-5">Audio file</p>
					<h1 class="text-text mt-2 truncate text-xl font-semibold tracking-[-0.03em]">
						{share.name}
					</h1>
					<p class="text-overlay0 mt-1.5 font-mono text-[10px] uppercase">
						{share.extension} · {formatBytes(share.sizeBytes)}
					</p>
					<audio controls preload="metadata" src={mediaSrc} class="mt-6 w-full"></audio>
					<div class="mt-5 flex flex-wrap items-center justify-center gap-2">
						<a
							class={buttonVariants({ variant: 'secondary', size: 'sm' })}
							href={rawUrl}
							download={share.originalName}
						>
							<Download class="size-3.5" aria-hidden="true" />
							Download audio
						</a>
						<UiButton
							variant="secondary"
							size="sm"
							onclick={() => copy(canonicalUrl, 'Link copied')}
						>
							<Link2 class="size-3.5" aria-hidden="true" />
							Copy link
						</UiButton>
					</div>
				</div>
			</div>
		{:else if canPreviewTextFile}
			<div class="bg-page relative min-h-0 w-full flex-1 overflow-hidden">
				<div class="absolute inset-0">
					<CodeEditor
						value={textFileContent}
						language="json"
						readonly
						height="100%"
						paddingBottom={88}
						{lineHighlights}
						ariaLabel="JSON file content"
						onLineSelect={selectLines}
						onLineClear={clearLines}
					/>
				</div>
				<div
					class="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-wrap items-end justify-between gap-2 p-2 sm:p-4"
				>
					<div class="glass pointer-events-auto flex items-center gap-2 rounded-2xl px-3 py-2">
						<Braces class="text-mauve size-3.5" aria-hidden="true" />
						<span
							class="text-subtext0 font-mono text-[10px] font-semibold tracking-[0.1em] uppercase"
						>
							JSON
						</span>
					</div>
					<div
						class="glass text-overlay0 pointer-events-auto flex items-center gap-1.5 rounded-2xl px-2.5 py-2 text-[10px]"
						title="Views"
					>
						<Eye class="size-3.5" aria-hidden="true" />
						<span class="tabular-nums"><MorphText text={String(share.views)} /></span>
					</div>
					<div class="glass pointer-events-auto flex items-center gap-1 rounded-2xl p-1.5">
						<a
							class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
							href={rawUrl}
							download={share.originalName}
							aria-label="Download JSON file"
							title="Download JSON file"
						>
							<Download class="size-4" aria-hidden="true" />
						</a>
						<UiButton
							variant="ghost"
							size="icon-sm"
							onclick={() => copy(textFileContent, 'JSON copied')}
							aria-label="Copy JSON"
							title="Copy JSON"
						>
							<Copy class="size-4" aria-hidden="true" />
						</UiButton>
						<UiButton
							variant="ghost"
							size="icon-sm"
							onclick={() => copy(canonicalUrl, 'Link copied')}
							aria-label="Copy link"
							title="Copy link"
						>
							<Link2 class="size-4" aria-hidden="true" />
						</UiButton>
						{@render fullscreenControl()}
					</div>
				</div>
			</div>
		{:else if canPreviewArchive}
			{@const archive = share.archive}
			{#if archive}
				<div class="bg-page relative flex min-h-0 w-full flex-1 flex-col overflow-hidden">
					<div class="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-8 sm:px-6 sm:pt-3 lg:px-8">
						<div class="mx-auto flex w-full max-w-6xl flex-col gap-4">
							<PublicShareHeader
								icon={Archive}
								eyebrow="Archive share"
								name={share.name}
								meta={[
									archive.format.toUpperCase(),
									`${archiveEntries.length} entries`,
									`${formatBytes(share.sizeBytes)} archive`,
								]}
							>
								<UiButton href={rawUrl} download={share.originalName} class="h-10 px-4">
									<Download class="size-4" aria-hidden="true" />
									Download archive
								</UiButton>
								<UiButton
									variant="secondary"
									class="h-10 px-3"
									onclick={() => copy(canonicalUrl, 'Link copied')}
								>
									<Link2 class="size-4" aria-hidden="true" />
									Copy link
								</UiButton>
								{@render fullscreenControl()}
							</PublicShareHeader>

							<div class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
								<div class="min-w-0">
									<div class="glass overflow-hidden rounded-2xl">
										<div class="border-b border-white/[0.055] px-4 py-3 sm:px-5">
											<div class="flex items-center justify-between gap-3">
												<p
													class="text-subtext0 font-mono text-[10px] font-semibold tracking-[0.12em] uppercase"
												>
													Contents
												</p>

												<p class="text-overlay0 font-mono text-[9px] tracking-[0.08em] uppercase">
													{#if archiveSearchQuery}
														{archiveVisibleFileCount}
														{archiveVisibleFileCount === 1 ? 'match' : 'matches'}
													{:else if archiveCurrentFolderPath}
														{archiveCurrentFolder?.fileCount ?? 0}
														{archiveCurrentFolder?.fileCount === 1 ? 'file' : 'files'}
													{:else if archive.truncated}
														First {archiveEntries.length} entries
													{:else}
														{archiveEntries.length} entries
													{/if}
												</p>
											</div>
											<div class="relative mt-3">
												<Search
													class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
													aria-hidden="true"
												/>
												<Input
													class="bg-crust/25 h-9 pr-9 pl-9 font-mono text-[11px]"
													type="search"
													placeholder="Search filenames…"
													aria-label="Search archive filenames"
													bind:value={archiveSearch}
												/>
												{#if archiveSearch}
													<UiButton
														variant="ghost"
														size="icon-sm"
														class="absolute top-1/2 right-1 -translate-y-1/2"
														aria-label="Clear archive search"
														onclick={() => (archiveSearch = '')}
														><X class="size-3.5" aria-hidden="true" /></UiButton
													>
												{/if}
											</div>
											<nav
												class="mt-3 flex min-w-0 items-center gap-0.5 overflow-x-auto pb-0.5"
												aria-label="Archive folder breadcrumb"
											>
												<button
													type="button"
													class="flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-[10px] font-semibold tracking-[0.08em] uppercase transition-colors {!archiveCurrentFolderPath
														? 'text-text'
														: 'text-overlay0 hover:text-subtext0'}"
													aria-current={!archiveCurrentFolderPath ? 'page' : undefined}
													onclick={() => openArchiveFolder('')}
												>
													<Folder class="size-3" aria-hidden="true" />
													All files
												</button>
												{#each archiveBreadcrumbs as crumb (crumb.path)}
													<ChevronRight class="text-overlay0 size-3 shrink-0" aria-hidden="true" />
													<button
														type="button"
														class="max-w-[12rem] shrink-0 truncate rounded-md px-1.5 py-1 font-mono text-[10px] font-semibold tracking-[0.08em] uppercase transition-colors {crumb.path ===
														archiveCurrentFolderPath
															? 'text-text'
															: 'text-overlay0 hover:text-subtext0'}"
														aria-current={crumb.path === archiveCurrentFolderPath
															? 'page'
															: undefined}
														title={crumb.path}
														onclick={() => openArchiveFolder(crumb.path)}
													>
														{crumb.name}
													</button>
												{/each}
											</nav>
										</div>

										{#if archiveCurrentFolderPath}
											<button
												type="button"
												class="group grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2.5 border-b border-white/[0.045] px-4 py-2.5 text-left transition-colors hover:bg-white/[0.035] focus-visible:bg-white/[0.045] focus-visible:outline-none sm:px-5"
												onclick={() =>
													openArchiveFolder(archiveParentPath(archiveCurrentFolderPath))}
												aria-label="Go to parent folder"
												title="Go to parent folder"
											>
												<span
													class="bg-surface0/50 text-subtext0 grid size-8 place-items-center rounded-lg"
												>
													<FolderUp class="size-3.5" aria-hidden="true" />
												</span>
												<p class="text-subtext1 truncate text-[13px] font-medium">..</p>
												<span class="text-overlay0 shrink-0 font-mono text-[9px]">
													Parent folder
												</span>
												<ChevronRight
													class="text-overlay0 size-3.5 rotate-180 transition-transform group-hover:-translate-x-0.5"
													aria-hidden="true"
												/>
											</button>
										{/if}

										{#if archiveEntries.length === 0}
											<p class="text-overlay0 px-5 py-10 text-center text-sm">
												No readable entries in this archive.
											</p>
										{:else if archiveRows.length === 0}
											<div class="px-5 py-10 text-center">
												{#if archiveSearchQuery}
													<p class="text-subtext0 text-sm">
														No files match “{archiveSearch.trim()}”.
													</p>
													<button
														type="button"
														class="text-mauve hover:text-text mt-2 rounded text-[11px] transition-colors focus-visible:outline-none"
														onclick={() => (archiveSearch = '')}>Clear search</button
													>
												{:else if archiveCurrentFolderPath}
													<p class="text-subtext0 text-sm">This folder is empty.</p>
													<button
														type="button"
														class="text-mauve hover:text-text mt-2 rounded text-[11px] transition-colors focus-visible:outline-none"
														onclick={() =>
															openArchiveFolder(archiveParentPath(archiveCurrentFolderPath))}
													>
														Back to parent folder
													</button>
												{:else}
													<p class="text-overlay0 text-sm">No readable entries in this archive.</p>
												{/if}
											</div>
										{:else}
											<div class="divide-y divide-white/[0.045]">
												{#each archiveRows as row (row.type === 'folder' ? `folder:${row.folder.path}` : `file:${row.entry.path}`)}
													{#if row.type === 'folder'}
														<button
															type="button"
															class="group grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.035] focus-visible:bg-white/[0.045] focus-visible:outline-none sm:px-5"
															onclick={() => openArchiveFolder(row.folder.path)}
															aria-label={`Open folder ${row.folder.name}`}
															title={`Open ${row.folder.name}`}
														>
															<span
																class="bg-lavender/10 text-lavender grid size-8 place-items-center rounded-lg"
															>
																<Folder class="size-3.5" aria-hidden="true" />
															</span>
															<p class="text-subtext1 truncate text-[13px] font-medium">
																{row.folder.name}
															</p>
															<span
																class="text-overlay0 shrink-0 font-mono text-[9px] tabular-nums"
															>
																{#if row.folder.fileCount === 0}
																	Empty
																{:else}
																	{row.folder.fileCount}
																	{row.folder.fileCount === 1 ? 'file' : 'files'}
																{/if}
															</span>
															<ChevronRight
																class="text-overlay0 size-3.5 transition-transform group-hover:translate-x-0.5"
																aria-hidden="true"
															/>
														</button>
													{:else}
														{@const entry = row.entry}
														{#if entry.previewKind}
															<button
																type="button"
																class="group grid w-full grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.035] focus-visible:bg-white/[0.045] focus-visible:outline-none sm:px-5"
																onclick={() => void openArchiveEntry(entry)}
																aria-label={`Preview ${archiveEntryName(entry.path)}`}
																aria-haspopup="dialog"
															>
																<span
																	class="grid size-8 place-items-center rounded-lg {entry.previewKind ===
																	'image'
																		? 'bg-mauve/10 text-mauve'
																		: 'bg-lavender/10 text-lavender'}"
																>
																	{#if entry.previewKind === 'image'}
																		<ImageIcon class="size-3.5" aria-hidden="true" />
																	{:else}
																		<FileText class="size-3.5" aria-hidden="true" />
																	{/if}
																</span>
																<div class="min-w-0">
																	<p
																		class="text-subtext1 truncate text-[13px] font-medium"
																		title={entry.path}
																	>
																		{archiveEntryName(entry.path)}
																	</p>
																	{#if archiveSearchQuery}
																		<p
																			class="text-overlay0 truncate font-mono text-[9px]"
																			title={entry.path}
																		>
																			{archiveSearchPath(entry.path)}
																		</p>
																	{/if}
																</div>
																<span
																	class="text-overlay0 shrink-0 font-mono text-[10px] tabular-nums"
																>
																	{formatBytes(entry.size)}
																</span>
																<ChevronRight
																	class="text-overlay0 size-3.5 transition-transform group-hover:translate-x-0.5"
																	aria-hidden="true"
																/>
															</button>
														{:else}
															{@const entryMeta = fileTypeMeta({ originalName: entry.path })}
															{@const EntryIcon = entryMeta.icon}
															<div
																class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 px-4 py-2.5 sm:px-5"
															>
																<span
																	class="grid size-8 place-items-center rounded-lg bg-white/[0.04]"
																>
																	<EntryIcon
																		class={`size-3.5 ${entryMeta.tone}`}
																		aria-hidden="true"
																	/>
																</span>
																<div class="min-w-0">
																	<p
																		class="text-subtext1 truncate text-[13px] font-medium"
																		title={entry.path}
																	>
																		{archiveEntryName(entry.path)}
																	</p>
																	{#if archiveSearchQuery}
																		<p
																			class="text-overlay0 truncate font-mono text-[9px]"
																			title={entry.path}
																		>
																			{archiveSearchPath(entry.path)}
																		</p>
																	{/if}
																</div>
																<span
																	class="text-overlay0 shrink-0 font-mono text-[10px] tabular-nums"
																>
																	{formatBytes(entry.size)}
																</span>
															</div>
														{/if}
													{/if}
												{/each}
											</div>
										{/if}
									</div>

									{#if archive.truncated}
										<p class="text-overlay0 px-1 text-[10px]">
											Preview limited to the first {archiveEntries.length} entries. Download the archive
											to see the rest.
										</p>
									{/if}
								</div>

								<aside class="flex flex-col gap-4 lg:sticky lg:top-2">
									<div class="glass rounded-2xl p-4">
										<div class="flex items-center gap-2 border-b border-white/[0.055] pb-3">
											<span
												class="bg-mauve/10 text-mauve grid size-7 place-items-center rounded-lg"
											>
												<Archive class="size-3.5" aria-hidden="true" />
											</span>
											<p class="eyebrow">Archive details</p>
										</div>
										<dl class="divide-y divide-white/[0.045] text-[11px]">
											<div class="flex items-center justify-between gap-3 py-2.5">
												<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Format</dt>
												<dd class="text-subtext1 font-mono uppercase">{archive.format}</dd>
											</div>
											<div class="flex items-center justify-between gap-3 py-2.5">
												<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">
													{archive.truncated ? 'Preview entries' : 'Entries'}
												</dt>
												<dd class="text-subtext1 font-mono tabular-nums">
													{archiveEntries.length}
												</dd>
											</div>
											<div class="flex items-center justify-between gap-3 py-2.5">
												<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">
													{archive.truncated ? 'Preview size' : 'Expanded'}
												</dt>
												<dd class="text-subtext1 font-mono tabular-nums">
													{formatBytes(archiveTotalSize)}
												</dd>
											</div>
											<div class="flex items-center justify-between gap-3 py-2.5">
												<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">
													Archive
												</dt>
												<dd class="text-subtext1 font-mono tabular-nums">
													{formatBytes(share.sizeBytes)}
												</dd>
											</div>
											<div class="flex items-center justify-between gap-3 py-2.5">
												<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Shared</dt>
												<dd class="text-subtext1 text-right">{formatDate(share.createdAt)}</dd>
											</div>
											<div class="flex items-center justify-between gap-3 py-2.5">
												<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Views</dt>
												<dd class="text-subtext1 font-mono tabular-nums">{share.views}</dd>
											</div>
										</dl>
									</div>
									<div class="glass rounded-2xl p-4">
										<div class="flex items-center gap-2">
											<Eye class="text-lavender size-3.5" aria-hidden="true" />
											<p class="eyebrow">Preview</p>
										</div>
										<p class="text-overlay0 mt-2.5 text-[11px] leading-5">
											Open folders to browse. Text and image files can be previewed inline; download
											the archive to open everything else.
										</p>
									</div>
								</aside>
							</div>
						</div>
					</div>
				</div>
				{#if archivePreview}
					<div class="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6">
						<button
							type="button"
							class="absolute inset-0 border-0 bg-black/75 backdrop-blur-sm"
							tabindex="-1"
							aria-label="Close preview"
							onclick={closeArchivePreview}
						></button>
						<div
							role="dialog"
							aria-modal="true"
							aria-labelledby="archive-preview-title"
							class="bg-mantle relative flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.08] shadow-[0_40px_120px_-40px_rgba(0,0,0,0.95)]"
						>
							<div
								class="flex items-start justify-between gap-4 border-b border-white/[0.065] px-4 py-3.5 sm:px-5"
							>
								<div class="flex min-w-0 items-center gap-3">
									<span
										class="bg-mauve/10 text-mauve grid size-9 shrink-0 place-items-center rounded-xl"
									>
										{#if archivePreview.entry.previewKind === 'image'}
											<ImageIcon class="size-4" aria-hidden="true" />
										{:else}
											<FileText class="size-4" aria-hidden="true" />
										{/if}
									</span>
									<div class="min-w-0">
										<p class="eyebrow">
											{archivePreview.entry.previewKind === 'image' ? 'Image' : 'Text'} preview
										</p>
										<h2
											id="archive-preview-title"
											class="text-text mt-0.5 truncate text-sm font-semibold"
										>
											{archiveEntryName(archivePreview.entry.path)}
										</h2>
										<p
											class="text-overlay0 mt-0.5 truncate font-mono text-[10px]"
											title={archivePreview.entry.path}
										>
											{archivePreview.entry.path} · {formatBytes(archivePreview.entry.size)}
										</p>
										{#if archivePreview.status === 'text'}
											<div class="mt-1.5 flex flex-wrap items-center gap-2">
												<span
													class="bg-lavender/10 text-lavender border-lavender/15 rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-[0.08em] uppercase"
												>
													{languageName(archivePreviewLanguage)}
												</span>
												<span class="text-overlay0 font-mono text-[9px] tabular-nums">
													{archivePreviewLineCount}
													{archivePreviewLineCount === 1 ? 'line' : 'lines'}
												</span>
											</div>
										{/if}
									</div>
								</div>
								<div class="flex shrink-0 items-center gap-1">
									{#if archivePreview.status === 'text'}
										<UiButton
											variant="ghost"
											size="icon-sm"
											onclick={() => copy(archivePreview?.text ?? '', 'File contents copied')}
											aria-label="Copy file contents"
											title="Copy file contents"
										>
											<Copy class="size-4" aria-hidden="true" />
										</UiButton>
									{/if}
									<UiButton
										variant="ghost"
										size="icon-sm"
										onclick={closeArchivePreview}
										aria-label="Close preview"
										title="Close preview"
									>
										<X class="size-4" aria-hidden="true" />
									</UiButton>
								</div>
							</div>
							{#if archivePreview.status === 'text' && archivePreviewLanguage === 'markdown'}
								<div
									class="bg-mantle flex items-center justify-between gap-3 border-b border-white/[0.055] px-4 py-2 sm:px-5"
								>
									<span
										class="text-overlay0 font-mono text-[9px] font-semibold tracking-[0.1em] uppercase"
									>
										View
									</span>
									<div
										class="bg-crust/50 flex items-center gap-0.5 rounded-lg border border-white/[0.075] p-0.5"
										role="group"
										aria-label="Markdown preview view"
									>
										<button
											type="button"
											class="rounded-md px-2.5 py-1 font-mono text-[9px] font-semibold tracking-[0.06em] uppercase transition-colors {archiveMarkdownView ===
											'rendered'
												? 'text-text bg-white/[0.08]'
												: 'text-overlay0 hover:text-subtext0'}"
											aria-pressed={archiveMarkdownView === 'rendered'}
											onclick={() => setArchiveMarkdownView('rendered')}
										>
											Rendered
										</button>
										<button
											type="button"
											class="rounded-md px-2.5 py-1 font-mono text-[9px] font-semibold tracking-[0.06em] uppercase transition-colors {archiveMarkdownView ===
											'raw'
												? 'text-text bg-white/[0.08]'
												: 'text-overlay0 hover:text-subtext0'}"
											aria-pressed={archiveMarkdownView === 'raw'}
											onclick={() => setArchiveMarkdownView('raw')}
										>
											Raw
										</button>
									</div>
								</div>
							{/if}
							<div class="bg-crust/40 min-h-0 flex-1 overflow-auto">
								{#if archivePreview.status === 'loading'}
									<div
										class="flex min-h-[45dvh] flex-col items-center justify-center gap-3 px-6 text-center"
									>
										<Loader2 class="text-mauve size-7 animate-spin" aria-hidden="true" />
										<p class="text-subtext0 text-xs">Opening file…</p>
									</div>
								{:else if archivePreview.status === 'text'}
									{#if archivePreviewLanguage === 'markdown' && archiveMarkdownView === 'rendered'}
										<div class="archive-markdown min-h-[45dvh] px-5 py-5 sm:px-8 sm:py-7">
											{@html archiveMarkdownHtml}
										</div>
									{:else}
										<div class="bg-mantle min-h-[45dvh]">
											<CodeEditor
												value={archivePreview.text ?? ''}
												language={archivePreviewLanguage}
												readonly
												height="min(62dvh, 44rem)"
												paddingTop={16}
												paddingBottom={16}
												lineHighlights={archiveLineHighlights}
												ariaLabel={`${archiveEntryName(archivePreview.entry.path)} contents`}
												onLineSelect={selectArchiveLines}
												onLineClear={clearArchiveLines}
											/>
										</div>
									{/if}
								{:else if archivePreview.status === 'image'}
									<div class="flex min-h-[45dvh] items-center justify-center p-4 sm:p-8">
										<img
											src={archivePreview.imageUrl ?? ''}
											alt={archiveEntryName(archivePreview.entry.path)}
											class="max-h-[calc(100dvh-14rem)] max-w-full rounded-lg object-contain"
											onerror={archiveImageError}
										/>
									</div>
								{:else}
									<div
										class="flex min-h-[45dvh] flex-col items-center justify-center gap-4 px-6 text-center"
									>
										<div
											class="bg-yellow/10 text-yellow grid size-11 place-items-center rounded-2xl"
										>
											<EyeOff class="size-5" aria-hidden="true" />
										</div>
										<div>
											<p class="text-text text-sm font-medium">Preview unavailable</p>
											<p class="text-overlay0 mt-1 max-w-sm text-xs leading-5">
												{archivePreview.error}
											</p>
										</div>
										<a
											class={buttonVariants({ variant: 'secondary', size: 'sm' })}
											href={rawUrl}
											download={share.originalName}
										>
											<Download class="size-3.5" aria-hidden="true" />
											Download archive
										</a>
									</div>
								{/if}
							</div>
						</div>
					</div>
				{/if}
			{/if}
		{:else}
			{@const fileMeta = fileTypeMeta(share)}
			{@const FileShareIcon = fileMeta.icon}
			<div class="mx-auto flex w-full max-w-6xl flex-col gap-4">
				<PublicShareHeader
					icon={FileShareIcon}
					iconTone={`bg-mauve/10 ${fileMeta.tone} ring-mauve/20`}
					eyebrow="File share"
					name={share.name}
					meta={[
						(share.extension || 'file').toUpperCase(),
						formatBytes(share.sizeBytes),
						share.mimeType,
					]}
				>
					<UiButton href={rawUrl} download={share.originalName} class="h-10 px-4">
						<Download class="size-4" aria-hidden="true" />
						Download file
					</UiButton>
					<UiButton
						variant="secondary"
						class="h-10 px-3"
						onclick={() => copy(canonicalUrl, 'Link copied')}
					>
						<Link2 class="size-4" aria-hidden="true" />
						Copy link
					</UiButton>
				</PublicShareHeader>

				<div class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
					{#if canPreviewPsd}
						<PsdPreview
							src={`${rawUrl}?stream=1`}
							filename={share.name}
							sizeBytes={share.sizeBytes}
						/>
					{:else}
						<FilePreviewFallback />
					{/if}

					<aside class="glass rounded-2xl p-4">
						<div class="flex items-center gap-2 border-b border-white/[0.055] pb-3">
							<span class="bg-mauve/10 text-mauve grid size-7 place-items-center rounded-lg">
								<FileShareIcon class="size-3.5" aria-hidden="true" />
							</span>
							<p class="eyebrow">File details</p>
						</div>
						<dl class="divide-y divide-white/[0.045] text-[11px]">
							<div class="flex items-center justify-between gap-3 py-2.5">
								<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Format</dt>
								<dd class="text-subtext1 font-mono uppercase">
									{(share.extension || 'file').toUpperCase()}
								</dd>
							</div>
							<div class="flex items-center justify-between gap-3 py-2.5">
								<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Size</dt>
								<dd class="text-subtext1 font-mono tabular-nums">
									{formatBytes(share.sizeBytes)}
								</dd>
							</div>
							<div class="flex items-center justify-between gap-3 py-2.5">
								<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Type</dt>
								<dd class="text-subtext1 min-w-0 text-right font-mono break-all">
									{share.mimeType}
								</dd>
							</div>
							<div class="flex items-center justify-between gap-3 py-2.5">
								<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Shared</dt>
								<dd class="text-subtext1 text-right">{formatDate(share.createdAt)}</dd>
							</div>
							<div class="flex items-center justify-between gap-3 py-2.5">
								<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Views</dt>
								<dd class="text-subtext1 font-mono tabular-nums">{share.views}</dd>
							</div>
						</dl>
					</aside>
				</div>
			</div>
		{/if}
	{:else if share.kind === 'text'}
		<div class="bg-page relative min-h-0 w-full flex-1 overflow-hidden">
			<div class="absolute inset-0">
				<CodeEditor
					value={code}
					language={editorLanguage}
					readonly
					height="100%"
					paddingBottom={88}
					{lineHighlights}
					ariaLabel="Paste content"
					onLineSelect={selectLines}
					onLineClear={clearLines}
				/>
			</div>
			<div
				class="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-wrap items-end justify-between gap-2 p-2 sm:p-4"
			>
				<div class="flex items-center gap-2">
					<div class="glass pointer-events-auto rounded-2xl p-1 pl-2">
						<CodeLanguageSelect bind:value={languageChoice} />
					</div>

					<div
						class="glass text-overlay0 pointer-events-auto hidden items-center gap-1.5 rounded-2xl px-2.5 py-2 text-[10px] min-[375px]:flex"
						title="Views"
					>
						<Eye class="size-3.5" aria-hidden="true" />
						<span class="tabular-nums"><MorphText text={String(share.views)} /></span>
					</div>
				</div>
				<div
					class="glass pointer-events-auto flex items-center gap-0.5 rounded-2xl p-1 sm:gap-1 sm:p-1.5"
				>
					{#if !share.deleteOnRead}
						<a
							class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
							href={rawUrl}
							download={share.originalName}
							aria-label="Download paste"
							title="Download paste"
						>
							<Download class="size-4" aria-hidden="true" />
						</a>
					{/if}
					<UiButton
						variant="ghost"
						size="icon-sm"
						onclick={() => copy(code, 'Paste copied')}
						aria-label="Copy paste"
						title="Copy paste"
					>
						<Copy class="size-4" aria-hidden="true" />
					</UiButton>
					<UiButton
						variant="ghost"
						size="icon-sm"
						onclick={() => copy(canonicalUrl, 'Link copied')}
						aria-label="Copy link"
						title="Copy link"
					>
						<Link2 class="size-4" aria-hidden="true" />
					</UiButton>
					{@render fullscreenControl()}
				</div>
			</div>
		</div>
	{:else if share.kind === 'link'}
		<div class="mx-auto flex w-full max-w-6xl flex-col gap-4">
			<PublicShareHeader
				icon={Link2}
				iconTone="bg-lavender/10 text-lavender ring-lavender/20"
				eyebrow="Link share"
				name={share.name}
				meta={['LINK', targetHost, `${share.views} ${share.views === 1 ? 'view' : 'views'}`]}
			>
				{#if share.targetUrl}
					<UiButton href={share.targetUrl} target="_blank" rel="noreferrer" class="h-10 px-4">
						<ExternalLink class="size-4" aria-hidden="true" />
						Open destination
					</UiButton>
				{/if}
				<UiButton
					variant="secondary"
					class="h-10 px-3"
					onclick={() => copy(canonicalUrl, 'Link copied')}
				>
					<Link2 class="size-4" aria-hidden="true" />
					Copy link
				</UiButton>
			</PublicShareHeader>

			<div class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
				<div class="glass rounded-2xl p-5 sm:p-6">
					<p class="eyebrow">Destination</p>
					<a
						href={share.targetUrl}
						target="_blank"
						rel="noreferrer"
						class="text-text hover:text-lavender mt-2 block text-lg leading-7 font-semibold break-all transition-colors"
					>
						{share.targetUrl}
					</a>
					<div class="mt-5 flex flex-wrap gap-2">
						{#if share.targetUrl}
							<UiButton
								variant="secondary"
								class="h-10 px-3"
								onclick={() => copy(share.targetUrl ?? '', 'Destination copied')}
							>
								<Copy class="size-4" aria-hidden="true" />
								Copy destination
							</UiButton>
						{/if}
					</div>
				</div>

				<aside class="glass rounded-2xl p-4">
					<div class="flex items-center gap-2 border-b border-white/[0.055] pb-3">
						<span class="bg-lavender/10 text-lavender grid size-7 place-items-center rounded-lg">
							<Link2 class="size-3.5" aria-hidden="true" />
						</span>
						<p class="eyebrow">Link details</p>
					</div>
					<dl class="divide-y divide-white/[0.045] text-[11px]">
						<div class="flex items-center justify-between gap-3 py-2.5">
							<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Host</dt>
							<dd class="text-subtext1 min-w-0 text-right font-mono break-all">
								{targetHost}
							</dd>
						</div>
						<div class="flex items-center justify-between gap-3 py-2.5">
							<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Shared</dt>
							<dd class="text-subtext1 text-right">{formatDate(share.createdAt)}</dd>
						</div>
						<div class="flex items-center justify-between gap-3 py-2.5">
							<dt class="text-overlay0 text-[9px] tracking-[0.08em] uppercase">Views</dt>
							<dd class="text-subtext1 font-mono tabular-nums">{share.views}</dd>
						</div>
					</dl>
				</aside>
			</div>
		</div>
	{/if}
</div>

<DownloadWarningDialog
	open={downloadWarningOpen}
	filename={pendingDownload?.filename ?? share.name}
	scanStatus={share.scanStatus}
	onconfirm={confirmDownload}
	onclose={closeDownloadWarning}
/>

<ShareCodeDialog open={shareOpen} target={shareCodeTarget} onclose={() => (shareOpen = false)} />

<style>
	:global(.archive-markdown) {
		max-width: 48rem;
		margin-inline: auto;
		color: var(--subtext0);
		font-size: 13px;
		line-height: 1.75;
		overflow-wrap: anywhere;
	}

	:global(.archive-markdown > :first-child) {
		margin-top: 0;
	}
	:global(.archive-markdown > :last-child) {
		margin-bottom: 0;
	}

	:global(.archive-markdown h1),
	:global(.archive-markdown h2),
	:global(.archive-markdown h3),
	:global(.archive-markdown h4),
	:global(.archive-markdown h5),
	:global(.archive-markdown h6) {
		margin: 1.5em 0 0.65em;
		color: var(--text);
		font-weight: 600;
		line-height: 1.3;
		letter-spacing: -0.025em;
	}
	:global(.archive-markdown h1) {
		font-size: 1.5rem;
	}
	:global(.archive-markdown h2) {
		font-size: 1.25rem;
	}
	:global(.archive-markdown h3) {
		font-size: 1.05rem;
	}
	:global(.archive-markdown h4) {
		font-size: 0.95rem;
	}
	:global(.archive-markdown h5),
	:global(.archive-markdown h6) {
		font-size: 0.85rem;
	}

	:global(.archive-markdown p) {
		margin: 0.85em 0;
	}
	:global(.archive-markdown ul),
	:global(.archive-markdown ol) {
		margin: 0.85em 0;
		padding-left: 1.4em;
	}
	:global(.archive-markdown ul) {
		list-style: disc;
	}
	:global(.archive-markdown ol) {
		list-style: decimal;
	}
	:global(.archive-markdown li) {
		margin: 0.3em 0;
	}
	:global(.archive-markdown li > p) {
		margin: 0.3em 0;
	}
	:global(.archive-markdown li::marker) {
		color: var(--overlay0);
	}
	:global(.archive-markdown a) {
		color: var(--mauve);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	:global(.archive-markdown a:hover) {
		color: var(--lavender);
	}
	:global(.archive-markdown strong) {
		color: var(--text);
		font-weight: 600;
	}
	:global(.archive-markdown hr) {
		margin: 1.5em 0;
		border: 0;
		border-top: 1px solid rgba(255, 255, 255, 0.08);
	}
	:global(.archive-markdown blockquote) {
		margin: 1em 0;
		padding-left: 1em;
		border-left: 2px solid var(--mauve);
		color: var(--overlay0);
	}
	:global(.archive-markdown code) {
		font-family: var(--font-mono);
		font-size: 0.88em;
	}
	:global(.archive-markdown :not(pre) > code) {
		padding: 0.12rem 0.35rem;
		border: 1px solid rgba(255, 255, 255, 0.08);
		border-radius: var(--radius-sm);
		background: rgba(255, 255, 255, 0.06);
		color: var(--lavender);
	}
	:global(.archive-markdown pre) {
		max-width: 100%;
		margin: 1em 0;
		overflow-x: auto;
		padding: 0.9rem 1rem;
		border: 1px solid rgba(255, 255, 255, 0.08);
		border-radius: var(--radius-control-lg);
		background: var(--crust);
	}
	:global(.archive-markdown pre code) {
		font-size: 11px;
		line-height: 1.65;
		color: var(--subtext1, var(--subtext0));
	}
	:global(.archive-markdown table) {
		display: block;
		max-width: 100%;
		margin: 1em 0;
		overflow-x: auto;
		border-collapse: collapse;
	}
	:global(.archive-markdown th),
	:global(.archive-markdown td) {
		padding: 0.45rem 0.65rem;
		border: 1px solid rgba(255, 255, 255, 0.08);
		text-align: left;
	}
	:global(.archive-markdown th) {
		background: rgba(255, 255, 255, 0.04);
		color: var(--text);
		font-weight: 600;
	}
	:global(.archive-markdown img) {
		max-width: 100%;
		height: auto;
		border: 1px solid rgba(255, 255, 255, 0.08);
		border-radius: var(--radius-control-sm);
	}
</style>
