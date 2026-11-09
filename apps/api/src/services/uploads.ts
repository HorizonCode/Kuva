import {
	MAX_UPLOAD_PAGE_SIZE,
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
} from '@kuva/shared';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { customAlphabet } from 'nanoid';
import {
	config,
	db,
	publishQuota,
	removeUploadFiles,
	uploads,
	users,
	writeOriginal,
	writeThumbnail,
	type RealtimeHub,
	type UploadRow,
	type UserRow,
} from '@kuva/lib';
import { hashDeleteToken, hashPassword } from '../lib/auth';
import { toUploadDTO } from '../lib/dto';
import { ApiError, forbidden, isUniqueViolation, notFound, unauthorized } from '../lib/errors';
import { processImage, type DetectedImage } from '../lib/image';
import {
	createShareSalt,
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
	expiresAt?: Date;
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
	expiresAt?: Date;
}

export interface SaveTextUploadInput {
	user: UserRow;
	text: string;
	source: UploadSource;
	password?: string;
	deleteOnRead?: boolean;
	expiresAt?: Date;
}

export interface SaveLinkUploadInput {
	user: UserRow;
	url: string;
	source: UploadSource;
	password?: string;
	deleteOnRead?: boolean;
	expiresAt?: Date;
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
	source: UploadSource;
	textContent?: string | null;
	targetUrl?: string | null;
	protectedPayload?: string | null;
	passwordHash?: string | null;
	passwordSalt?: string | null;
	deleteOnRead?: boolean;
	expiresAt?: Date;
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
				source: input.source,
				textContent: input.textContent ?? null,
				targetUrl: input.targetUrl ?? null,
				protectedPayload: input.protectedPayload ?? null,
				passwordHash: input.passwordHash ?? null,
				passwordSalt: input.passwordSalt ?? null,
				deleteOnRead: input.deleteOnRead ?? false,
				expiresAt: input.expiresAt ?? null,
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

async function markReady(row: UploadRow, deps: UploadServiceDeps): Promise<UploadRow> {
	const [readyRow] = await db
		.update(uploads)
		.set({ status: 'ready', updatedAt: new Date() })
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
			expiresAt: input.expiresAt,
		},
		deps,
	);

	await deps.hub.publishToUser(
		input.user.id,
		createEvent('upload.processing', { upload: toUploadDTO(row, config.baseUrl) }),
	);

	try {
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
			expiresAt: input.expiresAt,
		},
		deps,
	);

	await deps.hub.publishToUser(
		input.user.id,
		createEvent('upload.processing', { upload: toUploadDTO(row, config.baseUrl) }),
	);

	try {
		const content = protection ? encryptShareContent(input.buffer, protection.key) : input.buffer;
		await writeOriginal(row.shortId, row.extension, content);
		const readyRow = await markReady(row, deps);
		return responseFor(readyRow, deleteToken);
	} catch (error) {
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
			expiresAt: input.expiresAt,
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
		throw new ApiError(422, 'Only http and https URLs can be shortened.', 'validation_error');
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
			expiresAt: input.expiresAt,
		},
		deps,
	);

	await publishQuota(deps.hub, input.user.id);
	deps.stats.publishSoon();
	return responseFor(row, deleteToken);
}

export interface ListUploadsOptions {
	search?: string;
	kind?: UploadKind;
	limit?: number;
	offset?: number;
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
	if (searchCondition) conditions.push(searchCondition);
	if (options.kind) conditions.push(eq(uploads.kind, options.kind));
	const where = and(...conditions);

	const [rows, countRow] = await Promise.all([
		db
			.select()
			.from(uploads)
			.where(where)
			.orderBy(desc(uploads.createdAt))
			.limit(limit)
			.offset(offset),
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(uploads)
			.where(where),
	]);

	return {
		uploads: rows.map((row) => toUploadDTO(row, config.baseUrl)),
		total: Number(countRow[0]?.count ?? 0),
	};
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

/** Public delivery helper: expired shares behave as if they no longer exist. */
export async function findPublicUploadByShortId(shortId: string): Promise<UploadRow | null> {
	const row = await findUploadByShortId(shortId);
	return row && !isUploadExpired(row) ? row : null;
}

/** Atomically claims a one-time upload; only one concurrent reader can win. */
export async function consumeUploadOnce(row: UploadRow, deps: UploadServiceDeps): Promise<boolean> {
	if (!row.deleteOnRead) return false;
	const claimed = await db.transaction(async (tx) => {
		const [deleted] = await tx
			.delete(uploads)
			.where(and(eq(uploads.id, row.id), eq(uploads.deleteOnRead, true)))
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

export async function updateUploadName(
	id: string,
	name: string,
	actor: DeleteActor,
	deps: UploadServiceDeps,
): Promise<UploadDTO> {
	const row = await findUploadById(id);
	if (!row) throw notFound('Upload not found.');
	if (actor.role !== 'admin' && row.userId !== actor.id) throw forbidden();
	const cleanName = name.trim();
	if (cleanName.length === 0 || cleanName.length > 180) {
		throw new ApiError(422, 'Name must be between 1 and 180 characters.', 'validation_error');
	}
	const [updated] = await db
		.update(uploads)
		.set({ name: cleanName, updatedAt: new Date() })
		.where(eq(uploads.id, id))
		.returning();
	if (!updated) throw notFound('Upload not found.');
	const dto = toUploadDTO(updated, config.baseUrl);
	await deps.hub.publishToUser(updated.userId, createEvent('upload.updated', { upload: dto }));
	return dto;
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
