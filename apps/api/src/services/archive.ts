import { ArchiveReader, libarchiveWasm } from 'libarchive-wasm';
import type {
	ArchiveEntryDTO,
	ArchiveEntryPreviewKind,
	ArchiveFormat,
	ArchivePreviewDTO,
} from '@kuva/shared';

const MAX_ENTRIES = 1000;

export const ARCHIVE_ENTRY_TEXT_MAX_BYTES = 512 * 1024;
export const ARCHIVE_ENTRY_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

const TEXT_EXTENSIONS = new Set(
	(
		'txt text md markdown mdx json jsonc json5 yaml yml toml ini cfg conf config log ' +
		'csv tsv xml html htm css scss sass less js mjs cjs jsx ts mts cts tsx py rb go ' +
		'rs java kt kts c h cc cpp cxx hpp cs php swift sh bash zsh fish ps1 sql graphql gql ' +
		'env gitignore editorconfig prettierrc eslintrc dockerignore npmrc nvmrc properties ' +
		'patch diff srt vtt tex rtf'
	).split(' '),
);

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico']);

const TEXT_FILENAMES = new Set([
	'dockerfile',
	'makefile',
	'license',
	'licence',
	'readme',
	'changelog',
	'authors',
	'notice',
	'procfile',
	'gemfile',
	'rakefile',
	'vagrantfile',
]);

const IMAGE_MIME_TYPES: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	bmp: 'image/bmp',
	ico: 'image/x-icon',
};

let archiveModule: Promise<Awaited<ReturnType<typeof libarchiveWasm>>> | undefined;

function loadArchiveModule() {
	archiveModule ??= libarchiveWasm().catch((error: unknown) => {
		archiveModule = undefined;
		throw error;
	});
	return archiveModule;
}

export function archiveFormat(
	originalName: string,
	extension: string,
	mimeType: string,
): ArchiveFormat | null {
	const name = originalName.trim().toLowerCase();
	if (name.endsWith('.tar.gz') || name.endsWith('.tgz')) return 'tar.gz';

	const ext = extension.trim().toLowerCase();
	if (ext === 'zip' || ext === 'rar' || ext === '7z' || ext === 'tar') return ext;

	const mime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
	if (mime === 'application/zip' || mime === 'application/x-zip-compressed') return 'zip';
	if (mime === 'application/vnd.rar' || mime === 'application/x-rar-compressed') return 'rar';
	if (mime === 'application/x-7z-compressed') return '7z';
	if (mime === 'application/x-tar') return 'tar';
	return null;
}

export function normalizeArchiveEntryPath(value: string): string {
	const path = value
		.replace(/\\/g, '/')
		.replace(/^\/+/, '')
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.replace(/\/+/g, '/')
		.replace(/\/+$/, '');
	if (!path || path === '.' || path === '..') return '';
	return path.slice(0, 512);
}

function entryBasename(path: string): string {
	const separator = path.lastIndexOf('/');
	return (separator < 0 ? path : path.slice(separator + 1)).toLowerCase();
}

function entryExtension(path: string): string {
	const name = entryBasename(path);
	const separator = name.lastIndexOf('.');
	return separator < 0 ? '' : name.slice(separator + 1);
}

export function archiveEntryPreviewKind(path: string): ArchiveEntryPreviewKind | null {
	const name = entryBasename(path);
	const extension = entryExtension(path);
	if (IMAGE_EXTENSIONS.has(extension)) return 'image';
	if (TEXT_EXTENSIONS.has(extension) || TEXT_FILENAMES.has(name)) return 'text';
	return null;
}

