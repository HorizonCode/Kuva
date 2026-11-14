export const PSD_PREVIEW_MAX_BYTES = 32 * 1024 * 1024;
export const PSD_PREVIEW_MAX_PIXELS = 20_000_000;

export type PsdPreviewFailureReason = 'invalid' | 'too-many-pixels' | 'no-composite';

export interface PsdPreviewWorkerRequest {
	id: number;
	buffer: ArrayBuffer;
	maxPixels: number;
}

export type PsdPreviewWorkerResponse =
	| { type: 'ready'; id: number; width: number; height: number; pixels: Uint8ClampedArray }
	| { type: 'error'; id: number; reason: PsdPreviewFailureReason };

/** Whether a public file is a Photoshop document the browser preview can attempt. */
export function isPsdPreviewable(input: {
	extension?: string | null;
	originalName?: string | null;
	mimeType?: string | null;
}): boolean {
	const extension = input.extension?.trim().toLowerCase().replace(/^\./, '');
	const name = input.originalName?.trim().toLowerCase().split(/[\\/]/).pop() ?? '';
	const nameExtension = name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1) : '';
	const mimeType = input.mimeType?.split(';')[0]?.trim().toLowerCase() ?? '';

	return (
		extension === 'psd' ||
		nameExtension === 'psd' ||
		mimeType === 'image/vnd.adobe.photoshop' ||
		mimeType === 'image/x-photoshop'
	);
}
