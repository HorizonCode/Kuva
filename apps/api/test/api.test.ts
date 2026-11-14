import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	spyOn,
	test,
} from 'bun:test';
import { rm } from 'node:fs/promises';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import type {
	CaptchaChallenge,
	CaptchaProof,
	CaptchaPurpose,
	CaptchaSignals,
	CaptchaVisualAnswer,
} from '@kuva/captcha';
import { CAPTCHA_MIN_CHALLENGE_AGE_MS } from '@kuva/captcha';
import { solveCaptchaChallenge, solveCaptchaWasm } from '@kuva/captcha/browser';
import { and, eq, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type {
	AdminActivityCountsResponse,
	AdminActivityResponse,
	AdminSystemDTO,
	AdminUserDTO,
	ApiKeyCreateResponse,
	AuthResponse,
	FolderContentsResponse,
	FolderDTO,
	InstanceSettingsDTO,
	InvitationCreateResponse,
	InvitationListResponse,
	PublicFolderDTO,
	PublicShareDTO,
	RealtimeEvent,
	SessionDTO,
	SharexResponse,
	UploadDTO,
	UploadListResponse,
	UploadResponse,
} from '@kuva/shared';
import { DEFAULT_INSTANCE_SETTINGS, isRealtimeEvent } from '@kuva/shared';
import { createApp } from '../src/app';
import { importFontsource, previewFontsource, searchFontsource } from '../src/services/fontsource';
import {
	apiKeys,
	clearInvitations,
	closeDatabase,
	closeInvitationStore,
	config,
	db,
	ensureStorage,
	instanceSettings,
	readInstanceFont,
	readOriginalFile,
	readRetainedSource,
	readThumbnailFile,
	sweepExpiredUploads,
	sweepRetainedUploadSources,
	sweepStaleProcessingUploads,
	sweepUploadDeletionTombstones,
	sweepUploadFileDeletions,
	uploadDeletionTombstones,
	uploadEvents,
	uploadFileDeletions,
	uploads,
	users,
	writeInstanceFont,
} from '@kuva/lib';
import { createApiKey, hashPassword } from '../src/lib/auth';

const sockets = new Set<WebSocket>();
let runtime: ReturnType<typeof createApp>;
let baseUrl = '';

function restoreTestBaseUrl(): void {
	config.baseUrl = baseUrl;
	config.webOrigin = baseUrl;
	config.cookieSecure = false;
	config.apiOrigins.splice(
		0,
		config.apiOrigins.length,
		baseUrl,
		'http://localhost:5173',
		'http://127.0.0.1:5173',
		'http://127.0.0.1:3001',
	);
}

const humanSignals: CaptchaSignals = {
	canvas: true,
	webgl: true,
	environment: true,
	webdriver: false,
	headless: false,
	interacted: true,
	pointerMoves: 12,
	pointerDowns: 1,
	keyPresses: 0,
	elapsedMs: 1500,
	cores: 8,
	memoryGb: 8,
	touch: false,
};

function captchaVisualAnswer(challenge: CaptchaChallenge): CaptchaVisualAnswer {
	const [encoded] = challenge.token.split('.');
	if (!encoded) throw new Error('Malformed captcha token');
	const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
		visual?: CaptchaVisualAnswer;
	};
	if (!payload.visual) throw new Error('Captcha challenge has no visual target');
	return payload.visual;
}

async function captchaProof(
	purpose: CaptchaPurpose = 'login',
	options: { signals?: CaptchaSignals; withVisual?: boolean } = {},
): Promise<CaptchaProof> {
	const response = await fetch(`${baseUrl}/api/auth/captcha?purpose=${purpose}`);
	if (!response.ok) {
		throw new Error(`Captcha challenge failed: ${response.status} ${await response.text()}`);
	}
	const challenge = (await response.json()) as CaptchaChallenge;
	await Bun.sleep(CAPTCHA_MIN_CHALLENGE_AGE_MS);
	const captchaNonce = await solveCaptchaChallenge(challenge);
	const wasmProof = await solveCaptchaWasm(challenge);
	const visualAnswer = options.withVisual ? captchaVisualAnswer(challenge) : undefined;
	return {
		captchaToken: challenge.token,
		captchaNonce,
		wasmProof,
		signals: options.signals ?? humanSignals,
		...(visualAnswer ? { visualAnswer } : {}),
	};
}

async function createUser(
	username: string,
	role: 'admin' | 'user' = 'user',
): Promise<{ id: string; secret: string; password: string }> {
	const password = 'kuva-test-password';
	const passwordHash = await hashPassword(password);
	const [user] = await db
		.insert(users)
		.values({ username, passwordHash, role, quotaBytes: 5 * 1024 * 1024 * 1024 })
		.returning();
	if (!user) throw new Error('Could not create test user');
	const { secret } = await createApiKey(user.id, 'Test key');
	return { id: user.id, secret, password };
}

async function login(
	username: string,
	password: string,
	headers: Record<string, string> = {},
): Promise<string> {
	const captcha = await captchaProof();
	const response = await fetch(`${baseUrl}/api/auth/login`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: JSON.stringify({ username, password, ...captcha }),
	});
	if (!response.ok) throw new Error(`Login failed: ${response.status} ${await response.text()}`);
	const cookie = response.headers.get('set-cookie')?.split(';')[0];
	if (!cookie) throw new Error('Login did not set a session cookie');
	return cookie;
}

type BunWebSocketConstructor = new (
	url: string,
	options?: { headers?: Record<string, string> },
) => WebSocket;
const BunWebSocket = WebSocket as unknown as BunWebSocketConstructor;

async function connectWebSocket(cookie?: string): Promise<WebSocket> {
	const socket = new BunWebSocket(`${baseUrl.replace('http', 'ws')}/api/ws`, {
		headers: cookie ? { Cookie: cookie } : {},
	});
	sockets.add(socket);
	return await new Promise<WebSocket>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('WebSocket did not open in time')), 4000);
		socket.onopen = () => {
			clearTimeout(timer);
			resolve(socket);
		};
		socket.onerror = () => {
			clearTimeout(timer);
			reject(new Error('WebSocket connection errored'));
		};
		socket.onclose = (event) => {
			clearTimeout(timer);
			reject(new Error(`WebSocket closed before opening (${event.code})`));
		};
	});
}

async function websocketOutcome(cookie?: string): Promise<'open' | 'closed' | 'error'> {
	const socket = new BunWebSocket(`${baseUrl.replace('http', 'ws')}/api/ws`, {
		headers: cookie ? { Cookie: cookie } : {},
	});
	sockets.add(socket);
	return await new Promise<'open' | 'closed' | 'error'>((resolve) => {
		const timer = setTimeout(() => resolve('open'), 3000);
		socket.onopen = () => {
			clearTimeout(timer);
			resolve('open');
		};
		socket.onerror = () => {
			clearTimeout(timer);
			resolve('error');
		};
		socket.onclose = () => {
			clearTimeout(timer);
			resolve('closed');
		};
	});
}

function parseMessage(value: unknown): unknown {
	if (typeof value !== 'string') return value;
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

function waitForEvent(
	socket: WebSocket,
	predicate: (event: RealtimeEvent) => boolean,
	timeoutMs = 8000,
): Promise<RealtimeEvent> {
	return new Promise<RealtimeEvent>((resolve, reject) => {
		const timer = setTimeout(() => {
			socket.removeEventListener('message', onMessage);
			reject(new Error('Timed out waiting for a realtime event'));
		}, timeoutMs);
		const onMessage = (event: MessageEvent): void => {
			const parsed = parseMessage(event.data);
			if (!isRealtimeEvent(parsed) || !predicate(parsed)) return;
			clearTimeout(timer);
			socket.removeEventListener('message', onMessage);
			resolve(parsed);
		};
		socket.addEventListener('message', onMessage as EventListener);
	});
}

async function upload(
	secret: string,
	file: { buffer: Uint8Array; name: string; type: string },
	headers: Record<string, string> = {},
): Promise<Response> {
	const form = new FormData();
	form.append(
		'file',
		new File([file.buffer as unknown as BlobPart], file.name, { type: file.type }),
	);
	return fetch(`${baseUrl}/api/upload`, {
		method: 'POST',
		headers: { 'X-API-Key': secret, 'X-Kuva-Source': 'sharex', ...headers },
		body: form,
	});
}

async function uploadFile(
	secret: string,
	name: string,
	content: string,
	headers: Record<string, string> = {},
): Promise<Response> {
	const form = new FormData();
	form.append('file', new File([content as unknown as BlobPart], name, { type: 'text/plain' }));
	return fetch(`${baseUrl}/api/upload/file`, {
		method: 'POST',
		headers: { 'X-API-Key': secret, 'X-Kuva-Source': 'sharex', ...headers },
		body: form,
	});
}

async function uploadText(
	secret: string,
	text: string,
	headers: Record<string, string> = {},
): Promise<Response> {
	return fetch(`${baseUrl}/api/upload/text`, {
		method: 'POST',
		headers: {
			'X-API-Key': secret,
			'X-Kuva-Source': 'sharex',
			'content-type': 'text/plain',
			...headers,
		},
		body: text,
	});
}

async function patchUpload(
	secret: string,
	id: string,
	body: Record<string, unknown>,
): Promise<Response> {
	return fetch(`${baseUrl}/api/uploads/${id}`, {
		method: 'PATCH',
		headers: { 'X-API-Key': secret, 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
}

const SHARE_PASSWORD = 'correct horse battery';

async function unlockShare(
	shortId: string,
	password: string,
): Promise<{ response: Response; cookie: string | null }> {
	const response = await fetch(`${baseUrl}/api/shares/${shortId}/unlock`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ password, next: `/i/${shortId}` }),
		redirect: 'manual',
	});
	const setCookie = response.headers.get('set-cookie');
	return { response, cookie: setCookie ? (setCookie.split(';')[0] ?? null) : null };
}

async function pngFixture(): Promise<Uint8Array> {
	const buffer = await sharp({
		create: {
			width: 40,
			height: 28,
			channels: 4,
			background: { r: 203, g: 166, b: 247, alpha: 1 },
		},
	})
		.png()
		.toBuffer();
	return new Uint8Array(buffer);
}

const SVG_FIXTURE = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">
	<rect width="120" height="80" rx="12" fill="#cba6f7" />
	<circle cx="60" cy="40" r="22" fill="#11111b" />
</svg>`;

function svgFixture(): Uint8Array {
	return new TextEncoder().encode(SVG_FIXTURE);
}

beforeAll(async () => {
	await ensureStorage();
	runtime = createApp();
	await runtime.bridge.start();
	runtime.app.listen({ port: 0, hostname: '127.0.0.1' });
	const server = runtime.app.server;
	if (!server) throw new Error('Test server did not start');
	runtime.hub.attachServer(server);
	runtime.hub.startHeartbeat();
	runtime.stats.start();
	baseUrl = `http://127.0.0.1:${server.port}`;
	restoreTestBaseUrl();
}, 20_000);

beforeEach(async () => {
	restoreTestBaseUrl();
	await db.delete(instanceSettings);
	await db.delete(uploadDeletionTombstones);
	await db.delete(uploadFileDeletions);
	await db.execute(sql`TRUNCATE TABLE users RESTART IDENTITY CASCADE`);
	await clearInvitations();
	await rm(config.storagePath, { recursive: true, force: true });
	await ensureStorage();
});

afterEach(() => {
	for (const socket of sockets) {
		try {
			socket.close();
		} catch {
			// Already closed.
		}
	}
	sockets.clear();
});

afterAll(async () => {
	runtime.stats.stop();
	runtime.reconciler.stop();
	runtime.smart.stop();
	await runtime.views.stop();
	runtime.hub.stop();
	await runtime.app.stop();
	runtime.limiter.stop();
	await runtime.bridge.stop();
	await closeInvitationStore();
	await closeDatabase();
	await rm(config.storagePath, { recursive: true, force: true });
}, 20_000);

