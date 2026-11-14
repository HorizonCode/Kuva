import {
	MAX_TAGS_PER_UPLOAD,
	MAX_TAG_LENGTH,
	MAX_UPLOAD_PAGE_SIZE,
	MAX_DOWNLOAD_LIMIT,
	SHORT_ID_ALPHABET,
	SHORT_ID_LENGTH,
	UPLOAD_PAGE_SIZE,
	createEvent,
	safeFilename,
	timingSafeEqualHex,
	type UploadDTO,
	type UploadFailureCode,
	type UploadKind,
	type UploadLifecycleEvent,
	type UploadListResponse,
	type UploadResponse,
	type UploadSource,
	type UserRole,
	type VirusScanStatus,
} from '@kuva/shared';
import { and, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { customAlphabet } from 'nanoid';
import {
	config,
	db,
	publishQuota,
	readOriginalFile,
	readRetainedSource,
	removeOriginalFile,
	removePublishedFiles,
	removeRetainedSource,
	removeThumbnail,
	deleteQueuedUploadFiles,
	deleteUploadsWithMarkers,
	recordUploadDeletion,
	uploadEvents,
	uploads,
	users,
	writeOriginal,
	writeRetainedSource,
	writeThumbnail,
	type UploadRow,
	type UserRow,
} from '@kuva/lib';
import type { RealtimeHub } from '@kuva/realtime';
import { hashDeleteToken, hashPassword, validatePassword, verifyPassword } from '../lib/auth';
import { toUploadDTO } from '../lib/dto';
import { ApiError, forbidden, isUniqueViolation, notFound, unauthorized } from '../lib/errors';
import { recordAudit } from './audit';
import { scanUpload } from './clamav';
import { detectImageType, processImage, type DetectedImage } from '../lib/image';
import {
	createShareSalt,
	decryptShareContent,
	decryptSharePayload,
	deriveShareKey,
	encryptShareContent,
	encryptSharePayload,
} from '../lib/share-crypto';
import { assertFolderAccess } from './folders';
import type { SystemStatsBroadcaster } from './stats';

const generateShortId = customAlphabet(SHORT_ID_ALPHABET, SHORT_ID_LENGTH);

/** Realtime delivery is best-effort; a committed upload must not fail because a socket is down. */
async function publishBestEffort(
	label: string,
	publish: () => Promise<unknown>,
	attempts = 3,
): Promise<void> {
	let lastError: unknown = null;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		try {
			await publish();
			return;
		} catch (error) {
			lastError = error;
			if (attempt < attempts - 1) {
				await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
			}
		}
	}
	console.error(`[kuva] failed to publish ${label}`, lastError);
}

interface UploadEventInput {
	uploadId: string;
	event: UploadLifecycleEvent;
	status: UploadRow['status'];
	scanStatus: UploadRow['scanStatus'];
	failureCode?: string | null;
	reason?: string | null;
	actorUserId?: string | null;
}

/** Status history is diagnostic data; a history write must never fail the upload itself. */
async function recordUploadEvent(input: UploadEventInput): Promise<void> {
	try {
		await db.insert(uploadEvents).values({
			uploadId: input.uploadId,
			event: input.event,
			status: input.status,
			scanStatus: input.scanStatus,
			failureCode: input.failureCode ?? null,
			reason: input.reason ?? null,
			actorUserId: input.actorUserId ?? null,
		});
	} catch (error) {
		console.error('[kuva] failed to record upload lifecycle event', error);
	}
}

export interface UploadServiceDeps {
	hub: RealtimeHub;
	stats: SystemStatsBroadcaster;
}

export interface SaveUploadInput {
	user: UserRow;
	buffer: Uint8Array;
	originalName: string;
	detected: DetectedImage;
	source: UploadSource;
	folderId?: string | null;
	password?: string;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date;
	maxDownloads?: number;
}

export interface SaveFileUploadInput {
	user: UserRow;
	buffer: Uint8Array;
	originalName: string;
	mimeType: string;
	extension: string;
	source: UploadSource;
	folderId?: string | null;
	password?: string;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date;
	maxDownloads?: number;
}

export interface SaveTextUploadInput {
	user: UserRow;
	text: string;
	source: UploadSource;
	folderId?: string | null;
	password?: string;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date;
	maxDownloads?: number;
}

export interface SaveLinkUploadInput {
	user: UserRow;
	url: string;
	source: UploadSource;
	folderId?: string | null;
	password?: string;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date;
	maxDownloads?: number;
}

export interface UpdateShareInput {
	name?: string;
	favorite?: boolean;
	shareDisabled?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date | null;
	sharePassword?: string | null;
	currentSharePassword?: string;
	maxDownloads?: number | null;
	tags?: string[];
}

export function normalizeTags(input: string[]): string[] {
	const tags: string[] = [];
	const seen = new Set<string>();
	for (const value of input) {
		const tag = value.trim().replace(/\s+/g, ' ').toLowerCase();
		if (!tag) continue;
		if (tag.length > MAX_TAG_LENGTH) {
			throw new ApiError(
				422,
				`Tags cannot be longer than ${MAX_TAG_LENGTH} characters.`,
				'validation_error',
			);
		}
		if (seen.has(tag)) continue;
		seen.add(tag);
		tags.push(tag);
	}
	if (tags.length > MAX_TAGS_PER_UPLOAD) {
		throw new ApiError(
			422,
			`An upload can have at most ${MAX_TAGS_PER_UPLOAD} tags.`,
			'validation_error',
		);
	}
	return tags;
}

export interface DeleteActor {
	id: string;
	role: UserRole;
}

interface InsertUploadInput {
	user: UserRow;
	folderId?: string | null;
	kind: UploadKind;
	name: string;
	originalName: string;
	mimeType: string;
	extension: string;
	sizeBytes: number;
	status: 'processing' | 'ready';
	scanStatus?: VirusScanStatus;
	source: UploadSource;
	textContent?: string | null;
	targetUrl?: string | null;
	protectedPayload?: string | null;
	passwordHash?: string | null;
	passwordSalt?: string | null;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date;
	maxDownloads?: number;
}

interface ShareProtection {
	passwordHash: string;
	passwordSalt: string;
	key: Buffer;
}

async function prepareProtection(password?: string): Promise<ShareProtection | null> {
	if (!password) return null;
	const passwordSalt = createShareSalt();
	return {
		passwordHash: await hashPassword(password),
		passwordSalt,
		key: deriveShareKey(password, passwordSalt),
	};
}

export function deletionUrl(uploadId: string, token: string): string {
	return `${config.baseUrl}/api/upload/${uploadId}?token=${encodeURIComponent(token)}`;
}

async function insertUploadRow(
	input: InsertUploadInput,
	shortId: string,
	deleteTokenHash: string,
): Promise<UploadRow> {
	const originalName = safeFilename(input.originalName);
	return db.transaction(async (tx) => {
		const [lockedUser] = await tx
			.select()
			.from(users)
			.where(eq(users.id, input.user.id))
			.for('update')
			.limit(1);

		if (!lockedUser || lockedUser.disabled) throw unauthorized();

		const used = Number(lockedUser.storageUsedBytes);
		const quota = Number(lockedUser.quotaBytes);
		if (used + input.sizeBytes > quota) {
			throw new ApiError(
				507,
				'Storage quota exceeded. Delete some uploads or ask an administrator to increase your quota.',
				'quota_exceeded',
			);
		}

		const [row] = await tx
			.insert(uploads)
			.values({
				shortId,
				userId: input.user.id,
				folderId: input.folderId ?? null,
				kind: input.kind,
				name: input.name.slice(0, 180),
				originalName,
				mimeType: input.mimeType.slice(0, 80),
				extension: input.extension.slice(0, 16),
				sizeBytes: input.sizeBytes,
				status: input.status,
				scanStatus: input.scanStatus ?? 'unscanned',
				source: input.source,
				textContent: input.textContent ?? null,
				targetUrl: input.targetUrl ?? null,
				protectedPayload: input.protectedPayload ?? null,
				passwordHash: input.passwordHash ?? null,
				passwordSalt: input.passwordSalt ?? null,
				deleteOnRead: input.deleteOnRead ?? false,
				previewDisabled: input.previewDisabled ?? false,
				expiresAt: input.expiresAt ?? null,
				maxDownloads: input.maxDownloads ?? null,
				deleteTokenHash,
			})
			.returning();

		if (!row) throw new Error('Failed to insert upload');

		await tx
			.update(users)
			.set({
				storageUsedBytes: used + input.sizeBytes,
				updatedAt: new Date(),
			})
			.where(eq(users.id, input.user.id));

		return row;
	});
}

