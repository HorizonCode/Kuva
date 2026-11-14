import {
	MAX_BULK_DELETE,
	MAX_DOWNLOAD_LIMIT,
	MAX_TEXT_BYTES,
	MAX_UPLOAD_PAGE_SIZE,
	MAX_URL_LENGTH,
	RESUMABLE_UPLOAD_CHUNK_BYTES,
	isRecord,
	type ApiKeyScope,
	type UploadSource,
} from '@kuva/shared';
import { Elysia, t } from 'elysia';
import { config, readOriginalFile, readThumbnailFile } from '@kuva/lib';
import {
	assertPasswordChangeComplete,
	authenticateSession,
	authenticateUpload,
	readSessionTokenFromRequest,
	validatePassword,
} from '../lib/auth';
import { toUploadDTO } from '../lib/dto';
import { ApiError, forbidden, notFound } from '../lib/errors';
import { detectImageType } from '../lib/image';
import type { RateLimiter } from '../lib/rate-limit';
import { authPlugin } from '../realtime/auth';
import type { RealtimeHub } from '@kuva/realtime';
import type { SystemStatsBroadcaster } from '../services/stats';
import {
	deleteUploadWithToken,
	emptyTrashForActor,
	findUploadById,
	listUploadTags,
	listUploads,
	purgeUploadForActor,
	restoreUploadForActor,
	saveFileUpload,
	saveLinkUpload,
	saveTextUpload,
	saveUpload,
	trashUploadForActor,
	trashUploadsForActor,
	updateUpload,
} from '../services/uploads';
import { getShareAnalytics } from '../services/analytics';
import {
	abortResumableUpload,
	appendResumableChunk,
	completeResumableUpload,
	createResumableUpload,
	getResumableUpload,
} from '../services/resumable';

export interface UploadRouteDeps {
	hub: RealtimeHub;
	stats: SystemStatsBroadcaster;
	limiter: RateLimiter;
}

const uploadAuthPlugin = new Elysia({ name: 'kuva-upload-auth' }).macro({
	kuvaUploadAuth: {
		async resolve({ request }) {
			const principal = await authenticateUpload(request, readSessionTokenFromRequest(request));
			return {
				user: principal.user,
				apiKeyScopes: principal.scopes,
				uploadMethod: principal.method,
			};
		},
	},
});

function requireScope(scopes: readonly ApiKeyScope[], scope: ApiKeyScope): void {
	if (!scopes.includes(scope)) {
		throw forbidden(`This API key cannot ${scope === 'read' ? 'read the library' : scope}.`);
	}
}

function readSource(request: Request, authenticatedWithSession: boolean): UploadSource {
	const header = request.headers.get('x-kuva-source')?.trim().toLowerCase();
	if (header === 'sharex' || header === 'xerahs' || header === 'web' || header === 'api') {
		return header;
	}
	return authenticatedWithSession ? 'web' : 'api';
}

function readFolderId(request: Request): string | null {
	const value = request.headers.get('x-kuva-folder-id')?.trim();
	return value || null;
}

