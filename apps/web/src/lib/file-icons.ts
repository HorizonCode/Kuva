import {
	AppWindow,
	Archive,
	Binary,
	File,
	FileBraces,
	FileCode,
	FileCog,
	FileDatabase,
	FileImage,
	FileKey,
	FileMusic,
	FileSpreadsheet,
	FileText,
	FileType,
	FileVideoCamera,
	Package,
	Presentation,
} from '@lucide/svelte';

export interface FileIconInput {
	extension?: string | null;
	originalName?: string | null;
	mimeType?: string | null;
}

export interface FileTypeMeta {
	label: string;
	icon: typeof File;
	tone: string;
}

interface FileTypeGroup extends FileTypeMeta {
	extensions: readonly string[];
}

const APPLICATION: FileTypeMeta = {
	label: 'Application',
	icon: AppWindow,
	tone: 'text-peach',
};
const ARCHIVE: FileTypeMeta = {
	label: 'Archive',
	icon: Archive,
	tone: 'text-yellow',
};
const BINARY: FileTypeMeta = {
	label: 'Binary file',
	icon: Binary,
	tone: 'text-red',
};
const CODE: FileTypeMeta = {
	label: 'Code',
	icon: FileCode,
	tone: 'text-green',
};
const CONFIG: FileTypeMeta = {
	label: 'Configuration',
	icon: FileCog,
	tone: 'text-lavender',
};
const DATA: FileTypeMeta = {
	label: 'Data',
	icon: FileBraces,
	tone: 'text-green',
};
const DATABASE: FileTypeMeta = {
	label: 'Database',
	icon: FileDatabase,
	tone: 'text-yellow',
};
const DOCUMENT: FileTypeMeta = {
	label: 'Document',
	icon: FileText,
	tone: 'text-lavender',
};
const FONT: FileTypeMeta = {
	label: 'Font',
	icon: FileType,
	tone: 'text-peach',
};
const IMAGE: FileTypeMeta = {
	label: 'Image file',
	icon: FileImage,
	tone: 'text-mauve',
};
const KEY: FileTypeMeta = {
	label: 'Key or certificate',
	icon: FileKey,
	tone: 'text-red',
};
const PACKAGE: FileTypeMeta = {
	label: 'Package',
	icon: Package,
	tone: 'text-yellow',
};
const PRESENTATION: FileTypeMeta = {
	label: 'Presentation',
	icon: Presentation,
	tone: 'text-peach',
};
const SPREADSHEET: FileTypeMeta = {
	label: 'Spreadsheet',
	icon: FileSpreadsheet,
	tone: 'text-green',
};
const AUDIO: FileTypeMeta = {
	label: 'Audio',
	icon: FileMusic,
	tone: 'text-lavender',
};
const VIDEO: FileTypeMeta = {
	label: 'Video',
	icon: FileVideoCamera,
	tone: 'text-mauve',
};
const GENERIC: FileTypeMeta = {
	label: 'File',
	icon: File,
	tone: 'text-mauve',
};

const GROUPS: readonly FileTypeGroup[] = [
	{
		...APPLICATION,
		extensions: ['exe', 'msi', 'msix', 'app', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'com', 'scr'],
	},
	{
		...ARCHIVE,
		extensions: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'cab', 'iso'],
	},
	{
		...PACKAGE,
		extensions: ['jar', 'war', 'ear', 'whl', 'gem', 'nupkg', 'crx', 'xpi'],
	},
	{
		...BINARY,
		extensions: ['dll', 'so', 'dylib', 'bin', 'dat', 'class', 'o', 'obj'],
	},
	{
		...CODE,
		extensions: [
			'js',
			'mjs',
			'cjs',
			'jsx',
			'ts',
			'mts',
			'cts',
			'tsx',
			'vue',
			'svelte',
			'astro',
			'py',
			'rb',
			'go',
			'rs',
			'java',
			'kt',
			'kts',
			'c',
			'h',
			'cc',
			'cpp',
			'cxx',
			'hpp',
			'cs',
			'php',
			'swift',
			'sh',
			'bash',
			'zsh',
			'fish',
			'ps1',
			'bat',
			'cmd',
			'lua',
			'pl',
			'r',
			'dart',
			'scala',
			'clj',
			'html',
			'htm',
			'css',
			'scss',
			'sass',
			'less',
			'graphql',
			'gql',
		],
	},
	{
		...CONFIG,
		extensions: [
			'ini',
			'cfg',
			'conf',
			'config',
			'env',
			'properties',
			'editorconfig',
			'gitignore',
			'dockerignore',
			'npmrc',
		],
	},
	{
		...DATA,
		extensions: ['json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml', 'webmanifest'],
	},
	{
		...DATABASE,
		extensions: ['db', 'sqlite', 'sqlite3', 'sql', 'accdb', 'mdb', 'dbf'],
	},
	{
		...DOCUMENT,
		extensions: [
			'pdf',
			'doc',
			'docx',
			'odt',
			'rtf',
			'txt',
			'md',
			'markdown',
			'mdx',
			'tex',
			'epub',
			'pages',
			'log',
			'text',
			'nfo',
		],
	},
	{
		...PRESENTATION,
		extensions: ['ppt', 'pptx', 'odp', 'key'],
	},
	{
		...SPREADSHEET,
		extensions: ['xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'numbers', 'csv', 'tsv'],
	},
	{
		...IMAGE,
		extensions: [
			'png',
			'jpg',
			'jpeg',
			'gif',
			'webp',
			'avif',
			'svg',
			'bmp',
			'tif',
			'tiff',
			'heic',
			'ico',
			'raw',
		],
	},
	{
		...AUDIO,
		extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'aiff', 'wma'],
	},
	{
		...VIDEO,
		extensions: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'wmv', 'flv', 'ogv'],
	},
	{
		...FONT,
		extensions: ['ttf', 'otf', 'woff', 'woff2', 'eot'],
	},
	{
		...KEY,
		extensions: ['pem', 'key', 'crt', 'cer', 'pfx', 'p12', 'asc', 'gpg', 'pgp'],
	},
];