async function allocateUpload(
	input: InsertUploadInput,
	deps: UploadServiceDeps,
): Promise<{ row: UploadRow; deleteToken: string }> {
	const deleteToken =
		crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
	const deleteHash = hashDeleteToken(deleteToken);

	let row: UploadRow | null = null;
	let lastError: unknown = null;
	for (let attempt = 0; attempt < 6; attempt += 1) {
		try {
			row = await insertUploadRow(input, generateShortId(), deleteHash);
			break;
		} catch (error) {
			if (isUniqueViolation(error) && attempt < 5) {
				lastError = error;
				continue;
			}
			throw error;
		}
	}

	if (!row) {
		console.error('[kuva] short id collision retries exhausted', lastError);
		throw new ApiError(503, 'Could not allocate a file id. Please retry.', 'id_collision');
	}

	await recordUploadEvent({
		uploadId: row.id,
		event: 'created',
		status: row.status,
		scanStatus: row.scanStatus,
	});
	const created = createEvent('upload.created', { upload: toUploadDTO(row, config.baseUrl) });
	await publishBestEffort('upload creation to uploader', () =>
		deps.hub.publishToUser(input.user.id, created),
	);
	await publishBestEffort('upload creation to admins', () => deps.hub.publishToAdmins(created));
	return { row, deleteToken };
}

class QuarantinedUploadError extends ApiError {
	constructor() {
		super(
			422,
			'The upload was blocked by the virus scanner and quarantined for an administrator.',
			'quarantined',
		);
	}
}

/** Keep an audit row for the rejected upload but refund its storage reservation. */
/** Source retention has a hard expiry even when the uploader never returns. */
function retainedSourceDeadline(now = new Date()): Date {
	return new Date(now.getTime() + config.retainedSourceTtlDays * 86_400_000);
}

/**
 * Password-protected uploads cannot be retained safely: their originals are
 * encrypted with a key derived from the share password, so an admin cannot
 * rescan or reprocess them later. They keep the old fail/refund behaviour.
 */
function canRetainSource(row: UploadRow): boolean {
	return (row.kind === 'image' || row.kind === 'file') && !row.passwordHash;
}

async function retainSource(row: UploadRow, source: Uint8Array): Promise<boolean> {
	if (!canRetainSource(row)) return false;
	try {
		await writeRetainedSource(row.shortId, source);
		return true;
	} catch (error) {
		console.error('[kuva] could not retain failed upload source', error);
		return false;
	}
}

async function quarantineUpload(
	row: UploadRow,
	user: UserRow,
	deps: UploadServiceDeps,
	signature: string | null,
	source: Uint8Array,
): Promise<void> {
	const retained = await retainSource(row, source);
	let quarantined: UploadRow | undefined;
	try {
		[quarantined] = await db.transaction(async (tx) => {
			const [updated] = await tx
				.update(uploads)
				.set({
					status: 'quarantined',
					scanStatus: 'infected',
					statusReason: signature ?? 'Unknown signature',
					failureCode: 'virus_detected',
					sizeBytes: retained ? source.byteLength : 0,
					retainedUntil: retained ? retainedSourceDeadline() : null,
					updatedAt: new Date(),
				})
				.where(eq(uploads.id, row.id))
				.returning();
			if (!retained) {
				await tx
					.update(users)
					.set({
						storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${Number(row.sizeBytes)})`,
						updatedAt: new Date(),
					})
					.where(eq(users.id, row.userId));
			}
			return [updated];
		});
	} catch (error) {
		if (retained) await removeRetainedSource(row.shortId);
		throw error;
	}
	if (!quarantined) {
		if (retained) await removeRetainedSource(row.shortId);
		throw new Error('Quarantined upload disappeared');
	}

	await recordUploadEvent({
		uploadId: row.id,
		event: 'quarantined',
		status: quarantined.status,
		scanStatus: quarantined.scanStatus,
		failureCode: quarantined.failureCode,
		reason: quarantined.statusReason,
	});
	const upload = toUploadDTO(quarantined, config.baseUrl);
	await publishBestEffort('quarantine update to uploader', () =>
		deps.hub.publishToUser(row.userId, createEvent('upload.updated', { upload })),
	);
	await publishBestEffort('quarantine update to admins', () =>
		deps.hub.publishToAdmins(
			createEvent('upload.quarantined', {
				upload,
				reason: signature ?? 'Unknown signature',
				username: user.username,
			}),
		),
	);
	await recordAudit({
		actor: user,
		action: 'upload.quarantined',
		targetType: 'upload',
		targetId: row.id,
		targetLabel: row.name,
		metadata: {
			signature: signature ?? 'Unknown signature',
			mimeType: row.mimeType,
			sizeBytes: retained ? source.byteLength : 0,
			retained,
		},
	});
	await publishBestEffort('quota after quarantine', () => publishQuota(deps.hub, row.userId));
	deps.stats.publishSoon();
}

async function failProcessingUpload(
	row: UploadRow,
	deps: UploadServiceDeps,
	reason: string,
	failureCode: UploadFailureCode,
	source: Uint8Array,
): Promise<void> {
	const retained = await retainSource(row, source);
	let failed: UploadRow | null = null;
	let refundBytes = 0;
	try {
		failed = await db.transaction(async (tx) => {
			const [current] = await tx.select().from(uploads).where(eq(uploads.id, row.id)).for('update');
			if (!current || current.status !== 'processing') return null;
			const [updated] = await tx
				.update(uploads)
				.set({
					status: 'failed',
					statusReason: reason,
					failureCode,
					sizeBytes: retained ? source.byteLength : 0,
					retainedUntil: retained ? retainedSourceDeadline() : null,
					updatedAt: new Date(),
				})
				.where(eq(uploads.id, row.id))
				.returning();
			if (!updated) return null;
			if (!retained) {
				refundBytes = Number(current.sizeBytes);
				await tx
					.update(users)
					.set({
						storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${refundBytes})`,
						updatedAt: new Date(),
					})
					.where(eq(users.id, row.userId));
			}
			return updated;
		});
	} catch (error) {
		console.error('[kuva] failed to record processing failure', error);
	}
	if (!failed) {
		if (retained) await removeRetainedSource(row.shortId);
		return;
	}
	await recordUploadEvent({
		uploadId: failed.id,
		event: 'failed',
		status: failed.status,
		scanStatus: failed.scanStatus,
		failureCode: failed.failureCode,
		reason,
	});
	// Keep the isolated retained copy; only remove any partially published files.
	await removePublishedFiles(failed.shortId, failed.extension);
	await publishBestEffort('failed upload removal to uploader', () =>
		deps.hub.publishToUser(
			row.userId,
			createEvent('upload.deleted', { id: row.id, shortId: row.shortId }),
		),
	);
	await publishBestEffort('failed upload update to admins', () =>
		deps.hub.publishToAdmins(
			createEvent('upload.failed', {
				id: failed.id,
				status: 'failed',
				statusReason: reason,
				failureCode: failed.failureCode,
				updatedAt: failed.updatedAt.toISOString(),
				upload: toUploadDTO(failed, config.baseUrl),
			}),
		),
	);
	await recordAudit({
		action: 'upload.processing_failed',
		targetType: 'upload',
		targetId: row.id,
		targetLabel: row.name,
		metadata: {
			reason,
			mimeType: row.mimeType,
			sizeBytes: retained ? source.byteLength : refundBytes,
			retained,
		},
	});
	await publishBestEffort('quota after processing failure', () =>
		publishQuota(deps.hub, row.userId),
	);
	deps.stats.publishSoon();
}

