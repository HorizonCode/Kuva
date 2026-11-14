import {
	SHORT_ID_ALPHABET,
	SHORT_ID_LENGTH,
	type FolderBreadcrumb,
	type FolderContentsResponse,
	type FolderDTO,
	type FavoritesResponse,
	type PublicFolderDTO,
	type PublicFolderFileDTO,
} from '@kuva/shared';
import { and, asc, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { customAlphabet } from 'nanoid';
import {
	config,
	db,
	folders,
	readOriginalFile,
	readThumbnailFile,
	uploads,
	type FolderRow,
	type UploadRow,
} from '@kuva/lib';
import {
	authenticateSession,
	hashPassword,
	readSessionTokenFromRequest,
	validatePassword,
	verifyPassword,
} from '../lib/auth';
import { ApiError, isUniqueViolation, notFound } from '../lib/errors';
import { createShareSalt, readUnlockKey } from '../lib/share-crypto';
import { toFolderDTO, toUploadDTO } from '../lib/dto';

const generateShortId = customAlphabet(SHORT_ID_ALPHABET, SHORT_ID_LENGTH);
const CONTENTS_LIMIT = 200;

export interface FolderShareInput {
	enabled?: boolean;
	password?: string | null;
	currentSharePassword?: string;
	expiresAt?: Date | null;
}

function folderName(value: string): string {
	const name = value.trim();
	if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
		throw new ApiError(422, 'Enter a valid folder name.', 'validation_error');
	}
	if (name.length > 180) {
		throw new ApiError(422, 'Folder names are limited to 180 characters.', 'validation_error');
	}
	return name;
}

export async function assertFolderAccess(userId: string, folderId: string): Promise<void> {
	await ownedFolder(userId, folderId);
}

async function ownedFolder(userId: string, folderId: string): Promise<FolderRow> {
	const [row] = await db
		.select()
		.from(folders)
		.where(and(eq(folders.id, folderId), eq(folders.userId, userId)))
		.limit(1);
	if (!row) throw notFound('Folder not found.');
	return row;
}

async function allUserFolders(userId: string): Promise<FolderRow[]> {
	return db.select().from(folders).where(eq(folders.userId, userId)).orderBy(asc(folders.name));
}

function isDescendantFolders(rows: FolderRow[], candidateId: string, ancestorId: string): boolean {
	const byId = new Map(rows.map((row) => [row.id, row]));
	let current = byId.get(candidateId);
	while (current) {
		if (current.id === ancestorId) return true;
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}
	return false;
}

async function assertNoDuplicate(
	userId: string,
	parentId: string | null,
	name: string,
	excludeId?: string,
): Promise<void> {
	const rows = await db
		.select({ id: folders.id, name: folders.name })
		.from(folders)
		.where(
			and(
				eq(folders.userId, userId),
				parentId ? eq(folders.parentId, parentId) : isNull(folders.parentId),
			),
		);
	if (
		rows.some(
			(row) => row.id !== excludeId && row.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
		)
	) {
		throw new ApiError(409, 'A folder with that name already exists here.', 'folder_exists');
	}
}

async function breadcrumbsFor(
	userId: string,
	folderId: string | null,
): Promise<FolderBreadcrumb[]> {
	const rows = await allUserFolders(userId);
	const byId = new Map(rows.map((row) => [row.id, row]));
	const trail: FolderBreadcrumb[] = [{ id: null, name: 'All files' }];
	if (!folderId) return trail;

	const chain: FolderBreadcrumb[] = [];
	let current = byId.get(folderId);
	while (current) {
		chain.push({ id: current.id, name: current.name });
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}
	return trail.concat(chain.reverse());
}

export async function listFolders(userId: string): Promise<FolderDTO[]> {
	return (await allUserFolders(userId)).map((row) => toFolderDTO(row, config.baseUrl));
}

export async function listFavorites(userId: string): Promise<FavoritesResponse> {
	const [folderRows, uploadRows] = await Promise.all([
		db
			.select()
			.from(folders)
			.where(and(eq(folders.userId, userId), eq(folders.favorite, true)))
			.orderBy(asc(folders.name)),
		db
			.select()
			.from(uploads)
			.where(and(eq(uploads.userId, userId), eq(uploads.favorite, true), isNull(uploads.deletedAt)))
			.orderBy(desc(uploads.createdAt))
			.limit(CONTENTS_LIMIT),
	]);

	return {
		folders: folderRows.map((row) => toFolderDTO(row, config.baseUrl)),
		uploads: uploadRows.map((row) => toUploadDTO(row, config.baseUrl)),
	};
}