describe('uploads', () => {
	test('accepts an authenticated API-key upload and returns a ready image', async () => {
		const user = await createUser('uploader');
		const response = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'gradient.png',
			type: 'image/png',
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.status).toBe('ready');
		expect(body.upload.shortId).toHaveLength(7);
		expect(body.upload.name).toBe('gradient.png');
		expect(body.upload.mimeType).toBe('image/png');
		expect(body.upload.width).toBe(40);
		expect(body.upload.height).toBe(28);
		expect(body.upload.source).toBe('sharex');
		expect(body.upload.url).toContain(`/i/${body.upload.shortId}`);
		expect(body.upload.thumbnailUrl).toContain(`/t/${body.upload.shortId}`);
		expect(body.url).toBe(body.upload.url);
		expect(body.thumbnailUrl).toBe(body.upload.thumbnailUrl);
		expect(body.deletionUrl).toContain(`token=${body.deleteToken}`);
		expect(body.deleteToken.length).toBeGreaterThan(20);

		const raw = await fetch(body.upload.rawUrl);
		expect(raw.status).toBe(200);
		expect(raw.headers.get('content-type')).toBe('image/png');
	}, 15_000);

	test('keeps a committed ready upload successful when completion publishing fails', async () => {
		const user = await createUser('publish-failure');
		const originalPublishToAdmins = runtime.hub.publishToAdmins.bind(runtime.hub);
		const consoleError = spyOn(console, 'error').mockImplementation(() => {});
		const publishToAdmins = spyOn(runtime.hub, 'publishToAdmins').mockImplementation(
			async (event) => {
				if (event.type === 'upload.processed') throw new Error('realtime unavailable');
				return originalPublishToAdmins(event);
			},
		);

		try {
			const imageResponse = await upload(user.secret, {
				buffer: await pngFixture(),
				name: 'completion-publish.png',
				type: 'image/png',
			});
			expect(imageResponse.status).toBe(201);
			const imageBody = (await imageResponse.json()) as UploadResponse;
			expect(imageBody.upload.status).toBe('ready');
			const [imageRow] = await db
				.select({ status: uploads.status })
				.from(uploads)
				.where(eq(uploads.id, imageBody.upload.id));
			expect(imageRow?.status).toBe('ready');

			const fileResponse = await upload(user.secret, {
				buffer: new TextEncoder().encode('completion publish failure'),
				name: 'completion-publish.txt',
				type: 'text/plain',
			});
			expect(fileResponse.status).toBe(201);
			const fileBody = (await fileResponse.json()) as UploadResponse;
			expect(fileBody.upload.status).toBe('ready');
			const [fileRow] = await db
				.select({ status: uploads.status })
				.from(uploads)
				.where(eq(uploads.id, fileBody.upload.id));
			expect(fileRow?.status).toBe('ready');

			expect(
				consoleError.mock.calls.some(([message]) =>
					String(message).includes('failed to publish upload completion'),
				),
			).toBe(true);
		} finally {
			publishToAdmins.mockRestore();
			consoleError.mockRestore();
		}
	}, 20_000);

	test('accepts an SVG image, rasterises its thumbnail and serves it safely', async () => {
		const user = await createUser('svg-uploader');
		const response = await upload(user.secret, {
			buffer: svgFixture(),
			name: 'mark.svg',
			type: 'image/svg+xml',
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.status).toBe('ready');
		expect(body.upload.mimeType).toBe('image/svg+xml');
		expect(body.upload.extension).toBe('svg');
		expect(body.upload.width).toBe(120);
		expect(body.upload.height).toBe(80);
		expect(body.upload.thumbnailUrl).toContain(`/t/${body.upload.shortId}`);

		const raw = await fetch(body.upload.rawUrl);
		expect(raw.status).toBe(200);
		expect(raw.headers.get('content-type')).toBe('image/svg+xml');
		expect(raw.headers.get('content-security-policy')).toContain('sandbox');
		expect(await raw.text()).toBe(SVG_FIXTURE);

		const thumbnail = await fetch(body.upload.thumbnailUrl ?? '');
		expect(thumbnail.status).toBe(200);
		expect(thumbnail.headers.get('content-type')).toBe('image/webp');
		const metadata = await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata();
		expect(metadata.format).toBe('webp');
		expect(metadata.width).toBe(120);
		expect(metadata.height).toBe(80);
	}, 15_000);

	test('stores an SVG document with a DOCTYPE declaration as a regular file', async () => {
		const user = await createUser('svg-doctype');
		const response = await upload(user.secret, {
			buffer: new TextEncoder().encode(
				'<?xml version="1.0"?><!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
			),
			name: 'unsafe.svg',
			type: 'image/svg+xml',
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.kind).toBe('file');
		expect(body.upload.url).toContain(`/f/${body.upload.shortId}`);

		const raw = await fetch(body.upload.rawUrl);
		expect(raw.status).toBe(200);
		expect(raw.headers.get('content-security-policy')).toContain('sandbox');
	}, 15_000);

	test('serves an Open Graph preview page to Discordbot', async () => {
		const user = await createUser('ogbot');
		const response = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'gradient.png',
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;

		const page = await fetch(body.upload.url, {
			headers: {
				accept: '*/*',
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(page.status).toBe(200);
		expect(page.headers.get('content-type')).toContain('text/html');
		expect(page.headers.get('vary')).toContain('User-Agent');

		const html = await page.text();
		expect(html).toContain('<meta property="og:title" content="gradient.png">');
		expect(html).toContain(`<meta property="og:image" content="${body.upload.rawUrl}">`);
		expect(html).toContain('<meta property="og:image:width" content="40">');
		expect(html).toContain('<meta property="og:image:height" content="28">');
		expect(html).toContain('<meta property="og:image:alt" content="gradient.png">');
		expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
		expect(html).toContain('<meta name="twitter:image:alt" content="gradient.png">');
		expect(html).toContain(`<meta property="og:url" content="${body.upload.url}">`);
		expect(html.match(/rel="canonical"/g)?.length).toBe(1);
		expect(html).toContain(`<link rel="canonical" href="${body.upload.url}">`);
		expect(html).toContain('<meta property="og:image:type" content="image/png">');

		const direct = await fetch(body.upload.url, { headers: { accept: 'image/png' } });
		expect(direct.status).toBe(200);
		expect(direct.headers.get('content-type')).toBe('image/png');

		const nonCrawler = await fetch(body.upload.url, {
			headers: { accept: '*/*', 'user-agent': 'curl/8.0' },
		});
		expect(nonCrawler.status).toBe(200);
		expect(nonCrawler.headers.get('content-type')).toBe('image/png');

		const forcedRaw = await fetch(`${body.upload.url}?raw=1`, {
			headers: {
				accept: 'text/html',
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(forcedRaw.status).toBe(200);
		expect(forcedRaw.headers.get('content-type')).toBe('image/png');
	}, 15_000);

	test('stores a non-image sent to the image endpoint as a regular file', async () => {
		const user = await createUser('spoofer');
		const content = 'this is definitely not an image';
		const response = await upload(user.secret, {
			buffer: new TextEncoder().encode(content),
			name: 'innocent.png',
			type: 'image/png',
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.kind).toBe('file');
		expect(body.upload.url).toContain(`/f/${body.upload.shortId}`);

		const raw = await fetch(body.upload.rawUrl);
		expect(raw.status).toBe(200);
		expect(await raw.text()).toBe(content);
	}, 15_000);
});

describe('virus scanning', () => {
	const originalClamav = {
		enabled: config.clamavEnabled,
		host: config.clamavHost,
		port: config.clamavPort,
	};
	let clamav: ReturnType<typeof createServer>;
	let clamavPort = 0;
	let reply = 'stream: OK\0';

	beforeAll(async () => {
		clamav = createServer((socket: Socket) => {
			let received = Buffer.alloc(0);
			socket.on('data', (chunk) => {
				const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
				received = Buffer.concat([received, bytes]);
				if (received.length < 10 || received.subarray(0, 10).toString('utf8') !== 'zINSTREAM\0') {
					return;
				}
				let offset = 10;
				while (received.length >= offset + 4) {
					const length = received.readUInt32BE(offset);
					offset += 4;
					if (length === 0) {
						socket.end(reply);
						return;
					}
					if (received.length < offset + length) return;
					offset += length;
				}
			});
		});
		await new Promise<void>((resolve) => clamav.listen(0, '127.0.0.1', resolve));
		clamavPort = (clamav.address() as AddressInfo).port;
	});

	beforeEach(() => {
		config.clamavHost = '127.0.0.1';
		config.clamavPort = clamavPort;
	});

	afterEach(() => {
		config.clamavEnabled = originalClamav.enabled;
		config.clamavHost = originalClamav.host;
		config.clamavPort = originalClamav.port;
		reply = 'stream: OK\0';
	});

	afterAll(async () => {
		await new Promise<void>((resolve) => clamav.close(() => resolve()));
	});

	async function uploadPng(username: string): Promise<UploadResponse> {
		const user = await createUser(username);
		const response = await upload(user.secret, {
			buffer: await pngFixture(),
			name: `${username}.png`,
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		return (await response.json()) as UploadResponse;
	}

	async function imagePage(shortId: string): Promise<string> {
		const response = await fetch(`${baseUrl}/i/${shortId}`, {
			headers: { accept: 'text/html' },
		});
		expect(response.status).toBe(200);
		return response.text();
	}

	test('records an unscanned upload and shows the could-not-check notice', async () => {
		config.clamavEnabled = false;
		const body = await uploadPng('scan-unscanned');
		expect(body.upload.scanStatus).toBe('unscanned');

		const share = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`);
		expect(share.status).toBe(200);
		expect(((await share.json()) as PublicShareDTO).scanStatus).toBe('unscanned');

		expect(await imagePage(body.upload.shortId)).toContain(
			'could not be checked for malicious content',
		);
	}, 15_000);

	test('records a clean upload and shows the scanned notice', async () => {
		config.clamavEnabled = true;
		reply = 'stream: OK\0';
		const body = await uploadPng('scan-clean');
		expect(body.upload.scanStatus).toBe('clean');

		const share = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`);
		expect(share.status).toBe(200);
		expect(((await share.json()) as PublicShareDTO).scanStatus).toBe('clean');

		expect(await imagePage(body.upload.shortId)).toContain('Scanned for malicious content');
	}, 15_000);

	test('quarantines an infected upload and keeps it off public links', async () => {
		config.clamavEnabled = true;
		reply = 'stream: Eicar-Test-Signature FOUND\0';
		const user = await createUser('scan-infected');
		const source = await pngFixture();
		const response = await upload(user.secret, {
			buffer: source,
			name: 'infected.png',
			type: 'image/png',
		});
		expect(response.status).toBe(422);
		expect(await response.text()).toContain('blocked by the virus scanner');

		const [row] = await db
			.select()
			.from(uploads)
			.where(and(eq(uploads.userId, user.id), eq(uploads.originalName, 'infected.png')))
			.limit(1);
		if (!row) throw new Error('Quarantined upload row was not created');
		expect(row.status).toBe('quarantined');
		expect(row.scanStatus).toBe('infected');
		expect(row.failureCode).toBe('virus_detected');
		expect(Number(row.sizeBytes)).toBe(source.byteLength);
		expect(row.retainedUntil).not.toBeNull();
		expect(await readRetainedSource(row.shortId)).not.toBeNull();

		const [storedUser] = await db
			.select({ storageUsedBytes: users.storageUsedBytes })
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);
		expect(Number(storedUser?.storageUsedBytes)).toBe(source.byteLength);

		const share = await fetch(`${baseUrl}/api/shares/${row.shortId}`);
		expect(share.status).toBe(404);
	}, 15_000);

	test('releases a quarantined source only after a clean scan', async () => {
		config.clamavEnabled = true;
		reply = 'stream: Eicar-Test-Signature FOUND\0';
		const owner = await createUser('retry-owner');
		const admin = await createUser('retry-admin', 'admin');
		const response = await upload(owner.secret, {
			buffer: await pngFixture(),
			name: 'retry-quarantined.png',
			type: 'image/png',
		});
		expect(response.status).toBe(422);

		const [before] = await db
			.select()
			.from(uploads)
			.where(and(eq(uploads.userId, owner.id), eq(uploads.originalName, 'retry-quarantined.png')))
			.limit(1);
		if (!before) throw new Error('Quarantined upload row was not created');
		const cookie = await login('retry-admin', admin.password);

		const stillInfected = await fetch(`${baseUrl}/api/admin/activity/${before.id}/retry`, {
			method: 'POST',
			headers: { cookie },
		});
		expect(stillInfected.status).toBe(200);
		expect(((await stillInfected.json()) as { released: boolean }).released).toBe(false);
		const [stillQuarantined] = await db
			.select()
			.from(uploads)
			.where(eq(uploads.id, before.id))
			.limit(1);
		expect(stillQuarantined?.status).toBe('quarantined');
		expect(stillQuarantined?.scanStatus).toBe('infected');
		expect(await readRetainedSource(before.shortId)).not.toBeNull();
		expect((await fetch(`${baseUrl}/api/shares/${before.shortId}`)).status).toBe(404);

		reply = 'stream: OK\0';
		const released = await fetch(`${baseUrl}/api/admin/activity/${before.id}/retry`, {
			method: 'POST',
			headers: { cookie },
		});
		expect(released.status).toBe(200);
		expect(((await released.json()) as { released: boolean }).released).toBe(true);
		const [ready] = await db.select().from(uploads).where(eq(uploads.id, before.id)).limit(1);
		expect(ready?.status).toBe('ready');
		expect(ready?.scanStatus).toBe('clean');
		expect(ready?.retainedUntil).toBeNull();
		expect(Number(ready?.sizeBytes)).toBeGreaterThan(0);
		expect(await readRetainedSource(before.shortId)).toBeNull();
		expect((await fetch(`${baseUrl}/api/shares/${before.shortId}`)).status).toBe(200);

		const activity = (await (
			await fetch(`${baseUrl}/api/admin/activity?status=ready&search=retry-quarantined`, {
				headers: { cookie },
			})
		).json()) as AdminActivityResponse;
		expect(activity.uploads[0]?.retainedUntil).toBeNull();

		const events = (await (
			await fetch(`${baseUrl}/api/admin/activity/${before.id}/events`, { headers: { cookie } })
		).json()) as { events: Array<{ event: string }> };
		expect(events.events.some((event) => event.event === 'retried')).toBe(true);
		expect(events.events.some((event) => event.event === 'released')).toBe(true);
	}, 25_000);

	test('retains a source when image processing fails and does not release it on retry', async () => {
		config.clamavEnabled = true;
		reply = 'stream: OK\0';
		const owner = await createUser('failed-retry-owner');
		const admin = await createUser('failed-retry-admin', 'admin');
		const source = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
		]);
		const response = await upload(owner.secret, {
			buffer: source,
			name: 'broken.png',
			type: 'image/png',
		});
		expect(response.status).toBe(422);

		const [row] = await db
			.select()
			.from(uploads)
			.where(and(eq(uploads.userId, owner.id), eq(uploads.originalName, 'broken.png')))
			.limit(1);
		if (!row) throw new Error('Failed upload row was not created');
		expect(row.status).toBe('failed');
		expect(row.retainedUntil).not.toBeNull();
		expect(Number(row.sizeBytes)).toBe(source.byteLength);
		expect(await readRetainedSource(row.shortId)).not.toBeNull();

		const cookie = await login('failed-retry-admin', admin.password);
		const retried = await fetch(`${baseUrl}/api/admin/activity/${row.id}/retry`, {
			method: 'POST',
			headers: { cookie },
		});
		expect(retried.status).toBe(200);
		const body = (await retried.json()) as { released: boolean; upload: UploadDTO };
		expect(body.released).toBe(false);
		expect(body.upload.status).toBe('failed');
		expect(await readRetainedSource(row.shortId)).not.toBeNull();
		expect((await fetch(`${baseUrl}/api/shares/${row.shortId}`)).status).toBe(404);
	}, 25_000);

	test('keeps a retained source charged to quota until its retention window expires', async () => {
		config.clamavEnabled = true;
		reply = 'stream: Eicar-Test-Signature FOUND\0';
		const user = await createUser('retention-expiry');
		const source = await pngFixture();
		const response = await upload(user.secret, {
			buffer: source,
			name: 'retention-expiry.png',
			type: 'image/png',
		});
		expect(response.status).toBe(422);
		const [row] = await db
			.select()
			.from(uploads)
			.where(and(eq(uploads.userId, user.id), eq(uploads.originalName, 'retention-expiry.png')))
			.limit(1);
		if (!row) throw new Error('Quarantined upload row was not created');
		expect(row.retainedUntil).not.toBeNull();

		await db
			.update(uploads)
			.set({ retainedUntil: new Date(Date.now() - 1_000) })
			.where(eq(uploads.id, row.id));
		const swept = await sweepRetainedUploadSources({ hub: runtime.hub });
		expect(swept.cleaned).toBe(1);
		expect(swept.bytesFreed).toBe(source.byteLength);
		expect(await readRetainedSource(row.shortId)).toBeNull();

		const [expired] = await db.select().from(uploads).where(eq(uploads.id, row.id)).limit(1);
		expect(expired?.status).toBe('quarantined');
		expect(Number(expired?.sizeBytes)).toBe(0);
		expect(expired?.retainedUntil).toBeNull();
		const [storedUser] = await db
			.select({ storageUsedBytes: users.storageUsedBytes })
			.from(users)
			.where(eq(users.id, user.id))
			.limit(1);
		expect(Number(storedUser?.storageUsedBytes)).toBe(0);
	}, 20_000);

	test('lets an admin rescan a ready upload and quarantines it when infected', async () => {
		config.clamavEnabled = true;
		reply = 'stream: OK\0';
		const owner = await createUser('rescan-owner');
		const admin = await createUser('rescan-admin', 'admin');
		const response = await upload(owner.secret, {
			buffer: await pngFixture(),
			name: 'rescan.png',
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		const cookie = await login('rescan-admin', admin.password);

		const clean = await fetch(`${baseUrl}/api/admin/activity/${body.upload.id}/rescan`, {
			method: 'POST',
			headers: { cookie },
		});
		expect(clean.status).toBe(200);
		const cleanBody = (await clean.json()) as { quarantined: boolean };
		expect(cleanBody.quarantined).toBe(false);

		reply = 'stream: Eicar-Test-Signature FOUND\0';
		const infected = await fetch(`${baseUrl}/api/admin/activity/${body.upload.id}/rescan`, {
			method: 'POST',
			headers: { cookie },
		});
		expect(infected.status).toBe(200);
		const infectedBody = (await infected.json()) as { quarantined: boolean };
		expect(infectedBody.quarantined).toBe(true);

		const [row] = await db.select().from(uploads).where(eq(uploads.id, body.upload.id)).limit(1);
		expect(row?.status).toBe('quarantined');
		expect(row?.scanStatus).toBe('infected');
		expect(row?.failureCode).toBe('virus_detected');
		expect(Number(row?.sizeBytes)).toBeGreaterThan(0);
		expect(row?.retainedUntil).not.toBeNull();
		expect(await readRetainedSource(body.upload.shortId)).not.toBeNull();

		const events = (await (
			await fetch(`${baseUrl}/api/admin/activity/${body.upload.id}/events`, { headers: { cookie } })
		).json()) as { events: Array<{ event: string; actorUsername: string | null }> };
		expect(events.events.some((event) => event.event === 'rescanned')).toBe(true);
		expect(
			events.events.some(
				(event) => event.event === 'quarantined' && event.actorUsername === 'rescan-admin',
			),
		).toBe(true);
	}, 20_000);
});

describe('account security', () => {
	test('changes the password, revokes other sessions, and keeps the current one', async () => {
		const user = await createUser('password-change');
		const current = await login('password-change', user.password);
		const other = await login('password-change', user.password);
		const newPassword = 'kuva-new-password';

		const wrong = await fetch(`${baseUrl}/api/auth/password`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie: current },
			body: JSON.stringify({ currentPassword: 'not-the-password', newPassword }),
		});
		expect(wrong.status).toBe(403);

		const changed = await fetch(`${baseUrl}/api/auth/password`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie: current },
			body: JSON.stringify({ currentPassword: user.password, newPassword }),
		});
		expect(changed.status).toBe(200);
		expect(await changed.json()).toEqual({ ok: true, revoked: 1 });

		const currentMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: current } });
		expect(currentMe.status).toBe(200);
		const revokedMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: other } });
		expect(revokedMe.status).toBe(401);

		await expect(login('password-change', user.password)).rejects.toThrow('Login failed: 401');
		const fresh = await login('password-change', newPassword);
		expect((await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: fresh } })).status).toBe(
			200,
		);
	}, 30_000);

	test('uses the Cloudflare client IP first when recording sessions', async () => {
		const user = await createUser('cloudflare-ip');
		const cookie = await login('cloudflare-ip', user.password, {
			'cf-connecting-ip': '203.0.113.42',
			'x-forwarded-for': '198.51.100.7, 10.0.0.4',
			'x-real-ip': '192.0.2.8',
		});

		const response = await fetch(`${baseUrl}/api/auth/sessions`, { headers: { cookie } });
		expect(response.status).toBe(200);
		const body = (await response.json()) as { sessions: SessionDTO[] };
		expect(body.sessions).toHaveLength(1);
		expect(body.sessions[0]?.ip).toBe('203.0.113.42');
	}, 15_000);

	test('requires an admin-created user to replace their temporary password', async () => {
		const admin = await createUser('temporary-admin', 'admin');
		const adminCookie = await login('temporary-admin', admin.password);
		const temporaryPassword = 'kuva-temporary-password';

		const createdResponse = await fetch(`${baseUrl}/api/admin/users`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie: adminCookie },
			body: JSON.stringify({
				username: 'temporary-user',
				password: temporaryPassword,
				role: 'user',
			}),
		});
		expect(createdResponse.status).toBe(201);
		const created = (await createdResponse.json()) as AdminUserDTO;
		expect(created.mustChangePassword).toBe(true);

		const userCookie = await login('temporary-user', temporaryPassword);
		const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: userCookie } });
		expect(me.status).toBe(200);
		expect(((await me.json()) as AuthResponse).user.mustChangePassword).toBe(true);

		const blocked = await fetch(`${baseUrl}/api/uploads`, { headers: { cookie: userCookie } });
		expect(blocked.status).toBe(403);
		expect(await blocked.text()).toContain('Choose a new password before continuing.');

		const changed = await fetch(`${baseUrl}/api/auth/password`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie: userCookie },
			body: JSON.stringify({
				currentPassword: temporaryPassword,
				newPassword: 'kuva-permanent-password',
			}),
		});
		expect(changed.status).toBe(200);

		const after = await fetch(`${baseUrl}/api/uploads`, { headers: { cookie: userCookie } });
		expect(after.status).toBe(200);
		const meAfter = await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: userCookie } });
		expect(((await meAfter.json()) as AuthResponse).user.mustChangePassword).toBe(false);
	}, 30_000);

	test('enforces API key scopes and expiry', async () => {
		const user = await createUser('scoped-key');
		const cookie = await login('scoped-key', user.password);
		const createKey = async (body: unknown): Promise<ApiKeyCreateResponse> => {
			const response = await fetch(`${baseUrl}/api/keys`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', cookie },
				body: JSON.stringify(body),
			});
			expect(response.status).toBe(201);
			return (await response.json()) as ApiKeyCreateResponse;
		};

		const reader = await createKey({ name: 'Reader', scopes: ['read'] });
		expect(reader.apiKey.scopes).toEqual(['read']);
		expect(reader.apiKey.expiresAt).toBeNull();
		expect(
			(await fetch(`${baseUrl}/api/uploads`, { headers: { 'X-API-Key': reader.secret } })).status,
		).toBe(200);
		expect(
			(
				await upload(reader.secret, {
					buffer: await pngFixture(),
					name: 'blocked.png',
					type: 'image/png',
				})
			).status,
		).toBe(403);

		const initial = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'initial.png',
			type: 'image/png',
		});
		expect(initial.status).toBe(201);
		const initialUpload = (await initial.json()) as UploadResponse;
		expect(
			(
				await fetch(`${baseUrl}/api/uploads/${initialUpload.upload.id}`, {
					method: 'DELETE',
					headers: { 'X-API-Key': reader.secret },
				})
			).status,
		).toBe(403);

		const expiring = await createKey({
			name: 'Short-lived',
			scopes: ['read'],
			expiresInDays: 1,
		});
		expect(expiring.apiKey.expiresAt).not.toBeNull();
		await db
			.update(apiKeys)
			.set({ expiresAt: new Date(Date.now() - 1_000) })
			.where(eq(apiKeys.id, expiring.apiKey.id));
		expect(
			(
				await fetch(`${baseUrl}/api/uploads`, {
					headers: { 'X-API-Key': expiring.secret },
				})
			).status,
		).toBe(401);

		const operator = await createKey({ name: 'Uploader', scopes: ['upload', 'delete'] });
		const operatorUpload = await upload(operator.secret, {
			buffer: await pngFixture(),
			name: 'operator.png',
			type: 'image/png',
		});
		expect(operatorUpload.status).toBe(201);
		const operatorBody = (await operatorUpload.json()) as UploadResponse;
		const operatorDelete = await fetch(`${baseUrl}/api/uploads/${operatorBody.upload.id}`, {
			method: 'DELETE',
			headers: { 'X-API-Key': operator.secret },
		});
		expect(operatorDelete.status).toBe(200);
	}, 30_000);
});