/** A committed ready row must remain successful even if realtime delivery is unavailable. */
async function publishReadyUpload(
	row: UploadRow,
	userId: string,
	deps: UploadServiceDeps,
): Promise<void> {
	const processed = createEvent('upload.processed', {
		upload: toUploadDTO(row, config.baseUrl),
	});
	await publishBestEffort('upload completion to uploader', () =>
		deps.hub.publishToUser(userId, processed),
	);
	await publishBestEffort('upload completion to admins', () => deps.hub.publishToAdmins(processed));
	await publishBestEffort('quota after upload completion', () => publishQuota(deps.hub, userId));
	deps.stats.publishSoon();
}

async function markReady(
	row: UploadRow,
	deps: UploadServiceDeps,
	scanStatus: VirusScanStatus,
): Promise<UploadRow> {
	const [readyRow] = await db
		.update(uploads)
		.set({
			status: 'ready',
			scanStatus,
			statusReason: null,
			failureCode: null,
			updatedAt: new Date(),
		})
		.where(eq(uploads.id, row.id))
		.returning();
	if (!readyRow) throw new Error('Upload disappeared while processing');
	await recordUploadEvent({
		uploadId: readyRow.id,
		event: 'ready',
		status: readyRow.status,
		scanStatus: readyRow.scanStatus,
	});
	await publishReadyUpload(readyRow, row.userId, deps);
	return readyRow;
}

function responseFor(row: UploadRow, deleteToken: string): UploadResponse {
	const upload = toUploadDTO(row, config.baseUrl);
	return {
		upload,
		// ShareX and XerahS .sxcu files parse `{json:url}` from the response root.
		url: upload.url,
		thumbnailUrl: upload.thumbnailUrl,
		deletionUrl: deletionUrl(row.id, deleteToken),
		deleteToken,
	};
}