export function archiveEntryMimeType(path: string, kind: ArchiveEntryPreviewKind): string {
	if (kind === 'image') {
		return IMAGE_MIME_TYPES[entryExtension(path)] ?? 'application/octet-stream';
	}
	const extension = entryExtension(path);
	if (extension === 'json' || extension === 'jsonc' || extension === 'json5') {
		return 'application/json; charset=utf-8';
	}
	if (extension === 'xml') return 'application/xml; charset=utf-8';
	if (extension === 'csv') return 'text/csv; charset=utf-8';
	if (extension === 'html' || extension === 'htm') return 'text/html; charset=utf-8';
	if (extension === 'css' || extension === 'scss' || extension === 'sass' || extension === 'less') {
		return 'text/css; charset=utf-8';
	}
	if (['js', 'mjs', 'cjs', 'jsx'].includes(extension)) {
		return 'text/javascript; charset=utf-8';
	}
	return 'text/plain; charset=utf-8';
}

/*
 * libarchive reads the index in order. Stop after a bounded number of entries
 * so a hostile archive cannot fill memory or stall the event loop.
 */
export async function inspectArchive(
	data: Uint8Array,
	format: ArchiveFormat,
): Promise<ArchivePreviewDTO | null> {
	let reader: ArchiveReader | undefined;
	try {
		const module = await loadArchiveModule();
		const bytes = new Int8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
		reader = new ArchiveReader(module, bytes);
		const entries: ArchiveEntryDTO[] = [];
		let truncated = false;

		for (const entry of reader.entries()) {
			if (entries.length >= MAX_ENTRIES) {
				truncated = true;
				break;
			}
			const path = normalizeArchiveEntryPath(entry.getPathname());
			if (!path) continue;
			const directory = entry.getFiletype() === 'Directory';
			const size = directory ? 0 : Math.max(0, Math.floor(entry.getSize()));
			const previewKind = directory ? undefined : (archiveEntryPreviewKind(path) ?? undefined);
			entries.push({ path, directory, size, ...(previewKind ? { previewKind } : {}) });
		}

		if (entries.length === 0) return null;
		return { format, entries, truncated };
	} catch {
		return null;
	} finally {
		reader?.free();
	}
}

export type ArchiveEntryReadResult =
	| {
			status: 'ok';
			path: string;
			kind: ArchiveEntryPreviewKind;
			mimeType: string;
			size: number;
			data: Uint8Array;
	  }
	| { status: 'not-found' }
	| { status: 'not-previewable' }
	| { status: 'encrypted' }
	| { status: 'too-large'; kind: ArchiveEntryPreviewKind; size: number; limit: number }
	| { status: 'error' };

export async function readArchiveEntry(
	data: Uint8Array,
	requestedPath: string,
): Promise<ArchiveEntryReadResult> {
	const target = normalizeArchiveEntryPath(requestedPath);
	if (!target || target !== requestedPath) return { status: 'not-found' };

	let reader: ArchiveReader | undefined;
	try {
		const module = await loadArchiveModule();
		const bytes = new Int8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
		reader = new ArchiveReader(module, bytes);

		for (;;) {
			const entry = reader.nextEntry();
			if (!entry) return { status: 'not-found' };
			try {
				const path = normalizeArchiveEntryPath(entry.getPathname());
				if (path !== target) continue;
				if (entry.getFiletype() !== 'File') return { status: 'not-found' };

				const kind = archiveEntryPreviewKind(path);
				if (!kind) return { status: 'not-previewable' };
				if (entry.isEncrypted()) return { status: 'encrypted' };

				const size = Math.max(0, Math.floor(entry.getSize()));
				const limit =
					kind === 'text' ? ARCHIVE_ENTRY_TEXT_MAX_BYTES : ARCHIVE_ENTRY_IMAGE_MAX_BYTES;
				if (size > limit) return { status: 'too-large', kind, size, limit };

				const raw = entry.readData();
				if (!raw && (kind !== 'text' || size !== 0)) return { status: 'not-found' };
				const content = raw
					? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
					: new Uint8Array(0);
				if (content.byteLength > limit)
					return { status: 'too-large', kind, size: content.byteLength, limit };
				return {
					status: 'ok',
					path,
					kind,
					mimeType: archiveEntryMimeType(path, kind),
					size: content.byteLength,
					data: content,
				};
			} finally {
				entry.free();
			}
		}
	} catch {
		return { status: 'error' };
	} finally {
		reader?.free();
	}
}
