import { appendFile, mkdir, readdir, rename, stat, truncate, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './env';

const originalsDir = join(config.storagePath, 'originals');
const thumbnailsDir = join(config.storagePath, 'thumbs');
const instanceFontsDir = join(config.storagePath, 'fonts');
const uploadSessionsDir = join(config.storagePath, 'upload-sessions');

export async function ensureStorage(): Promise<void> {
	await mkdir(originalsDir, { recursive: true });
	await mkdir(thumbnailsDir, { recursive: true });
	await mkdir(instanceFontsDir, { recursive: true });
	await mkdir(uploadSessionsDir, { recursive: true });
}

export function originalPath(shortId: string, extension: string): string {
	return join(originalsDir, `${shortId}.${extension}`);
}

export function thumbnailPath(shortId: string): string {
	return join(thumbnailsDir, `${shortId}.webp`);
}

export function uploadSessionPath(id: string): string {
	return join(uploadSessionsDir, `${id}.part`);
}

export async function createUploadSessionFile(id: string): Promise<void> {
	await writeFile(uploadSessionPath(id), new Uint8Array());
}

export async function appendUploadSessionChunk(id: string, data: Uint8Array): Promise<void> {
	await appendFile(uploadSessionPath(id), data);
}

export async function truncateUploadSessionFile(id: string, length: number): Promise<void> {
	await truncate(uploadSessionPath(id), length);
}

export async function readUploadSessionFile(id: string): Promise<Bun.BunFile | null> {
	const file = Bun.file(uploadSessionPath(id));
	return (await file.exists()) ? file : null;
}

export async function removeUploadSessionFile(id: string): Promise<void> {
	await unlink(uploadSessionPath(id)).catch(() => undefined);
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

export interface StoredFileInfo {
	name: string;
	shortId: string;
	extension: string;
	bytes: number;
}

async function listFiles(directory: string): Promise<StoredFileInfo[]> {
	try {
		const entries = await readdir(directory, { withFileTypes: true });
		const files = await Promise.all(
			entries
				.filter((entry) => entry.isFile() && !entry.name.endsWith('.tmp'))
				.map(async (entry) => {
					const details = await stat(join(directory, entry.name));
					const separator = entry.name.lastIndexOf('.');
					const shortId = separator > 0 ? entry.name.slice(0, separator) : entry.name;
					const extension = separator > 0 ? entry.name.slice(separator + 1) : '';
					return { name: entry.name, shortId, extension, bytes: details.size };
				}),
		);
		return files;
	} catch {
		return [];
	}
}

export function listOriginalFiles(): Promise<StoredFileInfo[]> {
	return listFiles(originalsDir);
}

export function listThumbnailFiles(): Promise<StoredFileInfo[]> {
	return listFiles(thumbnailsDir);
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