describe('trash', () => {
	test('hides, restores, permanently deletes, and empties trashed uploads', async () => {
		const user = await createUser('trash-lifecycle');
		const headers = { 'X-API-Key': user.secret };
		const makeUpload = async (name: string): Promise<UploadResponse> => {
			const response = await upload(user.secret, {
				buffer: await pngFixture(),
				name,
				type: 'image/png',
			});
			expect(response.status).toBe(201);
			return (await response.json()) as UploadResponse;
		};

		const first = await makeUpload('first.png');
		const second = await makeUpload('second.png');
		expect((await fetch(first.upload.url)).status).toBe(200);

		const trashFirst = await fetch(`${baseUrl}/api/uploads/${first.upload.id}`, {
			method: 'DELETE',
			headers,
		});
		expect(trashFirst.status).toBe(200);
		expect((await fetch(first.upload.url)).status).toBe(404);

		const preview = await fetch(`${baseUrl}/api/uploads/${first.upload.id}/preview`, {
			headers,
		});
		expect(preview.status).toBe(200);
		expect(preview.headers.get('content-type')).toBe('image/png');
		expect((await preview.arrayBuffer()).byteLength).toBeGreaterThan(0);

		const thumbnail = await fetch(`${baseUrl}/api/uploads/${first.upload.id}/preview?thumb=1`, {
			headers,
		});
		expect(thumbnail.status).toBe(200);
		expect(thumbnail.headers.get('content-type')).toBe('image/webp');
		expect((await fetch(`${baseUrl}/api/uploads/${first.upload.id}/preview`)).status).toBe(401);

		const trashListResponse = await fetch(`${baseUrl}/api/uploads?trash=true`, { headers });
		expect(trashListResponse.status).toBe(200);
		const trashList = (await trashListResponse.json()) as UploadListResponse;
		expect(trashList.total).toBe(1);
		expect(trashList.uploads[0]?.id).toBe(first.upload.id);
		expect(trashList.uploads[0]?.deletedAt).not.toBeNull();

		const [trashedUser] = await db.select().from(users).where(eq(users.id, user.id));
		expect(Number(trashedUser?.storageUsedBytes)).toBeGreaterThan(0);

		const restore = await fetch(`${baseUrl}/api/uploads/${first.upload.id}/restore`, {
			method: 'POST',
			headers,
		});
		expect(restore.status).toBe(200);
		const restored = (await restore.json()) as UploadResponse['upload'];
		expect(restored.deletedAt).toBeNull();
		expect((await fetch(first.upload.url)).status).toBe(200);

		await fetch(`${baseUrl}/api/uploads/${first.upload.id}`, { method: 'DELETE', headers });
		const permanent = await fetch(`${baseUrl}/api/uploads/${first.upload.id}/permanent`, {
			method: 'DELETE',
			headers,
		});
		expect(permanent.status).toBe(200);
		expect((await fetch(first.upload.url)).status).toBe(404);
		const [purged] = await db.select().from(uploads).where(eq(uploads.id, first.upload.id));
		expect(purged).toBeUndefined();

		await fetch(`${baseUrl}/api/uploads/${second.upload.id}`, { method: 'DELETE', headers });
		const emptied = await fetch(`${baseUrl}/api/uploads/trash`, { method: 'DELETE', headers });
		expect(emptied.status).toBe(200);
		expect(await emptied.json()).toEqual({ deleted: 1 });
		const emptyTrash = await fetch(`${baseUrl}/api/uploads?trash=true`, { headers });
		expect(((await emptyTrash.json()) as UploadListResponse).total).toBe(0);

		const [finalUser] = await db.select().from(users).where(eq(users.id, user.id));
		expect(Number(finalUser?.storageUsedBytes)).toBe(0);
	}, 30_000);

	test('previews trashed text and file content', async () => {
		const user = await createUser('trash-preview-files');
		const headers = { 'X-API-Key': user.secret };

		const textResponse = await uploadText(user.secret, 'deleted but still readable');
		const fileResponse = await uploadFile(user.secret, 'trashed-notes.txt', 'file preview content');
		expect(textResponse.status).toBe(201);
		expect(fileResponse.status).toBe(201);
		const textUpload = (await textResponse.json()) as UploadResponse;
		const fileUpload = (await fileResponse.json()) as UploadResponse;

		for (const uploadId of [textUpload.upload.id, fileUpload.upload.id]) {
			const trashed = await fetch(`${baseUrl}/api/uploads/${uploadId}`, {
				method: 'DELETE',
				headers,
			});
			expect(trashed.status).toBe(200);
		}

		const textPreview = await fetch(`${baseUrl}/api/uploads/${textUpload.upload.id}/preview`, {
			headers,
		});
		expect(textPreview.status).toBe(200);
		expect(textPreview.headers.get('content-type')).toContain('text/plain');
		expect(await textPreview.text()).toBe('deleted but still readable');

		const filePreview = await fetch(`${baseUrl}/api/uploads/${fileUpload.upload.id}/preview`, {
			headers,
		});
		expect(filePreview.status).toBe(200);
		expect(filePreview.headers.get('content-type')).toContain('text/plain');
		expect(await filePreview.text()).toBe('file preview content');
	}, 15_000);
});

describe('sharex destinations', () => {
	test('stores arbitrary files and serves them as downloads', async () => {
		const user = await createUser('filehost');
		const form = new FormData();
		form.append(
			'file',
			new File(
				[new TextEncoder().encode('hello from a file') as unknown as BlobPart],
				'notes.txt',
				{
					type: 'text/plain',
				},
			),
		);
		const response = await fetch(`${baseUrl}/api/upload/file`, {
			method: 'POST',
			headers: { 'X-API-Key': user.secret, 'X-Kuva-Source': 'sharex' },
			body: form,
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.kind).toBe('file');
		expect(body.upload.thumbnailUrl).toBeNull();
		expect(body.upload.url).toContain(`/f/${body.upload.shortId}`);
		expect(body.url).toBe(body.upload.url);
		expect(body.thumbnailUrl).toBeNull();

		const download = await fetch(body.upload.downloadUrl ?? '');
		expect(download.status).toBe(200);
		expect(download.headers.get('content-disposition')).toContain('attachment');
		expect(await download.text()).toBe('hello from a file');

		const preview = await fetch(body.upload.url, {
			headers: {
				accept: '*/*',
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(preview.status).toBe(200);
		expect(preview.headers.get('content-type')).toContain('text/html');
		expect(preview.headers.get('vary')).toContain('User-Agent');
		const previewHtml = await preview.text();
		expect(previewHtml).toContain('<meta property="og:title" content="notes.txt">');
		expect(previewHtml).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=file&amp;v=unbounded">`,
		);
		expect(previewHtml).toContain('<meta property="og:image:width" content="1200">');
		expect(previewHtml).toContain(`<link rel="canonical" href="${body.upload.url}">`);
		expect(previewHtml).not.toContain('data-doc-viewer');

		const card = await fetch(`${baseUrl}/og-card.png?kind=file`);
		expect(card.status).toBe(200);
		expect(card.headers.get('content-type')).toBe('image/png');
		const cardMetadata = await sharp(Buffer.from(await card.arrayBuffer())).metadata();
		expect(cardMetadata.width).toBe(1200);
		expect(cardMetadata.height).toBe(630);
	}, 15_000);

	test('mounts the shared document viewer on public PDF share pages', async () => {
		const user = await createUser('docpreview');
		const response = await uploadFile(
			user.secret,
			'manual.pdf',
			'%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
		);

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.kind).toBe('file');

		const page = await fetch(body.upload.url, { headers: { accept: 'text/html' } });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('<body class="preview-page">');
		expect(html).toContain('data-doc-viewer');
		expect(html).toContain('data-doc-viewer-host');
		expect(html).toContain('data-filename="manual.pdf"');
		expect(html).toContain(`data-src="${baseUrl}/f/${body.upload.shortId}/raw"`);
		expect(html).toContain('/vendor/kuva-doc-viewer/doc-viewer.js');
		expect(html).toContain('/vendor/kuva-doc-viewer/doc-viewer.css');
		expect(page.headers.get('content-security-policy')).toContain("'wasm-unsafe-eval'");
	}, 15_000);

	test('stores text pastes, renders escaped HTML and serves raw text', async () => {
		const user = await createUser('paster');
		const text = 'first line\n<script>alert("nope")</script>';
		const response = await fetch(`${baseUrl}/api/upload/text`, {
			method: 'POST',
			headers: {
				'X-API-Key': user.secret,
				'X-Kuva-Source': 'sharex',
				'content-type': 'text/plain',
			},
			body: text,
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.kind).toBe('text');
		expect(body.upload.name).toBe('first line');
		expect(body.upload.rawUrl).toContain(`/p/${body.upload.shortId}/raw`);
		expect(body.url).toBe(body.upload.url);

		const raw = await fetch(body.upload.rawUrl);
		expect(raw.headers.get('content-type')).toContain('text/plain');
		expect(await raw.text()).toBe(text);

		const page = await fetch(body.upload.url, {
			headers: {
				accept: '*/*',
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(page.status).toBe(200);
		expect(page.headers.get('vary')).toContain('User-Agent');
		const html = await page.text();
		expect(html).toContain('&lt;script&gt;');
		expect(html).not.toContain('<script>alert');
		expect(html).toContain('<meta property="og:title" content="first line">');
		expect(html).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=text&amp;v=unbounded">`,
		);
		expect(html).toContain(`<link rel="canonical" href="${body.upload.url}">`);
		expect(html).toContain('<body class="preview-page">');
		expect(html).toContain('data-paste-viewer');
		expect(html).toContain('data-paste-source');
		expect(html).toContain('/vendor/kuva-code-editor/paste-viewer.js');
		expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
	}, 15_000);

	test('creates a URL share link without the shortener', async () => {
		const user = await createUser('sharing');
		const target = 'https://example.com/a/b?c=1';
		const response = await fetch(`${baseUrl}/api/share`, {
			method: 'POST',
			headers: {
				'X-API-Key': user.secret,
				'X-Kuva-Source': 'sharex',
				'content-type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({ url: target }),
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.kind).toBe('link');
		expect(body.upload.targetUrl).toBe(target);
		expect(body.upload.url).toContain(`/l/${body.upload.shortId}`);
		expect(body.url).toBe(body.upload.url);
		expect(body.upload.pageUrl).toBe(body.upload.url);

		const page = await fetch(body.upload.url, { headers: { accept: 'text/html' } });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('<meta property="og:title" content="Shared link to example.com">');
		expect(html).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=link&amp;v=unbounded">`,
		);
		expect(html).toContain(`<link rel="canonical" href="${body.upload.url}">`);
		expect(html).toContain(target);

		const legacy = await fetch(`${baseUrl}/s/${body.upload.shortId}`, { redirect: 'manual' });
		expect(legacy.status).toBe(404);

		const removed = await fetch(`${baseUrl}/api/shorten`, {
			method: 'POST',
			headers: { 'X-API-Key': user.secret, 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ url: target }),
		});
		expect(removed.status).toBe(404);
	}, 15_000);

	test('generates a working .sxcu config for every destination type', async () => {
		const user = await createUser('sharexfan');
		const cookie = await login('sharexfan', user.password);
		const folderResponse = await fetch(`${baseUrl}/api/folders`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ name: 'Desktop uploads' }),
		});
		expect(folderResponse.status).toBe(200);
		const folder = (await folderResponse.json()) as FolderDTO;
		const expected: Record<string, string> = {
			image: 'ImageUploader',
			file: 'FileUploader',
			text: 'TextUploader',
			url: 'URLSharingService',
		};

		for (const [type, destination] of Object.entries(expected) as Array<
			[keyof typeof expected & ('image' | 'file' | 'text' | 'url'), string]
		>) {
			const response = await fetch(`${baseUrl}/api/sharex`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', cookie },
				body: JSON.stringify({ type, folderId: folder.id }),
			});
			expect(response.status).toBe(201);
			const body = (await response.json()) as SharexResponse;
			expect(body.type).toBe(type);
			expect(body.config.DestinationType).toBe(destination);
			expect(body.config.Headers['X-API-Key']).toBeTruthy();
			expect(body.config.Headers['X-Kuva-Source']).toBe('sharex');
			expect(body.config.Headers['X-Kuva-Folder-Id']).toBe(folder.id);
			expect(body.config.DeletionURL).toBe('{json:deletionUrl}');
			if (type === 'image' || type === 'file') {
				expect(body.config.Body).toBe('MultipartFormData');
				expect(body.config.FileFormName).toBe('file');
			} else {
				expect(body.config.Body).toBe('FormURLEncoded');
				expect(
					body.config.Arguments?.input ?? body.config.Arguments?.text ?? body.config.Arguments?.url,
				).toBe('{input}');
			}
		}
	}, 20_000);

	test('generates a working XerahS config and records XerahS uploads', async () => {
		const user = await createUser('xerahsfan');
		const cookie = await login('xerahsfan', user.password);
		const folderResponse = await fetch(`${baseUrl}/api/folders`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ name: 'XerahS uploads' }),
		});
		expect(folderResponse.status).toBe(200);
		const folder = (await folderResponse.json()) as FolderDTO;
		const response = await fetch(`${baseUrl}/api/xerahs`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ type: 'image', folderId: folder.id }),
		});
		expect(response.status).toBe(201);
		const config = (await response.json()) as SharexResponse;
		expect(config.type).toBe('image');
		expect(config.config.Name).toContain('XerahS');
		expect(config.config.DestinationType).toBe('ImageUploader');
		expect(config.config.Headers['X-Kuva-Source']).toBe('xerahs');
		expect(config.config.Headers['X-Kuva-Folder-Id']).toBe(folder.id);
		expect(config.config.URL).toBe('{json:url}');

		const form = new FormData();
		form.append(
			'file',
			new File([(await pngFixture()) as unknown as BlobPart], 'xerahs.png', {
				type: 'image/png',
			}),
		);
		const uploadResponse = await fetch(`${baseUrl}/api/upload`, {
			method: 'POST',
			headers: config.config.Headers,
			body: form,
		});
		expect(uploadResponse.status).toBe(201);
		const uploaded = (await uploadResponse.json()) as UploadResponse;
		expect(uploaded.upload.folderId).toBe(folder.id);
		expect(uploaded.upload.source).toBe('xerahs');
	}, 20_000);
});

describe('social cards', () => {
	test('serves a tailored card for every share kind', async () => {
		const generic = await fetch(`${baseUrl}/og-card.png`);
		expect(generic.status).toBe(200);
		const genericCard = Buffer.from(await generic.arrayBuffer());

		for (const kind of ['image', 'file', 'text', 'link'] as const) {
			const card = await fetch(`${baseUrl}/og-card.png?kind=${kind}`);
			expect(card.status).toBe(200);
			expect(card.headers.get('content-type')).toBe('image/png');
			expect(card.headers.get('cache-control')).toContain('max-age=300');
			const bytes = Buffer.from(await card.arrayBuffer());
			const metadata = await sharp(bytes).metadata();
			expect(metadata.width).toBe(1200);
			expect(metadata.height).toBe(630);
			expect(bytes.equals(genericCard)).toBe(false);
		}

		const fallback = await fetch(`${baseUrl}/og-card.png?kind=unknown`);
		expect(fallback.status).toBe(200);
		expect(Buffer.from(await fallback.arrayBuffer()).equals(genericCard)).toBe(true);
	});

	test('renders the instance name and uploaded logo on the card', async () => {
		const admin = await createUser('card-brand', 'admin');
		const cookie = await login('card-brand', admin.password);
		const logo = `data:image/png;base64,${Buffer.from(await pngFixture()).toString('base64')}`;

		const rename = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ name: 'Nebula Drops' }),
		});
		expect(rename.status).toBe(200);
		const named = Buffer.from(
			await (await fetch(`${baseUrl}/og-card.png?kind=link`)).arrayBuffer(),
		);

		const addLogo = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ name: 'Nebula Drops', logo }),
		});
		expect(addLogo.status).toBe(200);
		const branded = await fetch(`${baseUrl}/og-card.png?kind=link`);
		expect(branded.status).toBe(200);
		const brandedCard = Buffer.from(await branded.arrayBuffer());

		const metadata = await sharp(brandedCard).metadata();
		expect(metadata.width).toBe(1200);
		expect(metadata.height).toBe(630);

		// The logo is composited above the wordmark, inside the badge.
		const badge = { left: 437, top: 52, width: 152, height: 152 };
		const namedBadge = await sharp(named).extract(badge).raw().toBuffer();
		const brandedBadge = await sharp(brandedCard).extract(badge).raw().toBuffer();
		expect(namedBadge.equals(brandedBadge)).toBe(false);

		// Everything below the header keeps the same artwork.
		const art = { left: 70, top: 280, width: 244, height: 256 };
		const namedArt = await sharp(named).extract(art).raw().toBuffer();
		const brandedArt = await sharp(brandedCard).extract(art).raw().toBuffer();
		expect(namedArt.equals(brandedArt)).toBe(true);
	}, 20_000);
});