export async function saveUpload(
	input: SaveUploadInput,
	deps: UploadServiceDeps,
): Promise<UploadResponse> {
	if (input.folderId) await assertFolderAccess(input.user.id, input.folderId);
	const protection = await prepareProtection(input.password);
	const { row, deleteToken } = await allocateUpload(
		{
			user: input.user,
			folderId: input.folderId ?? null,
			kind: 'image',
			name: safeFilename(input.originalName),
			originalName: input.originalName,
			mimeType: input.detected.mimeType,
			extension: input.detected.extension,
			sizeBytes: input.buffer.byteLength,
			status: 'processing',
			source: input.source,
			passwordHash: protection?.passwordHash,
			passwordSalt: protection?.passwordSalt,
			deleteOnRead: input.deleteOnRead ?? false,
			previewDisabled: input.previewDisabled,
			expiresAt: input.expiresAt,
			maxDownloads: input.maxDownloads,
		},
		deps,
	);

	const processing = createEvent('upload.processing', { upload: toUploadDTO(row, config.baseUrl) });
	await publishBestEffort('processing update to uploader', () =>
		deps.hub.publishToUser(input.user.id, processing),
	);
	await publishBestEffort('processing update to admins', () =>
		deps.hub.publishToAdmins(processing),
	);

	try {
		const scan = await scanUpload(input.buffer);
		if (!scan.clean) {
			await quarantineUpload(row, input.user, deps, scan.signature, input.buffer);
			throw new QuarantinedUploadError();
		}

		const processed = await processImage(input.buffer, input.detected, config.stripMetadata);

		const original = protection
			? encryptShareContent(processed.original, protection.key)
			: processed.original;
		await writeOriginal(row.shortId, processed.extension, original);
		if (!protection && !input.deleteOnRead) {
			await writeThumbnail(row.shortId, processed.thumbnail);
		}

		const readyRow = await db.transaction(async (tx) => {
			const [updated] = await tx
				.update(uploads)
				.set({
					mimeType: processed.mimeType,
					extension: processed.extension,
					sizeBytes: processed.sizeBytes,
					width: processed.width,
					height: processed.height,
					thumbWidth: processed.thumbWidth,
					thumbHeight: processed.thumbHeight,
					status: 'ready',
					scanStatus: scan.scanned ? 'clean' : 'unscanned',
					statusReason: null,
					failureCode: null,
					updatedAt: new Date(),
				})
				.where(eq(uploads.id, row.id))
				.returning();

			if (!updated) throw new Error('Upload disappeared while processing');

			const delta = processed.sizeBytes - Number(row.sizeBytes);
			if (delta !== 0) {
				await tx
					.update(users)
					.set({
						storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} + ${delta})`,
						updatedAt: new Date(),
					})
					.where(eq(users.id, row.userId));
			}
			return updated;
		});

		await recordUploadEvent({
			uploadId: readyRow.id,
			event: 'ready',
			status: readyRow.status,
			scanStatus: readyRow.scanStatus,
		});
		await publishReadyUpload(readyRow, input.user.id, deps);
		return responseFor(readyRow, deleteToken);
	} catch (error) {
		if (error instanceof QuarantinedUploadError) throw error;
		await failProcessingUpload(
			row,
			deps,
			error instanceof ApiError ? error.message : 'Image processing failed.',
			'image_processing_failed',
			input.buffer,
		);
		if (error instanceof ApiError) throw error;
		console.error('[kuva] upload processing failed', error);
		throw new ApiError(
			422,
			'Image processing failed. The file was not saved.',
			'processing_failed',
		);
	}
}

export async function saveFileUpload(
	input: SaveFileUploadInput,
	deps: UploadServiceDeps,
): Promise<UploadResponse> {
	if (input.folderId) await assertFolderAccess(input.user.id, input.folderId);
	const protection = await prepareProtection(input.password);
	const { row, deleteToken } = await allocateUpload(
		{
			user: input.user,
			folderId: input.folderId ?? null,
			kind: 'file',
			name: safeFilename(input.originalName),
			originalName: input.originalName,
			mimeType: input.mimeType || 'application/octet-stream',
			extension: input.extension || 'bin',
			sizeBytes: input.buffer.byteLength,
			status: 'processing',
			source: input.source,
			passwordHash: protection?.passwordHash,
			passwordSalt: protection?.passwordSalt,
			deleteOnRead: input.deleteOnRead ?? false,
			previewDisabled: input.previewDisabled,
			expiresAt: input.expiresAt,
			maxDownloads: input.maxDownloads,
		},
		deps,
	);

	const processing = createEvent('upload.processing', { upload: toUploadDTO(row, config.baseUrl) });
	await publishBestEffort('processing update to uploader', () =>
		deps.hub.publishToUser(input.user.id, processing),
	);
	await publishBestEffort('processing update to admins', () =>
		deps.hub.publishToAdmins(processing),
	);

	try {
		const scan = await scanUpload(input.buffer);
		if (!scan.clean) {
			await quarantineUpload(row, input.user, deps, scan.signature, input.buffer);
			throw new QuarantinedUploadError();
		}

		const content = protection ? encryptShareContent(input.buffer, protection.key) : input.buffer;
		await writeOriginal(row.shortId, row.extension, content);
		const readyRow = await markReady(row, deps, scan.scanned ? 'clean' : 'unscanned');
		return responseFor(readyRow, deleteToken);
	} catch (error) {
		if (error instanceof QuarantinedUploadError) throw error;
		await failProcessingUpload(
			row,
			deps,
			error instanceof ApiError ? error.message : 'The file could not be saved.',
			'file_processing_failed',
			input.buffer,
		);
		if (error instanceof ApiError) throw error;
		console.error('[kuva] file upload failed', error);
		throw new ApiError(422, 'The file could not be saved.', 'processing_failed');
	}
}

export async function saveTextUpload(
	input: SaveTextUploadInput,
	deps: UploadServiceDeps,
): Promise<UploadResponse> {
	if (input.folderId) await assertFolderAccess(input.user.id, input.folderId);
	const protection = await prepareProtection(input.password);
	const text = input.text.replaceAll('\r\n', '\n');
	if (text.trim().length === 0) {
		throw new ApiError(422, 'Paste some text before uploading.', 'validation_error');
	}
	const bytes = new TextEncoder().encode(text).byteLength;
	const firstLine = text
		.split('\n')
		.find((line) => line.trim().length > 0)
		?.trim();
	const name = (firstLine || 'Text paste').slice(0, 120);

	const { row, deleteToken } = await allocateUpload(
		{
			user: input.user,
			folderId: input.folderId ?? null,
			kind: 'text',
			name,
			originalName: `paste-${new Date().toISOString().slice(0, 10)}.txt`,
			mimeType: 'text/plain',
			extension: 'txt',
			sizeBytes: bytes,
			status: 'ready',
			source: input.source,
			textContent: protection ? null : text,
			protectedPayload: protection ? encryptSharePayload(text, protection.key) : null,
			passwordHash: protection?.passwordHash,
			passwordSalt: protection?.passwordSalt,
			deleteOnRead: input.deleteOnRead ?? false,
			previewDisabled: input.previewDisabled,
			expiresAt: input.expiresAt,
			maxDownloads: input.maxDownloads,
		},
		deps,
	);

	await publishQuota(deps.hub, input.user.id);
	deps.stats.publishSoon();
	return responseFor(row, deleteToken);
}

export async function saveLinkUpload(
	input: SaveLinkUploadInput,
	deps: UploadServiceDeps,
): Promise<UploadResponse> {
	if (input.folderId) await assertFolderAccess(input.user.id, input.folderId);
	const protection = await prepareProtection(input.password);
	let target: URL;
	try {
		target = new URL(input.url.trim());
	} catch {
		throw new ApiError(422, 'Enter a valid absolute URL.', 'validation_error');
	}
	if (target.protocol !== 'http:' && target.protocol !== 'https:') {
		throw new ApiError(422, 'Only http and https links can be shared.', 'validation_error');
	}
	if (target.toString().length > 2048) {
		throw new ApiError(422, 'That URL is too long.', 'validation_error');
	}
	const normalized = target.toString();
	const name = `${target.hostname}${target.pathname === '/' ? '' : target.pathname}`.slice(0, 120);

	const { row, deleteToken } = await allocateUpload(
		{
			user: input.user,
			folderId: input.folderId ?? null,
			kind: 'link',
			name,
			originalName: target.hostname,
			mimeType: 'text/uri-list',
			extension: 'url',
			sizeBytes: new TextEncoder().encode(normalized).byteLength,
			status: 'ready',
			source: input.source,
			targetUrl: protection ? null : normalized,
			protectedPayload: protection ? encryptSharePayload(normalized, protection.key) : null,
			passwordHash: protection?.passwordHash,
			passwordSalt: protection?.passwordSalt,
			deleteOnRead: input.deleteOnRead ?? false,
			previewDisabled: input.previewDisabled,
			expiresAt: input.expiresAt,
			maxDownloads: input.maxDownloads,
		},
		deps,
	);

	await publishQuota(deps.hub, input.user.id);
	deps.stats.publishSoon();
	return responseFor(row, deleteToken);
}

export interface ListUploadsOptions {
	search?: string;
	kind?: UploadKind | 'files';
	tag?: string;
	limit?: number;
	offset?: number;
	trash?: boolean;
}

export async function listUploads(
	userId: string,
	options: ListUploadsOptions = {},
): Promise<UploadListResponse> {
	const limit = Math.min(Math.max(options.limit ?? UPLOAD_PAGE_SIZE, 1), MAX_UPLOAD_PAGE_SIZE);
	const offset = Math.max(options.offset ?? 0, 0);
	const search = options.search?.trim();
	const searchCondition = search
		? or(
				ilike(uploads.name, `%${search}%`),
				ilike(uploads.originalName, `%${search}%`),
				ilike(uploads.shortId, `%${search}%`),
			)
		: undefined;
	const conditions = [eq(uploads.userId, userId)];
	conditions.push(options.trash ? isNotNull(uploads.deletedAt) : isNull(uploads.deletedAt));
	conditions.push(sql`${uploads.status} <> 'failed'`);
	if (searchCondition) conditions.push(searchCondition);
	const tag = options.tag?.trim().toLowerCase();
	if (tag) conditions.push(sql`${uploads.tags} @> ARRAY[${tag}]::text[]`);
	const where = and(...conditions);
	const kindCondition =
		options.kind === 'files'
			? inArray(uploads.kind, ['file', 'text'])
			: options.kind
				? eq(uploads.kind, options.kind)
				: undefined;
	const whereWithKind = kindCondition ? and(where, kindCondition) : where;

	const [rows, countRow, kindRows] = await Promise.all([
		db
			.select()
			.from(uploads)
			.where(whereWithKind)
			.orderBy(options.trash ? desc(uploads.deletedAt) : desc(uploads.createdAt))
			.limit(limit)
			.offset(offset),
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(uploads)
			.where(whereWithKind),
		db
			.select({ kind: uploads.kind, count: sql<number>`count(*)::int` })
			.from(uploads)
			.where(where)
			.groupBy(uploads.kind),
	]);

	const counts = { all: 0, image: 0, files: 0, link: 0 };
	for (const row of kindRows) {
		const amount = Number(row.count);
		counts.all += amount;
		if (row.kind === 'file' || row.kind === 'text') counts.files += amount;
		else if (row.kind === 'image') counts.image += amount;
		else counts.link += amount;
	}

	return {
		uploads: rows.map((row) => toUploadDTO(row, config.baseUrl)),
		total: Number(countRow[0]?.count ?? 0),
		counts,
	};
}

export async function listUploadTags(userId: string): Promise<string[]> {
	const rows = await db
		.select({ tags: uploads.tags })
		.from(uploads)
		.where(and(eq(uploads.userId, userId), isNull(uploads.deletedAt)));
	const counts = new Map<string, number>();
	for (const row of rows) {
		for (const tag of row.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
	}
	return [...counts.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.map(([tag]) => tag);
}

export async function findUploadById(id: string): Promise<UploadRow | null> {
	const [row] = await db.select().from(uploads).where(eq(uploads.id, id)).limit(1);
	return row ?? null;
}

export async function findUploadByShortId(shortId: string): Promise<UploadRow | null> {
	const [row] = await db.select().from(uploads).where(eq(uploads.shortId, shortId)).limit(1);
	return row ?? null;
}

export function isUploadExpired(row: UploadRow, now = Date.now()): boolean {
	return row.expiresAt !== null && row.expiresAt.getTime() <= now;
}

export function hasReachedDownloadLimit(row: UploadRow): boolean {
	return row.maxDownloads !== null && Number(row.downloads) >= row.maxDownloads;
}

/** Public delivery helper: expired shares behave as if they no longer exist. */
export async function findPublicUploadByShortId(
	shortId: string,
	viewerId: string | null = null,
): Promise<UploadRow | null> {
	const row = await findUploadByShortId(shortId);
	return row &&
		!row.deletedAt &&
		row.status === 'ready' &&
		(!row.shareDisabled || row.userId === viewerId) &&
		!isUploadExpired(row) &&
		!hasReachedDownloadLimit(row)
		? row
		: null;
}

/**
 * Atomically records a served download and enforces a share's lifetime cap.
 * Returns false when another request already consumed the last allowed download.
 */
export async function claimDownload(row: UploadRow, deps: UploadServiceDeps): Promise<boolean> {
	const conditions = [eq(uploads.id, row.id), isNull(uploads.deletedAt)];
	if (row.maxDownloads !== null) {
		conditions.push(sql`${uploads.downloads} < ${row.maxDownloads}`);
	}
	const [updated] = await db
		.update(uploads)
		.set({ downloads: sql`${uploads.downloads} + 1` })
		.where(and(...conditions))
		.returning();
	if (!updated) return false;
	await deps.hub.publishToUser(
		updated.userId,
		createEvent('upload.updated', { upload: toUploadDTO(updated, config.baseUrl) }),
	);
	return true;
}

/** Atomically claims a one-time upload; only one concurrent reader can win. */
export async function consumeUploadOnce(row: UploadRow, deps: UploadServiceDeps): Promise<boolean> {
	if (!row.deleteOnRead) return false;
	const claimed = await db.transaction(async (tx) => {
		const [deleted] = await tx
			.delete(uploads)
			.where(and(eq(uploads.id, row.id), eq(uploads.deleteOnRead, true), isNull(uploads.deletedAt)))
			.returning();
		if (!deleted) return null;
		await recordUploadDeletion(tx, [deleted]);
		await tx
			.update(users)
			.set({
				storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${Number(deleted.sizeBytes)})`,
				updatedAt: new Date(),
			})
			.where(eq(users.id, deleted.userId));
		return deleted;
	});
	if (!claimed) return false;

	await deleteQueuedUploadFiles([claimed]);
	await deps.hub.publishToUser(
		claimed.userId,
		createEvent('upload.deleted', { id: claimed.id, shortId: claimed.shortId }),
	);
	await publishQuota(deps.hub, claimed.userId);
	deps.stats.publishSoon();
	return true;
}

