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
	type UploadKind,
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
	removeUploadFiles,
	removeThumbnail,
	uploads,
	users,
	writeOriginal,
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
import type { SystemStatsBroadcaster } from './stats';

const generateShortId = customAlphabet(SHORT_ID_ALPHABET, SHORT_ID_LENGTH);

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
	password?: string;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date;
	maxDownloads?: number;
}

export interface UpdateShareInput {
	name?: string;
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

	await deps.hub.publishToUser(
		input.user.id,
		createEvent('upload.created', { upload: toUploadDTO(row, config.baseUrl) }),
	);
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
async function quarantineUpload(
	row: UploadRow,
	user: UserRow,
	deps: UploadServiceDeps,
	signature: string | null,
): Promise<void> {
	const [quarantined] = await db.transaction(async (tx) => {
		const [updated] = await tx
			.update(uploads)
			// No bytes are stored, so the retention size is cleared to match the refund.
			.set({
				status: 'quarantined',
				scanStatus: 'infected',
				sizeBytes: 0,
				updatedAt: new Date(),
			})
			.where(eq(uploads.id, row.id))
			.returning();
		await tx
			.update(users)
			.set({
				storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${Number(row.sizeBytes)})`,
				updatedAt: new Date(),
			})
			.where(eq(users.id, row.userId));
		return [updated];
	});
	if (!quarantined) throw new Error('Quarantined upload disappeared');

	const upload = toUploadDTO(quarantined, config.baseUrl);
	await deps.hub.publishToUser(row.userId, createEvent('upload.updated', { upload }));
	await deps.hub.publishToAdmins(
		createEvent('upload.quarantined', {
			upload,
			reason: signature ?? 'Unknown signature',
			username: user.username,
		}),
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
			sizeBytes: Number(row.sizeBytes),
		},
	});
	await publishQuota(deps.hub, row.userId);
	deps.stats.publishSoon();
}

async function rollbackProcessingUpload(row: UploadRow, deps: UploadServiceDeps): Promise<void> {
	await removeUploadFiles(row.shortId, row.extension);
	try {
		await db.transaction(async (tx) => {
			await tx.delete(uploads).where(eq(uploads.id, row.id));
			await tx
				.update(users)
				.set({
					storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${Number(row.sizeBytes)})`,
					updatedAt: new Date(),
				})
				.where(eq(users.id, row.userId));
		});
	} catch (error) {
		console.error('[kuva] failed to roll back processing upload', error);
	}
	await deps.hub.publishToUser(
		row.userId,
		createEvent('upload.deleted', { id: row.id, shortId: row.shortId }),
	);
	await publishQuota(deps.hub, row.userId);
	deps.stats.publishSoon();
}