export async function getFolderContents(
	userId: string,
	folderId: string | null,
): Promise<FolderContentsResponse> {
	let folder: FolderRow | null = null;
	if (folderId) folder = await ownedFolder(userId, folderId);

	const [childFolders, fileRows] = await Promise.all([
		db
			.select()
			.from(folders)
			.where(
				and(
					eq(folders.userId, userId),
					folderId ? eq(folders.parentId, folderId) : isNull(folders.parentId),
				),
			)
			.orderBy(asc(folders.name)),
		db
			.select()
			.from(uploads)
			.where(
				and(
					eq(uploads.userId, userId),
					folderId ? eq(uploads.folderId, folderId) : isNull(uploads.folderId),
					isNull(uploads.deletedAt),
				),
			)
			.orderBy(desc(uploads.createdAt))
			.limit(CONTENTS_LIMIT),
	]);

	return {
		folder: folder ? toFolderDTO(folder, config.baseUrl) : null,
		breadcrumbs: await breadcrumbsFor(userId, folderId),
		folders: childFolders.map((row) => toFolderDTO(row, config.baseUrl)),
		uploads: fileRows.map((row) => toUploadDTO(row, config.baseUrl)),
	};
}

export async function createFolder(
	userId: string,
	input: { name: string; parentId?: string | null },
): Promise<FolderDTO> {
	const name = folderName(input.name);
	const parentId = input.parentId ?? null;
	if (parentId) await ownedFolder(userId, parentId);
	await assertNoDuplicate(userId, parentId, name);

	for (let attempt = 0; attempt < 5; attempt++) {
		try {
			const [row] = await db
				.insert(folders)
				.values({ userId, parentId, name, shortId: generateShortId() })
				.returning();
			if (row) return toFolderDTO(row, config.baseUrl);
		} catch (error) {
			if (!isUniqueViolation(error) || attempt === 4) throw error;
		}
	}
	throw new ApiError(500, 'Could not create the folder.', 'internal_error');
}

export async function updateFolder(
	userId: string,
	folderId: string,
	input: { name?: string; parentId?: string | null; favorite?: boolean },
): Promise<FolderDTO> {
	const current = await ownedFolder(userId, folderId);
	const name = input.name === undefined ? current.name : folderName(input.name);
	const parentId = input.parentId === undefined ? current.parentId : input.parentId;
	const favorite = input.favorite === undefined ? current.favorite : input.favorite;
	if (parentId === folderId)
		throw new ApiError(422, 'A folder cannot contain itself.', 'invalid_folder_move');
	if (parentId) {
		await ownedFolder(userId, parentId);
		const all = await allUserFolders(userId);
		if (isDescendantFolders(all, parentId, folderId)) {
			throw new ApiError(422, 'A folder cannot be moved inside itself.', 'invalid_folder_move');
		}
	}
	await assertNoDuplicate(userId, parentId, name, folderId);

	const [row] = await db
		.update(folders)
		.set({ name, parentId, favorite, updatedAt: new Date() })
		.where(and(eq(folders.id, folderId), eq(folders.userId, userId)))
		.returning();
	if (!row) throw notFound('Folder not found.');
	return toFolderDTO(row, config.baseUrl);
}

export async function deleteFolder(userId: string, folderId: string): Promise<{ files: number }> {
	await ownedFolder(userId, folderId);
	const all = await allUserFolders(userId);
	const ids = new Set<string>([folderId]);
	let changed = true;
	while (changed) {
		changed = false;
		for (const row of all) {
			if (!ids.has(row.id) && row.parentId && ids.has(row.parentId)) {
				ids.add(row.id);
				changed = true;
			}
		}
	}

	const trashed = await db
		.update(uploads)
		.set({ deletedAt: new Date(), updatedAt: new Date() })
		.where(
			and(
				eq(uploads.userId, userId),
				inArray(uploads.folderId, [...ids]),
				isNull(uploads.deletedAt),
			),
		)
		.returning({ id: uploads.id });
	await db.delete(folders).where(and(eq(folders.id, folderId), eq(folders.userId, userId)));
	return { files: trashed.length };
}