async function deleteAuthorizedRows(
	rows: UploadRow[],
	deps: UploadServiceDeps,
): Promise<UploadRow[]> {
	if (rows.length === 0) return [];

	const deleted = await db.transaction(async (tx) => {
		const removed = await deleteUploadsWithMarkers(
			tx,
			rows.map((row) => row.id),
		);
		if (removed.length === 0) return [];

		const groups = new Map<string, number>();
		for (const row of removed) {
			groups.set(row.userId, (groups.get(row.userId) ?? 0) + Number(row.sizeBytes));
		}
		for (const [userId, total] of groups) {
			await tx
				.update(users)
				.set({
					storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${total})`,
					updatedAt: new Date(),
				})
				.where(eq(users.id, userId));
		}
		return removed;
	});
	if (deleted.length === 0) return [];

	await deleteQueuedUploadFiles(deleted);
	for (const row of deleted) {
		const event = createEvent('upload.deleted', { id: row.id, shortId: row.shortId });
		await publishBestEffort('upload deletion to uploader', () =>
			deps.hub.publishToUser(row.userId, event),
		);
		await publishBestEffort('upload deletion to admins', () => deps.hub.publishToAdmins(event));
	}
	for (const userId of new Set(deleted.map((row) => row.userId))) {
		await publishBestEffort('quota after upload deletion', () => publishQuota(deps.hub, userId));
	}
	deps.stats.publishSoon();
	return deleted;
}

export async function deleteUploadsForActor(
	ids: string[],
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow[]> {
	const uniqueIds = [...new Set(ids)].slice(0, 100);
	if (uniqueIds.length === 0) return [];
	const rows = await db.select().from(uploads).where(inArray(uploads.id, uniqueIds));
	const allowed = actor.role === 'admin' ? rows : rows.filter((row) => row.userId === actor.id);
	if (allowed.length === 0) {
		throw notFound('No matching uploads were found.');
	}
	return deleteAuthorizedRows(allowed, deps);
}

async function moveToTrash(rows: UploadRow[], deps: UploadServiceDeps): Promise<UploadRow[]> {
	if (rows.length === 0) return [];
	const deletedAt = new Date();
	const updated = await db
		.update(uploads)
		.set({ deletedAt, updatedAt: deletedAt })
		.where(
			inArray(
				uploads.id,
				rows.map((row) => row.id),
			),
		)
		.returning();
	for (const row of updated) {
		await recordUploadEvent({
			uploadId: row.id,
			event: 'trashed',
			status: row.status,
			scanStatus: row.scanStatus,
			reason: 'Moved to trash',
		});
		const event = createEvent('upload.trashed', { upload: toUploadDTO(row, config.baseUrl) });
		await publishBestEffort('trash update to uploader', () =>
			deps.hub.publishToUser(row.userId, event),
		);
		await publishBestEffort('trash update to admins', () => deps.hub.publishToAdmins(event));
	}
	deps.stats.publishSoon();
	return updated;
}

export async function trashUploadsForActor(
	ids: string[],
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow[]> {
	const uniqueIds = [...new Set(ids)].slice(0, 100);
	if (uniqueIds.length === 0) return [];
	const rows = await db.select().from(uploads).where(inArray(uploads.id, uniqueIds));
	const allowed = rows.filter(
		(row) => (actor.role === 'admin' || row.userId === actor.id) && row.deletedAt === null,
	);
	if (allowed.length === 0) throw notFound('No matching uploads were found.');
	return moveToTrash(allowed, deps);
}

export async function trashUploadForActor(
	id: string,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (actor.role !== 'admin' && row.userId !== actor.id) throw forbidden();
	if (row.deletedAt) return row;
	const [updated] = await moveToTrash([row], deps);
	if (!updated) throw notFound('Upload not found.');
	return updated;
}

export async function restoreUploadsForActor(
	ids: string[],
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow[]> {
	const uniqueIds = [...new Set(ids)].slice(0, 100);
	if (uniqueIds.length === 0) return [];
	const rows = await db.select().from(uploads).where(inArray(uploads.id, uniqueIds));
	const allowed = rows.filter(
		(row) => (actor.role === 'admin' || row.userId === actor.id) && row.deletedAt !== null,
	);
	if (allowed.length === 0) throw notFound('No matching uploads were found.');
	const updated = await db
		.update(uploads)
		.set({ deletedAt: null, updatedAt: new Date() })
		.where(
			inArray(
				uploads.id,
				allowed.map((row) => row.id),
			),
		)
		.returning();
	for (const row of updated) {
		await recordUploadEvent({
			uploadId: row.id,
			event: 'restored',
			status: row.status,
			scanStatus: row.scanStatus,
			reason: 'Restored from trash',
		});
		const restored = createEvent('upload.restored', { upload: toUploadDTO(row, config.baseUrl) });
		await publishBestEffort('restore update to uploader', () =>
			deps.hub.publishToUser(row.userId, restored),
		);
		await publishBestEffort('restore update to admins', () => deps.hub.publishToAdmins(restored));
	}
	deps.stats.publishSoon();
	return updated;
}

export async function restoreUploadForActor(
	id: string,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (actor.role !== 'admin' && row.userId !== actor.id) throw forbidden();
	if (!row.deletedAt) return row;
	const [updated] = await restoreUploadsForActor([id], actor, deps);
	if (!updated) throw notFound('Upload not found.');
	return updated;
}

export interface RescanResult {
	upload: UploadDTO;
	quarantined: boolean;
}

export interface RetryRetainedResult {
	upload: UploadDTO;
	released: boolean;
	message: string;
}

async function publishRetainedUpdate(row: UploadRow, deps: UploadServiceDeps): Promise<void> {
	const event = createEvent('upload.updated', { upload: toUploadDTO(row, config.baseUrl) });
	await publishBestEffort('retained upload update to uploader', () =>
		deps.hub.publishToUser(row.userId, event),
	);
	await publishBestEffort('retained upload update to admins', () =>
		deps.hub.publishToAdmins(event),
	);
}

export async function retryRetainedUploadForAdmin(
	id: string,
	actor: Pick<UserRow, 'id' | 'username' | 'role'>,
	deps: UploadServiceDeps,
): Promise<RetryRetainedResult> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (row.deletedAt) {
		throw new ApiError(409, 'Restore this upload before retrying it.', 'upload_trashed');
	}
	if (row.status !== 'failed' && row.status !== 'quarantined') {
		throw new ApiError(409, 'Only failed or quarantined uploads can be retried.', 'not_retryable');
	}
	if (row.kind !== 'image' && row.kind !== 'file') {
		throw new ApiError(409, 'Only stored images and files can be retried.', 'not_scannable');
	}
	if (row.passwordHash) {
		throw new ApiError(
			409,
			'Password-protected uploads are encrypted at rest and cannot be retried.',
			'protected_upload',
		);
	}
	if (
		!row.retainedUntil ||
		row.retainedUntil.getTime() <= Date.now() ||
		Number(row.sizeBytes) <= 0
	) {
		throw new ApiError(
			409,
			'No retained source is available for this upload.',
			'no_retained_source',
		);
	}

	const sourceFile = await readRetainedSource(row.shortId);
	if (!sourceFile) {
		throw new ApiError(
			409,
			'The retained source is missing. The upload cannot be retried.',
			'retained_source_missing',
		);
	}
	const source = new Uint8Array(await sourceFile.arrayBuffer());
	if (source.byteLength === 0) {
		throw new ApiError(
			409,
			'The retained source is empty. The upload cannot be retried.',
			'retained_source_missing',
		);
	}

	const originalStatus = row.status;
	const claimed = await db.transaction(async (tx) => {
		const [current] = await tx.select().from(uploads).where(eq(uploads.id, row.id)).for('update');
		if (!current) throw notFound('Upload not found.');
		if (current.deletedAt) {
			throw new ApiError(409, 'Restore this upload before retrying it.', 'upload_trashed');
		}
		if (
			(current.status !== 'failed' && current.status !== 'quarantined') ||
			!current.retainedUntil ||
			current.retainedUntil.getTime() <= Date.now() ||
			Number(current.sizeBytes) <= 0
		) {
			throw new ApiError(
				409,
				'This upload changed or its retained source expired.',
				'upload_changed',
			);
		}
		const [next] = await tx
			.update(uploads)
			.set({ status: 'processing', updatedAt: new Date() })
			.where(eq(uploads.id, current.id))
			.returning();
		if (!next) throw notFound('Upload not found.');
		return next;
	});

	await recordUploadEvent({
		uploadId: claimed.id,
		event: 'retried',
		status: claimed.status,
		scanStatus: claimed.scanStatus,
		reason: 'Administrator requested reprocessing of the retained source.',
		actorUserId: actor.id,
	});

	let scan: Awaited<ReturnType<typeof scanUpload>>;
	try {
		scan = await scanUpload(source);
	} catch (error) {
		const [restored] = await db
			.update(uploads)
			.set({ status: originalStatus, updatedAt: new Date() })
			.where(and(eq(uploads.id, claimed.id), eq(uploads.status, 'processing')))
			.returning();
		if (restored) {
			await recordUploadEvent({
				uploadId: restored.id,
				event: 'retried',
				status: restored.status,
				scanStatus: restored.scanStatus,
				reason: 'Retry stopped because the virus scanner was unavailable.',
				actorUserId: actor.id,
			});
			await publishRetainedUpdate(restored, deps);
		}
		await recordAudit({
			actor,
			action: 'admin.upload_retried',
			targetType: 'upload',
			targetId: row.id,
			targetLabel: row.name,
			metadata: { result: 'scanner_unavailable' },
		});
		throw error;
	}

	if (!scan.scanned) {
		const [restored] = await db
			.update(uploads)
			.set({ status: originalStatus, updatedAt: new Date() })
			.where(and(eq(uploads.id, claimed.id), eq(uploads.status, 'processing')))
			.returning();
		if (restored) {
			await recordUploadEvent({
				uploadId: restored.id,
				event: 'retried',
				status: restored.status,
				scanStatus: restored.scanStatus,
				reason: 'Retry stopped because the virus scanner is disabled or unavailable.',
				actorUserId: actor.id,
			});
			await publishRetainedUpdate(restored, deps);
		}
		await recordAudit({
			actor,
			action: 'admin.upload_retried',
			targetType: 'upload',
			targetId: row.id,
			targetLabel: row.name,
			metadata: { result: 'scanner_unavailable' },
		});
		throw new ApiError(
			503,
			'The virus scanner is unavailable. The source remains isolated and was not released.',
			'scanner_unavailable',
		);
	}

	if (!scan.clean) {
		const [quarantined] = await db
			.update(uploads)
			.set({
				status: 'quarantined',
				scanStatus: 'infected',
				statusReason: scan.signature ?? 'Unknown signature',
				failureCode: 'virus_detected',
				updatedAt: new Date(),
			})
			.where(and(eq(uploads.id, claimed.id), eq(uploads.status, 'processing')))
			.returning();
		if (!quarantined) throw notFound('Upload not found.');
		await recordUploadEvent({
			uploadId: quarantined.id,
			event: 'quarantined',
			status: quarantined.status,
			scanStatus: quarantined.scanStatus,
			failureCode: quarantined.failureCode,
			reason: `Retry scan still detected: ${quarantined.statusReason ?? 'unknown signature'}`,
			actorUserId: actor.id,
		});
		await publishRetainedUpdate(quarantined, deps);
		await recordAudit({
			actor,
			action: 'admin.upload_retried',
			targetType: 'upload',
			targetId: quarantined.id,
			targetLabel: quarantined.name,
			metadata: { result: 'infected', signature: quarantined.statusReason },
		});
		deps.stats.publishSoon();
		return {
			upload: toUploadDTO(quarantined, config.baseUrl),
			released: false,
			message: 'The scanner still flags this source. It remains quarantined and is not available.',
		};
	}

	let original: Uint8Array;
	let extension = claimed.extension;
	let mimeType = claimed.mimeType;
	let processedSize = source.byteLength;
	let width = claimed.width;
	let height = claimed.height;
	let thumbWidth = claimed.thumbWidth;
	let thumbHeight = claimed.thumbHeight;
	try {
		if (claimed.kind === 'image') {
			const detected = detectImageType(source);
			if (!detected) {
				throw new ApiError(422, 'The retained source is no longer a valid image.', 'invalid_image');
			}
			const processed = await processImage(source, detected, config.stripMetadata);
			original = processed.original;
			extension = processed.extension;
			mimeType = processed.mimeType;
			processedSize = processed.sizeBytes;
			width = processed.width;
			height = processed.height;
			thumbWidth = processed.thumbWidth;
			thumbHeight = processed.thumbHeight;
			await writeOriginal(claimed.shortId, extension, original);
			if (!claimed.deleteOnRead) await writeThumbnail(claimed.shortId, processed.thumbnail);
		} else {
			original = source;
			await writeOriginal(claimed.shortId, extension, original);
		}
	} catch (error) {
		await removePublishedFiles(claimed.shortId, claimed.extension);
		if (extension !== claimed.extension) await removePublishedFiles(claimed.shortId, extension);
		const reason =
			error instanceof ApiError ? error.message : 'The retained source could not be reprocessed.';
		const failureCode =
			claimed.kind === 'image' ? 'image_processing_failed' : 'file_processing_failed';
		const [failed] = await db
			.update(uploads)
			.set({
				status: 'failed',
				scanStatus: 'clean',
				statusReason: reason,
				failureCode,
				updatedAt: new Date(),
			})
			.where(and(eq(uploads.id, claimed.id), eq(uploads.status, 'processing')))
			.returning();
		if (failed) {
			await recordUploadEvent({
				uploadId: failed.id,
				event: 'failed',
				status: failed.status,
				scanStatus: failed.scanStatus,
				failureCode: failed.failureCode,
				reason,
				actorUserId: actor.id,
			});
			await publishRetainedUpdate(failed, deps);
			await recordAudit({
				actor,
				action: 'admin.upload_retried',
				targetType: 'upload',
				targetId: failed.id,
				targetLabel: failed.name,
				metadata: { result: 'processing_failed', reason },
			});
			deps.stats.publishSoon();
			return {
				upload: toUploadDTO(failed, config.baseUrl),
				released: false,
				message:
					'The source passed the scan but could not be reprocessed. It remains isolated and is not available.',
			};
		}
		throw error;
	}

	let ready: UploadRow | null = null;
	try {
		ready = await db.transaction(async (tx) => {
			const [current] = await tx
				.select()
				.from(uploads)
				.where(eq(uploads.id, claimed.id))
				.for('update');
			if (!current || current.status !== 'processing' || current.deletedAt) {
				throw new ApiError(409, 'The upload changed while it was being retried.', 'upload_changed');
			}
			const [updated] = await tx
				.update(uploads)
				.set({
					status: 'ready',
					scanStatus: 'clean',
					statusReason: null,
					failureCode: null,
					retainedUntil: null,
					sizeBytes: processedSize,
					mimeType,
					extension,
					width,
					height,
					thumbWidth,
					thumbHeight,
					updatedAt: new Date(),
				})
				.where(eq(uploads.id, current.id))
				.returning();
			if (!updated) throw notFound('Upload not found.');
			const delta = processedSize - Number(current.sizeBytes);
			if (delta !== 0) {
				await tx
					.update(users)
					.set({
						storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} + ${delta})`,
						updatedAt: new Date(),
					})
					.where(eq(users.id, current.userId));
			}
			return updated;
		});
	} catch (error) {
		await removePublishedFiles(claimed.shortId, extension);
		if (extension !== claimed.extension)
			await removePublishedFiles(claimed.shortId, claimed.extension);
		throw error;
	}

	await removeRetainedSource(ready.shortId);
	if (extension !== claimed.extension) await removeOriginalFile(ready.shortId, claimed.extension);
	await recordUploadEvent({
		uploadId: ready.id,
		event: 'released',
		status: ready.status,
		scanStatus: ready.scanStatus,
		reason: 'Retained source passed a clean scan and was reprocessed.',
		actorUserId: actor.id,
	});
	await recordAudit({
		actor,
		action: 'admin.upload_retried',
		targetType: 'upload',
		targetId: ready.id,
		targetLabel: ready.name,
		metadata: { result: 'released', scanStatus: ready.scanStatus },
	});
	await publishReadyUpload(ready, ready.userId, deps);
	return {
		upload: toUploadDTO(ready, config.baseUrl),
		released: true,
		message: 'The source passed a clean scan and is available again.',
	};
}

