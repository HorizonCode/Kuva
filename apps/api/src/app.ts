import { cors } from '@elysiajs/cors';
import { swagger, type ElysiaSwaggerConfig } from '@elysiajs/swagger';
import { createEvent } from '@kuva/shared';
import { sql } from 'drizzle-orm';
import { Elysia } from 'elysia';
import { db } from '@kuva/lib';
import { kuvaDocsThemeConfig } from './docs-theme';
import { config } from '@kuva/lib';
import { ApiError } from './lib/errors';
import { RateLimiter } from './lib/rate-limit';
import { NotifyBridge, RealtimeHub } from '@kuva/realtime';
import { createRealtimeRoutes } from './realtime/ws';
import { createAdminRoutes } from './routes/admin';
import { createAuthRoutes } from './routes/auth';
import { createFolderRoutes } from './routes/folders';
import { createImageRoutes } from './routes/images';
import { createInstanceRoutes } from './routes/instance';
import { createKeyRoutes } from './routes/keys';
import { createSyncRoute } from './routes/sync';
import { createUploadRoutes } from './routes/uploads';
import { UploadReconciler } from './services/reconciliation';
import { SmartHealthMonitor } from './services/smart-health';
import { SystemStatsBroadcaster } from './services/stats';
import { ViewCounter } from './services/views';

const docsScalarConfig = {
	spec: { url: '/api/docs/json' },
	...kuvaDocsThemeConfig,
} as NonNullable<ElysiaSwaggerConfig['scalarConfig']>;

export function createApp() {
	const hub = new RealtimeHub(config.instanceId);
	const bridge = new NotifyBridge(
		(topics, event) => hub.deliverLocal(event, topics),
		config.instanceId,
		{ databaseUrl: config.databaseUrl, channel: config.notifyChannel },
	);
	hub.setBridge(bridge);

	const stats = new SystemStatsBroadcaster(hub);
	hub.onConnectionsChanged(() => stats.publishSoon());
	const reconciler = new UploadReconciler({ hub, stats });
	const views = new ViewCounter(hub);
	const limiter = new RateLimiter();
	const smart = new SmartHealthMonitor(config.smartCheckIntervalMs, undefined, (health) => {
		void hub
			.publishToAdmins(createEvent('system.smart', { smart: health }))
			.catch((error: unknown) => console.error('[kuva] failed to publish SMART health', error));
	});
	const deps = { hub, stats, limiter };

	const app = new Elysia({
		serve: {
			maxRequestBodySize: config.maxFileSize + 2 * 1024 * 1024,
		},
	})
		.use(
			cors({
				// Read the allowlist per request so an admin can change the public origin
				// without restarting the API. The plugin caches array entries otherwise.
				origin: (request: Request) => {
					const origin = request.headers.get('origin');
					return Boolean(origin && config.apiOrigins.includes(origin));
				},
				credentials: true,
				methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
				allowedHeaders: [
					'Content-Type',
					'Authorization',
					'X-API-Key',
					'X-Kuva-Source',
					'X-Kuva-Share-Password',
					'X-Kuva-Delete-On-Read',
					'X-Kuva-No-Preview',
					'X-Kuva-Expires-At',
					'X-Kuva-Max-Downloads',
					'X-Kuva-Folder-Id',
					'Upload-Offset',
				],
				exposeHeaders: ['Content-Disposition', 'Content-Range', 'Accept-Ranges', 'Retry-After'],
			}),
		)
		.use(
			swagger({
				path: '/api/docs',
				// The plugin strips the leading slash from its generated spec URL,
				// which breaks nested docs paths like /api/docs. Keep this absolute.
				scalarConfig: docsScalarConfig,
				documentation: {
					info: {
						title: 'Kuva API',
						version: '1.0.0',
						description:
							'Content hosting API for the Kuva web app, ShareX, XerahS and automation. Accepts images, files, text pastes and shared links; uploads use a session cookie or an X-API-Key header.',
					},
					tags: [
						{
							name: 'Auth',
							description: 'Sessions, invitation registration, sign-in and first-run setup',
						},
						{ name: 'Uploads', description: 'Images, files, text pastes and gallery management' },
						{ name: 'Links', description: 'URL share links and link pages' },
						{
							name: 'API keys',
							description: 'Personal keys and ShareX/XerahS uploader configuration',
						},
						{ name: 'Files', description: 'Public image, file, paste and share-page delivery' },
						{ name: 'Admin', description: 'Administrator-only user and system management' },
						{ name: 'Instance', description: 'Public instance branding and copy' },
						{ name: 'Realtime', description: 'Reconnect snapshots for live clients' },
						{ name: 'System', description: 'Health and service status' },
					],
				},
			}),
		)
		.get(
			'/api/health',
			async ({ set }) => {
				try {
					await db.execute(sql`select 1`);
					return {
						ok: true,
						database: true,
						uptimeSeconds: Math.floor(process.uptime()),
					};
				} catch {
					set.status = 503;
					return {
						ok: false,
						database: false,
						uptimeSeconds: Math.floor(process.uptime()),
					};
				}
			},
			{ detail: { tags: ['System'], summary: 'Health check' } },
		)
		.use(createAuthRoutes({ hub, limiter }))
		.use(createInstanceRoutes())
		.use(createKeyRoutes({ hub }))
		.use(createUploadRoutes(deps))
		.use(createFolderRoutes(deps))
		.use(createAdminRoutes({ hub, stats, smart }))
		.use(createSyncRoute({ hub }))
		.use(createImageRoutes({ views, ...deps }))
		.use(createRealtimeRoutes({ hub, stats }))
		.onError(({ code, error, set, request }) => {
			if (error instanceof ApiError) {
				set.status = error.status;
				return { error: error.code, message: error.message };
			}

			if (code === 'VALIDATION') {
				set.status = 422;
				return {
					error: 'validation_error',
					message: error instanceof Error ? error.message : 'Invalid request.',
				};
			}

			if (code === 'NOT_FOUND') {
				set.status = 404;
				return { error: 'not_found', message: 'Route not found.' };
			}

			if (code === 'PARSE') {
				set.status = 400;
				return { error: 'invalid_request', message: 'The request could not be parsed.' };
			}

			console.error(
				`[kuva] unhandled error on ${request.method} ${new URL(request.url).pathname}`,
				error,
			);
			set.status = 500;
			return {
				error: 'internal_error',
				message: 'Something went wrong. Please try again.',
			};
		});

	return { app, hub, bridge, stats, reconciler, views, limiter, smart };
}

export type KuvaRuntime = ReturnType<typeof createApp>;
export type App = ReturnType<typeof createApp>['app'];