export async function moveUploads(
	userId: string,
	ids: string[],
	folderId: string | null,
): Promise<UploadRow[]> {
	if (folderId) await ownedFolder(userId, folderId);
	if (ids.length === 0) return [];
	const rows = await db
		.select({ id: uploads.id })
		.from(uploads)
		.where(and(eq(uploads.userId, userId), inArray(uploads.id, ids), isNull(uploads.deletedAt)));
	if (rows.length !== ids.length) throw notFound('One or more uploads were not found.');
	return db
		.update(uploads)
		.set({ folderId, updatedAt: new Date() })
		.where(and(eq(uploads.userId, userId), inArray(uploads.id, ids)))
		.returning();
}

export async function updateFolderShare(
	userId: string,
	folderId: string,
	input: FolderShareInput,
): Promise<FolderDTO> {
	const current = await ownedFolder(userId, folderId);
	const patch: Partial<typeof folders.$inferInsert> = { updatedAt: new Date() };
	if (input.enabled !== undefined) patch.shareEnabled = input.enabled;
	if (input.expiresAt !== undefined) patch.expiresAt = input.expiresAt;

	if (input.password !== undefined) {
		if (input.password === null) {
			patch.passwordHash = null;
			patch.passwordSalt = null;
		} else {
			validatePassword(input.password);
			if (current.passwordHash) {
				if (!input.currentSharePassword) {
					throw new ApiError(
						422,
						'Enter the current folder password to change it.',
						'validation_error',
					);
				}
				const valid = await verifyPassword(input.currentSharePassword, current.passwordHash);
				if (!valid)
					throw new ApiError(401, 'The current folder password is incorrect.', 'invalid_password');
			}
			const salt = createShareSalt();
			patch.passwordHash = await hashPassword(input.password);
			patch.passwordSalt = salt;
		}
	}

	const [row] = await db
		.update(folders)
		.set(patch)
		.where(and(eq(folders.id, folderId), eq(folders.userId, userId)))
		.returning();
	if (!row) throw notFound('Folder not found.');
	return toFolderDTO(row, config.baseUrl);
}

export async function findPublicFolder(
	shortId: string,
	viewerId: string | null = null,
): Promise<FolderRow | null> {
	const [row] = await db.select().from(folders).where(eq(folders.shortId, shortId)).limit(1);
	if (!row) return null;
	const owner = viewerId !== null && row.userId === viewerId;
	if (!row.shareEnabled && !owner) return null;
	if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
	return row;
}

async function shareBreadcrumbs(
	root: FolderRow,
	folder: FolderRow,
	rows: FolderRow[],
): Promise<FolderBreadcrumb[]> {
	const byId = new Map(rows.map((row) => [row.id, row]));
	const chain: FolderBreadcrumb[] = [];
	let current: FolderRow | undefined = folder;
	while (current) {
		chain.push({ id: current.id, name: current.name });
		if (current.id === root.id) break;
		current = current.parentId ? byId.get(current.parentId) : undefined;
	}
	return chain.reverse();
}

