import {
	API_KEY_SCOPES,
	MAX_API_KEYS_PER_USER,
	SHAREX_TYPES,
	createEvent,
	type ApiKeyScope,
	type ApiKeyCreateResponse,
	type SharexConfig,
	type SharexResponse,
	type SharexType,
} from '@kuva/shared';
import { and, count, eq, gt, isNull, or } from 'drizzle-orm';
import { Elysia, t } from 'elysia';
import { db } from '@kuva/lib';
import { apiKeys } from '@kuva/lib';
import { config } from '@kuva/lib';
import { createApiKey } from '../lib/auth';
import { toApiKeyDTO } from '../lib/dto';
import { ApiError } from '../lib/errors';
import { authPlugin } from '../realtime/auth';
import { assertFolderAccess } from '../services/folders';
import type { RealtimeHub } from '@kuva/realtime';

export interface KeyRouteDeps {
	hub: RealtimeHub;
}

interface SharexPreset {
	name: string;
	destination: string;
	path: string;
	body: 'MultipartFormData' | 'FormURLEncoded';
	arguments?: Record<string, string>;
	fileFormName?: string;
	thumbnail?: boolean;
}

type UploaderClient = 'sharex' | 'xerahs';

const SHAREX_PRESETS: Record<SharexType, SharexPreset> = {
	image: {
		name: 'Kuva — Screenshots',
		destination: 'ImageUploader',
		path: '/api/upload',
		body: 'MultipartFormData',
		fileFormName: 'file',
		thumbnail: true,
	},
	file: {
		name: 'Kuva — Files',
		destination: 'FileUploader',
		path: '/api/upload/file',
		body: 'MultipartFormData',
		fileFormName: 'file',
	},
	text: {
		name: 'Kuva — Text',
		destination: 'TextUploader',
		path: '/api/upload/text',
		body: 'FormURLEncoded',
		arguments: { text: '{input}' },
	},
	url: {
		name: 'Kuva — Link sharing',
		destination: 'URLSharingService',
		path: '/api/share',
		body: 'FormURLEncoded',
		arguments: { url: '{input}' },
	},
};

async function activeKeyCount(userId: string): Promise<number> {
	const [row] = await db
		.select({ count: count() })
		.from(apiKeys)
		.where(
			and(
				eq(apiKeys.userId, userId),
				isNull(apiKeys.revokedAt),
				or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date())),
			),
		);
	return Number(row?.count ?? 0);
}

async function assertKeyBudget(userId: string): Promise<void> {
	if ((await activeKeyCount(userId)) >= MAX_API_KEYS_PER_USER) {
		throw new ApiError(
			409,
			`You already have ${MAX_API_KEYS_PER_USER} active API keys. Revoke one before creating another.`,
			'key_limit',
		);
	}
}

function uploaderName(type: SharexType, client: UploaderClient): string {
	const preset = SHAREX_PRESETS[type];
	return client === 'xerahs' ? preset.name.replace('Kuva — ', 'Kuva — XerahS ') : preset.name;
}

function buildConfig(
	type: SharexType,
	secret: string,
	client: UploaderClient,
	folderId?: string,
): SharexConfig {
	const preset = SHAREX_PRESETS[type];
	const headers: Record<string, string> = {
		'X-API-Key': secret,
		'X-Kuva-Source': client,
	};
	if (folderId) headers['X-Kuva-Folder-Id'] = folderId;
	const sharexConfig: SharexConfig = {
		Version: '17.0.0',
		Name: uploaderName(type, client),
		DestinationType: preset.destination,
		RequestMethod: 'POST',
		RequestURL: `${config.baseUrl}${preset.path}`,
		Headers: headers,
		Body: preset.body,
		ResponseType: 'JSON',
		URL: '{json:url}',
		DeletionURL: '{json:deletionUrl}',
		ErrorMessage: '{json:message}',
	};

	if (preset.fileFormName) sharexConfig.FileFormName = preset.fileFormName;
	if (preset.arguments) sharexConfig.Arguments = preset.arguments;
	if (preset.thumbnail) sharexConfig.ThumbnailURL = '{json:thumbnailUrl}';

	return sharexConfig;
}

