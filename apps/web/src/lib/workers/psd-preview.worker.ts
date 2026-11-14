import Psd from '@webtoon/psd';
import type {
	PsdPreviewFailureReason,
	PsdPreviewWorkerRequest,
	PsdPreviewWorkerResponse,
} from '#lib/psd-preview.ts';

const workerScope = self as unknown as {
	postMessage(message: PsdPreviewWorkerResponse, transfer: Transferable[]): void;
};

class PsdPreviewError extends Error {
	readonly reason: PsdPreviewFailureReason;

	constructor(reason: PsdPreviewFailureReason) {
		super(reason);
		this.reason = reason;
	}
}

interface PsdHeader {
	width: number;
	height: number;
	channels: number;
	depth: number;
	colorMode: number;
}

function postError(id: number, reason: PsdPreviewFailureReason): void {
	workerScope.postMessage({ type: 'error', id, reason }, []);
}

function readHeader(buffer: ArrayBuffer): PsdHeader {
	if (buffer.byteLength < 26) throw new PsdPreviewError('invalid');

	const view = new DataView(buffer);
	if (view.getUint32(0) !== 0x38425053) throw new PsdPreviewError('invalid');
	if (view.getUint16(4) !== 1) throw new PsdPreviewError('invalid');

	const channels = view.getUint16(12);
	const height = view.getUint32(14);
	const width = view.getUint32(18);
	if (width === 0 || height === 0) throw new PsdPreviewError('invalid');

	return {
		width,
		height,
		channels,
		depth: view.getUint16(22),
		colorMode: view.getUint16(24),
	};
}

function readImageDataOffset(view: DataView): number {
	let offset = 26;

	// Color mode data, image resources, and layer/mask information sections.
	for (let section = 0; section < 3; section++) {
		if (offset + 4 > view.byteLength) throw new PsdPreviewError('invalid');
		const length = view.getUint32(offset);
		offset += 4;
		if (length > view.byteLength - offset) throw new PsdPreviewError('invalid');
		offset += length;
	}

	if (offset + 2 > view.byteLength) throw new PsdPreviewError('invalid');
	return offset;
}

function decodeRawRgb(buffer: ArrayBuffer, header: PsdHeader): Uint8ClampedArray | null {
	if (
		header.depth !== 8 ||
		header.colorMode !== 3 ||
		(header.channels !== 3 && header.channels !== 4)
	) {
		return null;
	}

	const view = new DataView(buffer);
	const imageDataOffset = readImageDataOffset(view);
	if (view.getUint16(imageDataOffset) !== 0) return null;

	const pixelCount = header.width * header.height;
	const dataOffset = imageDataOffset + 2;
	const expectedLength = pixelCount * header.channels;
	if (dataOffset + expectedLength > buffer.byteLength) {
		throw new PsdPreviewError('invalid');
	}

	const bytes = new Uint8Array(buffer);
	const redOffset = dataOffset;
	const greenOffset = redOffset + pixelCount;
	const blueOffset = greenOffset + pixelCount;
	const alphaOffset = blueOffset + pixelCount;
	const pixels = new Uint8ClampedArray(pixelCount * 4);

	for (let index = 0; index < pixelCount; index++) {
		const output = index * 4;
		pixels[output] = bytes[redOffset + index];
		pixels[output + 1] = bytes[greenOffset + index];
		pixels[output + 2] = bytes[blueOffset + index];
		pixels[output + 3] = header.channels === 4 ? bytes[alphaOffset + index] : 255;
	}

	return pixels;
}

function hasVisiblePixels(pixels: Uint8ClampedArray): boolean {
	for (let index = 3; index < pixels.length; index += 4) {
		if (pixels[index] !== 0) return true;
	}
	return false;
}

self.onmessage = async (event: MessageEvent<PsdPreviewWorkerRequest>) => {
	const { id, buffer, maxPixels } = event.data;

	try {
		const header = readHeader(buffer);
		const { width, height } = header;
		if (width * height > maxPixels) {
			postError(id, 'too-many-pixels');
			return;
		}

		/*
		 * @webtoon/psd 0.4.0 reads every channel of uncompressed merged-image
		 * data from the red plane, which makes raw RGB PSDs appear grayscale.
		 * Decode that common case directly; use the library for compressed
		 * and other formats.
		 */
		const pixels = decodeRawRgb(buffer, header) ?? (await Psd.parse(buffer).composite());
		if (
			!(pixels instanceof Uint8ClampedArray) ||
			pixels.length !== width * height * 4 ||
			!hasVisiblePixels(pixels)
		) {
			postError(id, 'no-composite');
			return;
		}

		workerScope.postMessage({ type: 'ready', id, width, height, pixels }, [
			pixels.buffer as ArrayBuffer,
		]);
	} catch (error) {
		postError(id, error instanceof PsdPreviewError ? error.reason : 'invalid');
	}
};