/** Re-runs the scanner against a locally stored, unencrypted ready upload. */
export async function rescanUploadForAdmin(
	id: string,
	actor: Pick<UserRow, 'id' | 'username' | 'role'>,
	deps: UploadServiceDeps,
): Promise<RescanResult> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (row.status !== 'ready') {
		throw new ApiError(409, 'Only ready uploads can be rescanned.', 'not_ready');
	}
	if (row.deletedAt) {
		throw new ApiError(409, 'Restore this upload before rescanning it.', 'upload_trashed');
	}
	if (row.kind !== 'image' && row.kind !== 'file') {
		throw new ApiError(409, 'Only stored images and files can be rescanned.', 'not_scannable');
	}
	if (row.passwordHash) {
		throw new ApiError(
			409,
			'Password-protected files are encrypted at rest and cannot be rescanned.',
			'protected_upload',
		);
	}
	const file = await readOriginalFile(row.shortId, row.extension);
	if (!file) {
		throw new ApiError(409, 'The stored file is missing.', 'storage_missing');
	}
	const source = new Uint8Array(await file.arrayBuffer());
	const scan = await scanUpload(source);
	if (!scan.scanned) {
		throw new ApiError(
			503,
			'The virus scanner is unavailable. Try again once it is reachable.',
			'scanner_unavailable',
		);
	}

	if (scan.clean) {
		const [updated] = await db
			.update(uploads)
			.set({ scanStatus: 'clean', statusReason: null, failureCode: null, updatedAt: new Date() })
			.where(eq(uploads.id, row.id))
			.returning();
		if (!updated) throw notFound('Upload not found.');
		await recordUploadEvent({
			uploadId: updated.id,
			event: 'rescanned',
			status: updated.status,
			scanStatus: updated.scanStatus,
			actorUserId: actor.id,
		});
		const event = createEvent('upload.updated', {
			upload: toUploadDTO(updated, config.baseUrl),
		});
		await publishBestEffort('rescan update to uploader', () =>
			deps.hub.publishToUser(updated.userId, event),
		);
		await publishBestEffort('rescan update to admins', () => deps.hub.publishToAdmins(event));
		await recordAudit({
			actor,
			action: 'admin.upload_rescanned',
			targetType: 'upload',
			targetId: updated.id,
			targetLabel: updated.name,
			metadata: { result: 'clean' },
		});
		return { upload: toUploadDTO(updated, config.baseUrl), quarantined: false };
	}

	const retained = await retainSource(row, source);
	let quarantined: UploadRow | undefined;
	try {
		[quarantined] = await db.transaction(async (tx) => {
			const [current] = await tx.select().from(uploads).where(eq(uploads.id, row.id)).for('update');
			if (!current) throw notFound('Upload not found.');
			if (current.status !== 'ready') {
				throw new ApiError(409, 'The upload changed while it was being scanned.', 'upload_changed');
			}
			const [updated] = await tx
				.update(uploads)
				.set({
					status: 'quarantined',
					scanStatus: 'infected',
					statusReason: scan.signature ?? 'Unknown signature',
					failureCode: 'virus_detected',
					sizeBytes: retained ? source.byteLength : 0,
					retainedUntil: retained ? retainedSourceDeadline() : null,
					updatedAt: new Date(),
				})
				.where(eq(uploads.id, row.id))
				.returning();
			if (!updated) throw notFound('Upload not found.');
			if (retained) {
				const delta = source.byteLength - Number(current.sizeBytes);
				if (delta !== 0) {
					await tx
						.update(users)
						.set({
							storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} + ${delta})`,
							updatedAt: new Date(),
						})
						.where(eq(users.id, current.userId));
				}
			} else {
				await tx
					.update(users)
					.set({
						storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${Number(current.sizeBytes)})`,
						updatedAt: new Date(),
					})
					.where(eq(users.id, current.userId));
			}
			return [updated];
		});
	} catch (error) {
		if (retained) await removeRetainedSource(row.shortId);
		throw error;
	}
	if (!quarantined) {
		if (retained) await removeRetainedSource(row.shortId);
		throw notFound('Upload not found.');
	}

	// The public original and thumbnail are no longer served once quarantined.
	await removePublishedFiles(quarantined.shortId, quarantined.extension);
	await recordUploadEvent({
		uploadId: quarantined.id,
		event: 'quarantined',
		status: quarantined.status,
		scanStatus: quarantined.scanStatus,
		failureCode: quarantined.failureCode,
		reason: quarantined.statusReason,
		actorUserId: actor.id,
	});
	const [owner] = await db
		.select({ username: users.username })
		.from(users)
		.where(eq(users.id, quarantined.userId))
		.limit(1);
	const dto = toUploadDTO(quarantined, config.baseUrl);
	await publishBestEffort('rescan quarantine to uploader', () =>
		deps.hub.publishToUser(quarantined.userId, createEvent('upload.updated', { upload: dto })),
	);
	await publishBestEffort('rescan quarantine to admins', () =>
		deps.hub.publishToAdmins(
			createEvent('upload.quarantined', {
				upload: dto,
				reason: quarantined.statusReason ?? 'Unknown signature',
				username: owner?.username ?? 'Unknown',
			}),
		),
	);
	await recordAudit({
		actor,
		action: 'upload.quarantined',
		targetType: 'upload',
		targetId: quarantined.id,
		targetLabel: quarantined.name,
		metadata: {
			result: 'infected',
			signature: quarantined.statusReason,
			rescanned: true,
			retained,
		},
	});
	await publishBestEffort('quota after rescan quarantine', () =>
		publishQuota(deps.hub, quarantined.userId),
	);
	deps.stats.publishSoon();
	return { upload: dto, quarantined: true };
}