function readShareOptions(request: Request): {
	password?: string;
	deleteOnRead: boolean;
	previewDisabled: boolean;
	expiresAt: Date | undefined;
	maxDownloads?: number;
} {
	const rawPassword = request.headers.get('x-kuva-share-password');
	const password = rawPassword || undefined;
	if (password) validatePassword(password);
	const rawDelete = request.headers.get('x-kuva-delete-on-read')?.trim().toLowerCase();
	const rawNoPreview = request.headers.get('x-kuva-no-preview')?.trim().toLowerCase();
	const rawExpiry = request.headers.get('x-kuva-expires-at')?.trim();
	const rawMaxDownloads = request.headers.get('x-kuva-max-downloads')?.trim();
	let expiresAt: Date | undefined;
	if (rawExpiry) {
		const parsed = new Date(rawExpiry);
		if (Number.isNaN(parsed.getTime())) {
			throw new ApiError(
				422,
				'X-Kuva-Expires-At must be an ISO 8601 date and time.',
				'validation_error',
			);
		}
		if (parsed.getTime() <= Date.now()) {
			throw new ApiError(422, 'Expiry must be in the future.', 'validation_error');
		}
		expiresAt = parsed;
	}
	let maxDownloads: number | undefined;
	if (rawMaxDownloads) {
		if (!/^\d+$/.test(rawMaxDownloads)) {
			throw new ApiError(
				422,
				`X-Kuva-Max-Downloads must be an integer between 1 and ${MAX_DOWNLOAD_LIMIT}.`,
				'validation_error',
			);
		}
		const parsed = Number(rawMaxDownloads);
		if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_DOWNLOAD_LIMIT) {
			throw new ApiError(
				422,
				`X-Kuva-Max-Downloads must be an integer between 1 and ${MAX_DOWNLOAD_LIMIT}.`,
				'validation_error',
			);
		}
		maxDownloads = parsed;
	}
	return {
		password,
		deleteOnRead: rawDelete === '1' || rawDelete === 'true',
		previewDisabled: rawNoPreview === '1' || rawNoPreview === 'true',
		expiresAt,
		maxDownloads,
	};
}

function readUpdateExpiry(value: string | null | undefined): Date | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) {
		throw new ApiError(422, 'expiresAt must be an ISO 8601 date and time.', 'validation_error');
	}
	if (parsed.getTime() <= Date.now()) {
		throw new ApiError(422, 'Expiry must be in the future.', 'validation_error');
	}
	return parsed;
}

