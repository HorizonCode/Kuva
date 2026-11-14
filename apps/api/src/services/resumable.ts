import {
	RESUMABLE_UPLOAD_CHUNK_BYTES,
	RESUMABLE_UPLOAD_SESSION_TTL_MS,
	safeFilename,
	type UploadSource,
} from '@kuva/shared';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import {
	appendUploadSessionChunk,
	config,
	createUploadSessionFile,
	db,
	readUploadSessionFile,
	removeUploadSessionFile,
	truncateUploadSessionFile,
	uploadSessions,
	type UploadSessionRow,
	type UserRow,
} from '@kuva/lib';
import { detectImageType } from '../lib/image';
import { ApiError, forbidden, notFound } from '../lib/errors';
import { assertFolderAccess } from './folders';
import { saveFileUpload, saveUpload, type UploadServiceDeps } from './uploads';

export interface CreateResumableUploadInput {
	user: UserRow;
	kind: 'image' | 'file';
	originalName: string;
	mimeType: string;
	sizeBytes: number;
	source: UploadSource;
	folderId?: string | null;
}

export interface ResumableShareOptions {
	password?: string;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: Date;
	maxDownloads?: number;
}

function extensionFromName(name: string): string {
	const base = name.split(/[\\/]/).pop() ?? '';
	const dot = base.lastIndexOf('.');
	if (dot <= 0 || dot === base.length - 1) return 'bin';
	return (
		base
			.slice(dot + 1)
			.toLowerCase()
			.replace(/[^a-z0-9]/g, '')
			.slice(0, 12) || 'bin'
	);
}

function sessionExpired(row: UploadSessionRow): boolean {
	return row.expiresAt.getTime() <= Date.now();
}

function assertActiveSession(row: UploadSessionRow | undefined, userId: string): UploadSessionRow {
	if (!row) throw notFound('Upload session not found.');
	if (row.userId !== userId) throw forbidden();
	if (row.completedAt) {
		throw new ApiError(409, 'This upload is already being finalized.', 'upload_session_completed');
	}
	if (sessionExpired(row)) {
		throw new ApiError(
			410,
			'This upload session expired. Start the upload again.',
			'upload_session_expired',
		);
	}
	return row;
}

export async function createResumableUpload(
	input: CreateResumableUploadInput,
): Promise<UploadSessionRow> {
	if (input.folderId) await assertFolderAccess(input.user.id, input.folderId);
	const sizeBytes = Math.trunc(input.sizeBytes);
	if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
		throw new ApiError(422, 'The uploaded file is empty.', 'empty_file');
	}
	if (sizeBytes > config.maxFileSize) {
		throw new ApiError(
			413,
			`File is too large. Maximum size is ${Math.floor(config.maxFileSize / 1024 / 1024)} MiB.`,
			'file_too_large',
		);
	}
	const originalName = safeFilename(input.originalName || 'upload.bin').slice(0, 255);
	const expiresAt = new Date(Date.now() + RESUMABLE_UPLOAD_SESSION_TTL_MS);
	const [row] = await db
		.insert(uploadSessions)
		.values({
			userId: input.user.id,
			folderId: input.folderId ?? null,
			kind: input.kind,
			originalName,
			mimeType: input.mimeType.slice(0, 80) || 'application/octet-stream',
			extension: extensionFromName(originalName),
			sizeBytes,
			source: input.source,
			expiresAt,
		})
		.returning();
	if (!row) throw new Error('Failed to create upload session.');
	try {
		await createUploadSessionFile(row.id);
	} catch (error) {
		await db.delete(uploadSessions).where(eq(uploadSessions.id, row.id));
		throw error;
	}
	return row;
}

export async function getResumableUpload(id: string, userId: string): Promise<UploadSessionRow> {
	const [row] = await db.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1);
	return assertActiveSession(row, userId);
}

