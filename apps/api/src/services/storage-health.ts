import { access, constants, statfs } from 'node:fs/promises';
import type { StorageDiskHealth, StorageHealth, StorageSettings } from '@kuva/shared';
import { TRASH_RETENTION_DAYS } from '@kuva/shared';
import {
	config,
	db,
	instanceSettings,
	listOriginalFiles,
	listRetainedFiles,
	listThumbnailFiles,
	uploads,
} from '@kuva/lib';
import { eq } from 'drizzle-orm';
import { ApiError } from '../lib/errors';

const SETTINGS_ID = 1;
const SAMPLE_LIMIT = 12;

export async function getStorageSettings(): Promise<StorageSettings> {
	const [row] = await db
		.select({ trashRetentionDays: instanceSettings.trashRetentionDays })
		.from(instanceSettings)
		.where(eq(instanceSettings.id, SETTINGS_ID))
		.limit(1);
	return { trashRetentionDays: Number(row?.trashRetentionDays ?? TRASH_RETENTION_DAYS) };
}

export function normalizeTrashRetentionDays(value: number): number {
	if (!Number.isInteger(value) || (value !== 0 && (value < 1 || value > 365))) {
		throw new ApiError(
			422,
			'Trash retention must be 0 (never) or a whole number of days between 1 and 365.',
			'validation_error',
		);
	}
	return value;
}

export async function saveStorageSettings(input: {
	trashRetentionDays: number;
}): Promise<StorageSettings> {
	const trashRetentionDays = normalizeTrashRetentionDays(input.trashRetentionDays);
	const [row] = await db
		.insert(instanceSettings)
		.values({ id: SETTINGS_ID, trashRetentionDays, updatedAt: new Date() })
		.onConflictDoUpdate({
			target: instanceSettings.id,
			set: { trashRetentionDays, updatedAt: new Date() },
		})
		.returning({ trashRetentionDays: instanceSettings.trashRetentionDays });
	if (!row) throw new Error('Could not save storage settings');
	return { trashRetentionDays: Number(row.trashRetentionDays) };
}

/**
 * Reads the capacity and writability of the volume containing originals,
 * thumbnails and temporary upload chunks. Capacity is null when the host does
 * not expose filesystem statistics; the rest of system health still works.
 */
export async function inspectUploadDisk(): Promise<StorageDiskHealth | null> {
	const path = config.storagePath;
	const [stats, writable] = await Promise.all([
		statfs(path).catch(() => null),
		access(path, constants.W_OK)
			.then(() => true)
			.catch(() => false),
	]);
	if (!stats) return null;

	const blockSize = Number(stats.bsize);
	const totalBytes = blockSize * Number(stats.blocks);
	const freeBytes = blockSize * Number(stats.bfree);
	const availableBytes = blockSize * Number(stats.bavail);
	const usedBytes = Math.max(0, totalBytes - freeBytes);

	return {
		path,
		writable,
		totalBytes,
		usedBytes,
		availableBytes: Math.max(0, availableBytes),
		usedPercent: totalBytes > 0 ? Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)) : 0,
	};
}

/** Compares the local disk layout with upload rows without modifying anything. */
export async function inspectStorageHealth(): Promise<StorageHealth> {
	const [rows, originals, thumbnails, retained] = await Promise.all([
		db
			.select({
				shortId: uploads.shortId,
				extension: uploads.extension,
				kind: uploads.kind,
				status: uploads.status,
				thumbWidth: uploads.thumbWidth,
				retainedUntil: uploads.retainedUntil,
				name: uploads.name,
			})
			.from(uploads),
		listOriginalFiles(),
		listThumbnailFiles(),
		listRetainedFiles(),
	]);

	const expectedOriginals = new Map(
		rows
			.filter(
				(row) =>
					(row.kind === 'image' || row.kind === 'file') &&
					row.status === 'ready' &&
					row.retainedUntil === null,
			)
			.map((row) => [`${row.shortId}.${row.extension}`, row.name]),
	);
	const expectedRetained = new Map(
		rows
			.filter((row) => row.retainedUntil !== null)
			.map((row) => [`${row.shortId}.source`, row.name]),
	);
	const expectedThumbnails = new Map(
		rows
			.filter((row) => row.status === 'ready' && row.thumbWidth !== null)
			.map((row) => [row.shortId, row.name]),
	);
	const originalNames = new Set(originals.map((file) => file.name));
	const retainedNames = new Set(retained.map((file) => file.name));
	const thumbnailNames = new Set(thumbnails.map((file) => file.shortId));

	const missing = [...expectedOriginals.entries()]
		.filter(([name]) => !originalNames.has(name))
		.map(([, name]) => name);
	for (const [name, label] of expectedRetained) {
		if (!retainedNames.has(name)) missing.push(`${label} (retained source)`);
	}
	for (const [shortId, name] of expectedThumbnails) {
		if (!thumbnailNames.has(shortId)) missing.push(`${name} (thumbnail)`);
	}

	const orphaned = [
		...originals
			.filter((file) => !expectedOriginals.has(file.name))
			.map((file) => {
				return { name: `originals/${file.name}`, bytes: file.bytes };
			}),
		...retained
			.filter((file) => !expectedRetained.has(file.name))
			.map((file) => ({ name: `retained/${file.name}`, bytes: file.bytes })),
		...thumbnails
			.filter((file) => !expectedThumbnails.has(file.shortId))
			.map((file) => ({ name: `thumbs/${file.name}`, bytes: file.bytes })),
	];

	return {
		generatedAt: new Date().toISOString(),
		totalUploads: rows.length,
		originalFiles: originals.length + retained.length,
		thumbnailFiles: thumbnails.length,
		missingFiles: missing.length,
		orphanedFiles: orphaned.length,
		orphanedBytes: orphaned.reduce((total, file) => total + file.bytes, 0),
		missingSamples: missing.slice(0, SAMPLE_LIMIT),
		orphanedSamples: orphaned.slice(0, SAMPLE_LIMIT).map((file) => file.name),
	};
}