function assertUploadRate(
	deps: UploadRouteDeps,
	userId: string,
	set: { headers: Record<string, string | number> },
): void {
	const rate = deps.limiter.check(
		`upload:${userId}`,
		config.uploadRateLimit,
		config.uploadRateWindowMs,
	);
	if (!rate.allowed) {
		set.headers['retry-after'] = String(rate.retryAfterSeconds);
		throw new ApiError(429, 'Upload rate limit reached. Please slow down.', 'rate_limited');
	}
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

function assertFileSize(file: File): void {
	if (file.size === 0) throw new ApiError(422, 'The uploaded file is empty.', 'empty_file');
	if (file.size > config.maxFileSize) {
		throw new ApiError(
			413,
			`File is too large. Maximum size is ${Math.floor(config.maxFileSize / 1024 / 1024)} MiB.`,
			'file_too_large',
		);
	}
}

async function readTextPayload(request: Request): Promise<string> {
	const type = (request.headers.get('content-type') ?? '').toLowerCase();
	let text: string | undefined;

	if (type.includes('application/json')) {
		const data: unknown = await request.json().catch(() => null);
		if (isRecord(data) && typeof data.text === 'string') text = data.text;
	} else if (type.includes('form-urlencoded') || type.includes('multipart/form-data')) {
		const form = await request.formData().catch(() => null);
		const value = form?.get('text') ?? form?.get('content') ?? form?.get('input');
		if (typeof value === 'string') text = value;
	} else {
		text = await request.text();
	}

	if (text === undefined) {
		throw new ApiError(
			422,
			'Send the text as a raw body, a "text" JSON field, or a "text" form field.',
			'validation_error',
		);
	}

	const bytes = new TextEncoder().encode(text).byteLength;
	if (bytes === 0) throw new ApiError(422, 'Paste some text before uploading.', 'empty_file');
	if (bytes > MAX_TEXT_BYTES) {
		throw new ApiError(413, 'Text is too large. Maximum size is 1 MiB.', 'text_too_large');
	}
	return text;
}

async function readUrlPayload(request: Request): Promise<string> {
	const type = (request.headers.get('content-type') ?? '').toLowerCase();
	let url: string | undefined;

	if (type.includes('application/json')) {
		const data: unknown = await request.json().catch(() => null);
		if (isRecord(data) && typeof data.url === 'string') url = data.url;
	} else if (type.includes('form-urlencoded') || type.includes('multipart/form-data')) {
		const form = await request.formData().catch(() => null);
		const value = form?.get('url') ?? form?.get('input') ?? form?.get('link');
		if (typeof value === 'string') url = value;
	} else {
		url = await request.text();
	}

	const trimmed = url?.trim();
	if (!trimmed) {
		throw new ApiError(
			422,
			'Send the URL as a raw body, a "url" JSON field, or a "url" form field.',
			'validation_error',
		);
	}
	if (trimmed.length > MAX_URL_LENGTH) {
		throw new ApiError(413, 'That URL is too long.', 'url_too_long');
	}
	return trimmed;
}

const DELETION_MARK = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="106 106 300 300">
	<defs>
		<linearGradient id="kuva-deletion-logo-gradient" gradientUnits="userSpaceOnUse" x1="119" y1="119" x2="393" y2="393">
			<stop offset="0" stop-color="#d9ceff" />
			<stop offset="1" stop-color="#a48bfa" />
		</linearGradient>
		<mask id="kuva-deletion-logo-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
			<rect width="512" height="512" fill="#fff" />
			<circle cx="342" cy="170" r="42" fill="#000" />
		</mask>
	</defs>
	<circle cx="256" cy="256" r="122" fill="none" stroke="url(#kuva-deletion-logo-gradient)" stroke-width="30" mask="url(#kuva-deletion-logo-mask)" />
	<circle cx="256" cy="256" r="50" fill="url(#kuva-deletion-logo-gradient)" />
	<circle cx="342" cy="170" r="30" fill="#ffffff" />
</svg>`)}`;

function deletionPage(): Response {
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deleted · Kuva</title><style>
		:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1e1e2e;color:#cdd6f4;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter",sans-serif}
		main{text-align:center;padding:32px}h1{font-size:24px;letter-spacing:-.03em}mark{width:40px;height:40px;background:url("${DELETION_MARK}") center/contain no-repeat;display:block;margin:0 auto 18px}
		p{color:#a6adc8}a{color:#cba6f7}</style></head><body><main><mark aria-hidden="true"></mark><h1>Upload deleted</h1><p>The file and every link to it have been removed.</p><p><a href="${config.baseUrl}">Open Kuva</a></p></main></body></html>`,
		{
			status: 200,
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				'x-content-type-options': 'nosniff',
			},
		},
	);
}