export async function publicFolderContents(
	shortId: string,
	requestedFolderId: string | null,
	request: Request,
): Promise<PublicFolderDTO | null> {
	const session = await authenticateSession(readSessionTokenFromRequest(request));
	const viewerId = session?.user.id ?? null;
	const root = await findPublicFolder(shortId, viewerId);
	if (!root) return null;
	const all = await allUserFolders(root.userId);
	const rootInTree = all.find((row) => row.id === root.id);
	if (!rootInTree) return null;
	const current = requestedFolderId ? all.find((row) => row.id === requestedFolderId) : root;
	if (!current || !isDescendantFolders(all, current.id, root.id)) return null;

	const passwordProtected = root.passwordHash !== null;
	const key = passwordProtected ? readUnlockKey(request, root.shortId, root.passwordSalt) : null;
	const ownerPreview = viewerId === root.userId && !root.shareEnabled;
	const locked = passwordProtected && !key && !ownerPreview;
	const publicRoot: PublicFolderDTO = {
		shortId: root.shortId,
		name: root.name,
		currentFolderId: current.id,
		breadcrumbs: await shareBreadcrumbs(root, current, all),
		folders: [],
		files: [],
		locked,
		unlockExpired: false,
		passwordProtected,
		private: !root.shareEnabled,
		expiresAt: root.expiresAt?.toISOString() ?? null,
	};
	if (locked) return publicRoot;

	const [childFolders, files] = await Promise.all([
		db
			.select()
			.from(folders)
			.where(and(eq(folders.userId, root.userId), eq(folders.parentId, current.id)))
			.orderBy(asc(folders.name)),
		db
			.select()
			.from(uploads)
			.where(
				and(
					eq(uploads.userId, root.userId),
					eq(uploads.folderId, current.id),
					isNull(uploads.deletedAt),
					eq(uploads.status, 'ready'),
					eq(uploads.shareDisabled, false),
					isNull(uploads.passwordHash),
					eq(uploads.deleteOnRead, false),
					or(isNull(uploads.expiresAt), gt(uploads.expiresAt, new Date())),
				),
			)
			.orderBy(asc(uploads.name))
			.limit(CONTENTS_LIMIT),
	]);

	publicRoot.folders = childFolders.map((row) => ({ id: row.id, name: row.name }));
	publicRoot.files = files.map((row) => publicFile(row, root));
	return publicRoot;
}

function publicFile(row: UploadRow, root: FolderRow): PublicFolderFileDTO {
	const rawUrl =
		row.kind === 'link'
			? (row.targetUrl ?? '')
			: `${config.baseUrl}/d/${root.shortId}/raw/${row.id}`;
	return {
		id: row.id,
		kind: row.kind,
		name: row.name,
		originalName: row.originalName,
		mimeType: row.mimeType,
		extension: row.extension,
		sizeBytes: Number(row.sizeBytes),
		width: row.width,
		height: row.height,
		scanStatus: row.scanStatus,
		createdAt: row.createdAt.toISOString(),
		rawUrl,
		thumbnailUrl:
			row.kind === 'image' && row.thumbWidth && row.thumbHeight
				? `${config.baseUrl}/d/${root.shortId}/thumb/${row.id}`
				: null,
		targetUrl: row.kind === 'link' ? row.targetUrl : null,
	};
}

export async function publicFolderFile(
	shortId: string,
	uploadId: string,
	request: Request,
	thumbnail = false,
): Promise<{
	row: UploadRow;
	bytes: Uint8Array | null;
	contentType: string;
	filename: string;
} | null> {
	const session = await authenticateSession(readSessionTokenFromRequest(request));
	const viewerId = session?.user.id ?? null;
	const root = await findPublicFolder(shortId, viewerId);
	if (!root) return null;
	const ownerPreview = viewerId === root.userId && !root.shareEnabled;
	if (root.passwordHash && !ownerPreview) {
		const key = readUnlockKey(request, root.shortId, root.passwordSalt);
		if (!key) return null;
	}
	const [row] = await db
		.select()
		.from(uploads)
		.where(
			and(
				eq(uploads.id, uploadId),
				eq(uploads.userId, root.userId),
				isNull(uploads.deletedAt),
				eq(uploads.status, 'ready'),
				eq(uploads.shareDisabled, false),
				isNull(uploads.passwordHash),
				eq(uploads.deleteOnRead, false),
				or(isNull(uploads.expiresAt), gt(uploads.expiresAt, new Date())),
			),
		)
		.limit(1);
	if (!row || !row.folderId) return null;
	const all = await allUserFolders(root.userId);
	if (!isDescendantFolders(all, row.folderId, root.id)) return null;
	if (row.kind === 'link') return null;
	if (row.kind === 'text') {
		return {
			row,
			bytes: new TextEncoder().encode(row.textContent ?? ''),
			contentType: 'text/plain; charset=utf-8',
			filename: row.originalName,
		};
	}
	if (thumbnail && row.kind === 'image') {
		const file = await readThumbnailFile(row.shortId);
		if (file) {
			return {
				row,
				bytes: new Uint8Array(await file.arrayBuffer()),
				contentType: 'image/webp',
				filename: row.originalName,
			};
		}
	}
	const file = await readOriginalFile(row.shortId, row.extension);
	if (!file) return null;
	return {
		row,
		bytes: new Uint8Array(await file.arrayBuffer()),
		contentType: row.mimeType || 'application/octet-stream',
		filename: row.originalName,
	};
}
