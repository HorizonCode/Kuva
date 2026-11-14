import { Elysia, t } from 'elysia';
import { config } from '@kuva/lib';
import { createUnlockToken, deriveShareKey, unlockCookie } from '../lib/share-crypto';
import { authenticateUpload, readSessionTokenFromRequest, verifyPassword } from '../lib/auth';
import { ApiError } from '../lib/errors';
import type { RateLimiter } from '../lib/rate-limit';
import {
	createFolder,
	deleteFolder,
	findPublicFolder,
	getFolderContents,
	listFavorites,
	listFolders,
	moveUploads,
	publicFolderContents,
	publicFolderFile,
	updateFolder,
	updateFolderShare,
} from '../services/folders';
import { toUploadDTO } from '../lib/dto';

export interface FolderRouteDeps {
	limiter: RateLimiter;
}

function requireScope(scopes: readonly string[], scope: 'read' | 'upload' | 'delete'): void {
	if (!scopes.includes(scope))
		throw new ApiError(403, `This API key cannot ${scope}.`, 'forbidden');
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff',
		},
	});
}

function expiry(value: string | null | undefined): Date | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw new ApiError(422, 'Expiry must be a valid date and time.', 'validation_error');
	}
	if (date.getTime() <= Date.now()) {
		throw new ApiError(422, 'Expiry must be in the future.', 'validation_error');
	}
	return date;
}

function clientIp(request: Request): string | null {
	return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null;
}

const folderAuth = new Elysia({ name: 'kuva-folder-auth' }).macro({
	kuvaFolderAuth: {
		async resolve({ request }) {
			const principal = await authenticateUpload(request, readSessionTokenFromRequest(request));
			return { user: principal.user, apiKeyScopes: principal.scopes };
		},
	},
});