describe('public share JSON', () => {
	test('returns metadata and text for a public paste without HTML', async () => {
		const user = await createUser('sharejson');
		const response = await uploadText(user.secret, 'hello from the JSON contract');
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;

		const json = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`);
		expect(json.status).toBe(200);
		expect(json.headers.get('content-type')).toContain('application/json');
		expect(json.headers.get('cache-control')).toBe('no-store');
		const share = (await json.json()) as PublicShareDTO;
		expect(share.kind).toBe('text');
		expect(share.text).toBe('hello from the JSON contract');
		expect(share.locked).toBe(false);
		expect(share.oneTimePreview).toBe(false);
	}, 15_000);

	test('requires the unlock cookie before returning protected content', async () => {
		const user = await createUser('sharejsonprotected');
		const response = await uploadText(user.secret, 'classified paste', {
			'X-Kuva-Share-Password': SHARE_PASSWORD,
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;

		const locked = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`);
		expect(locked.status).toBe(200);
		const lockedShare = (await locked.json()) as PublicShareDTO;
		expect(lockedShare.locked).toBe(true);
		expect(lockedShare.text).toBeUndefined();

		const right = await unlockShare(body.upload.shortId, SHARE_PASSWORD);
		expect(right.response.status).toBe(303);
		const unlocked = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`, {
			headers: { cookie: right.cookie ?? '' },
		});
		const unlockedShare = (await unlocked.json()) as PublicShareDTO;
		expect(unlockedShare.locked).toBe(false);
		expect(unlockedShare.text).toBe('classified paste');
	}, 20_000);

	test('gives crawlers a one-time preview without consuming the paste', async () => {
		const user = await createUser('sharejsononce');
		const response = await uploadText(user.secret, 'only once', {
			'X-Kuva-Delete-On-Read': '1',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;

		const preview = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`, {
			headers: {
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		const previewShare = (await preview.json()) as PublicShareDTO;
		expect(previewShare.oneTimePreview).toBe(true);
		expect(previewShare.text).toBeUndefined();

		const read = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`);
		const readShare = (await read.json()) as PublicShareDTO;
		expect(readShare.text).toBe('only once');

		const gone = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`);
		expect(gone.status).toBe(404);
	}, 20_000);

	test('previews a protected one-time paste without consuming it until opened', async () => {
		const user = await createUser('sharejsonprotectedonce');
		const response = await uploadText(user.secret, 'warn before reading', {
			'X-Kuva-Share-Password': SHARE_PASSWORD,
			'X-Kuva-Delete-On-Read': '1',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.passwordProtected).toBe(true);
		expect(body.upload.deleteOnRead).toBe(true);

		const locked = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}?preview=1`);
		const lockedShare = (await locked.json()) as PublicShareDTO;
		expect(lockedShare.locked).toBe(true);
		expect(lockedShare.oneTimePreview).toBe(false);

		const unlocked = await unlockShare(body.upload.shortId, SHARE_PASSWORD);
		expect(unlocked.response.status).toBe(303);
		expect(unlocked.cookie).not.toBeNull();

		const preview = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}?preview=1`, {
			headers: { cookie: unlocked.cookie ?? '' },
		});
		const previewShare = (await preview.json()) as PublicShareDTO;
		expect(previewShare.oneTimePreview).toBe(true);
		expect(previewShare.text).toBeUndefined();

		const [row] = await db.select({ id: uploads.id }).from(uploads);
		expect(row).toBeDefined();

		const opened = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`, {
			headers: { cookie: unlocked.cookie ?? '' },
		});
		const openedShare = (await opened.json()) as PublicShareDTO;
		expect(openedShare.text).toBe('warn before reading');

		const gone = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}?preview=1`, {
			headers: { cookie: unlocked.cookie ?? '' },
		});
		expect(gone.status).toBe(404);
	}, 20_000);
});

