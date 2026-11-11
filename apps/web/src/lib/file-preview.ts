import type { UploadDTO } from '@kuva/shared';
import { isDocumentViewable } from '@kuva/doc-viewer';

export type GalleryFilePreviewKind = 'document' | 'text' | 'archive' | 'video' | 'audio';
export type FileMediaKind = 'video' | 'audio';

export const TEXT_FILE_PREVIEW_MAX_BYTES = 512 * 1024;
export const ARCHIVE_FILE_PREVIEW_MAX_BYTES = 64 * 1024 * 1024;

const TEXT_FILE_EXTENSIONS = new Set(
	(
		'txt text md markdown mdx json jsonc json5 yaml yml toml ini cfg conf config log ' +
		'csv tsv xml html htm css scss sass less js mjs cjs jsx ts mts cts tsx py rb go ' +
		'rs java kt kts c h cc cpp cxx hpp cs php swift sh bash zsh fish ps1 sql graphql gql ' +
		'env gitignore editorconfig prettierrc eslintrc dockerignore npmrc nvmrc properties ' +
		'patch diff srt vtt tex svg adoc rst org bib lock npmrc nix hcl tf proto sol ex exs ' +
		'erl hrl fs fsx jl lua pl r dart scala clj vb gradle cmake mk ninja'
	).split(' '),
);

const TEXT_FILE_NAMES = new Set([
	'.env',
	'.gitignore',
	'.dockerignore',
	'.editorconfig',
	'.prettierrc',
	'.eslintrc',
	'.npmrc',
	'.nvmrc',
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
	'cmakelists.txt',
]);

const ARCHIVE_FILE_EXTENSIONS = new Set(['zip', 'rar', '7z', 'tar', 'tgz']);
const ARCHIVE_MIME_TYPES = new Set([
	'application/zip',
	'application/x-zip-compressed',
	'application/vnd.rar',
	'application/x-rar-compressed',
	'application/x-7z-compressed',
	'application/x-tar',
	'application/gzip',
]);

const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'webm', 'ogv', 'mov']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'oga', 'ogg', 'opus']);

/** Detects media that native browser controls can preview inline. */
export function fileMediaKind(input: {
	mimeType: string;
	extension: string;
	originalName: string;
}): FileMediaKind | null {
	const mimeType = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
	if (mimeType.startsWith('video/')) return 'video';
	if (mimeType.startsWith('audio/')) return 'audio';
	const extension = fileExtension(input);
	if (VIDEO_EXTENSIONS.has(extension)) return 'video';
	if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
	return null;
}

function isTextMimeType(mimeType: string): boolean {
	return (
		mimeType.startsWith('text/') ||
		mimeType.endsWith('+json') ||
		mimeType.endsWith('+xml') ||
		mimeType.endsWith('+yaml') ||
		mimeType === 'application/json' ||
		mimeType === 'application/xml' ||
		mimeType === 'application/yaml' ||
		mimeType === 'application/x-yaml' ||
		mimeType === 'application/toml' ||
		mimeType === 'application/javascript' ||
		mimeType === 'application/x-javascript' ||
		mimeType === 'application/typescript' ||
		mimeType === 'application/x-typescript' ||
		mimeType === 'application/sql' ||
		mimeType === 'application/graphql' ||
		mimeType === 'application/x-httpd-php' ||
		mimeType === 'application/x-sh'
	);
}

function fileExtension(upload: Pick<UploadDTO, 'extension' | 'originalName'>): string {
	const stored = upload.extension.trim().toLowerCase();
	if (stored) return stored;
	const name = upload.originalName.trim().toLowerCase().split(/[\\/]/).pop() ?? '';
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1) : '';
}

/**
 * Only previews that can be read from an inline same-origin request belong
 * here. Protected and one-time files are excluded because previewing them
 * would require an unlock or consume the upload.
 */
export function galleryFilePreviewKind(upload: UploadDTO): GalleryFilePreviewKind | null {
	if (
		upload.kind !== 'file' ||
		upload.status !== 'ready' ||
		upload.passwordProtected ||
		upload.deleteOnRead
	) {
		return null;
	}

	const name = upload.originalName.trim().toLowerCase();
	const basename = name.split(/[\\/]/).pop() ?? name;
	const extension = fileExtension(upload);
	const mimeType = upload.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
	const media = fileMediaKind(upload);
	if (media) return media;

	if (
		ARCHIVE_FILE_EXTENSIONS.has(extension) ||
		name.endsWith('.tar.gz') ||
		ARCHIVE_MIME_TYPES.has(mimeType)
	) {
		return upload.sizeBytes <= ARCHIVE_FILE_PREVIEW_MAX_BYTES ? 'archive' : null;
	}

	if (isDocumentViewable(upload.extension || upload.originalName, upload.mimeType)) {
		return 'document';
	}

	if (
		TEXT_FILE_EXTENSIONS.has(extension) ||
		TEXT_FILE_NAMES.has(basename) ||
		isTextMimeType(mimeType)
	) {
		return upload.sizeBytes <= TEXT_FILE_PREVIEW_MAX_BYTES ? 'text' : null;
	}

	return null;
}
