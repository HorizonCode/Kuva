/**
 * Extensions handled by DocViewKit. The viewer detects content, but the host
 * still needs a cheap check to decide whether to mount it at all.
 */
export const DOCUMENT_EXTENSIONS = [
	// Modern and legacy Microsoft Office
	'doc',
	'docx',
	'docm',
	'dotx',
	'dotm',
	'xls',
	'xlsx',
	'xlsm',
	'xltx',
	'xltm',
	'ppt',
	'pptx',
	'pptm',
	'ppsx',
	'ppsm',
	'potx',
	'potm',
	// WPS Office
	'wps',
	'et',
	'dps',
	// Fixed layout
	'pdf',
	'xps',
	'oxps',
	'ofd',
	// OpenDocument
	'odt',
	'ott',
	'fodt',
	'ods',
	'ots',
	'fods',
	'odp',
	'otp',
	'fodp',
	'odg',
	'otg',
	'fodg',
	// Apple iWork
	'pages',
	'numbers',
	'key',
	// Text-ish
	'csv',
	'rtf',
] as const;

const EXTENSIONS = new Set<string>(DOCUMENT_EXTENSIONS);

const MIME_TYPES = new Set([
	'application/pdf',
	'application/ofd',
	'application/rtf',
	'application/vnd.ms-excel',
	'application/vnd.ms-powerpoint',
	'application/msword',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	'application/vnd.oasis.opendocument.text',
	'application/vnd.oasis.opendocument.spreadsheet',
	'application/vnd.oasis.opendocument.presentation',
	'text/csv',
]);

/** Normalize a filename or a bare extension into a lowercase extension. */
export function documentExtension(name: string): string {
	const base = name.trim().toLowerCase().split(/[\\/]/).pop() ?? '';
	const dot = base.lastIndexOf('.');
	if (dot > 0 && dot < base.length - 1) return base.slice(dot + 1);
	return /^[a-z0-9]{1,12}$/.test(base) ? base : '';
}

/** Whether Kuva's document viewer supports this file. */
export function isDocumentViewable(name: string, mimeType = ''): boolean {
	const extension = documentExtension(name);
	if (extension && EXTENSIONS.has(extension)) return true;
	return MIME_TYPES.has(mimeType.trim().toLowerCase());
}