describe('share management', () => {
	test('disables, expires, protects and unprotects an image share', async () => {
		const user = await createUser('sharemanager');
		const created = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'managed.png',
			type: 'image/png',
		});
		expect(created.status).toBe(201);
		const body = (await created.json()) as UploadResponse;
		const id = body.upload.id;
		const shortId = body.upload.shortId;
		expect(body.upload.shareDisabled).toBe(false);

		const disabled = await patchUpload(user.secret, id, { shareDisabled: true });
		expect(disabled.status).toBe(200);
		const disabledBody = (await disabled.json()) as UploadDTO;
		expect(disabledBody.shareDisabled).toBe(true);
		expect((await fetch(body.upload.url, { headers: { accept: 'text/html' } })).status).toBe(404);
		expect((await fetch(body.upload.rawUrl)).status).toBe(404);

		const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
		const enabled = await patchUpload(user.secret, id, {
			shareDisabled: false,
			expiresAt,
		});
		expect(enabled.status).toBe(200);
		const enabledBody = (await enabled.json()) as UploadDTO;
		expect(enabledBody.shareDisabled).toBe(false);
		expect(enabledBody.expiresAt).toBe(expiresAt);
		expect((await fetch(body.upload.url, { headers: { accept: 'text/html' } })).status).toBe(200);

		const protectedResponse = await patchUpload(user.secret, id, {
			sharePassword: 'new share password',
		});
		expect(protectedResponse.status).toBe(200);
		const protectedBody = (await protectedResponse.json()) as UploadDTO;
		expect(protectedBody.passwordProtected).toBe(true);
		expect(protectedBody.thumbnailUrl).toBeNull();
		const stored = await readOriginalFile(shortId, protectedBody.extension);
		expect(stored).not.toBeNull();
		const storedBytes = new Uint8Array(await stored!.arrayBuffer());
		expect(new TextDecoder().decode(storedBytes.subarray(0, 5))).toBe('KUVA1');
		expect((await fetch(body.upload.rawUrl)).status).toBe(401);

		const missingCurrent = await patchUpload(user.secret, id, {
			sharePassword: 'another share password',
		});
		expect(missingCurrent.status).toBe(422);
		const wrongCurrent = await patchUpload(user.secret, id, {
			sharePassword: 'another share password',
			currentSharePassword: 'not the current password',
		});
		expect(wrongCurrent.status).toBe(401);

		const rotated = await patchUpload(user.secret, id, {
			sharePassword: 'rotated share password',
			currentSharePassword: 'new share password',
		});
		expect(rotated.status).toBe(200);
		const oldUnlock = await unlockShare(shortId, 'new share password');
		expect(oldUnlock.response.status).toBe(401);
		const freshUnlock = await unlockShare(shortId, 'rotated share password');
		expect(freshUnlock.response.status).toBe(303);
		expect(freshUnlock.cookie).not.toBeNull();
		const raw = await fetch(body.upload.rawUrl, {
			headers: { cookie: freshUnlock.cookie ?? '' },
		});
		expect(raw.status).toBe(200);
		expect(new Uint8Array(await raw.arrayBuffer())[0]).toBe(0x89);

		const removed = await patchUpload(user.secret, id, {
			sharePassword: null,
			currentSharePassword: 'rotated share password',
		});
		expect(removed.status).toBe(200);
		const removedBody = (await removed.json()) as UploadDTO;
		expect(removedBody.passwordProtected).toBe(false);
		expect(removedBody.thumbnailUrl).not.toBeNull();
		const publicRaw = await fetch(body.upload.rawUrl);
		expect(publicRaw.status).toBe(200);
		expect(new Uint8Array(await publicRaw.arrayBuffer())[0]).toBe(0x89);
	}, 30_000);

	test('re-encrypts protected pastes and links when passwords change', async () => {
		const user = await createUser('sharemessages');
		const textCreated = await uploadText(user.secret, 'a secret paste', {
			'X-Kuva-Share-Password': SHARE_PASSWORD,
		});
		expect(textCreated.status).toBe(201);
		const textBody = (await textCreated.json()) as UploadResponse;

		const rotatedText = await patchUpload(user.secret, textBody.upload.id, {
			sharePassword: 'new paste password',
			currentSharePassword: SHARE_PASSWORD,
		});
		expect(rotatedText.status).toBe(200);
		const oldTextUnlock = await unlockShare(textBody.upload.shortId, SHARE_PASSWORD);
		expect(oldTextUnlock.response.status).toBe(401);
		const freshTextUnlock = await unlockShare(textBody.upload.shortId, 'new paste password');
		expect(freshTextUnlock.response.status).toBe(303);
		const textShare = await fetch(`${baseUrl}/api/shares/${textBody.upload.shortId}`, {
			headers: { cookie: freshTextUnlock.cookie ?? '' },
		});
		expect(textShare.status).toBe(200);
		expect(((await textShare.json()) as PublicShareDTO).text).toBe('a secret paste');

		const removedText = await patchUpload(user.secret, textBody.upload.id, {
			sharePassword: null,
			currentSharePassword: 'new paste password',
		});
		expect(removedText.status).toBe(200);
		const [textRow] = await db.select().from(uploads).where(eq(uploads.id, textBody.upload.id));
		expect(textRow?.textContent).toBe('a secret paste');
		expect(textRow?.protectedPayload).toBeNull();
		const textRaw = await fetch(textBody.upload.rawUrl);
		expect(textRaw.status).toBe(200);
		expect(await textRaw.text()).toBe('a secret paste');

		const target = 'https://example.com/private/target';
		const linkCreated = await fetch(`${baseUrl}/api/share`, {
			method: 'POST',
			headers: {
				'X-API-Key': user.secret,
				'X-Kuva-Source': 'sharex',
				'content-type': 'application/x-www-form-urlencoded',
				'X-Kuva-Share-Password': SHARE_PASSWORD,
			},
			body: new URLSearchParams({ url: target }),
		});
		expect(linkCreated.status).toBe(201);
		const linkBody = (await linkCreated.json()) as UploadResponse;
		const removedLink = await patchUpload(user.secret, linkBody.upload.id, {
			sharePassword: null,
			currentSharePassword: SHARE_PASSWORD,
		});
		expect(removedLink.status).toBe(200);
		const linkPage = await fetch(linkBody.upload.url, { headers: { accept: 'text/html' } });
		expect(linkPage.status).toBe(200);
		expect(await linkPage.text()).toContain(target);
		const [linkRow] = await db.select().from(uploads).where(eq(uploads.id, linkBody.upload.id));
		expect(linkRow?.targetUrl).toBe(target);
		expect(linkRow?.protectedPayload).toBeNull();
	}, 30_000);

	test('counts views for images, files, pastes and links', async () => {
		const user = await createUser('viewcounts');
		const imageCreated = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'viewed.png',
			type: 'image/png',
		});
		const fileCreated = await uploadFile(user.secret, 'viewed.txt', 'viewed file');
		const textCreated = await uploadText(user.secret, 'viewed paste');
		const target = 'https://example.com/viewed';
		const linkCreated = await fetch(`${baseUrl}/api/share`, {
			method: 'POST',
			headers: {
				'X-API-Key': user.secret,
				'X-Kuva-Source': 'sharex',
				'content-type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({ url: target }),
		});
		const bodies = (await Promise.all(
			[imageCreated, fileCreated, textCreated, linkCreated].map(
				async (response) => (await response.json()) as UploadResponse,
			),
		)) as UploadResponse[];

		for (const body of bodies) {
			const share = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}`);
			expect(share.status).toBe(200);
			expect(((await share.json()) as PublicShareDTO).views).toBe(1);
		}
		await runtime.views.flush();

		const list = await fetch(`${baseUrl}/api/uploads`, {
			headers: { 'X-API-Key': user.secret },
		});
		expect(list.status).toBe(200);
		const library = (await list.json()) as UploadListResponse;
		for (const body of bodies) {
			const row = library.uploads.find((item) => item.id === body.upload.id);
			expect(row?.views).toBe(1);
		}
	}, 20_000);

	test('does not count owner gallery previews as views', async () => {
		const user = await createUser('ownerview');
		const created = await uploadFile(user.secret, 'owner-preview.txt', 'owner preview');
		expect(created.status).toBe(201);
		const body = (await created.json()) as UploadResponse;
		const cookie = await login('ownerview', user.password);

		const preview = await fetch(`${baseUrl}/api/shares/${body.upload.shortId}?preview=1`, {
			headers: { cookie },
		});
		expect(preview.status).toBe(200);
		expect(((await preview.json()) as PublicShareDTO).views).toBe(0);

		await runtime.views.flush();
		const list = await fetch(`${baseUrl}/api/uploads`, {
			headers: { 'X-API-Key': user.secret },
		});
		expect(list.status).toBe(200);
		const library = (await list.json()) as UploadListResponse;
		const row = library.uploads.find((item) => item.id === body.upload.id);
		expect(row?.views).toBe(0);
	}, 20_000);

	test('enforces a lifetime download limit until it is raised or cleared', async () => {
		const user = await createUser('downloadcap');
		const invalid = await uploadFile(user.secret, 'invalid-limit.txt', 'invalid', {
			'X-Kuva-Max-Downloads': '0',
		});
		expect(invalid.status).toBe(422);

		const created = await uploadFile(user.secret, 'limited.txt', 'limited content', {
			'X-Kuva-Max-Downloads': '2',
		});
		expect(created.status).toBe(201);
		const body = (await created.json()) as UploadResponse;
		expect(body.upload.maxDownloads).toBe(2);
		expect(body.upload.downloads).toBe(0);
		const downloadUrl = body.upload.downloadUrl ?? '';

		const first = await fetch(downloadUrl);
		expect(first.status).toBe(200);
		expect(await first.text()).toBe('limited content');
		const second = await fetch(downloadUrl);
		expect(second.status).toBe(200);
		expect(await second.text()).toBe('limited content');

		expect((await fetch(downloadUrl)).status).toBe(404);
		expect((await fetch(body.upload.url, { headers: { accept: 'text/html' } })).status).toBe(404);
		const list = await fetch(`${baseUrl}/api/uploads`, {
			headers: { 'X-API-Key': user.secret },
		});
		const library = (await list.json()) as UploadListResponse;
		const row = library.uploads.find((item) => item.id === body.upload.id);
		expect(row?.downloads).toBe(2);
		expect(row?.maxDownloads).toBe(2);

		const equal = await patchUpload(user.secret, body.upload.id, { maxDownloads: 2 });
		expect(equal.status).toBe(422);
		const raised = await patchUpload(user.secret, body.upload.id, { maxDownloads: 3 });
		expect(raised.status).toBe(200);
		const raisedBody = (await raised.json()) as UploadDTO;
		expect(raisedBody.downloads).toBe(2);
		expect(raisedBody.maxDownloads).toBe(3);
		const third = await fetch(downloadUrl);
		expect(third.status).toBe(200);
		expect((await fetch(downloadUrl)).status).toBe(404);

		const cleared = await patchUpload(user.secret, body.upload.id, { maxDownloads: null });
		expect(cleared.status).toBe(200);
		const clearedBody = (await cleared.json()) as UploadDTO;
		expect(clearedBody.downloads).toBe(3);
		expect(clearedBody.maxDownloads).toBeNull();
		expect((await fetch(downloadUrl)).status).toBe(200);
	}, 20_000);

	test('redirects preview-disabled shares to downloads and destinations', async () => {
		const user = await createUser('nopreview');

		const imageResponse = await upload(
			user.secret,
			{ buffer: await pngFixture(), name: 'direct.png', type: 'image/png' },
			{ 'X-Kuva-No-Preview': '1' },
		);
		expect(imageResponse.status).toBe(201);
		const image = (await imageResponse.json()) as UploadResponse;
		expect(image.upload.previewDisabled).toBe(true);
		const imagePage = await fetch(image.upload.url, {
			headers: { accept: 'text/html' },
			redirect: 'manual',
		});
		expect(imagePage.status).toBe(302);
		const imageLocation = imagePage.headers.get('location') ?? '';
		expect(imageLocation).toBe(`/i/${image.upload.shortId}/raw?download=1`);
		const imageDownload = await fetch(new URL(imageLocation, baseUrl));
		expect(imageDownload.status).toBe(200);
		expect(imageDownload.headers.get('content-disposition')).toContain('attachment');

		const fileResponse = await uploadFile(user.secret, 'direct.txt', 'direct download', {
			'X-Kuva-No-Preview': 'true',
		});
		expect(fileResponse.status).toBe(201);
		const file = (await fileResponse.json()) as UploadResponse;
		expect(file.upload.previewDisabled).toBe(true);
		const filePage = await fetch(file.upload.url, {
			headers: { accept: 'text/html' },
			redirect: 'manual',
		});
		expect(filePage.status).toBe(302);
		expect(filePage.headers.get('location')).toBe(`/f/${file.upload.shortId}/raw`);

		const textResponse = await uploadText(user.secret, 'direct paste', {
			'X-Kuva-No-Preview': '1',
		});
		expect(textResponse.status).toBe(201);
		const text = (await textResponse.json()) as UploadResponse;
		expect(text.upload.previewDisabled).toBe(true);
		const textPage = await fetch(text.upload.url, {
			headers: { accept: 'text/html' },
			redirect: 'manual',
		});
		expect(textPage.status).toBe(302);
		const textLocation = textPage.headers.get('location') ?? '';
		expect(textLocation).toBe(`/p/${text.upload.shortId}/raw?download=1`);
		const textDownload = await fetch(new URL(textLocation, baseUrl));
		expect(textDownload.status).toBe(200);
		expect(textDownload.headers.get('content-disposition')).toContain('attachment');
		expect(await textDownload.text()).toBe('direct paste');

		const target = 'https://example.com/direct/destination';
		const linkResponse = await fetch(`${baseUrl}/api/share`, {
			method: 'POST',
			headers: {
				'X-API-Key': user.secret,
				'X-Kuva-Source': 'api',
				'X-Kuva-No-Preview': '1',
				'content-type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({ url: target }),
		});
		expect(linkResponse.status).toBe(201);
		const link = (await linkResponse.json()) as UploadResponse;
		expect(link.upload.previewDisabled).toBe(true);
		const linkPage = await fetch(link.upload.url, { redirect: 'manual' });
		expect(linkPage.status).toBe(302);
		expect(linkPage.headers.get('location')).toBe(target);

		const restored = await patchUpload(user.secret, image.upload.id, {
			previewDisabled: false,
		});
		expect(restored.status).toBe(200);
		const restoredBody = (await restored.json()) as UploadDTO;
		expect(restoredBody.previewDisabled).toBe(false);
		const restoredPage = await fetch(image.upload.url, {
			headers: { accept: 'text/html' },
		});
		expect(restoredPage.status).toBe(200);
		expect(await restoredPage.text()).toContain(`<img src="${image.upload.rawUrl}"`);
	}, 20_000);
});

describe('protected shares', () => {
	test('encrypts a password-protected image and serves it only after unlock', async () => {
		const user = await createUser('protectedimage');
		const response = await upload(
			user.secret,
			{ buffer: await pngFixture(), name: 'secret.png', type: 'image/png' },
			{ 'X-Kuva-Share-Password': SHARE_PASSWORD },
		);

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.passwordProtected).toBe(true);
		expect(body.upload.deleteOnRead).toBe(false);
		expect(body.upload.thumbnailUrl).toBeNull();

		const stored = await readOriginalFile(body.upload.shortId, body.upload.extension);
		expect(stored).not.toBeNull();
		const storedBytes = new Uint8Array(await stored!.arrayBuffer());
		expect(new TextDecoder().decode(storedBytes.subarray(0, 5))).toBe('KUVA1');
		expect(storedBytes[5]).not.toBe(0x89);

		const denied = await fetch(body.upload.rawUrl);
		expect(denied.status).toBe(401);

		const page = await fetch(body.upload.url, { headers: { accept: 'text/html' } });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('Protected image');
		expect(html).toContain('<meta property="og:title" content="Protected image">');
		expect(html).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=image&amp;v=unbounded">`,
		);
		expect(html).not.toContain('secret.png');
		expect(html).toContain(`/api/shares/${body.upload.shortId}/unlock`);
		expect(html).not.toContain('<img');

		const thumbnail = await fetch(`${baseUrl}/t/${body.upload.shortId}`);
		expect(thumbnail.status).toBe(404);

		const wrong = await unlockShare(body.upload.shortId, 'not the password');
		expect(wrong.response.status).toBe(401);
		expect(wrong.cookie).toBeNull();

		const right = await unlockShare(body.upload.shortId, SHARE_PASSWORD);
		expect(right.response.status).toBe(303);
		expect(right.cookie).not.toBeNull();

		const raw = await fetch(body.upload.rawUrl, {
			headers: { cookie: right.cookie ?? '' },
		});
		expect(raw.status).toBe(200);
		expect(raw.headers.get('content-type')).toBe('image/png');
		const bytes = new Uint8Array(await raw.arrayBuffer());
		expect(bytes[0]).toBe(0x89);
		expect(new TextDecoder().decode(bytes.subarray(1, 4))).toBe('PNG');

		const unlockedPage = await fetch(body.upload.url, {
			headers: { accept: 'text/html', cookie: right.cookie ?? '' },
		});
		expect(unlockedPage.status).toBe(200);
		expect(await unlockedPage.text()).toContain(`<img src="${body.upload.rawUrl}"`);
	}, 30_000);

	test('serves a safe preview for a protected file', async () => {
		const user = await createUser('protectedfile');
		const response = await uploadFile(user.secret, 'secret-notes.txt', 'secret text', {
			'X-Kuva-Share-Password': SHARE_PASSWORD,
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.passwordProtected).toBe(true);

		const page = await fetch(body.upload.url, { headers: { accept: 'text/html' } });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('Protected file');
		expect(html).toContain('<meta property="og:title" content="Protected file">');
		expect(html).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=file&amp;v=unbounded">`,
		);
		expect(html).not.toContain('secret-notes.txt');

		const missingPassword = await fetch(body.upload.rawUrl);
		expect(missingPassword.status).toBe(401);
		expect(await missingPassword.text()).toBe('Password is missing.');

		const wrongPassword = await fetch(
			`${body.upload.rawUrl}?pass=${encodeURIComponent('wrong password')}`,
		);
		expect(wrongPassword.status).toBe(401);
		expect(await wrongPassword.text()).toBe('Password is wrong.');

		const raw = await fetch(`${body.upload.rawUrl}?pass=${encodeURIComponent(SHARE_PASSWORD)}`);
		expect(raw.status).toBe(200);
		expect(await raw.text()).toBe('secret text');
	}, 20_000);

	test('rejects a share password shorter than eight characters', async () => {
		const user = await createUser('weakshare');
		const response = await upload(
			user.secret,
			{ buffer: await pngFixture(), name: 'weak.png', type: 'image/png' },
			{ 'X-Kuva-Share-Password': 'short' },
		);
		expect(response.status).toBe(422);
		const rows = await db.select({ id: uploads.id }).from(uploads);
		expect(rows).toHaveLength(0);
	}, 15_000);

	test('consumes a delete-on-read image the first time it is read', async () => {
		const user = await createUser('onetimeimage');
		const response = await upload(
			user.secret,
			{ buffer: await pngFixture(), name: 'once.png', type: 'image/png' },
			{ 'X-Kuva-Delete-On-Read': '1' },
		);

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.deleteOnRead).toBe(true);
		expect(body.upload.passwordProtected).toBe(false);
		expect(body.upload.thumbnailUrl).toBeNull();

		const preview = await fetch(body.upload.url, {
			headers: {
				accept: '*/*',
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(preview.status).toBe(200);
		const previewHtml = await preview.text();
		expect(previewHtml).toContain('<meta property="og:title" content="One-time image">');
		expect(previewHtml).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=image&amp;v=unbounded">`,
		);
		expect(previewHtml).not.toContain('once.png');

		const first = await fetch(body.upload.rawUrl);
		expect(first.status).toBe(200);
		expect(first.headers.get('cache-control')).toContain('no-store');

		const second = await fetch(body.upload.rawUrl);
		expect(second.status).toBe(404);
		const rows = await db.select({ id: uploads.id }).from(uploads);
		expect(rows).toHaveLength(0);
	}, 20_000);

	test('serves a one-time file download exactly once', async () => {
		const user = await createUser('onetimefile');
		const response = await uploadFile(user.secret, 'once.txt', 'one time only', {
			'X-Kuva-Delete-On-Read': '1',
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.deleteOnRead).toBe(true);

		const preview = await fetch(body.upload.url, {
			headers: {
				accept: '*/*',
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(preview.status).toBe(200);
		const previewHtml = await preview.text();
		expect(previewHtml).toContain('<meta property="og:title" content="One-time file">');
		expect(previewHtml).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=file&amp;v=unbounded">`,
		);
		expect(previewHtml).not.toContain('once.txt');

		const first = await fetch(body.upload.downloadUrl ?? '');
		expect(first.status).toBe(200);
		expect(await first.text()).toBe('one time only');

		const second = await fetch(body.upload.downloadUrl ?? '');
		expect(second.status).toBe(404);
	}, 20_000);

	test('encrypts a protected paste and requires the unlock cookie for raw text', async () => {
		const user = await createUser('protectedpaste');
		const text = 'top secret paste\nsecond line';
		const response = await uploadText(user.secret, text, {
			'X-Kuva-Share-Password': SHARE_PASSWORD,
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.passwordProtected).toBe(true);
		expect(body.upload.textPreview).toBeNull();

		const denied = await fetch(body.upload.rawUrl);
		expect(denied.status).toBe(401);

		const page = await fetch(body.upload.url, { headers: { accept: 'text/html' } });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('Protected paste');
		expect(html).toContain('<meta property="og:title" content="Protected paste">');
		expect(html).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=text&amp;v=unbounded">`,
		);
		expect(html).not.toContain('top secret paste');

		const [row] = await db.select().from(uploads);
		expect(row?.textContent).toBeNull();
		expect(row?.protectedPayload).toBeTruthy();

		const unlocked = await unlockShare(body.upload.shortId, SHARE_PASSWORD);
		expect(unlocked.response.status).toBe(303);
		expect(unlocked.cookie).not.toBeNull();

		const raw = await fetch(body.upload.rawUrl, {
			headers: { cookie: unlocked.cookie ?? '' },
		});
		expect(raw.status).toBe(200);
		expect(await raw.text()).toBe(text);

		const unlockedPage = await fetch(body.upload.url, {
			headers: { accept: 'text/html', cookie: unlocked.cookie ?? '' },
		});
		expect(unlockedPage.status).toBe(200);
		expect(await unlockedPage.text()).toContain('top secret paste');
	}, 30_000);

	test('consumes a one-time paste on first read', async () => {
		const user = await createUser('onetimepaste');
		const response = await uploadText(user.secret, 'burn after reading', {
			'X-Kuva-Delete-On-Read': '1',
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.deleteOnRead).toBe(true);

		const preview = await fetch(body.upload.url, {
			headers: {
				accept: '*/*',
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(preview.status).toBe(200);
		const previewHtml = await preview.text();
		expect(previewHtml).toContain('<meta property="og:title" content="One-time paste">');
		expect(previewHtml).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=text&amp;v=unbounded">`,
		);
		expect(previewHtml).not.toContain('burn after reading');

		const first = await fetch(body.upload.rawUrl);
		expect(first.status).toBe(200);
		expect(await first.text()).toBe('burn after reading');

		const second = await fetch(body.upload.rawUrl);
		expect(second.status).toBe(404);
	}, 20_000);

	test('encrypts a protected share link and reveals it after unlock', async () => {
		const user = await createUser('protectedlink');
		const target = 'https://example.com/secret/path?token=1';
		const response = await fetch(`${baseUrl}/api/share`, {
			method: 'POST',
			headers: {
				'X-API-Key': user.secret,
				'X-Kuva-Source': 'sharex',
				'content-type': 'application/x-www-form-urlencoded',
				'X-Kuva-Share-Password': SHARE_PASSWORD,
			},
			body: new URLSearchParams({ url: target }),
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.passwordProtected).toBe(true);
		expect(body.upload.targetUrl).toBeNull();
		expect(body.upload.rawUrl).toBe(body.upload.pageUrl);
		expect(body.url).toBe(body.upload.pageUrl);

		const page = await fetch(body.upload.pageUrl, { headers: { accept: 'text/html' } });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('Protected link');
		expect(html).toContain('<meta property="og:title" content="Protected link">');
		expect(html).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=link&amp;v=unbounded">`,
		);
		expect(html).not.toContain(target);

		const [row] = await db.select().from(uploads);
		expect(row?.targetUrl).toBeNull();
		expect(row?.protectedPayload).toBeTruthy();

		const unlocked = await unlockShare(body.upload.shortId, SHARE_PASSWORD);
		expect(unlocked.response.status).toBe(303);
		expect(unlocked.response.headers.get('location')).toBe(`/l/${body.upload.shortId}`);
		expect(unlocked.cookie).not.toBeNull();

		const opened = await fetch(body.upload.pageUrl, {
			headers: { accept: 'text/html', cookie: unlocked.cookie ?? '' },
		});
		expect(opened.status).toBe(200);
		expect(await opened.text()).toContain(target);
	}, 30_000);

	test('consumes a delete-on-read link on first page view', async () => {
		const user = await createUser('onetimelink');
		const target = 'https://example.com/only/once';
		const response = await fetch(`${baseUrl}/api/share`, {
			method: 'POST',
			headers: {
				'X-API-Key': user.secret,
				'X-Kuva-Source': 'sharex',
				'content-type': 'application/x-www-form-urlencoded',
				'X-Kuva-Delete-On-Read': 'true',
			},
			body: new URLSearchParams({ url: target }),
		});

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.deleteOnRead).toBe(true);

		const previewPage = await fetch(body.upload.url, {
			headers: {
				'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
			},
		});
		expect(previewPage.status).toBe(200);
		const previewHtml = await previewPage.text();
		expect(previewHtml).toContain('<meta property="og:title" content="One-time link">');
		expect(previewHtml).toContain(
			`<meta property="og:image" content="${baseUrl}/og-card.png?kind=link&amp;v=unbounded">`,
		);
		expect(previewHtml).not.toContain(target);

		const first = await fetch(body.upload.url);
		expect(first.status).toBe(200);
		expect(await first.text()).toContain(target);

		const second = await fetch(body.upload.url);
		expect(second.status).toBe(404);
	}, 20_000);
});

describe('share expiry', () => {
	test('stores an expiry and stops serving the share once it passes', async () => {
		const user = await createUser('expiring');
		const expiresAt = new Date(Date.now() + 60_000).toISOString();
		const response = await upload(
			user.secret,
			{ buffer: await pngFixture(), name: 'expiring.png', type: 'image/png' },
			{ 'X-Kuva-Expires-At': expiresAt },
		);

		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.expiresAt).toBe(expiresAt);

		const before = await fetch(body.upload.rawUrl);
		expect(before.status).toBe(200);

		await db
			.update(uploads)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(uploads.shortId, body.upload.shortId));

		const after = await fetch(body.upload.rawUrl);
		expect(after.status).toBe(404);
		const page = await fetch(body.upload.url, { headers: { accept: 'text/html' } });
		expect(page.status).toBe(404);
		const thumbnail = await fetch(`${baseUrl}/t/${body.upload.shortId}`);
		expect(thumbnail.status).toBe(404);

		const rows = await db.select().from(uploads);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.expiresAt).not.toBeNull();
	}, 20_000);

	test('rejects an expiry in the past or an invalid date', async () => {
		const user = await createUser('badexpiry');
		const buffer = await pngFixture();
		const past = await upload(
			user.secret,
			{ buffer, name: 'past.png', type: 'image/png' },
			{ 'X-Kuva-Expires-At': new Date(Date.now() - 60_000).toISOString() },
		);
		expect(past.status).toBe(422);

		const invalid = await upload(
			user.secret,
			{ buffer, name: 'invalid.png', type: 'image/png' },
			{ 'X-Kuva-Expires-At': 'sometime-next-week' },
		);
		expect(invalid.status).toBe(422);

		const rows = await db.select({ id: uploads.id }).from(uploads);
		expect(rows).toHaveLength(0);
	}, 20_000);
});

describe('invitation registration', () => {
	async function createInvite(
		cookie: string,
		expiresInHours = 24,
	): Promise<InvitationCreateResponse> {
		const response = await fetch(`${baseUrl}/api/admin/invitations`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ expiresInHours }),
		});
		expect(response.status).toBe(201);
		return (await response.json()) as InvitationCreateResponse;
	}

	async function listInvites(cookie: string): Promise<InvitationListResponse> {
		const response = await fetch(`${baseUrl}/api/admin/invitations`, { headers: { cookie } });
		expect(response.status).toBe(200);
		return (await response.json()) as InvitationListResponse;
	}

	async function register(username: string, invitationCode: string): Promise<Response> {
		const captcha = await captchaProof('register');
		return fetch(`${baseUrl}/api/auth/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				username,
				password: 'invited-password',
				invitationCode,
				...captcha,
			}),
		});
	}

	async function verifyInvitation(code: string, ip: string): Promise<Response> {
		const captcha = await captchaProof('invitation');
		return fetch(`${baseUrl}/api/auth/invitation`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
			body: JSON.stringify({ invitationCode: code, ...captcha }),
		});
	}

	test('verifies a code without consuming it and rate-limits repeated checks', async () => {
		const admin = await createUser('invitechecker', 'admin');
		const cookie = await login('invitechecker', admin.password);
		const created = await createInvite(cookie, 24);
		const verifyIp = '198.51.100.20';

		const valid = await verifyInvitation(created.code, verifyIp);
		expect(valid.status).toBe(200);
		expect(await valid.json()).toEqual({ valid: true });
		expect((await listInvites(cookie)).invitations[0]?.status).toBe('active');

		const accepted = await register('verified-member', created.code);
		expect(accepted.status).toBe(201);

		const reused = await verifyInvitation(created.code, verifyIp);
		expect(reused.status).toBe(403);

		const limitedIp = '198.51.100.21';
		for (let attempt = 0; attempt < config.invitationRateLimit; attempt += 1) {
			const guess = await verifyInvitation('kuva_invite_wrong', limitedIp);
			expect(guess.status).toBe(403);
		}
		const blocked = await verifyInvitation('kuva_invite_wrong', limitedIp);
		expect(blocked.status).toBe(429);
		expect(blocked.headers.get('retry-after')).toBeTruthy();
	}, 30_000);

	test('creates a timed single-use invitation and registers exactly one account', async () => {
		const admin = await createUser('inviteadmin', 'admin');
		const cookie = await login('inviteadmin', admin.password);
		const created = await createInvite(cookie, 24);

		expect(created.code.startsWith('kuva_invite_')).toBe(true);
		expect(created.invitation.status).toBe('active');
		expect(created.invitation.createdByUsername).toBe('inviteadmin');
		expect(created.invitation.usedAt).toBeNull();
		const remaining = Date.parse(created.invitation.expiresAt) - Date.now();
		expect(remaining).toBeGreaterThan(23 * 3_600_000);
		expect(remaining).toBeLessThanOrEqual(24 * 3_600_000);

		const listed = await listInvites(cookie);
		expect(listed.invitations).toHaveLength(1);
		expect(listed.invitations[0]?.id).toBe(created.invitation.id);
		expect(JSON.stringify(listed)).not.toContain(created.code);

		const response = await register('invitee', created.code);
		expect(response.status).toBe(201);
		const auth = (await response.json()) as { user: { username: string; role: string } };
		expect(auth.user.username).toBe('invitee');
		expect(auth.user.role).toBe('user');
		const sessionCookie = response.headers.get('set-cookie')?.split(';')[0];
		expect(sessionCookie).toBeTruthy();

		const me = await fetch(`${baseUrl}/api/auth/me`, {
			headers: { cookie: sessionCookie ?? '' },
		});
		expect(me.status).toBe(200);

		const reused = await register('second-invitee', created.code);
		expect(reused.status).toBe(403);

		const after = await listInvites(cookie);
		expect(after.invitations[0]?.status).toBe('used');
		expect(after.invitations[0]?.usedByUsername).toBe('invitee');

		const revoke = await fetch(`${baseUrl}/api/admin/invitations/${created.invitation.id}`, {
			method: 'DELETE',
			headers: { cookie },
		});
		expect(revoke.status).toBe(409);
	}, 20_000);

	test('keeps the code active after a duplicate username and allows the next user', async () => {
		await createUser('existing');
		const admin = await createUser('inviteadmin2', 'admin');
		const cookie = await login('inviteadmin2', admin.password);
		const created = await createInvite(cookie, 1);

		const duplicate = await register('existing', created.code);
		expect(duplicate.status).toBe(409);
		expect((await listInvites(cookie)).invitations[0]?.status).toBe('active');

		const accepted = await register('fresh-member', created.code);
		expect(accepted.status).toBe(201);
		expect((await listInvites(cookie)).invitations[0]?.status).toBe('used');
	}, 20_000);

	test('broadcasts new and revoked invitations to every admin', async () => {
		const first = await createUser('invitebroadcast1', 'admin');
		const second = await createUser('invitebroadcast2', 'admin');
		const firstCookie = await login('invitebroadcast1', first.password);
		const secondCookie = await login('invitebroadcast2', second.password);
		const firstSocket = await connectWebSocket(firstCookie);
		const secondSocket = await connectWebSocket(secondCookie);

		const createdForFirst = waitForEvent(
			firstSocket,
			(event) => event.type === 'invitation.created',
		);
		const createdForSecond = waitForEvent(
			secondSocket,
			(event) => event.type === 'invitation.created',
		);
		const created = await createInvite(firstCookie, 24);
		const createdEvents = await Promise.all([createdForFirst, createdForSecond]);

		for (const event of createdEvents) {
			expect(event.type).toBe('invitation.created');
			if (event.type !== 'invitation.created') throw new Error('Unexpected event');
			expect(event.payload.invitation.id).toBe(created.invitation.id);
			expect(event.payload.invitation.status).toBe('active');
			expect(JSON.stringify(event)).not.toContain(created.code);
		}

		const revokedForFirst = waitForEvent(
			firstSocket,
			(event) =>
				event.type === 'invitation.revoked' &&
				event.payload.invitation.id === created.invitation.id,
		);
		const revokedForSecond = waitForEvent(
			secondSocket,
			(event) =>
				event.type === 'invitation.revoked' &&
				event.payload.invitation.id === created.invitation.id,
		);
		const response = await fetch(`${baseUrl}/api/admin/invitations/${created.invitation.id}`, {
			method: 'DELETE',
			headers: { cookie: firstCookie },
		});
		expect(response.status).toBe(200);
		const revokedEvents = await Promise.all([revokedForFirst, revokedForSecond]);

		for (const event of revokedEvents) {
			expect(event.type).toBe('invitation.revoked');
			if (event.type !== 'invitation.revoked') throw new Error('Unexpected event');
			expect(event.payload.invitation.id).toBe(created.invitation.id);
			expect(event.payload.invitation.status).toBe('revoked');
			expect(event.payload.invitation.revokedAt).not.toBeNull();
		}
	}, 20_000);

	test('rejects unknown codes and non-admin invitation creation', async () => {
		const member = await createUser('plainmember');
		const cookie = await login('plainmember', member.password);

		const denied = await fetch(`${baseUrl}/api/admin/invitations`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ expiresInHours: 24 }),
		});
		expect(denied.status).toBe(403);

		const unknown = await register('nobody', 'kuva_invite_not-a-real-code');
		expect(unknown.status).toBe(403);

		const rows = await db.select({ id: users.id }).from(users);
		expect(rows).toHaveLength(1);
	}, 20_000);
});

describe('admin activity and system', () => {
	test('reports cross-account activity and service health', async () => {
		const admin = await createUser('dashboardadmin', 'admin');
		const member = await createUser('dashboardmember');
		const uploadResponse = await upload(member.secret, {
			buffer: await pngFixture(),
			name: 'dashboard.png',
			type: 'image/png',
		});
		expect(uploadResponse.status).toBe(201);

		const cookie = await login('dashboardadmin', admin.password);
		const [activityResponse, systemResponse, denied] = await Promise.all([
			fetch(`${baseUrl}/api/admin/activity`, { headers: { cookie } }),
			fetch(`${baseUrl}/api/admin/system`, { headers: { cookie } }),
			fetch(`${baseUrl}/api/admin/system`),
		]);

		expect(activityResponse.status).toBe(200);
		const activity = (await activityResponse.json()) as AdminActivityResponse;
		expect(activity.total).toBe(1);
		expect(activity.activeTotal).toBe(1);
		expect(activity.uploads).toHaveLength(1);
		expect(activity.uploads[0]).toMatchObject({
			username: 'dashboardmember',
			kind: 'image',
			name: 'dashboard.png',
			source: 'sharex',
			scanStatus: 'unscanned',
		});
		expect(activity.statusCounts).toHaveLength(4);
		expect(activity.statusCounts.find((row) => row.status === 'ready')?.count).toBe(1);
		expect(activity.attentionCount).toBe(1);
		expect(activity.nextCursor).toBeNull();
		expect(activity.uploads[0]?.failureCode).toBeNull();

		const countsResponse = await fetch(
			`${baseUrl}/api/admin/activity/counts?status=ready&source=sharex&owner=dashboardmember`,
			{ headers: { cookie } },
		);
		expect(countsResponse.status).toBe(200);
		const counts = (await countsResponse.json()) as AdminActivityCountsResponse;
		expect(counts.total).toBe(1);
		expect(counts.activeTotal).toBe(1);
		expect(counts.statusCounts.find((row) => row.status === 'ready')?.count).toBe(1);
		expect(counts.attentionCount).toBe(1);

		const eventsResponse = await fetch(
			`${baseUrl}/api/admin/activity/${activity.uploads[0]!.id}/events`,
			{ headers: { cookie } },
		);
		expect(eventsResponse.status).toBe(200);
		const events = (await eventsResponse.json()) as {
			events: Array<{ event: string; status: string }>;
		};
		expect(events.events.some((event) => event.event === 'created')).toBe(true);
		expect(events.events.some((event) => event.event === 'ready')).toBe(true);

		const filteredResponse = await fetch(
			`${baseUrl}/api/admin/activity?status=ready&source=sharex&owner=dashboardmember&scanStatus=unscanned&deleted=all`,
			{ headers: { cookie } },
		);
		expect(filteredResponse.status).toBe(200);
		const filteredActivity = (await filteredResponse.json()) as AdminActivityResponse;
		expect(filteredActivity.total).toBe(1);
		expect(filteredActivity.activeTotal).toBe(1);
		expect(filteredActivity.uploads[0]?.folderName).toBeNull();
		expect(filteredActivity.uploads[0]?.updatedAt).toEqual(expect.any(String));

		const attentionResponse = await fetch(`${baseUrl}/api/admin/activity?attention=true`, {
			headers: { cookie },
		});
		const attentionActivity = (await attentionResponse.json()) as AdminActivityResponse;
		expect(attentionActivity.total).toBe(1);

		const quarantinedResponse = await fetch(`${baseUrl}/api/admin/activity?status=quarantined`, {
			headers: { cookie },
		});
		const quarantinedActivity = (await quarantinedResponse.json()) as AdminActivityResponse;
		expect(quarantinedActivity.total).toBe(0);
		expect(quarantinedActivity.activeTotal).toBe(1);

		expect(systemResponse.status).toBe(200);
		const system = (await systemResponse.json()) as AdminSystemDTO;
		expect(system.invitationStore).toBe(true);
		expect(system.uploadsByKind.find((row) => row.kind === 'image')).toMatchObject({
			count: 1,
			bytes: expect.any(Number),
		});
		expect(system.uploadsByStatus.find((row) => row.status === 'ready')?.count).toBe(1);
		expect(system.uploadsBySource.find((row) => row.source === 'sharex')?.count).toBe(1);
		expect(system.totalViews).toBe(0);
		expect(system.protectedUploads).toBe(0);
		expect(system.expiringUploads).toBe(0);
		expect(system.activeUploads).toBe(1);
		expect(system.trashedUploads).toBe(0);
		expect(system.attentionCount).toBe(1);
		expect(system.processingHealth.processing).toBe(0);
		expect(system.processingHealth.staleProcessing).toBe(0);
		expect(system.databaseLatencyMs).toBeGreaterThanOrEqual(0);
		expect(system.uptimeSeconds).toBeGreaterThan(0);
		expect(denied.status).toBe(401);

		const secondUploadResponse = await upload(member.secret, {
			buffer: await pngFixture(),
			name: 'dashboard-two.png',
			type: 'image/png',
		});
		expect(secondUploadResponse.status).toBe(201);
		const secondUpload = (await secondUploadResponse.json()) as UploadResponse;

		const firstPageResponse = await fetch(`${baseUrl}/api/admin/activity?limit=1`, {
			headers: { cookie },
		});
		const firstPage = (await firstPageResponse.json()) as AdminActivityResponse;
		expect(firstPage.total).toBe(2);
		expect(firstPage.activeTotal).toBe(2);
		expect(firstPage.uploads).toHaveLength(1);
		expect(firstPage.nextCursor).toEqual(expect.any(String));
		const secondPageResponse = await fetch(
			`${baseUrl}/api/admin/activity?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
			{ headers: { cookie } },
		);
		const secondPage = (await secondPageResponse.json()) as AdminActivityResponse;
		expect(secondPage.total).toBe(2);
		expect(secondPage.uploads).toHaveLength(1);
		expect(secondPage.nextCursor).toBeNull();
		expect(secondPage.uploads[0]?.id).not.toBe(firstPage.uploads[0]?.id);

		const uploadId = activity.uploads[0]!.id;
		const trashed = await fetch(`${baseUrl}/api/admin/activity/${uploadId}/trash`, {
			method: 'POST',
			headers: { cookie },
		});
		expect(trashed.status).toBe(200);
		const trashView = (await (
			await fetch(`${baseUrl}/api/admin/activity?deleted=trash`, { headers: { cookie } })
		).json()) as AdminActivityResponse;
		expect(trashView.total).toBe(1);
		expect(trashView.activeTotal).toBe(1);
		expect(trashView.uploads[0]?.deletedAt).toEqual(expect.any(String));

		const uploadAudit = (await (
			await fetch(`${baseUrl}/api/admin/audit?targetId=${uploadId}`, { headers: { cookie } })
		).json()) as { events: Array<{ action: string }> };
		expect(uploadAudit.events.some((event) => event.action === 'admin.upload_trashed')).toBe(true);

		const restored = await fetch(`${baseUrl}/api/admin/activity/${uploadId}/restore`, {
			method: 'POST',
			headers: { cookie },
		});
		expect(restored.status).toBe(200);
		const restoredEvents = (await (
			await fetch(`${baseUrl}/api/admin/activity/${uploadId}/events`, { headers: { cookie } })
		).json()) as { events: Array<{ event: string }> };
		expect(restoredEvents.events.some((event) => event.event === 'trashed')).toBe(true);
		expect(restoredEvents.events.some((event) => event.event === 'restored')).toBe(true);
		const deleted = await fetch(`${baseUrl}/api/admin/activity/${uploadId}`, {
			method: 'DELETE',
			headers: { cookie },
		});
		expect(deleted.status).toBe(200);
		const secondDeleted = await fetch(`${baseUrl}/api/admin/activity/${secondUpload.upload.id}`, {
			method: 'DELETE',
			headers: { cookie },
		});
		expect(secondDeleted.status).toBe(200);
		const afterDelete = (await (
			await fetch(`${baseUrl}/api/admin/activity`, { headers: { cookie } })
		).json()) as AdminActivityResponse;
		expect(afterDelete.total).toBe(0);
		expect(afterDelete.activeTotal).toBe(0);
	}, 30_000);

	test('supports bulk trash, restore, delete and filtered counts', async () => {
		const admin = await createUser('bulkadmin', 'admin');
		const member = await createUser('bulkmember');
		const cookie = await login('bulkadmin', admin.password);
		const uploadsToCreate = await Promise.all([
			upload(member.secret, {
				buffer: await pngFixture(),
				name: 'bulk-one.png',
				type: 'image/png',
			}),
			upload(member.secret, {
				buffer: await pngFixture(),
				name: 'bulk-two.png',
				type: 'image/png',
			}),
		]);
		const ids = await Promise.all(
			uploadsToCreate.map(async (response) => {
				expect(response.status).toBe(201);
				return ((await response.json()) as UploadResponse).upload.id;
			}),
		);

		const trashed = await fetch(`${baseUrl}/api/admin/activity/bulk/trash`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ ids }),
		});
		expect(trashed.status).toBe(200);
		const trashCounts = (await (
			await fetch(`${baseUrl}/api/admin/activity/counts?deleted=trash&status=ready`, {
				headers: { cookie },
			})
		).json()) as AdminActivityCountsResponse;
		expect(trashCounts.total).toBe(2);
		expect(trashCounts.activeTotal).toBe(0);

		const restored = await fetch(`${baseUrl}/api/admin/activity/bulk/restore`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ ids }),
		});
		expect(restored.status).toBe(200);
		const activeCounts = (await (
			await fetch(`${baseUrl}/api/admin/activity/counts?status=ready`, { headers: { cookie } })
		).json()) as AdminActivityCountsResponse;
		expect(activeCounts.total).toBe(2);
		expect(activeCounts.activeTotal).toBe(2);

		const deleted = await fetch(`${baseUrl}/api/admin/activity/bulk/delete`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ ids }),
		});
		expect(deleted.status).toBe(200);
		const afterDelete = (await (
			await fetch(`${baseUrl}/api/admin/activity/counts`, { headers: { cookie } })
		).json()) as AdminActivityCountsResponse;
		expect(afterDelete.total).toBe(0);
		expect(afterDelete.activeTotal).toBe(0);
	}, 30_000);
});

