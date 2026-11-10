import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './env';

const originalsDir = join(config.storagePath, 'originals');
const thumbnailsDir = join(config.storagePath, 'thumbs');
const instanceFontsDir = join(config.storagePath, 'fonts');

export async function ensureStorage(): Promise<void> {
	await mkdir(originalsDir, { recursive: true });
	await mkdir(thumbnailsDir, { recursive: true });
	await mkdir(instanceFontsDir, { recursive: true });
}

export function originalPath(shortId: string, extension: string): string {
	return join(originalsDir, `${shortId}.${extension}`);
}

export function thumbnailPath(shortId: string): string {
	return join(thumbnailsDir, `${shortId}.webp`);
}

async function atomicWrite(path: string, data: Uint8Array): Promise<void> {
	const temporary = `${path}.${crypto.randomUUID()}.tmp`;
	await Bun.write(temporary, data);
	await rename(temporary, path);
}

export async function writeOriginal(
	shortId: string,
	extension: string,
	data: Uint8Array,
): Promise<void> {
	await atomicWrite(originalPath(shortId, extension), data);
}

export async function writeThumbnail(shortId: string, data: Uint8Array): Promise<void> {
	await atomicWrite(thumbnailPath(shortId), data);
}

export async function removeUploadFiles(shortId: string, extension: string): Promise<void> {
	await Promise.allSettled([
		unlink(originalPath(shortId, extension)),
		unlink(thumbnailPath(shortId)),
	]);
}

export async function removeThumbnail(shortId: string): Promise<void> {
	await unlink(thumbnailPath(shortId)).catch(() => undefined);
}

export async function readOriginalFile(
	shortId: string,
	extension: string,
): Promise<Bun.BunFile | null> {
	const file = Bun.file(originalPath(shortId, extension));
	return (await file.exists()) ? file : null;
}

export async function readThumbnailFile(shortId: string): Promise<Bun.BunFile | null> {
	const file = Bun.file(thumbnailPath(shortId));
	return (await file.exists()) ? file : null;
}

export function instanceFontPath(version: string): string {
	return join(instanceFontsDir, `${version}.woff2`);
}

/** Imported Fontsource fonts are served under a content hash, so they cache forever. */
export async function writeInstanceFont(version: string, data: Uint8Array): Promise<void> {
	await atomicWrite(instanceFontPath(version), data);
}

export async function readInstanceFont(version: string): Promise<Bun.BunFile | null> {
	const file = Bun.file(instanceFontPath(version));
	return (await file.exists()) ? file : null;
}

/** Keeps only the newest imports so discarded experiments do not fill the disk. */
export async function pruneInstanceFonts(keep = 6): Promise<void> {
	try {
		const entries = await readdir(instanceFontsDir);
		const files = await Promise.all(
			entries
				.filter((name) => name.endsWith('.woff2'))
				.map(async (name) => ({
					name,
					modifiedAt: (await stat(join(instanceFontsDir, name))).mtimeMs,
				})),
		);
		files.sort((left, right) => right.modifiedAt - left.modifiedAt);
		await Promise.allSettled(
			files.slice(keep).map((file) => unlink(join(instanceFontsDir, file.name))),
		);
	} catch {
		// Pruning is best-effort; the import itself already succeeded.
	}
}