export function createFolderRoutes(deps: FolderRouteDeps) {
	return new Elysia({ name: 'kuva-folder-routes' })
		.use(folderAuth)
		.get(
			'/api/folders',
			async ({ user, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'read');
				return { folders: await listFolders(user.id) };
			},
			{ kuvaFolderAuth: true, detail: { tags: ['Folders'], summary: 'List your folders' } },
		)
		.get(
			'/api/favorites',
			async ({ user, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'read');
				return listFavorites(user.id);
			},
			{
				kuvaFolderAuth: true,
				detail: { tags: ['Folders'], summary: 'List favorite folders and uploads' },
			},
		)
		.get(
			'/api/folders/contents',
			async ({ user, query, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'read');
				return getFolderContents(user.id, query.folderId || null);
			},
			{
				kuvaFolderAuth: true,
				detail: { tags: ['Folders'], summary: 'List a folder’s contents' },
				query: t.Object({ folderId: t.Optional(t.String({ maxLength: 64 })) }),
			},
		)
		.post(
			'/api/folders',
			async ({ user, body, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				return createFolder(user.id, body);
			},
			{
				kuvaFolderAuth: true,
				detail: { tags: ['Folders'], summary: 'Create a folder' },
				body: t.Object({
					name: t.String({ minLength: 1, maxLength: 180 }),
					parentId: t.Optional(t.Union([t.String({ maxLength: 64 }), t.Null()])),
				}),
			},
		)
		.patch(
			'/api/folders/:id',
			async ({ user, params, body, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				return updateFolder(user.id, params.id, body);
			},
			{
				kuvaFolderAuth: true,
				detail: { tags: ['Folders'], summary: 'Rename or move a folder' },
				params: t.Object({ id: t.String() }),
				body: t.Object({
					name: t.Optional(t.String({ minLength: 1, maxLength: 180 })),
					parentId: t.Optional(t.Union([t.String({ maxLength: 64 }), t.Null()])),
					favorite: t.Optional(t.Boolean()),
				}),
			},
		)
		.delete(
			'/api/folders/:id',
			async ({ user, params, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'delete');
				return { ok: true, ...(await deleteFolder(user.id, params.id)) };
			},
			{
				kuvaFolderAuth: true,
				detail: { tags: ['Folders'], summary: 'Delete a folder and move its files to trash' },
				params: t.Object({ id: t.String() }),
			},
		)
		.patch(
			'/api/folders/:id/share',
			async ({ user, params, body, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				return updateFolderShare(user.id, params.id, {
					enabled: body.enabled,
					password: body.password,
					currentSharePassword: body.currentSharePassword,
					expiresAt: expiry(body.expiresAt),
				});
			},
			{
				kuvaFolderAuth: true,
				detail: { tags: ['Folders'], summary: 'Update a folder public link' },
				params: t.Object({ id: t.String() }),
				body: t.Object({
					enabled: t.Optional(t.Boolean()),
					password: t.Optional(t.Union([t.String({ minLength: 8, maxLength: 200 }), t.Null()])),
					currentSharePassword: t.Optional(t.String({ maxLength: 200 })),
					expiresAt: t.Optional(t.Union([t.String({ maxLength: 64 }), t.Null()])),
				}),
			},
		)
		.post(
			'/api/uploads/bulk-move',
			async ({ user, body, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				const rows = await moveUploads(user.id, body.ids, body.folderId);
				return { uploads: rows.map((row) => toUploadDTO(row, config.baseUrl)) };
			},
			{
				kuvaFolderAuth: true,
				detail: { tags: ['Folders'], summary: 'Move uploads into a folder' },
				body: t.Object({
					ids: t.Array(t.String(), { minItems: 1, maxItems: 200 }),
					folderId: t.Union([t.String({ maxLength: 64 }), t.Null()]),
				}),
			},
		)
		.get(
			'/api/public/folders/:shortId',
			async ({ params, request }) => {
				const folderId = new URL(request.url).searchParams.get('folder');
				const folder = await publicFolderContents(params.shortId, folderId, request);
				if (!folder) return json({ error: 'Not found' }, 404);
				return json(folder);
			},
			{
				detail: { tags: ['Folders'], summary: 'Browse a public folder' },
				params: t.Object({ shortId: t.String() }),
			},
		)
		.post(
			'/api/public/folders/:shortId/unlock',
			async ({ params, request, set }) => {
				const folder = await findPublicFolder(params.shortId);
				if (!folder) return json({ error: 'Not found' }, 404);
				if (!folder.passwordHash || !folder.passwordSalt) {
					return new Response(null, { status: 303, headers: { location: `/d/${folder.shortId}` } });
				}
				const form = await request.formData().catch(() => null);
				const password = form?.get('password');
				if (typeof password !== 'string' || password.length === 0) {
					return json({ error: 'Enter the folder password.' }, 422);
				}
				const rate = deps.limiter.check(
					`folder-unlock:${folder.shortId}:${clientIp(request) ?? 'unknown'}`,
					config.loginRateLimit,
					60_000,
				);
				if (!rate.allowed) {
					set.headers['retry-after'] = String(rate.retryAfterSeconds);
					return json({ error: 'Too many attempts. Try again in a minute.' }, 429);
				}
				const valid = await verifyPassword(password, folder.passwordHash);
				if (!valid) return json({ error: 'That password was incorrect.' }, 401);
				const key = deriveShareKey(password, folder.passwordSalt);
				const token = createUnlockToken(folder.shortId, key, folder.passwordSalt);
				return new Response(null, {
					status: 303,
					headers: {
						location: `/d/${folder.shortId}`,
						'set-cookie': unlockCookie(folder.shortId, token),
						'cache-control': 'no-store',
					},
				});
			},
			{ parse: 'none', detail: { tags: ['Folders'], summary: 'Unlock a protected public folder' } },
		)
		.get(
			'/d/:shortId/raw/:uploadId',
			async ({ params, request }) => {
				const file = await publicFolderFile(params.shortId, params.uploadId, request);
				if (!file || !file.bytes) return new Response('Not found', { status: 404 });
				return new Response(new Blob([file.bytes as BlobPart]), {
					headers: {
						'content-type': file.contentType,
						'content-length': String(file.bytes.byteLength),
						'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
						'cache-control': 'private, no-store',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			{ detail: { tags: ['Folders'], summary: 'Download a file from a public folder' } },
		)
		.get(
			'/d/:shortId/thumb/:uploadId',
			async ({ params, request }) => {
				const file = await publicFolderFile(params.shortId, params.uploadId, request, true);
				if (!file || !file.bytes) return new Response('Not found', { status: 404 });
				return new Response(new Blob([file.bytes as BlobPart]), {
					headers: {
						'content-type': file.contentType,
						'content-length': String(file.bytes.byteLength),
						'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
						'cache-control': 'private, no-store',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			{ detail: { tags: ['Folders'], summary: 'Load a thumbnail from a public folder' } },
		);
}