async function createUploaderConfig(
	client: UploaderClient,
	type: SharexType,
	folderId: string | undefined,
	user: { id: string },
	deps: KeyRouteDeps,
): Promise<SharexResponse> {
	if (folderId) await assertFolderAccess(user.id, folderId);
	await assertKeyBudget(user.id);
	const created = await createApiKey(user.id, uploaderName(type, client).slice(0, 64), {
		scopes: ['upload', 'delete'],
	});
	await deps.hub.publishToUser(
		user.id,
		createEvent('apikey.created', { apiKey: toApiKeyDTO(created.row) }),
	);
	return {
		type,
		config: buildConfig(type, created.secret, client, folderId),
		apiKeyPrefix: created.row.prefix,
	};
}

export function createKeyRoutes(deps: KeyRouteDeps) {
	return new Elysia({ name: 'kuva-key-routes' })
		.use(authPlugin)
		.get(
			'/api/keys',
			async ({ user }) => {
				const rows = await db
					.select()
					.from(apiKeys)
					.where(and(eq(apiKeys.userId, user.id), isNull(apiKeys.revokedAt)));
				return { apiKeys: rows.map(toApiKeyDTO) };
			},
			{ kuvaAuth: true, detail: { tags: ['API keys'], summary: 'List API keys' } },
		)
		.post(
			'/api/keys',
			async ({ user, body, set }) => {
				await assertKeyBudget(user.id);
				const scopes = body.scopes?.length ? [...new Set(body.scopes)] : [...API_KEY_SCOPES];
				if (scopes.length === 0) {
					throw new ApiError(422, 'Choose at least one API key scope.', 'validation_error');
				}
				const expiresAt = body.expiresInDays
					? new Date(Date.now() + body.expiresInDays * 86_400_000)
					: null;
				const created = await createApiKey(user.id, body.name ?? 'API key', {
					scopes: scopes as ApiKeyScope[],
					expiresAt,
				});
				await deps.hub.publishToUser(
					user.id,
					createEvent('apikey.created', { apiKey: toApiKeyDTO(created.row) }),
				);
				set.status = 201;
				const response: ApiKeyCreateResponse = {
					apiKey: toApiKeyDTO(created.row),
					secret: created.secret,
				};
				return response;
			},
			{
				kuvaAuth: true,
				detail: { tags: ['API keys'], summary: 'Create an API key' },
				body: t.Object({
					name: t.Optional(t.String({ maxLength: 64 })),
					scopes: t.Optional(
						t.Array(t.Union(API_KEY_SCOPES.map((scope) => t.Literal(scope))), {
							minItems: 1,
							maxItems: API_KEY_SCOPES.length,
						}),
					),
					expiresInDays: t.Optional(t.Integer({ minimum: 1, maximum: 365 })),
				}),
			},
		)
		.delete(
			'/api/keys/:id',
			async ({ user, params }) => {
				const [row] = await db
					.update(apiKeys)
					.set({ revokedAt: new Date() })
					.where(
						and(eq(apiKeys.id, params.id), eq(apiKeys.userId, user.id), isNull(apiKeys.revokedAt)),
					)
					.returning();
				if (!row) throw new ApiError(404, 'API key not found.', 'not_found');
				await deps.hub.publishToUser(user.id, createEvent('apikey.revoked', { id: row.id }));
				return { ok: true };
			},
			{
				kuvaAuth: true,
				detail: { tags: ['API keys'], summary: 'Revoke an API key' },
				params: t.Object({ id: t.String() }),
			},
		)
		.post(
			'/api/sharex',
			async ({ user, body, set }) => {
				const type = body?.type ?? 'image';
				set.status = 201;
				return createUploaderConfig('sharex', type, body?.folderId, user, deps);
			},
			{
				kuvaAuth: true,
				detail: { tags: ['API keys'], summary: 'Create a ShareX configuration' },
				body: t.Optional(
					t.Object({
						type: t.Optional(
							t.Union([t.Literal('image'), t.Literal('file'), t.Literal('text'), t.Literal('url')]),
						),
						folderId: t.Optional(t.String({ maxLength: 64 })),
					}),
				),
			},
		)
		.post(
			'/api/xerahs',
			async ({ user, body, set }) => {
				const type = body?.type ?? 'image';
				set.status = 201;
				return createUploaderConfig('xerahs', type, body?.folderId, user, deps);
			},
			{
				kuvaAuth: true,
				detail: { tags: ['API keys'], summary: 'Create an XerahS configuration' },
				body: t.Optional(
					t.Object({
						type: t.Optional(
							t.Union([t.Literal('image'), t.Literal('file'), t.Literal('text'), t.Literal('url')]),
						),
						folderId: t.Optional(t.String({ maxLength: 64 })),
					}),
				),
			},
		);
}

export { SHAREX_PRESETS, SHAREX_TYPES };