describe('upload reconciliation', () => {
	test('repairs storage counts and replays recent upload state', async () => {
		const user = await createUser('reconcile-counts');
		const response = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'reconcile-counts.png',
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;

		await db.update(users).set({ storageUsedBytes: 999_999 }).where(eq(users.id, user.id));

		const delivered: RealtimeEvent[] = [];
		const originalPublishToUser = runtime.hub.publishToUser.bind(runtime.hub);
		const publishSpy = spyOn(runtime.hub, 'publishToUser').mockImplementation(
			async (userId, event) => {
				if (userId === user.id) delivered.push(event);
				return originalPublishToUser(userId, event);
			},
		);

		try {
			const result = await runtime.reconciler.runOnce();
			expect(result.storageCountsRepaired).toBe(1);
			expect(result.uploadsReplayed).toBeGreaterThanOrEqual(1);

			const [freshUser] = await db
				.select({ storageUsedBytes: users.storageUsedBytes })
				.from(users)
				.where(eq(users.id, user.id));
			expect(Number(freshUser?.storageUsedBytes)).toBe(body.upload.sizeBytes);
			expect(
				delivered.some(
					(event) => event.type === 'upload.updated' && event.payload.upload.id === body.upload.id,
				),
			).toBe(true);
			expect(
				delivered.some(
					(event) => event.type === 'quota.updated' && event.payload.quota.usedBytes === 999_999,
				),
			).toBe(false);
			expect(
				delivered.some(
					(event) =>
						event.type === 'quota.updated' &&
						event.payload.quota.usedBytes === body.upload.sizeBytes,
				),
			).toBe(true);

			const second = await runtime.reconciler.runOnce();
			expect(second.storageCountsRepaired).toBe(0);
			const [stillCorrect] = await db
				.select({ storageUsedBytes: users.storageUsedBytes })
				.from(users)
				.where(eq(users.id, user.id));
			expect(Number(stillCorrect?.storageUsedBytes)).toBe(body.upload.sizeBytes);
		} finally {
			publishSpy.mockRestore();
		}
	}, 20_000);

	test('repairs lifecycle history once and retries a failed replay', async () => {
		const user = await createUser('reconcile-lifecycle');
		const response = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'reconcile-lifecycle.png',
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		await db.delete(uploadEvents).where(eq(uploadEvents.uploadId, body.upload.id));

		let failDelivery = true;
		const delivered: RealtimeEvent[] = [];
		const originalPublishToUser = runtime.hub.publishToUser.bind(runtime.hub);
		const publishSpy = spyOn(runtime.hub, 'publishToUser').mockImplementation(
			async (userId, event) => {
				if (failDelivery) throw new Error('realtime offline');
				if (userId === user.id) delivered.push(event);
				return originalPublishToUser(userId, event);
			},
		);
		const consoleError = spyOn(console, 'error').mockImplementation(() => {});

		try {
			const first = await runtime.reconciler.runOnce();
			expect(first.lifecycleEventsRepaired).toBe(1);
			const afterFirst = await db
				.select({ event: uploadEvents.event })
				.from(uploadEvents)
				.where(eq(uploadEvents.uploadId, body.upload.id));
			expect(afterFirst.filter((event) => event.event === 'reconciled')).toHaveLength(1);
			expect(
				delivered.some(
					(event) => event.type === 'upload.updated' && event.payload.upload.id === body.upload.id,
				),
			).toBe(false);

			failDelivery = false;
			const second = await runtime.reconciler.runOnce();
			expect(second.lifecycleEventsRepaired).toBe(0);
			const afterSecond = await db
				.select({ event: uploadEvents.event })
				.from(uploadEvents)
				.where(eq(uploadEvents.uploadId, body.upload.id));
			expect(afterSecond.filter((event) => event.event === 'reconciled')).toHaveLength(1);
			expect(
				delivered.some(
					(event) => event.type === 'upload.updated' && event.payload.upload.id === body.upload.id,
				),
			).toBe(true);
		} finally {
			publishSpy.mockRestore();
			consoleError.mockRestore();
		}
	}, 20_000);

	test('leaves stale processing uploads for the cleanup worker', async () => {
		const user = await createUser('reconcile-stale');
		const response = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'reconcile-stale.png',
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		await db
			.update(uploads)
			.set({ status: 'processing', updatedAt: new Date(Date.now() - 31 * 60_000) })
			.where(eq(uploads.id, body.upload.id));

		await runtime.reconciler.runOnce();
		const [stillProcessing] = await db.select().from(uploads).where(eq(uploads.id, body.upload.id));
		expect(stillProcessing?.status).toBe('processing');

		const result = await sweepStaleProcessingUploads(
			{ hub: runtime.hub },
			{ batchSize: 100, staleAfterMs: 30 * 60_000 },
		);
		expect(result.failed).toBe(1);

		const [failedRow] = await db.select().from(uploads).where(eq(uploads.id, body.upload.id));
		expect(failedRow?.status).toBe('failed');
		expect(failedRow?.failureCode).toBe('processing_timeout');
		expect(Number(failedRow?.sizeBytes)).toBe(0);
		const [refunded] = await db
			.select({ storageUsedBytes: users.storageUsedBytes })
			.from(users)
			.where(eq(users.id, user.id));
		expect(Number(refunded?.storageUsedBytes)).toBe(0);
		const events = await db
			.select({ event: uploadEvents.event, status: uploadEvents.status })
			.from(uploadEvents)
			.where(eq(uploadEvents.uploadId, body.upload.id));
		expect(events.some((event) => event.event === 'failed' && event.status === 'failed')).toBe(
			true,
		);
	}, 20_000);
});