export async function purgeUploadForActor(
	id: string,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (actor.role !== 'admin' && row.userId !== actor.id) throw forbidden();
	if (!row.deletedAt) {
		throw new ApiError(
			409,
			'Move this upload to trash before deleting it permanently.',
			'not_trashed',
		);
	}
	const [deleted] = await deleteAuthorizedRows([row], deps);
	if (!deleted) throw notFound('Upload not found.');
	return deleted;
}

export async function emptyTrashForActor(
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow[]> {
	const rows = await db
		.select()
		.from(uploads)
		.where(
			and(
				isNotNull(uploads.deletedAt),
				actor.role === 'admin' ? undefined : eq(uploads.userId, actor.id),
			),
		);
	if (rows.length === 0) return [];
	return deleteAuthorizedRows(rows, deps);
}

export async function deleteUploadForActor(
	id: string,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (actor.role !== 'admin' && row.userId !== actor.id) throw forbidden();
	const [deleted] = await deleteAuthorizedRows([row], deps);
	if (!deleted) throw notFound('Upload not found.');
	return deleted;
}

export async function deleteUploadWithToken(
	id: string,
	token: string,
	deps: UploadServiceDeps,
): Promise<UploadRow> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	const expected = hashDeleteToken(token);
	if (!timingSafeEqualHex(expected, row.deleteTokenHash)) {
		throw unauthorized('Invalid delete token.');
	}
	const [deleted] = await deleteAuthorizedRows([row], deps);
	if (!deleted) throw notFound('Upload not found.');
	return deleted;
}