async function markReady(
	row: UploadRow,
	deps: UploadServiceDeps,
	scanStatus: VirusScanStatus,
): Promise<UploadRow> {
	const [readyRow] = await db
		.update(uploads)
		.set({ status: 'ready', scanStatus, updatedAt: new Date() })
		.where(eq(uploads.id, row.id))
		.returning();
	if (!readyRow) throw new Error('Upload disappeared while processing');
	await deps.hub.publishToUser(
		row.userId,
		createEvent('upload.processed', { upload: toUploadDTO(readyRow, config.baseUrl) }),
	);
	await publishQuota(deps.hub, row.userId);
	deps.stats.publishSoon();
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
	const protection = await prepareProtection(input.password);
	const { row, deleteToken } = await allocateUpload(
		{
			user: input.user,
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

	await deps.hub.publishToUser(
		input.user.id,
		createEvent('upload.processing', { upload: toUploadDTO(row, config.baseUrl) }),
	);

	try {
		const scan = await scanUpload(input.buffer);
		if (!scan.clean) {
			await quarantineUpload(row, input.user, deps, scan.signature);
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

		const readyDTO: UploadDTO = toUploadDTO(readyRow, config.baseUrl);
		await deps.hub.publishToUser(
			input.user.id,
			createEvent('upload.processed', { upload: readyDTO }),
		);
		await publishQuota(deps.hub, input.user.id);
		deps.stats.publishSoon();

		return responseFor(readyRow, deleteToken);
	} catch (error) {
		if (error instanceof QuarantinedUploadError) throw error;
		await rollbackProcessingUpload(row, deps);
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
	const protection = await prepareProtection(input.password);
	const { row, deleteToken } = await allocateUpload(
		{
			user: input.user,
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

	await deps.hub.publishToUser(
		input.user.id,
		createEvent('upload.processing', { upload: toUploadDTO(row, config.baseUrl) }),
	);

	try {
		const scan = await scanUpload(input.buffer);
		if (!scan.clean) {
			await quarantineUpload(row, input.user, deps, scan.signature);
			throw new QuarantinedUploadError();
		}

		const content = protection ? encryptShareContent(input.buffer, protection.key) : input.buffer;
		await writeOriginal(row.shortId, row.extension, content);
		const readyRow = await markReady(row, deps, scan.scanned ? 'clean' : 'unscanned');
		return responseFor(readyRow, deleteToken);
	} catch (error) {
		if (error instanceof QuarantinedUploadError) throw error;
		await rollbackProcessingUpload(row, deps);
		if (error instanceof ApiError) throw error;
		console.error('[kuva] file upload failed', error);
		throw new ApiError(422, 'The file could not be saved.', 'processing_failed');
	}
}

export async function saveTextUpload(
	input: SaveTextUploadInput,
	deps: UploadServiceDeps,
): Promise<UploadResponse> {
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
export async function findPublicUploadByShortId(shortId: string): Promise<UploadRow | null> {
	const row = await findUploadByShortId(shortId);
	return row &&
		!row.deletedAt &&
		row.status !== 'quarantined' &&
		!row.shareDisabled &&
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

	await removeUploadFiles(claimed.shortId, claimed.extension);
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

	const groups = new Map<string, number>();
	for (const row of rows) {
		groups.set(row.userId, (groups.get(row.userId) ?? 0) + Number(row.sizeBytes));
	}

	await db.transaction(async (tx) => {
		await tx.delete(uploads).where(
			inArray(
				uploads.id,
				rows.map((row) => row.id),
			),
		);
		for (const [userId, total] of groups) {
			await tx
				.update(users)
				.set({
					storageUsedBytes: sql`GREATEST(0, ${users.storageUsedBytes} - ${total})`,
					updatedAt: new Date(),
				})
				.where(eq(users.id, userId));
		}
	});

	for (const row of rows) {
		await removeUploadFiles(row.shortId, row.extension);
		await deps.hub.publishToUser(
			row.userId,
			createEvent('upload.deleted', { id: row.id, shortId: row.shortId }),
		);
	}
	for (const userId of groups.keys()) {
		await publishQuota(deps.hub, userId);
	}
	deps.stats.publishSoon();
	return rows;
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
		await deps.hub.publishToUser(
			row.userId,
			createEvent('upload.trashed', { upload: toUploadDTO(row, config.baseUrl) }),
		);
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

export async function restoreUploadForActor(
	id: string,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadRow> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (actor.role !== 'admin' && row.userId !== actor.id) throw forbidden();
	if (!row.deletedAt) return row;
	const [updated] = await db
		.update(uploads)
		.set({ deletedAt: null, updatedAt: new Date() })
		.where(and(eq(uploads.id, id), isNotNull(uploads.deletedAt)))
		.returning();
	if (!updated) throw notFound('Upload not found.');
	await deps.hub.publishToUser(
		updated.userId,
		createEvent('upload.restored', { upload: toUploadDTO(updated, config.baseUrl) }),
	);
	deps.stats.publishSoon();
	return updated;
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
	await deps.hub.publishToUser(updated.userId, createEvent('upload.updated', { upload: dto }));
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
	for (const row of rows) {
		await removeUploadFiles(row.shortId, row.extension);
	}
	deps.stats.publishSoon();
}

export async function uploadsForUser(userId: string): Promise<UploadRow[]> {
	return db.select().from(uploads).where(eq(uploads.userId, userId));
}