describe('deletion tombstones', () => {
	test('replays a missed permanent-delete event and tolerates duplicate delivery', async () => {
		const user = await createUser('tombstone-replay');
		const uploaded = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'tombstone-replay.png',
			type: 'image/png',
		});
		expect(uploaded.status).toBe(201);
		const body = (await uploaded.json()) as UploadResponse;
		const headers = { 'X-API-Key': user.secret };

		const trashed = await fetch(`${baseUrl}/api/uploads/${body.upload.id}`, {
			method: 'DELETE',
			headers,
		});
		expect(trashed.status).toBe(200);

		let allowDeletes = false;
		const delivered: RealtimeEvent[] = [];
		const originalPublishToUser = runtime.hub.publishToUser.bind(runtime.hub);
		const publishSpy = spyOn(runtime.hub, 'publishToUser').mockImplementation(
			async (userId, event) => {
				if (event.type === 'upload.deleted' && userId === user.id) {
					if (!allowDeletes) throw new Error('realtime offline');
					delivered.push(event);
				}
				return originalPublishToUser(userId, event);
			},
		);
		const consoleError = spyOn(console, 'error').mockImplementation(() => {});

		try {
			const purged = await fetch(`${baseUrl}/api/uploads/${body.upload.id}/permanent`, {
				method: 'DELETE',
				headers,
			});
			expect(purged.status).toBe(200);
			expect(delivered).toHaveLength(0);

			const [tombstone] = await db
				.select()
				.from(uploadDeletionTombstones)
				.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
			expect(tombstone?.shortId).toBe(body.upload.shortId);
			expect(tombstone?.ownerUserId).toBe(user.id);
			expect(tombstone?.replayedAt).toBeNull();
			expect(tombstone?.expiresAt.getTime()).toBeGreaterThan(Date.now());

			allowDeletes = true;
			const first = await runtime.reconciler.runOnce();
			expect(first.deletionEventsReplayed).toBe(1);
			expect(delivered).toHaveLength(1);
			const [replayed] = await db
				.select({ replayedAt: uploadDeletionTombstones.replayedAt })
				.from(uploadDeletionTombstones)
				.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
			expect(replayed?.replayedAt).not.toBeNull();

			const second = await runtime.reconciler.runOnce();
			expect(second.deletionEventsReplayed).toBe(0);
			expect(delivered).toHaveLength(1);

			// Simulate a crash after publishing but before the replayed marker was
			// committed. The duplicate event carries the same payload; clients remove
			// by upload id, so applying it twice is a no-op.
			await db
				.update(uploadDeletionTombstones)
				.set({ replayedAt: null })
				.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
			const duplicate = await runtime.reconciler.runOnce();
			expect(duplicate.deletionEventsReplayed).toBe(1);
			expect(delivered).toHaveLength(2);
			expect(delivered[1]?.payload).toEqual(delivered[0]?.payload);
		} finally {
			publishSpy.mockRestore();
			consoleError.mockRestore();
		}
	}, 30_000);

	test('does not replay a tombstone leased by another API replica', async () => {
		const user = await createUser('tombstone-lease');
		const uploaded = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'tombstone-lease.png',
			type: 'image/png',
		});
		expect(uploaded.status).toBe(201);
		const body = (await uploaded.json()) as UploadResponse;
		const headers = { 'X-API-Key': user.secret };
		expect(
			(
				await fetch(`${baseUrl}/api/uploads/${body.upload.id}`, {
					method: 'DELETE',
					headers,
				})
			).status,
		).toBe(200);
		expect(
			(
				await fetch(`${baseUrl}/api/uploads/${body.upload.id}/permanent`, {
					method: 'DELETE',
					headers,
				})
			).status,
		).toBe(200);

		const delivered: RealtimeEvent[] = [];
		const originalPublishToUser = runtime.hub.publishToUser.bind(runtime.hub);
		const publishSpy = spyOn(runtime.hub, 'publishToUser').mockImplementation(
			async (userId, event) => {
				if (event.type === 'upload.deleted' && userId === user.id) delivered.push(event);
				return originalPublishToUser(userId, event);
			},
		);
		try {
			await db
				.update(uploadDeletionTombstones)
				.set({
					claimedUntil: new Date(Date.now() + 60_000),
					claimId: 'other-replica',
				})
				.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
			const blocked = await runtime.reconciler.runOnce();
			expect(blocked.deletionEventsReplayed).toBe(0);
			expect(delivered).toHaveLength(0);

			await db
				.update(uploadDeletionTombstones)
				.set({ claimedUntil: new Date(Date.now() - 1_000) })
				.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
			const replayed = await runtime.reconciler.runOnce();
			expect(replayed.deletionEventsReplayed).toBe(1);
			expect(delivered).toHaveLength(1);
		} finally {
			publishSpy.mockRestore();
		}
	}, 30_000);

	test('does not acknowledge a tombstone when cross-instance fanout fails', async () => {
		const user = await createUser('tombstone-fanout');
		const uploaded = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'tombstone-fanout.png',
			type: 'image/png',
		});
		expect(uploaded.status).toBe(201);
		const body = (await uploaded.json()) as UploadResponse;
		const headers = { 'X-API-Key': user.secret };
		expect(
			(
				await fetch(`${baseUrl}/api/uploads/${body.upload.id}`, {
					method: 'DELETE',
					headers,
				})
			).status,
		).toBe(200);
		const deleted = await fetch(`${baseUrl}/api/uploads/${body.upload.id}/permanent`, {
			method: 'DELETE',
			headers,
		});
		expect(deleted.status).toBe(200);

		const bridgePublish = spyOn(runtime.bridge, 'publish').mockRejectedValue(
			new Error('notify unavailable'),
		);
		const consoleError = spyOn(console, 'error').mockImplementation(() => {});
		try {
			const blocked = await runtime.reconciler.runOnce();
			expect(blocked.deletionEventsReplayed).toBe(0);
			const [pending] = await db
				.select()
				.from(uploadDeletionTombstones)
				.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
			expect(pending?.replayedAt).toBeNull();
			expect(pending?.claimedUntil).toBeNull();
			expect(pending?.claimId).toBeNull();
		} finally {
			bridgePublish.mockRestore();
			consoleError.mockRestore();
		}

		const recovered = await runtime.reconciler.runOnce();
		expect(recovered.deletionEventsReplayed).toBe(1);
	}, 30_000);

	test('records a tombstone when the expiry sweep permanently deletes an upload', async () => {
		const user = await createUser('tombstone-expired');
		const uploaded = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'tombstone-expired.png',
			type: 'image/png',
		});
		expect(uploaded.status).toBe(201);
		const body = (await uploaded.json()) as UploadResponse;
		await db
			.update(uploads)
			.set({ expiresAt: new Date(Date.now() - 1_000) })
			.where(eq(uploads.id, body.upload.id));

		const result = await sweepExpiredUploads({ hub: runtime.hub });
		expect(result.deleted).toBe(1);
		const [tombstone] = await db
			.select()
			.from(uploadDeletionTombstones)
			.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
		expect(tombstone?.shortId).toBe(body.upload.shortId);
		expect(tombstone?.ownerUserId).toBe(user.id);
		expect(tombstone?.replayedAt).toBeNull();
	}, 20_000);

	test('leaves tombstones when an administrator deletes an account with uploads', async () => {
		const admin = await createUser('tombstone-admin', 'admin');
		const cookie = await login('tombstone-admin', admin.password);
		const target = await createUser('tombstone-deleted-user');
		const uploaded = await upload(target.secret, {
			buffer: await pngFixture(),
			name: 'tombstone-user-delete.png',
			type: 'image/png',
		});
		expect(uploaded.status).toBe(201);
		const body = (await uploaded.json()) as UploadResponse;

		const deleted = await fetch(`${baseUrl}/api/admin/users/${target.id}`, {
			method: 'DELETE',
			headers: { cookie },
		});
		expect(deleted.status).toBe(200);

		const [tombstone] = await db
			.select()
			.from(uploadDeletionTombstones)
			.where(eq(uploadDeletionTombstones.uploadId, body.upload.id));
		expect(tombstone?.shortId).toBe(body.upload.shortId);
		expect(tombstone?.ownerUserId).toBeNull();
		expect(tombstone?.replayedAt).toBeNull();
	}, 20_000);

	test('expires old tombstones and trims the table to its row cap', async () => {
		const now = new Date('2026-11-14T12:00:00.000Z');
		const tombstone = (createdAt: Date, expiresAt: Date, shortId: string) => ({
			uploadId: crypto.randomUUID(),
			shortId,
			ownerUserId: null,
			createdAt,
			expiresAt,
		});
		const expiredA = tombstone(
			new Date(now.getTime() - 72 * 3_600_000),
			new Date(now.getTime() - 60_000),
			'TombA01',
		);
		const expiredB = tombstone(
			new Date(now.getTime() - 48 * 3_600_000),
			new Date(now.getTime() - 30_000),
			'TombB01',
		);
		const oldestFresh = tombstone(
			new Date(now.getTime() - 4 * 3_600_000),
			new Date(now.getTime() + 86_400_000),
			'TombC01',
		);
		const nextFresh = tombstone(
			new Date(now.getTime() - 3 * 3_600_000),
			new Date(now.getTime() + 86_400_000),
			'TombD01',
		);
		const keptA = tombstone(
			new Date(now.getTime() - 2 * 3_600_000),
			new Date(now.getTime() + 86_400_000),
			'TombE01',
		);
		const keptB = tombstone(
			new Date(now.getTime() - 1 * 3_600_000),
			new Date(now.getTime() + 86_400_000),
			'TombF01',
		);
		// This test asserts exact rows, so it owns the whole table instead of relying
		// on another test's asynchronous cleanup having settled.
		await db.delete(uploadDeletionTombstones);
		await db
			.insert(uploadDeletionTombstones)
			.values([expiredA, expiredB, oldestFresh, nextFresh, keptA, keptB]);
		const result = await sweepUploadDeletionTombstones({ now, batchSize: 10, maxRows: 2 });
		expect(result).toEqual({ expired: 2, trimmed: 2, pendingTrimmed: 2 });
		const remaining = await db
			.select({ uploadId: uploadDeletionTombstones.uploadId })
			.from(uploadDeletionTombstones)
			.orderBy(uploadDeletionTombstones.uploadId);
		expect(remaining.map((row) => row.uploadId).sort()).toEqual(
			[keptA.uploadId, keptB.uploadId].sort(),
		);

		const again = await sweepUploadDeletionTombstones({ now, batchSize: 10, maxRows: 2 });
		expect(again).toEqual({ expired: 0, trimmed: 0, pendingTrimmed: 0 });
	}, 20_000);

	test('trims acknowledged tombstones before pending markers', async () => {
		const now = new Date('2026-11-14T12:00:00.000Z');
		const tombstone = (createdAt: Date, shortId: string, replayedAt: Date | null = null) => ({
			uploadId: crypto.randomUUID(),
			shortId,
			ownerUserId: null,
			createdAt,
			expiresAt: new Date(now.getTime() + 86_400_000),
			replayedAt,
		});
		const acknowledgedA = tombstone(
			new Date(now.getTime() - 4 * 3_600_000),
			'TombG01',
			new Date(now.getTime() - 3 * 3_600_000),
		);
		const acknowledgedB = tombstone(
			new Date(now.getTime() - 3 * 3_600_000),
			'TombH01',
			new Date(now.getTime() - 2 * 3_600_000),
		);
		const pendingA = tombstone(new Date(now.getTime() - 2 * 3_600_000), 'TombI01');
		const pendingB = tombstone(new Date(now.getTime() - 1 * 3_600_000), 'TombJ01');
		await db.delete(uploadDeletionTombstones);
		await db
			.insert(uploadDeletionTombstones)
			.values([acknowledgedA, acknowledgedB, pendingA, pendingB]);

		const result = await sweepUploadDeletionTombstones({ now, batchSize: 10, maxRows: 2 });
		expect(result).toEqual({ expired: 0, trimmed: 2, pendingTrimmed: 0 });
		const remaining = await db
			.select({ uploadId: uploadDeletionTombstones.uploadId })
			.from(uploadDeletionTombstones);
		expect(remaining.map((row) => row.uploadId).sort()).toEqual(
			[pendingA.uploadId, pendingB.uploadId].sort(),
		);
	}, 20_000);

	test('retries durable filesystem cleanup after a committed delete', async () => {
		const user = await createUser('durable-file-delete');
		const uploaded = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'durable-file-delete.png',
			type: 'image/png',
		});
		expect(uploaded.status).toBe(201);
		const body = (await uploaded.json()) as UploadResponse;
		expect(await readOriginalFile(body.upload.shortId, body.upload.extension)).not.toBeNull();

		await db.insert(uploadFileDeletions).values({
			uploadId: body.upload.id,
			shortId: body.upload.shortId,
			extension: body.upload.extension,
			nextAttemptAt: new Date(Date.now() - 1_000),
		});
		const result = await sweepUploadFileDeletions({ batchSize: 10 });
		expect(result).toEqual({ deleted: 1, failed: 0 });
		expect(await readOriginalFile(body.upload.shortId, body.upload.extension)).toBeNull();
		const [queued] = await db
			.select()
			.from(uploadFileDeletions)
			.where(eq(uploadFileDeletions.uploadId, body.upload.id));
		expect(queued).toBeUndefined();
	}, 20_000);
});