export function createUploadRoutes(deps: UploadRouteDeps) {
	return new Elysia({ name: 'kuva-upload-routes' })
		.use(uploadAuthPlugin)
		.use(authPlugin)
		.get(
			'/api/uploads',
			async ({ user, query, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'read');
				return listUploads(user.id, {
					search: query.search,
					kind: query.kind,
					tag: query.tag,
					trash: query.trash,
					limit: query.limit,
					offset: query.offset,
				});
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'List uploads' },
				query: t.Object({
					search: t.Optional(t.String({ maxLength: 120 })),
					kind: t.Optional(
						t.Union([
							t.Literal('image'),
							t.Literal('file'),
							t.Literal('files'),
							t.Literal('text'),
							t.Literal('link'),
						]),
					),
					tag: t.Optional(t.String({ maxLength: 24 })),
					trash: t.Optional(t.Boolean()),
					limit: t.Optional(t.Number({ minimum: 1, maximum: MAX_UPLOAD_PAGE_SIZE })),
					offset: t.Optional(t.Number({ minimum: 0 })),
				}),
			},
		)
		.get(
			'/api/uploads/tags',
			async ({ user, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'read');
				return { tags: await listUploadTags(user.id) };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'List tags in the library' },
			},
		)
		.post(
			'/api/uploads/resumable',
			async ({ user, body, request, set, apiKeyScopes, uploadMethod }) => {
				requireScope(apiKeyScopes, 'upload');
				assertUploadRate(deps, user.id, set);
				const session = await createResumableUpload({
					user,
					kind: body.kind,
					originalName: body.name,
					mimeType: body.mimeType ?? 'application/octet-stream',
					sizeBytes: body.sizeBytes,
					source: readSource(request, uploadMethod === 'session'),
					folderId: readFolderId(request),
				});
				set.status = 201;
				return {
					id: session.id,
					offsetBytes: Number(session.offsetBytes),
					sizeBytes: Number(session.sizeBytes),
					chunkSize: RESUMABLE_UPLOAD_CHUNK_BYTES,
					expiresAt: session.expiresAt.toISOString(),
				};
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Start a resumable upload' },
				body: t.Object({
					name: t.String({ minLength: 1, maxLength: 255 }),
					kind: t.Union([t.Literal('image'), t.Literal('file')]),
					mimeType: t.Optional(t.String({ maxLength: 80 })),
					sizeBytes: t.Integer({ minimum: 1, maximum: config.maxFileSize }),
				}),
			},
		)
		.get(
			'/api/uploads/resumable/:id',
			async ({ user, params, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				const session = await getResumableUpload(params.id, user.id);
				return {
					id: session.id,
					offsetBytes: Number(session.offsetBytes),
					sizeBytes: Number(session.sizeBytes),
					chunkSize: RESUMABLE_UPLOAD_CHUNK_BYTES,
					expiresAt: session.expiresAt.toISOString(),
				};
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Get resumable upload progress' },
				params: t.Object({ id: t.String() }),
			},
		)
		.patch(
			'/api/uploads/resumable/:id',
			async ({ user, params, request, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				const rawOffset = request.headers.get('upload-offset')?.trim();
				if (!rawOffset || !/^\d+$/.test(rawOffset)) {
					throw new ApiError(
						422,
						'Upload-Offset must be a non-negative integer.',
						'invalid_upload_offset',
					);
				}
				const offset = Number(rawOffset);
				if (!Number.isSafeInteger(offset)) {
					throw new ApiError(422, 'Upload-Offset is too large.', 'invalid_upload_offset');
				}
				const contentLength = Number(request.headers.get('content-length') ?? NaN);
				if (Number.isFinite(contentLength) && contentLength > RESUMABLE_UPLOAD_CHUNK_BYTES) {
					throw new ApiError(413, 'Upload chunks are too large.', 'chunk_too_large');
				}
				const data = new Uint8Array(await request.arrayBuffer());
				const nextOffset = await appendResumableChunk(params.id, user.id, offset, data);
				return { offsetBytes: nextOffset };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Append a resumable upload chunk' },
				params: t.Object({ id: t.String() }),
				parse: 'none',
			},
		)
		.post(
			'/api/uploads/resumable/:id/complete',
			async ({ user, params, request, set, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				const result = await completeResumableUpload(
					params.id,
					user,
					readShareOptions(request),
					deps,
				);
				set.status = 201;
				return result;
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Finalize a resumable upload' },
				params: t.Object({ id: t.String() }),
				parse: 'none',
			},
		)
		.delete(
			'/api/uploads/resumable/:id',
			async ({ user, params, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				await abortResumableUpload(params.id, user.id);
				return { ok: true };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Abort a resumable upload' },
				params: t.Object({ id: t.String() }),
			},
		)
		.get(
			'/api/uploads/:id',
			async ({ user, params, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'read');
				const row = await findUploadById(params.id);
				if (!row) throw notFound('Upload not found.');
				if (user.role !== 'admin' && row.userId !== user.id) throw forbidden();
				return toUploadDTO(row, config.baseUrl);
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Get an upload' },
				params: t.Object({ id: t.String() }),
			},
		)
		.get(
			'/api/uploads/:id/analytics',
			async ({ user, params, apiKeyScopes, set }) => {
				requireScope(apiKeyScopes, 'read');
				const row = await findUploadById(params.id);
				if (!row) throw notFound('Upload not found.');
				if (user.role !== 'admin' && row.userId !== user.id) throw forbidden();
				set.headers['cache-control'] = 'private, no-store';
				return getShareAnalytics(row.id);
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Get delivery analytics for a share' },
				params: t.Object({ id: t.String() }),
			},
		)
		.get(
			'/api/uploads/:id/preview',
			async ({ user, params, request, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'read');
				const row = await findUploadById(params.id);
				if (!row || !row.deletedAt) throw notFound('Trashed upload not found.');
				if (user.role !== 'admin' && row.userId !== user.id) throw forbidden();
				if (row.status !== 'ready' || row.kind === 'link') {
					return new Response('Preview is not available.', { status: 404 });
				}
				if (row.passwordHash || row.deleteOnRead) {
					return new Response('Preview is locked.', { status: 401 });
				}

				const headers = {
					'cache-control': 'private, no-store',
					'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.originalName)}`,
					'content-security-policy': "default-src 'none'; sandbox",
					'x-content-type-options': 'nosniff',
				};

				if (row.kind === 'text') {
					return new Response(row.textContent ?? '', {
						headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' },
					});
				}

				if (row.kind === 'image' && new URL(request.url).searchParams.get('thumb') === '1') {
					const thumbnail = await readThumbnailFile(row.shortId);
					if (thumbnail) {
						return new Response(thumbnail, {
							headers: { ...headers, 'content-type': 'image/webp' },
						});
					}
				}

				const file = await readOriginalFile(row.shortId, row.extension);
				if (!file) return new Response('Preview is not available.', { status: 404 });
				return new Response(file, {
					headers: { ...headers, 'content-type': row.mimeType || 'application/octet-stream' },
				});
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Preview a trashed upload' },
				params: t.Object({ id: t.String() }),
			},
		)
		.patch(
			'/api/uploads/:id',
			async ({ user, params, body, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				return updateUpload(
					params.id,
					{
						name: body.name,
						favorite: body.favorite,
						shareDisabled: body.shareDisabled,
						previewDisabled: body.previewDisabled,
						expiresAt: readUpdateExpiry(body.expiresAt),
						sharePassword: body.sharePassword,
						currentSharePassword: body.currentSharePassword,
						maxDownloads: body.maxDownloads,
						tags: body.tags,
					},
					user,
					deps,
				);
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Update an upload and its share settings' },
				params: t.Object({ id: t.String() }),
				body: t.Object({
					name: t.Optional(t.String({ minLength: 1, maxLength: 180 })),
					favorite: t.Optional(t.Boolean()),
					shareDisabled: t.Optional(t.Boolean()),
					previewDisabled: t.Optional(t.Boolean()),
					expiresAt: t.Optional(t.Union([t.String({ maxLength: 64 }), t.Null()])),
					sharePassword: t.Optional(
						t.Union([t.String({ minLength: 8, maxLength: 200 }), t.Null()]),
					),
					currentSharePassword: t.Optional(t.String({ maxLength: 200 })),
					maxDownloads: t.Optional(
						t.Union([t.Integer({ minimum: 1, maximum: MAX_DOWNLOAD_LIMIT }), t.Null()]),
					),
					tags: t.Optional(t.Array(t.String({ maxLength: 24 }), { maxItems: 12 })),
				}),
			},
		)
		.delete(
			'/api/uploads/:id',
			async ({ user, params, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'delete');
				const deleted = await trashUploadForActor(params.id, user, deps);
				return { ok: true, id: deleted.id };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Move an upload to trash' },
				params: t.Object({ id: t.String() }),
			},
		)
		.post(
			'/api/uploads/:id/restore',
			async ({ user, params, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				const restored = await restoreUploadForActor(params.id, user, deps);
				return toUploadDTO(restored, config.baseUrl);
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Restore an upload from trash' },
				params: t.Object({ id: t.String() }),
			},
		)
		.delete(
			'/api/uploads/:id/permanent',
			async ({ user, params, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'delete');
				const deleted = await purgeUploadForActor(params.id, user, deps);
				return { ok: true, id: deleted.id };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Permanently delete a trashed upload' },
				params: t.Object({ id: t.String() }),
			},
		)
		.post(
			'/api/uploads/bulk-share',
			async ({ user, body, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'upload');
				if (
					body.shareDisabled === undefined &&
					body.previewDisabled === undefined &&
					body.expiresAt === undefined
				) {
					throw new ApiError(422, 'Choose a share setting to update.', 'validation_error');
				}
				const updated = [];
				for (const id of body.ids) {
					updated.push(
						await updateUpload(
							id,
							{
								shareDisabled: body.shareDisabled,
								previewDisabled: body.previewDisabled,
								expiresAt: readUpdateExpiry(body.expiresAt),
							},
							user,
							deps,
						),
					);
				}
				return { uploads: updated };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Update share settings for multiple uploads' },
				body: t.Object({
					ids: t.Array(t.String(), { minItems: 1, maxItems: MAX_BULK_DELETE }),
					shareDisabled: t.Optional(t.Boolean()),
					previewDisabled: t.Optional(t.Boolean()),
					expiresAt: t.Optional(t.Union([t.String({ maxLength: 64 }), t.Null()])),
				}),
			},
		)
		.post(
			'/api/uploads/bulk-delete',
			async ({ user, body, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'delete');
				const deleted = await trashUploadsForActor(body.ids, user, deps);
				return { deleted: deleted.length, ids: deleted.map((row) => row.id) };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Move multiple uploads to trash' },
				body: t.Object({
					ids: t.Array(t.String(), { minItems: 1, maxItems: MAX_BULK_DELETE }),
				}),
			},
		)
		.delete(
			'/api/uploads/trash',
			async ({ user, apiKeyScopes }) => {
				requireScope(apiKeyScopes, 'delete');
				const deleted = await emptyTrashForActor(user, deps);
				return { deleted: deleted.length };
			},
			{
				kuvaUploadAuth: true,
				detail: { tags: ['Uploads'], summary: 'Empty the trash' },
			},
		)
		.post(
			'/api/upload',
			async ({ body, request, set }) => {
				const principal = await authenticateUpload(request, readSessionTokenFromRequest(request));
				requireScope(principal.scopes, 'upload');
				assertUploadRate(deps, principal.user.id, set);

				const file = body.file;
				if (!(file instanceof File)) {
					throw new ApiError(
						422,
						'A multipart field named "file" is required.',
						'validation_error',
					);
				}
				assertFileSize(file);

				const buffer = new Uint8Array(await file.arrayBuffer());
				const detected = detectImageType(buffer);
				const share = readShareOptions(request);
				const folderId = readFolderId(request);
				const source = readSource(request, principal.method === 'session');
				const originalName = file.name || (detected ? `upload.${detected.extension}` : 'file.bin');
				const result = detected
					? await saveUpload(
							{
								user: principal.user,
								buffer,
								originalName,
								detected,
								source,
								folderId,
								...share,
							},
							deps,
						)
					: await saveFileUpload(
							{
								user: principal.user,
								buffer,
								originalName,
								mimeType: file.type || 'application/octet-stream',
								extension: extensionFromName(originalName),
								source,
								folderId,
								...share,
							},
							deps,
						);
				set.status = 201;
				return result;
			},
			{
				detail: { tags: ['Uploads'], summary: 'Upload an image or file' },
				body: t.Object({ file: t.File() }),
			},
		)
		.post(
			'/api/upload/file',
			async ({ body, request, set }) => {
				const principal = await authenticateUpload(request, readSessionTokenFromRequest(request));
				requireScope(principal.scopes, 'upload');
				assertUploadRate(deps, principal.user.id, set);

				const file = body.file;
				if (!(file instanceof File)) {
					throw new ApiError(
						422,
						'A multipart field named "file" is required.',
						'validation_error',
					);
				}
				assertFileSize(file);

				const originalName = file.name || 'file.bin';
				const share = readShareOptions(request);
				const folderId = readFolderId(request);
				const result = await saveFileUpload(
					{
						user: principal.user,
						buffer: new Uint8Array(await file.arrayBuffer()),
						originalName,
						mimeType: file.type || 'application/octet-stream',
						extension: extensionFromName(originalName),
						source: readSource(request, principal.method === 'session'),
						folderId,
						...share,
					},
					deps,
				);
				set.status = 201;
				return result;
			},
			{
				detail: { tags: ['Uploads'], summary: 'Upload a file' },
				body: t.Object({ file: t.File() }),
			},
		)
		.post(
			'/api/upload/text',
			async ({ request, set }) => {
				const principal = await authenticateUpload(request, readSessionTokenFromRequest(request));
				requireScope(principal.scopes, 'upload');
				assertUploadRate(deps, principal.user.id, set);

				const text = await readTextPayload(request);
				const share = readShareOptions(request);
				const folderId = readFolderId(request);
				const result = await saveTextUpload(
					{
						user: principal.user,
						text,
						source: readSource(request, principal.method === 'session'),
						folderId,
						...share,
					},
					deps,
				);
				set.status = 201;
				return result;
			},
			{ parse: 'none', detail: { tags: ['Uploads'], summary: 'Create a text paste' } },
		)
		.post(
			'/api/share',
			async ({ request, set }) => {
				const principal = await authenticateUpload(request, readSessionTokenFromRequest(request));
				requireScope(principal.scopes, 'upload');
				assertUploadRate(deps, principal.user.id, set);

				const share = readShareOptions(request);
				const folderId = readFolderId(request);
				const result = await saveLinkUpload(
					{
						user: principal.user,
						url: await readUrlPayload(request),
						source: readSource(request, principal.method === 'session'),
						folderId,
						...share,
					},
					deps,
				);
				set.status = 201;
				return result;
			},
			{ parse: 'none', detail: { tags: ['Links'], summary: 'Create a URL share link' } },
		)
		.delete(
			'/api/upload/:id',
			async ({ params, query, request }) => {
				if (query.token) {
					const deleted = await deleteUploadWithToken(params.id, query.token, deps);
					return { ok: true, id: deleted.id };
				}
				const session = await authenticateSession(readSessionTokenFromRequest(request));
				if (!session) {
					throw new ApiError(401, 'Provide a delete token or sign in.', 'unauthorized');
				}
				assertPasswordChangeComplete(session.user);
				const deleted = await trashUploadForActor(params.id, session.user, deps);
				return { ok: true, id: deleted.id };
			},
			{
				detail: { tags: ['Uploads'], summary: 'Delete an upload with a token' },
				params: t.Object({ id: t.String() }),
				query: t.Object({ token: t.Optional(t.String({ maxLength: 200 })) }),
			},
		)
		.get(
			'/api/upload/:id',
			async ({ params, query, request, set }) => {
				if (!query.token) {
					throw new ApiError(422, 'A delete token is required.', 'validation_error');
				}
				const deleted = await deleteUploadWithToken(params.id, query.token, deps);
				if (request.headers.get('accept')?.includes('text/html')) {
					return deletionPage();
				}
				set.status = 200;
				return { ok: true, id: deleted.id };
			},
			{
				detail: { tags: ['Uploads'], summary: 'Delete an upload by link' },
				params: t.Object({ id: t.String() }),
				query: t.Object({ token: t.String({ maxLength: 200 }) }),
			},
		);
}