const EXTENSION_INDEX = new Map<string, FileTypeMeta>();
for (const { extensions, ...meta } of GROUPS) {
	for (const extension of extensions) EXTENSION_INDEX.set(extension, meta);
}

function extensionOf(input: FileIconInput): string {
	const stored = input.extension?.trim().toLowerCase().replace(/^\./, '');
	if (stored) return stored;
	const name = input.originalName?.trim().toLowerCase().split(/[\\/]/).pop() ?? '';
	if (name.startsWith('.') && !name.slice(1).includes('.')) return name.slice(1);
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1) : '';
}

function metaForMimeType(mimeType: string): FileTypeMeta | null {
	if (mimeType.startsWith('image/')) return IMAGE;
	if (mimeType.startsWith('audio/')) return AUDIO;
	if (mimeType.startsWith('video/')) return VIDEO;
	if (mimeType.startsWith('font/')) return FONT;
	if (mimeType === 'text/csv' || mimeType === 'text/tab-separated-values') return SPREADSHEET;
	if (
		mimeType.includes('spreadsheet') ||
		mimeType.includes('ms-excel') ||
		mimeType.includes('opendocument.spreadsheet')
	) {
		return SPREADSHEET;
	}
	if (
		mimeType.includes('presentation') ||
		mimeType.includes('ms-powerpoint') ||
		mimeType.includes('opendocument.presentation')
	) {
		return PRESENTATION;
	}
	if (
		mimeType === 'application/pdf' ||
		mimeType.includes('word') ||
		mimeType.includes('opendocument.text') ||
		mimeType.includes('rtf')
	) {
		return DOCUMENT;
	}
	if (
		mimeType.includes('zip') ||
		mimeType.includes('compressed') ||
		mimeType.includes('x-tar') ||
		mimeType.includes('x-rar') ||
		mimeType.includes('7z-compressed')
	) {
		return ARCHIVE;
	}
	if (
		mimeType.includes('executable') ||
		mimeType.includes('x-msdownload') ||
		mimeType.includes('x-msdos-program') ||
		mimeType.includes('x-apple-diskimage') ||
		mimeType.includes('x-debian-package') ||
		mimeType.includes('x-rpm') ||
		mimeType.includes('android.package')
	) {
		return APPLICATION;
	}
	if (mimeType.includes('sqlite') || mimeType === 'application/sql') return DATABASE;
	if (
		mimeType.includes('json') ||
		mimeType.includes('xml') ||
		mimeType.includes('yaml') ||
		mimeType === 'application/toml'
	) {
		return DATA;
	}
	if (
		mimeType.includes('javascript') ||
		mimeType.includes('typescript') ||
		mimeType.includes('x-sh') ||
		mimeType.includes('x-httpd-php')
	) {
		return CODE;
	}
	if (mimeType.startsWith('text/')) return DOCUMENT;
	return null;
}

/** Resolve a file's extension first, then fall back to its MIME type. */
export function fileTypeMeta(input: FileIconInput): FileTypeMeta {
	const extension = extensionOf(input);
	const byExtension = EXTENSION_INDEX.get(extension);
	if (byExtension) return byExtension;

	const mimeType = input.mimeType?.split(';')[0]?.trim().toLowerCase() ?? '';
	if (mimeType) {
		const byMimeType = metaForMimeType(mimeType);
		if (byMimeType) return byMimeType;
	}

	return GENERIC;
}