export async function updateUpload(
	id: string,
	input: UpdateShareInput,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadDTO> {
	const row = await findUploadById(id);
	if (!row || row.deletedAt) throw notFound('Upload not found.');
	if (actor.role !== 'admin' && row.userId !== actor.id) throw forbidden();
	if (
		input.name === undefined &&
		input.favorite === undefined &&
		input.shareDisabled === undefined &&
		input.previewDisabled === undefined &&
		input.expiresAt === undefined &&
		input.sharePassword === undefined &&
		input.maxDownloads === undefined &&
		input.tags === undefined
	) {
		throw new ApiError(422, 'No changes were provided.', 'validation_error');
	}

	const updates: {
		updatedAt: Date;
		name?: string;
		favorite?: boolean;
		shareDisabled?: boolean;
		previewDisabled?: boolean;
		expiresAt?: Date | null;
		maxDownloads?: number | null;
		passwordHash?: string | null;
		passwordSalt?: string | null;
		protectedPayload?: string | null;
		textContent?: string | null;
		targetUrl?: string | null;
		thumbWidth?: number | null;
		thumbHeight?: number | null;
		tags?: string[];
	} = { updatedAt: new Date() };
	let rewrittenOriginal: { extension: string; bytes: Uint8Array } | null = null;
	let rewroteThumbnail = false;

	if (input.name !== undefined) {
		const cleanName = input.name.trim();
		if (cleanName.length === 0 || cleanName.length > 180) {
			throw new ApiError(422, 'Name must be between 1 and 180 characters.', 'validation_error');
		}
		updates.name = cleanName;
	}
	if (input.favorite !== undefined) updates.favorite = input.favorite;
	if (input.shareDisabled !== undefined) updates.shareDisabled = input.shareDisabled;
	if (input.tags !== undefined) updates.tags = normalizeTags(input.tags);
	if (input.previewDisabled !== undefined) updates.previewDisabled = input.previewDisabled;
	if (input.expiresAt !== undefined) {
		if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) {
			throw new ApiError(422, 'Expiry must be in the future.', 'validation_error');
		}
		updates.expiresAt = input.expiresAt;
	}
	if (input.maxDownloads !== undefined) {
		if (input.maxDownloads !== null) {
			if (
				!Number.isSafeInteger(input.maxDownloads) ||
				input.maxDownloads < 1 ||
				input.maxDownloads > MAX_DOWNLOAD_LIMIT
			) {
				throw new ApiError(
					422,
					`Max downloads must be between 1 and ${MAX_DOWNLOAD_LIMIT}.`,
					'validation_error',
				);
			}
			if (input.maxDownloads <= Number(row.downloads)) {
				throw new ApiError(
					422,
					`Max downloads must be greater than the ${Number(row.downloads)} already used.`,
					'validation_error',
				);
			}
		}
		updates.maxDownloads = input.maxDownloads;
	}

	if (input.sharePassword !== undefined) {
		const nextPassword = input.sharePassword;
		if (typeof nextPassword === 'string') validatePassword(nextPassword);

		let currentKey: Buffer | null = null;
		if (row.passwordHash) {
			if (!input.currentSharePassword) {
				throw new ApiError(
					422,
					'Enter the current share password to change it.',
					'current_share_password_required',
				);
			}
			if (!row.passwordSalt) {
				throw new ApiError(500, 'The stored share password is invalid.', 'share_password_invalid');
			}
			if (!(await verifyPassword(input.currentSharePassword, row.passwordHash))) {
				throw new ApiError(401, 'Current share password is incorrect.', 'invalid_share_password');
			}
			currentKey = deriveShareKey(input.currentSharePassword, row.passwordSalt);
		}

		const nextProtection =
			typeof nextPassword === 'string' ? await prepareProtection(nextPassword) : null;
		const protectionChanged = row.passwordHash !== null || nextProtection !== null;

		if (protectionChanged) {
			if (row.kind === 'image' || row.kind === 'file') {
				const file = await readOriginalFile(row.shortId, row.extension);
				if (!file) {
					throw new ApiError(500, 'The stored file is missing.', 'share_storage_missing');
				}
				const stored = new Uint8Array(await file.arrayBuffer());
				let plain: Uint8Array;
				try {
					plain = row.passwordHash && currentKey ? decryptShareContent(stored, currentKey) : stored;
				} catch {
					throw new ApiError(
						500,
						'The stored share could not be decrypted.',
						'share_decryption_failed',
					);
				}
				const nextBytes = nextProtection ? encryptShareContent(plain, nextProtection.key) : plain;

				let thumbnail: { data: Uint8Array; width: number; height: number } | null = null;
				if (row.kind === 'image' && !nextProtection && !row.deleteOnRead) {
					const detected = detectImageType(plain);
					if (!detected) {
						throw new ApiError(500, 'The stored image is invalid.', 'share_image_invalid');
					}
					const processed = await processImage(plain, detected, config.stripMetadata);
					thumbnail = {
						data: processed.thumbnail,
						width: processed.thumbWidth,
						height: processed.thumbHeight,
					};
				}

				let writtenOriginal = false;
				let wroteThumbnail = false;
				try {
					await writeOriginal(row.shortId, row.extension, nextBytes);
					writtenOriginal = true;
					rewrittenOriginal = { extension: row.extension, bytes: stored };
					if (thumbnail) {
						await writeThumbnail(row.shortId, thumbnail.data);
						wroteThumbnail = true;
						rewroteThumbnail = true;
					}
				} catch (error) {
					if (writtenOriginal) {
						await writeOriginal(row.shortId, row.extension, stored).catch(() => undefined);
					}
					if (wroteThumbnail) await removeThumbnail(row.shortId).catch(() => undefined);
					throw error;
				}

				if (thumbnail) {
					updates.thumbWidth = thumbnail.width;
					updates.thumbHeight = thumbnail.height;
				} else if (row.kind === 'image') {
					updates.thumbWidth = null;
					updates.thumbHeight = null;
				}
			} else {
				const current = row.kind === 'text' ? row.textContent : row.targetUrl;
				let plain: string;
				try {
					plain =
						row.passwordHash && currentKey
							? decryptSharePayload(row.protectedPayload ?? '', currentKey)
							: (current ?? '');
				} catch {
					throw new ApiError(
						500,
						'The stored share could not be decrypted.',
						'share_decryption_failed',
					);
				}
				if (row.kind === 'text') {
					updates.textContent = nextProtection ? null : plain;
				} else {
					updates.targetUrl = nextProtection ? null : plain;
				}
				updates.protectedPayload = nextProtection
					? encryptSharePayload(plain, nextProtection.key)
					: null;
			}
		}

		updates.passwordHash = nextProtection?.passwordHash ?? null;
		updates.passwordSalt = nextProtection?.passwordSalt ?? null;
	}

	let updated: UploadRow | undefined;
	try {
		[updated] = await db.update(uploads).set(updates).where(eq(uploads.id, id)).returning();
	} catch (error) {
		if (rewrittenOriginal) {
			await writeOriginal(row.shortId, rewrittenOriginal.extension, rewrittenOriginal.bytes).catch(
				() => undefined,
			);
		}
		if (rewroteThumbnail) await removeThumbnail(row.shortId).catch(() => undefined);
		throw error;
	}
	if (!updated) {
		if (rewrittenOriginal) {
			await writeOriginal(row.shortId, rewrittenOriginal.extension, rewrittenOriginal.bytes).catch(
				() => undefined,
			);
		}
		if (rewroteThumbnail) await removeThumbnail(row.shortId).catch(() => undefined);
		throw notFound('Upload not found.');
	}
	if (row.kind === 'image' && (updated.passwordHash !== null || updated.deleteOnRead)) {
		await removeThumbnail(row.shortId).catch(() => undefined);
	}
	const dto = toUploadDTO(updated, config.baseUrl);
	const event = createEvent('upload.updated', { upload: dto });
	await publishBestEffort('upload update to uploader', () =>
		deps.hub.publishToUser(updated.userId, event),
	);
	await publishBestEffort('upload update to admins', () => deps.hub.publishToAdmins(event));
	return dto;
}

export async function updateUploadName(
	id: string,
	name: string,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadDTO> {
	return updateUpload(id, { name }, actor, deps);
}

/** Called after a user row was deleted and uploads cascaded. */
export async function cleanupUploadsForDeletedUser(
	rows: UploadRow[],
	deps: UploadServiceDeps,
): Promise<void> {
	await deleteQueuedUploadFiles(rows);
	deps.stats.publishSoon();
}

export async function uploadsForUser(userId: string): Promise<UploadRow[]> {
	return db.select().from(uploads).where(eq(uploads.userId, userId));
}
