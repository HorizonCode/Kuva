import { THUMBNAIL_MAX_HEIGHT, THUMBNAIL_MAX_WIDTH } from '@kuva/shared';
import sharp, { type Metadata } from 'sharp';
import { ApiError } from './errors';

export interface DetectedImage {
	mimeType: string;
	extension: string;
	format: 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'svg';
}

export interface ImageMetadata {
	width: number;
	height: number;
	animated: boolean;
}

export interface ProcessedImage {
	original: Uint8Array;
	thumbnail: Uint8Array;
	mimeType: string;
	extension: string;
	width: number;
	height: number;
	thumbWidth: number;
	thumbHeight: number;
	sizeBytes: number;
}

const MAX_PIXELS = 100_000_000;

function ascii(bytes: Uint8Array, start: number, end: number): string {
	return String.fromCharCode(...bytes.subarray(start, end));
}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
	if (bytes.length < signature.length) return false;
	return signature.every((value, index) => bytes[index] === value);
}

/**
 * SVG has no magic bytes, so verify that the document is UTF-8 XML whose root
 * element is <svg>. DOCTYPE and ENTITY declarations are rejected to avoid
 * entity-expansion attacks in the rasteriser.
 */
function detectSvg(buffer: Uint8Array): boolean {
	let source: string;
	try {
		source = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
	} catch {
		return false;
	}
	source = source.replace(/^\uFEFF/, '');
	if (/<!DOCTYPE|<!ENTITY/i.test(source)) return false;

	let offset = 0;
	while (offset < source.length) {
		while (/\s/.test(source[offset] ?? '')) offset += 1;
		if (source.startsWith('<!--', offset)) {
			const end = source.indexOf('-->', offset + 4);
			if (end < 0) return false;
			offset = end + 3;
			continue;
		}
		if (source.startsWith('<?', offset)) {
			const end = source.indexOf('?>', offset + 2);
			if (end < 0) return false;
			offset = end + 2;
			continue;
		}
		break;
	}

	const root = source.slice(offset);
	if (!root.startsWith('<svg')) return false;
	return /^[\s/>]/.test(root.slice(4, 5));
}

/** Sniff the real format from magic bytes; never trust the filename or MIME header. */
export function detectImageType(buffer: Uint8Array): DetectedImage | null {
	if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
		return { mimeType: 'image/png', extension: 'png', format: 'png' };
	}
	if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
		return { mimeType: 'image/jpeg', extension: 'jpg', format: 'jpeg' };
	}
	if (buffer.length >= 6) {
		const header = ascii(buffer, 0, 6);
		if (header === 'GIF87a' || header === 'GIF89a') {
			return { mimeType: 'image/gif', extension: 'gif', format: 'gif' };
		}
	}
	if (buffer.length >= 12 && ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WEBP') {
		return { mimeType: 'image/webp', extension: 'webp', format: 'webp' };
	}
	if (buffer.length >= 12 && ascii(buffer, 4, 8) === 'ftyp') {
		const brand = ascii(buffer, 8, 12);
		if (brand === 'avif' || brand === 'avis') {
			return { mimeType: 'image/avif', extension: 'avif', format: 'avif' };
		}
	}
	if (detectSvg(buffer)) {
		return { mimeType: 'image/svg+xml', extension: 'svg', format: 'svg' };
	}
	return null;
}

export function assertAllowedImage(
	detected: DetectedImage | null,
	allowedTypes: string[],
): DetectedImage {
	if (!detected) {
		throw new ApiError(
			415,
			'Unsupported file: this is not a recognised image.',
			'unsupported_type',
		);
	}
	if (!allowedTypes.includes(detected.mimeType)) {
		throw new ApiError(
			415,
			`This image type is not allowed. Allowed: ${allowedTypes.join(', ')}.`,
			'unsupported_type',
		);
	}
	return detected;
}

async function readMetadata(buffer: Uint8Array): Promise<{
	metadata: Metadata;
	width: number;
	height: number;
	animated: boolean;
}> {
	try {
		const image = sharp(buffer, { failOn: 'error', limitInputPixels: MAX_PIXELS, animated: true });
		const metadata = await image.metadata();
		if (!metadata.width || !metadata.height) {
			throw new ApiError(422, 'The image has no readable dimensions.', 'invalid_image');
		}
		const oriented = (metadata.orientation ?? 1) >= 5 && (metadata.orientation ?? 1) <= 8;
		return {
			metadata,
			width: oriented ? metadata.height : metadata.width,
			height: oriented ? metadata.width : metadata.height,
			animated: (metadata.pages ?? 1) > 1,
		};
	} catch (error) {
		if (error instanceof ApiError) throw error;
		throw new ApiError(422, 'The image could not be decoded.', 'invalid_image');
	}
}

async function encodeOriginal(
	buffer: Uint8Array,
	detected: DetectedImage,
	metadata: Metadata,
	stripMetadata: boolean,
	animated: boolean,
): Promise<Uint8Array> {
	// SVG is source code, not pixels: keep it exactly as uploaded so the
	// editor and original download stay faithful. Animated GIF/WebP originals
	// are also kept byte-for-byte so animation survives.
	if (detected.format === 'svg' || !stripMetadata || detected.format === 'gif' || animated) {
		return buffer;
	}

	try {
		const pipeline = sharp(buffer, { failOn: 'error', limitInputPixels: MAX_PIXELS }).rotate();
		switch (detected.format) {
			case 'png':
				return await pipeline.png({ compressionLevel: 9 }).toBuffer();
			case 'jpeg':
				return await pipeline.jpeg({ quality: 90, mozjpeg: true }).toBuffer();
			case 'webp':
				return await pipeline.webp({ quality: 90, effort: 4 }).toBuffer();
			case 'avif':
				return await pipeline.avif({ quality: 55, effort: 4 }).toBuffer();
			default:
				return buffer;
		}
	} catch {
		console.warn(
			`[kuva] could not re-encode ${detected.mimeType} to strip metadata; storing the original (${metadata.format}).`,
		);
		return buffer;
	}
}

export async function processImage(
	buffer: Uint8Array,
	detected: DetectedImage,
	stripMetadata: boolean,
): Promise<ProcessedImage> {
	const { metadata, width, height, animated } = await readMetadata(buffer);
	const original = await encodeOriginal(buffer, detected, metadata, stripMetadata, animated);

	let thumbnail: Uint8Array;
	let thumbWidth: number;
	let thumbHeight: number;
	try {
		const result = await sharp(buffer, { failOn: 'error', limitInputPixels: MAX_PIXELS })
			.rotate()
			.resize({
				width: THUMBNAIL_MAX_WIDTH,
				height: THUMBNAIL_MAX_HEIGHT,
				fit: 'inside',
				withoutEnlargement: true,
			})
			.webp({ quality: 82, effort: 4 })
			.toBuffer({ resolveWithObject: true });
		thumbnail = result.data;
		thumbWidth = result.info.width;
		thumbHeight = result.info.height;
	} catch {
		throw new ApiError(422, 'The image thumbnail could not be generated.', 'invalid_image');
	}

	return {
		original,
		thumbnail,
		mimeType: detected.mimeType,
		extension: detected.extension,
		width,
		height,
		thumbWidth,
		thumbHeight,
		sizeBytes: original.byteLength,
	};
}

export async function validateImageBuffer(
	buffer: Uint8Array,
	allowedTypes: string[],
): Promise<DetectedImage> {
	const detected = assertAllowedImage(detectImageType(buffer), allowedTypes);
	await readMetadata(buffer);
	return detected;
}