export async function appendResumableChunk(
	id: string,
	userId: string,
	offset: number,
	data: Uint8Array,
): Promise<number> {
	if (!Number.isSafeInteger(offset) || offset < 0) {
		throw new ApiError(
			422,
			'Upload-Offset must be a non-negative integer.',
			'invalid_upload_offset',
		);
	}
	if (data.byteLength === 0) {
		throw new ApiError(422, 'The upload chunk is empty.', 'empty_chunk');
	}
	if (data.byteLength > RESUMABLE_UPLOAD_CHUNK_BYTES) {
		throw new ApiError(413, 'Upload chunks are too large.', 'chunk_too_large');
	}

	let appended = false;
	try {
		return await db.transaction(async (tx) => {
			const [row] = await tx
				.select()
				.from(uploadSessions)
				.where(eq(uploadSessions.id, id))
				.for('update')
				.limit(1);
			const session = assertActiveSession(row, userId);
			if (session.offsetBytes !== offset) {
				throw new ApiError(
					409,
					`Upload offset is ${session.offsetBytes}, not ${offset}.`,
					'upload_offset_mismatch',
				);
			}
			const nextOffset = offset + data.byteLength;
			if (nextOffset > session.sizeBytes) {
				throw new ApiError(413, 'This chunk exceeds the declared file size.', 'chunk_too_large');
			}
			const partial = await readUploadSessionFile(session.id);
			if (!partial) {
				throw new ApiError(410, 'The upload session file is missing.', 'upload_session_missing');
			}
			if (partial.size < offset) {
				throw new ApiError(
					410,
					'Upload data is missing. Start the upload again.',
					'upload_session_missing',
				);
			}
			// A crash between the append and the offset commit can leave extra
			// bytes behind. Drop them so the retried chunk starts at the recorded
			// offset instead of silently corrupting the file.
			if (partial.size > offset) await truncateUploadSessionFile(session.id, offset);
			await appendUploadSessionChunk(session.id, data);
			appended = true;
			await tx
				.update(uploadSessions)
				.set({ offsetBytes: nextOffset, updatedAt: new Date() })
				.where(eq(uploadSessions.id, session.id));
			return nextOffset;
		});
	} catch (error) {
		if (appended) await truncateUploadSessionFile(id, offset).catch(() => undefined);
		throw error;
	}
}

export async function completeResumableUpload(
	id: string,
	user: UserRow,
	share: ResumableShareOptions,
	deps: UploadServiceDeps,
) {
	const now = new Date();
	const [claimed] = await db
		.update(uploadSessions)
		.set({ completedAt: now, updatedAt: now })
		.where(
			and(
				eq(uploadSessions.id, id),
				eq(uploadSessions.userId, user.id),
				isNull(uploadSessions.completedAt),
				gt(uploadSessions.expiresAt, now),
				sql`${uploadSessions.offsetBytes} = ${uploadSessions.sizeBytes}`,
			),
		)
		.returning();

	if (!claimed) {
		const [row] = await db.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1);
		if (!row) throw notFound('Upload session not found.');
		if (row.userId !== user.id) throw forbidden();
		if (row.completedAt) {
			throw new ApiError(
				409,
				'This upload is already being finalized.',
				'upload_session_completed',
			);
		}
		if (sessionExpired(row)) {
			throw new ApiError(
				410,
				'This upload session expired. Start the upload again.',
				'upload_session_expired',
			);
		}
		throw new ApiError(
			409,
			'Upload all chunks before completing this upload.',
			'upload_incomplete',
		);
	}

	let buffer: Uint8Array;
	try {
		const file = await readUploadSessionFile(claimed.id);
		if (!file)
			throw new ApiError(410, 'The upload session file is missing.', 'upload_session_missing');
		buffer = new Uint8Array(await file.arrayBuffer());
		if (buffer.byteLength !== claimed.sizeBytes) {
			throw new ApiError(409, 'The upload is incomplete.', 'upload_incomplete');
		}
	} catch (error) {
		await db
			.update(uploadSessions)
			.set({ completedAt: null, updatedAt: new Date() })
			.where(eq(uploadSessions.id, claimed.id));
		throw error;
	}

	let response;
	try {
		const detected = claimed.kind === 'image' ? detectImageType(buffer) : null;
		if (detected) {
			response = await saveUpload(
				{
					user,
					buffer,
					originalName: claimed.originalName,
					folderId: claimed.folderId,
					detected,
					source: claimed.source,
					...share,
				},
				deps,
			);
		} else {
			response = await saveFileUpload(
				{
					user,
					buffer,
					originalName: claimed.originalName,
					folderId: claimed.folderId,
					mimeType: claimed.mimeType,
					extension: claimed.extension,
					source: claimed.source,
					...share,
				},
				deps,
			);
		}
	} catch (error) {
		await db
			.update(uploadSessions)
			.set({ completedAt: null, updatedAt: new Date() })
			.where(eq(uploadSessions.id, claimed.id))
			.catch(() => undefined);
		throw error;
	}

	await db
		.delete(uploadSessions)
		.where(eq(uploadSessions.id, claimed.id))
		.catch((error) => {
			console.error('[kuva] failed to delete completed upload session', error);
		});
	await removeUploadSessionFile(claimed.id).catch(() => undefined);
	return response;
}

export async function abortResumableUpload(id: string, userId: string): Promise<void> {
	const [row] = await db.select().from(uploadSessions).where(eq(uploadSessions.id, id)).limit(1);
	if (!row) throw notFound('Upload session not found.');
	if (row.userId !== userId) throw forbidden();
	await db.delete(uploadSessions).where(eq(uploadSessions.id, id));
	await removeUploadSessionFile(id);
}