describe('browser check', () => {
	test('gates login with a single-use proof', async () => {
		const user = await createUser('captchauser');
		const challengeResponse = await fetch(`${baseUrl}/api/auth/captcha`);
		expect(challengeResponse.status).toBe(200);
		expect(challengeResponse.headers.get('cache-control')).toContain('no-store');
		const challenge = (await challengeResponse.json()) as CaptchaChallenge;
		expect(challenge.challenge).toMatch(/^[a-f0-9]{32}$/);
		expect(challenge.difficulty).toBe(4);
		expect(challenge.purpose).toBe('login');
		expect(challenge.token).toContain('.');
		expect(challenge.visual.image).toStartWith('data:image/svg+xml;base64,');
		expect(challenge.visual.prompt).toMatch(
			/^Click (the star|the (pink|blue|green|orange|purple) circle|the shape that is different)\.$/,
		);

		const invalidPurpose = await fetch(`${baseUrl}/api/auth/captcha?purpose=setup`);
		expect(invalidPurpose.status).toBe(422);

		const payload = { username: 'captchauser', password: user.password };
		const missing = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
		});
		expect(missing.status).toBe(422);

		const invalid = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				...payload,
				captchaToken: challenge.token,
				captchaNonce: 'not-a-nonce',
				wasmProof: '0'.repeat(64),
				signals: humanSignals,
			}),
		});
		expect(invalid.status).toBe(403);

		const wrongFlowProof = await captchaProof('register');
		const wrongFlow = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...payload, ...wrongFlowProof }),
		});
		expect(wrongFlow.status).toBe(403);

		const badWasmProof = await captchaProof();
		const invalidWasm = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				...payload,
				...badWasmProof,
				wasmProof: '0'.repeat(64),
			}),
		});
		expect(invalidWasm.status).toBe(403);

		const automatedProof = await captchaProof();
		const automated = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				...payload,
				...automatedProof,
				signals: { ...automatedProof.signals, webdriver: true },
			}),
		});
		expect(automated.status).toBe(403);

		const noEnvironmentProof = await captchaProof();
		const noEnvironment = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				...payload,
				...noEnvironmentProof,
				signals: { ...noEnvironmentProof.signals, environment: false },
			}),
		});
		expect(noEnvironment.status).toBe(403);

		const noInputProof = await captchaProof();
		const noInput = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				...payload,
				...noInputProof,
				signals: { ...noInputProof.signals, pointerDowns: 0, keyPresses: 0 },
			}),
		});
		expect(noInput.status).toBe(403);

		const proof = await captchaProof();
		const accepted = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...payload, ...proof }),
		});
		expect(accepted.status).toBe(200);

		const fallbackProof = await captchaProof('login', {
			signals: { ...humanSignals, webdriver: true },
			withVisual: true,
		});
		const fallbackAccepted = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...payload, ...fallbackProof }),
		});
		expect(fallbackAccepted.status).toBe(200);

		const replayed = await fetch(`${baseUrl}/api/auth/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ ...payload, ...proof }),
		});
		expect(replayed.status).toBe(403);
	}, 20_000);
});

describe('expired upload cleanup', () => {
	test('deletes expired rows, files and quota while keeping active shares', async () => {
		const user = await createUser('sweeper');
		const expiringResponse = await upload(
			user.secret,
			{ buffer: await pngFixture(), name: 'expiring.png', type: 'image/png' },
			{ 'X-Kuva-Expires-At': new Date(Date.now() + 60_000).toISOString() },
		);
		expect(expiringResponse.status).toBe(201);
		const expiring = (await expiringResponse.json()) as UploadResponse;

		const activeResponse = await upload(user.secret, {
			buffer: await pngFixture(),
			name: 'active.png',
			type: 'image/png',
		});
		expect(activeResponse.status).toBe(201);
		const active = (await activeResponse.json()) as UploadResponse;

		await db
			.update(uploads)
			.set({ expiresAt: new Date(Date.now() - 1_000) })
			.where(eq(uploads.id, expiring.upload.id));

		expect(
			await readOriginalFile(expiring.upload.shortId, expiring.upload.extension),
		).not.toBeNull();
		expect(await readThumbnailFile(expiring.upload.shortId)).not.toBeNull();

		const result = await sweepExpiredUploads({ hub: runtime.hub }, { batchSize: 100 });
		expect(result.deleted).toBe(1);
		expect(result.bytesFreed).toBe(expiring.upload.sizeBytes);

		expect(await readOriginalFile(expiring.upload.shortId, expiring.upload.extension)).toBeNull();
		expect(await readThumbnailFile(expiring.upload.shortId)).toBeNull();
		expect(await fetch(expiring.upload.rawUrl)).toHaveProperty('status', 404);

		const rows = await db.select().from(uploads);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe(active.upload.id);

		const [freshUser] = await db.select().from(users).where(eq(users.id, user.id));
		expect(Number(freshUser?.storageUsedBytes)).toBe(active.upload.sizeBytes);
		expect((await fetch(active.upload.rawUrl)).status).toBe(200);

		const second = await sweepExpiredUploads({ hub: runtime.hub }, { batchSize: 100 });
		expect(second).toEqual({ deleted: 0, bytesFreed: 0 });

		await db
			.update(uploads)
			.set({ status: 'processing', updatedAt: new Date(Date.now() - 3_600_000) })
			.where(eq(uploads.id, active.upload.id));
		const stale = await sweepStaleProcessingUploads(
			{ hub: runtime.hub },
			{ batchSize: 100, staleAfterMs: 30 * 60_000 },
		);
		expect(stale.failed).toBe(1);
		expect(stale.bytesFreed).toBe(active.upload.sizeBytes);
		const [failedRow] = await db.select().from(uploads).where(eq(uploads.id, active.upload.id));
		expect(failedRow?.status).toBe('failed');
		expect(failedRow?.statusReason).toContain('timed out');
		expect(Number(failedRow?.sizeBytes)).toBe(0);
		const [refundedUser] = await db.select().from(users).where(eq(users.id, user.id));
		expect(Number(refundedUser?.storageUsedBytes)).toBe(0);
		expect((await fetch(active.upload.rawUrl)).status).toBe(404);
		const library = await fetch(`${baseUrl}/api/uploads`, {
			headers: { authorization: `Bearer ${user.secret}` },
		});
		expect(((await library.json()) as UploadListResponse).total).toBe(0);
	}, 30_000);
});

test('serves themed API docs with an absolute OpenAPI spec URL', async () => {
	const page = await fetch(`${baseUrl}/api/docs`);
	expect(page.status).toBe(200);
	const html = await page.text();
	expect(html).toContain('data-url="/api/docs/json"');
	expect(html).not.toContain('data-url="api/docs/json"');
	expect(html).toContain('--scalar-background-1: #0f0f11');
	expect(html).toContain('--scalar-color-accent: #c9b8ff');
	expect(html).toContain('#tag/instance');
	expect(html).toContain('"forceDarkModeState":"dark"');

	const spec = await fetch(`${baseUrl}/api/docs/json`);
	expect(spec.status).toBe(200);
	const document = (await spec.json()) as {
		openapi?: string;
		paths?: Record<string, Record<string, { tags?: string[] }>>;
	};
	expect(document.openapi).toBe('3.0.3');

	const operations = Object.values(document.paths ?? {}).flatMap((methods) =>
		Object.values(methods),
	);
	expect(operations.length).toBeGreaterThan(0);
	expect(operations.every((operation) => (operation.tags?.length ?? 0) > 0)).toBe(true);
	const tags = new Set(operations.flatMap((operation) => operation.tags ?? []));
	expect(tags).toContain('Auth');
	expect(tags).toContain('Uploads');
	expect(tags).toContain('Admin');
	expect(tags).toContain('Instance');
}, 15_000);

describe('realtime authorization', () => {
	test('delivers an upload only to the user who created it', async () => {
		const alice = await createUser('alice');
		const bob = await createUser('bob');
		const aliceCookie = await login('alice', alice.password);
		const bobCookie = await login('bob', bob.password);

		const aliceSocket = await connectWebSocket(aliceCookie);
		const bobSocket = await connectWebSocket(bobCookie);
		const bobEvents: RealtimeEvent[] = [];
		bobSocket.addEventListener('message', (event) => {
			const parsed = parseMessage(event.data);
			if (isRealtimeEvent(parsed)) bobEvents.push(parsed);
		});

		const created = waitForEvent(aliceSocket, (event) => event.type === 'upload.created');
		const response = await upload(alice.secret, {
			buffer: await pngFixture(),
			name: 'private.png',
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		const event = await created;

		expect(event.type).toBe('upload.created');
		if (event.type !== 'upload.created') throw new Error('Unexpected event');
		expect(event.payload.upload.id).toBe(body.upload.id);
		expect(event.payload.upload.shortId).toBe(body.upload.shortId);

		await Bun.sleep(500);
		const leaked = bobEvents.filter(
			(candidate) =>
				candidate.type.startsWith('upload.') &&
				'upload' in candidate.payload &&
				candidate.payload.upload?.id === body.upload.id,
		);
		expect(leaked).toHaveLength(0);
	}, 20_000);

	test('rejects a WebSocket connection without a session cookie', async () => {
		const outcome = await websocketOutcome();
		expect(outcome).not.toBe('open');
	}, 10_000);

	test('keeps a socket alive through heartbeats and releases it on close', async () => {
		const alice = await createUser('heartbeat');
		const cookie = await login('heartbeat', alice.password);
		const waitForCount = async (expected: number): Promise<number> => {
			const deadline = Date.now() + 3000;
			let count = runtime.hub.activeConnections();
			while (count !== expected && Date.now() < deadline) {
				await Bun.sleep(25);
				count = runtime.hub.activeConnections();
			}
			return count;
		};

		expect(await waitForCount(0)).toBe(0);
		const socket = await connectWebSocket(cookie);
		expect(await waitForCount(1)).toBe(1);

		let closed = false;
		socket.addEventListener('close', () => {
			closed = true;
		});
		socket.send(JSON.stringify({ type: 'ping' }));
		await Bun.sleep(250);
		expect(closed).toBe(false);
		expect(runtime.hub.activeConnections()).toBe(1);

		socket.close();
		expect(await waitForCount(0)).toBe(0);
	}, 10_000);
});

describe('instance settings', () => {
	const customLogo =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
	const custom = {
		...DEFAULT_INSTANCE_SETTINGS,
		name: 'Acme Vault',
		logo: customLogo,
		publicUrl: 'https://vault.example.com',
		headline: 'Keep it close.',
		headlineAccent: 'Share it fast.',
		description: 'A private vault for the team.',
		footerText: 'Acme Vault · internal use only',
		accentColor: '#ff8800',
		backgroundColor: '#101820',
		surfaceColor: '#1d2530',
		textColor: '#f0f4f8',
		font: 'mono' as const,
	};

	test('serves defaults before setup and persists branding during setup', async () => {
		const before = await fetch(`${baseUrl}/api/instance`);
		expect(before.status).toBe(200);
		expect(before.headers.get('cache-control')).toBe('no-store');
		const defaults = (await before.json()) as InstanceSettingsDTO;
		expect(defaults.name).toBe(DEFAULT_INSTANCE_SETTINGS.name);
		expect(defaults.logo).toBeNull();
		expect(defaults.publicUrl).toBeNull();
		expect(defaults.monoFont).toBe('mono');
		expect(defaults.customMonoFont).toBeNull();
		expect(defaults.cornerShape).toBe('squircle');
		expect(defaults.borderRadius).toBe(14);

		const response = await fetch(`${baseUrl}/api/setup`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				username: 'owner',
				password: 'owner-password',
				instance: custom,
			}),
		});
		expect(response.status).toBe(201);

		const after = await fetch(`${baseUrl}/api/instance`);
		expect(after.status).toBe(200);
		expect(await after.json()).toEqual(custom);
	}, 20_000);

	test('allows only administrators to update instance settings', async () => {
		const admin = await createUser('brand-admin', 'admin');
		const member = await createUser('brand-member');
		const adminCookie = await login('brand-admin', admin.password);
		const memberCookie = await login('brand-member', member.password);

		const denied = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie: memberCookie },
			body: JSON.stringify({ name: 'Not allowed' }),
		});
		expect(denied.status).toBe(403);

		const response = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie: adminCookie },
			body: JSON.stringify({ name: 'Private Cloud', accentColor: '#ff8800', font: 'serif' }),
		});
		expect(response.status).toBe(200);
		const updated = (await response.json()) as InstanceSettingsDTO;
		expect(updated.name).toBe('Private Cloud');
		expect(updated.accentColor).toBe('#ff8800');
		expect(updated.font).toBe('serif');
		expect(updated.headline).toBe(DEFAULT_INSTANCE_SETTINGS.headline);
		expect(updated.cornerShape).toBe('squircle');
		expect(updated.borderRadius).toBe(14);

		const publicSettings = await fetch(`${baseUrl}/api/instance`);
		const visible = (await publicSettings.json()) as InstanceSettingsDTO;
		expect(visible.name).toBe('Private Cloud');
	}, 20_000);

	test('stores a normalized public origin and applies it to links and CORS', async () => {
		const admin = await createUser('public-url-admin', 'admin');
		const cookie = await login('public-url-admin', admin.password);

		for (const publicUrl of [
			'https://vault.example.com/path',
			'https://vault.example.com/?from=test',
			'https://user:pass@vault.example.com',
			'ftp://vault.example.com',
			'vault.example.com',
		]) {
			const response = await fetch(`${baseUrl}/api/admin/instance`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json', cookie },
				body: JSON.stringify({ publicUrl }),
			});
			expect(response.status).toBe(422);
		}

		const saved = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ publicUrl: 'https://vault.example.com/' }),
		});
		expect(saved.status).toBe(200);
		const settings = (await saved.json()) as InstanceSettingsDTO;
		expect(settings.publicUrl).toBe('https://vault.example.com');

		const cors = await fetch(`${baseUrl}/api/health`, {
			headers: { origin: 'https://vault.example.com' },
		});
		expect(cors.headers.get('access-control-allow-origin')).toBe('https://vault.example.com');

		const response = await upload(admin.secret, {
			buffer: await pngFixture(),
			name: 'public-origin.png',
			type: 'image/png',
		});
		expect(response.status).toBe(201);
		const body = (await response.json()) as UploadResponse;
		expect(body.upload.url.startsWith('https://vault.example.com/')).toBe(true);
		expect(body.upload.rawUrl.startsWith('https://vault.example.com/')).toBe(true);

		const cleared = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ publicUrl: null }),
		});
		expect(cleared.status).toBe(200);
		expect(((await cleared.json()) as InstanceSettingsDTO).publicUrl).toBeNull();
	}, 20_000);

	test('rejects invalid colors and fonts', async () => {
		const admin = await createUser('brand-validation', 'admin');
		const cookie = await login('brand-validation', admin.password);
		const badColor = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ accentColor: 'orange' }),
		});
		expect(badColor.status).toBe(422);

		const badFont = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ font: 'comic-sans' }),
		});
		expect(badFont.status).toBe(422);

		const badLogo = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ logo: 'data:image/png;base64,not-valid!' }),
		});
		expect(badLogo.status).toBe(422);

		const badShape = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ cornerShape: 'bevel' }),
		});
		expect(badShape.status).toBe(422);

		const badRadius = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ borderRadius: 99 }),
		});
		expect(badRadius.status).toBe(422);

		const fractionalRadius = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ borderRadius: 14.5 }),
		});
		expect(fractionalRadius.status).toBe(422);
	}, 20_000);

	test('requires an imported font before selecting the custom font', async () => {
		const admin = await createUser('brand-custom', 'admin');
		const cookie = await login('brand-custom', admin.password);
		const response = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ font: 'custom' }),
		});
		expect(response.status).toBe(422);

		const monoResponse = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ monoFont: 'custom' }),
		});
		expect(monoResponse.status).toBe(422);
	}, 20_000);

	test('serves both imported font stylesheets and their files', async () => {
		const version = 'b'.repeat(32);
		const monoVersion = 'd'.repeat(32);
		const admin = await createUser('brand-font', 'admin');
		const cookie = await login('brand-font', admin.password);
		const saved = await fetch(`${baseUrl}/api/admin/instance`, {
			method: 'PATCH',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({
				font: 'custom',
				customFont: {
					family: 'Inter',
					id: 'inter',
					weight: '100 900',
					variable: true,
					version,
				},
				monoFont: 'custom',
				customMonoFont: {
					family: 'IBM Plex Mono',
					id: 'ibm-plex-mono',
					weight: '400',
					variable: false,
					version: monoVersion,
				},
			}),
		});
		expect(saved.status).toBe(200);
		const settings = (await saved.json()) as InstanceSettingsDTO;
		expect(settings.customFont?.family).toBe('Inter');
		expect(settings.customMonoFont?.family).toBe('IBM Plex Mono');

		const css = await fetch(`${baseUrl}/api/instance/font.css`);
		expect(css.status).toBe(200);
		expect(css.headers.get('content-type')).toContain('text/css');
		const cssBody = await css.text();
		expect(cssBody).toContain('font-family:"Inter"');
		expect(cssBody).toContain(`/api/instance/font.woff2?v=${version}`);
		expect(cssBody).toContain('font-weight:100 900');
		expect(cssBody).toContain('font-family:"IBM Plex Mono"');
		expect(cssBody).toContain(`/api/instance/font.woff2?v=${monoVersion}`);

		const missing = await fetch(`${baseUrl}/api/instance/font.woff2?v=${'c'.repeat(32)}`);
		expect(missing.status).toBe(404);

		const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x01, 0x02, 0x03, 0x04]);
		await writeInstanceFont(version, bytes);
		await writeInstanceFont(monoVersion, bytes);
		const file = await fetch(`${baseUrl}/api/instance/font.woff2?v=${version}`);
		expect(file.status).toBe(200);
		expect(file.headers.get('content-type')).toBe('font/woff2');
		expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
		const monoFile = await fetch(`${baseUrl}/api/instance/font.woff2?v=${monoVersion}`);
		expect(monoFile.status).toBe(200);
		expect(new Uint8Array(await monoFile.arrayBuffer())).toEqual(bytes);
	}, 20_000);
});

describe('fontsource import', () => {
	test('downloads a variable latin font and stores it by content hash', async () => {
		const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 9, 8, 7, 6]);
		const requests: string[] = [];
		const fetcher = (async (input: string | URL | Request) => {
			const url = input instanceof Request ? input.url : String(input);
			requests.push(url);
			if (url.endsWith('/v1/fonts/inter')) {
				return Response.json({
					id: 'inter',
					family: 'Inter',
					subsets: ['latin'],
					weights: [400],
					defSubset: 'latin',
					version: 'v20',
					npmVersion: '5.3.0',
					variable: true,
					variants: {},
				});
			}
			if (url.endsWith('/inter:vf@5.3.0/latin-wght-normal.woff2')) {
				return new Response(bytes, { headers: { 'content-type': 'font/woff2' } });
			}
			return new Response('Not found', { status: 404 });
		}) as typeof fetch;

		const font = await importFontsource('inter', fetcher);
		expect(font).toMatchObject({
			family: 'Inter',
			id: 'inter',
			weight: '100 900',
			variable: true,
		});
		expect(font.version).toMatch(/^[a-f0-9]{32}$/);
		expect(requests.some((url) => url.endsWith('/inter:vf@5.3.0/latin-wght-normal.woff2'))).toBe(
			true,
		);

		const stored = await readInstanceFont(font.version);
		if (!stored) throw new Error('The imported font was not written to storage');
		expect(new Uint8Array(await stored.arrayBuffer())).toEqual(bytes);
	}, 15_000);

	test('previews a family in its own font and reuses the download', async () => {
		const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
		let fileDownloads = 0;
		const fetcher = (async (input: string | URL | Request) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.endsWith('/v1/fonts/preview-probe')) {
				return Response.json({
					id: 'preview-probe',
					family: 'Preview Probe',
					subsets: ['latin'],
					weights: [400],
					defSubset: 'latin',
					npmVersion: '1.0.0',
					version: 'v1',
					variable: true,
					variants: {},
				});
			}
			if (url.endsWith('/preview-probe:vf@1.0.0/latin-wght-normal.woff2')) {
				fileDownloads += 1;
				return new Response(bytes, { headers: { 'content-type': 'font/woff2' } });
			}
			return new Response('Not found', { status: 404 });
		}) as typeof fetch;

		const first = await previewFontsource('preview-probe', fetcher);
		const second = await previewFontsource('preview-probe', fetcher);
		expect(new Uint8Array(first)).toEqual(bytes);
		expect(new Uint8Array(second)).toEqual(bytes);
		expect(fileDownloads).toBe(1);
	}, 15_000);

	test('requires an admin session for font previews', async () => {
		const response = await fetch(`${baseUrl}/api/admin/fontsource/preview?id=inter`);
		expect(response.status).toBe(401);
	});

	test('ranks Fontsource families by prefix', async () => {
		const fetcher = (async () =>
			Response.json({
				lora: 'Lora',
				inter: 'Inter',
				'inter-tight': 'Inter Tight',
			})) as unknown as typeof fetch;
		const results = await searchFontsource('int', fetcher);
		expect(results.map((font) => font.id)).toEqual(['inter', 'inter-tight']);
	}, 15_000);
});

describe('folders', () => {
	test('creates nested folders, moves uploads and serves a protected public folder', async () => {
		const user = await createUser('folder-user');
		const cookie = await login('folder-user', user.password);
		const authHeaders = { cookie, 'content-type': 'application/json' };

		const createRoot = await fetch(`${baseUrl}/api/folders`, {
			method: 'POST',
			headers: authHeaders,
			body: JSON.stringify({ name: 'Photos' }),
		});
		expect(createRoot.status).toBe(200);
		const root = (await createRoot.json()) as FolderDTO;
		expect(root.name).toBe('Photos');
		expect(root.share.enabled).toBe(true);

		const createChild = await fetch(`${baseUrl}/api/folders`, {
			method: 'POST',
			headers: authHeaders,
			body: JSON.stringify({ name: 'Trips', parentId: root.id }),
		});
		expect(createChild.status).toBe(200);
		const child = (await createChild.json()) as FolderDTO;

		const pngBytes = await pngFixture();
		const pngBuffer = pngBytes.buffer.slice(
			pngBytes.byteOffset,
			pngBytes.byteOffset + pngBytes.byteLength,
		) as ArrayBuffer;
		const form = new FormData();
		form.append('file', new File([pngBuffer], 'inside.png', { type: 'image/png' }));
		const uploadResponse = await fetch(`${baseUrl}/api/upload`, {
			method: 'POST',
			headers: { cookie, 'x-kuva-folder-id': child.id },
			body: form,
		});
		expect(uploadResponse.status).toBe(201);
		const uploaded = (await uploadResponse.json()) as UploadResponse;
		expect(uploaded.upload.folderId).toBe(child.id);

		const contentsResponse = await fetch(
			`${baseUrl}/api/folders/contents?folderId=${encodeURIComponent(child.id)}`,
			{ headers: { cookie } },
		);
		expect(contentsResponse.status).toBe(200);
		const contents = (await contentsResponse.json()) as FolderContentsResponse;
		expect(contents.folder?.id).toBe(child.id);
		expect(contents.uploads.map((item) => item.id)).toContain(uploaded.upload.id);
		expect(contents.breadcrumbs.map((crumb) => crumb.name)).toEqual([
			'All files',
			'Photos',
			'Trips',
		]);

		const publicResponse = await fetch(`${baseUrl}/api/public/folders/${root.share.shortId}`);
		expect(publicResponse.status).toBe(200);
		const publicRoot = (await publicResponse.json()) as PublicFolderDTO;
		expect(publicRoot.folders.map((entry) => entry.name)).toContain('Trips');

		const publicChildResponse = await fetch(
			`${baseUrl}/api/public/folders/${root.share.shortId}?folder=${encodeURIComponent(child.id)}`,
		);
		const publicChild = (await publicChildResponse.json()) as PublicFolderDTO;
		expect(publicChild.files.map((file) => file.name)).toContain('inside.png');
		const raw = await fetch(publicChild.files[0]!.rawUrl);
		expect(raw.status).toBe(200);
		expect(raw.headers.get('content-type')).toBe('image/png');

		const protect = await fetch(`${baseUrl}/api/folders/${root.id}/share`, {
			method: 'PATCH',
			headers: authHeaders,
			body: JSON.stringify({ password: 'folder-pass-123' }),
		});
		expect(protect.status).toBe(200);
		const lockedResponse = await fetch(`${baseUrl}/api/public/folders/${root.share.shortId}`);
		const locked = (await lockedResponse.json()) as PublicFolderDTO;
		expect(locked.locked).toBe(true);

		const unlock = await fetch(`${baseUrl}/api/public/folders/${root.share.shortId}/unlock`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ password: 'folder-pass-123' }).toString(),
			redirect: 'manual',
		});
		expect(unlock.status).toBe(303);
		const unlockCookie = unlock.headers.get('set-cookie')?.split(';')[0] ?? '';
		expect(unlockCookie.length).toBeGreaterThan(10);
		const unlockedChild = await fetch(
			`${baseUrl}/api/public/folders/${root.share.shortId}?folder=${encodeURIComponent(child.id)}`,
			{ headers: { cookie: unlockCookie } },
		);
		const unlocked = (await unlockedChild.json()) as PublicFolderDTO;
		expect(unlocked.locked).toBe(false);
		expect(unlocked.files.map((file) => file.name)).toContain('inside.png');

		const move = await fetch(`${baseUrl}/api/uploads/bulk-move`, {
			method: 'POST',
			headers: authHeaders,
			body: JSON.stringify({ ids: [uploaded.upload.id], folderId: root.id }),
		});
		expect(move.status).toBe(200);
		const moved = (await move.json()) as { uploads: UploadDTO[] };
		expect(moved.uploads[0]?.folderId).toBe(root.id);
	}, 20_000);
});
