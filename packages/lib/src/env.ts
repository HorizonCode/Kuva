import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_MAX_FILE_SIZE,
	DEFAULT_QUOTA_BYTES,
	RETAINED_SOURCE_TTL_DAYS,
	normalizeHttpOrigin,
} from '@kuva/shared';

export interface AppConfig {
	nodeEnv: string;
	isProduction: boolean;
	baseUrl: string;
	webOrigin: string;
	apiOrigins: string[];
	databaseUrl: string;
	redisUrl: string;
	sessionSecret: string;
	port: number;
	host: string;
	storagePath: string;
	storageLowSpacePercent: number;
	smartDevice: string | null;
	smartDeviceType: string | null;
	smartCheckIntervalMs: number;
	maxFileSize: number;
	stripMetadata: boolean;
	defaultQuotaBytes: number;
	sessionTtlDays: number;
	uploadRateLimit: number;
	uploadRateWindowMs: number;
	loginRateLimit: number;
	invitationRateLimit: number;
	notifyChannel: string;
	instanceId: string;
	cookieSecure: boolean;
	expiredCleanupIntervalMs: number;
	expiredCleanupBatchSize: number;
	processingStaleMinutes: number;
	retainedSourceTtlDays: number;
	uploadTombstoneTtlMinutes: number;
	uploadTombstoneMaxRows: number;
	uploadReconcileIntervalMs: number;
	clamavEnabled: boolean;
	clamavHost: string;
	clamavPort: number;
	clamavTimeoutMs: number;
}

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function required(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new Error(`Missing required environment variable ${name}. Copy .env.example to .env.`);
	}
	return value;
}

function integer(name: string, fallback: number): number {
	const raw = process.env[name];
	if (!raw) return fallback;
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed) || parsed < 0) {
		throw new Error(`Environment variable ${name} must be a non-negative integer.`);
	}
	return parsed;
}

function bool(name: string, fallback: boolean): boolean {
	const raw = process.env[name]?.trim().toLowerCase();
	if (!raw) return fallback;
	if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
	if (['0', 'false', 'no', 'off'].includes(raw)) return false;
	throw new Error(`Environment variable ${name} must be true or false.`);
}

function normalizeUrl(value: string, name: string): string {
	try {
		const url = new URL(value);
		return url.toString().replace(/\/$/, '');
	} catch {
		throw new Error(`Environment variable ${name} must be an absolute URL.`);
	}
}

function unique(values: string[]): string[] {
	return [...new Set(values)];
}

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProduction = nodeEnv === 'production';
const envBaseUrl = normalizeUrl(process.env.BASE_URL ?? 'http://localhost:3001', 'BASE_URL');
const envWebOrigin = normalizeUrl(
	process.env.WEB_ORIGIN ?? process.env.BASE_URL ?? 'http://localhost:3001',
	'WEB_ORIGIN',
);
const developmentOrigins = isProduction
	? []
	: ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://127.0.0.1:3001'];

export function loadConfig(): AppConfig {
	const sessionSecret = process.env.SESSION_SECRET?.trim();
	if (!sessionSecret) {
		if (isProduction) {
			throw new Error(
				'SESSION_SECRET is required in production. Generate one with openssl rand -base64 48.',
			);
		}
		console.warn('[kuva] SESSION_SECRET is not set; using an insecure development-only default.');
	}
	const resolvedSecret = sessionSecret ?? 'kuva-development-secret-do-not-use-in-production';

	const rawStorage = process.env.STORAGE_PATH?.trim() || './data/uploads';
	const storagePath = isAbsolute(rawStorage) ? rawStorage : resolve(REPO_ROOT, rawStorage);
	const smartDevice = process.env.SMART_DEVICE?.trim() || null;
	const smartDeviceType = process.env.SMART_DEVICE_TYPE?.trim() || null;
	if (smartDeviceType && !/^[A-Za-z0-9][A-Za-z0-9,+._-]*$/.test(smartDeviceType)) {
		throw new Error('SMART_DEVICE_TYPE must be a valid smartctl device type.');
	}
	const smartCheckIntervalMs = integer('SMART_CHECK_INTERVAL_MS', 900_000);
	if (smartCheckIntervalMs < 60_000) {
		throw new Error('SMART_CHECK_INTERVAL_MS must be at least 60000.');
	}
	const storageLowSpacePercent = integer('STORAGE_LOW_SPACE_PERCENT', 90);
	if (storageLowSpacePercent < 1 || storageLowSpacePercent > 100) {
		throw new Error('STORAGE_LOW_SPACE_PERCENT must be between 1 and 100.');
	}

	const apiOrigins = unique([envBaseUrl, envWebOrigin, ...developmentOrigins]);

	const maxFileSize = integer('MAX_FILE_SIZE', DEFAULT_MAX_FILE_SIZE);
	if (maxFileSize < 1024) throw new Error('MAX_FILE_SIZE must be at least 1024 bytes.');

	const notifyChannel = process.env.NOTIFY_CHANNEL?.trim() || 'kuva_events';
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(notifyChannel)) {
		throw new Error('NOTIFY_CHANNEL must be a valid PostgreSQL identifier.');
	}

	const expiredCleanupIntervalMs = integer('EXPIRED_CLEANUP_INTERVAL_MS', 60_000);
	if (expiredCleanupIntervalMs < 1_000) {
		throw new Error('EXPIRED_CLEANUP_INTERVAL_MS must be at least 1000.');
	}
	const expiredCleanupBatchSize = integer('EXPIRED_CLEANUP_BATCH_SIZE', 100);
	if (expiredCleanupBatchSize < 1 || expiredCleanupBatchSize > 1_000) {
		throw new Error('EXPIRED_CLEANUP_BATCH_SIZE must be between 1 and 1000.');
	}
	const processingStaleMinutes = integer('PROCESSING_STALE_MINUTES', 30);
	if (processingStaleMinutes < 5 || processingStaleMinutes > 24 * 60) {
		throw new Error('PROCESSING_STALE_MINUTES must be between 5 and 1440.');
	}
	const retainedSourceTtlDays = integer('RETAINED_SOURCE_TTL_DAYS', RETAINED_SOURCE_TTL_DAYS);
	if (retainedSourceTtlDays < 1 || retainedSourceTtlDays > 90) {
		throw new Error('RETAINED_SOURCE_TTL_DAYS must be between 1 and 90.');
	}
	const uploadTombstoneTtlMinutes = integer('UPLOAD_TOMBSTONE_TTL_MINUTES', 1_440);
	if (uploadTombstoneTtlMinutes < 5 || uploadTombstoneTtlMinutes > 10_080) {
		throw new Error('UPLOAD_TOMBSTONE_TTL_MINUTES must be between 5 and 10080.');
	}
	const uploadTombstoneMaxRows = integer('UPLOAD_TOMBSTONE_MAX_ROWS', 10_000);
	if (uploadTombstoneMaxRows < 1 || uploadTombstoneMaxRows > 1_000_000) {
		throw new Error('UPLOAD_TOMBSTONE_MAX_ROWS must be between 1 and 1000000.');
	}
	const uploadReconcileIntervalMs = integer('UPLOAD_RECONCILE_INTERVAL_MS', 60_000);
	if (uploadReconcileIntervalMs < 10_000) {
		throw new Error('UPLOAD_RECONCILE_INTERVAL_MS must be at least 10000.');
	}

	const clamavPort = integer('CLAMAV_PORT', 3310);
	if (clamavPort < 1 || clamavPort > 65_535) {
		throw new Error('CLAMAV_PORT must be a TCP port between 1 and 65535.');
	}
	const clamavTimeoutMs = integer('CLAMAV_TIMEOUT_MS', 30_000);
	if (clamavTimeoutMs < 1_000) throw new Error('CLAMAV_TIMEOUT_MS must be at least 1000.');

	return {
		nodeEnv,
		isProduction,
		baseUrl: envBaseUrl,
		webOrigin: envWebOrigin,
		apiOrigins,
		databaseUrl: required('DATABASE_URL'),
		redisUrl: process.env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379',
		sessionSecret: resolvedSecret,
		port: integer('PORT', 3001),
		host: process.env.HOST?.trim() || '0.0.0.0',
		storagePath,
		storageLowSpacePercent,
		smartDevice,
		smartDeviceType,
		smartCheckIntervalMs,
		maxFileSize,
		stripMetadata: bool('STRIP_METADATA', true),
		defaultQuotaBytes: integer('DEFAULT_QUOTA_BYTES', DEFAULT_QUOTA_BYTES),
		sessionTtlDays: integer('SESSION_TTL_DAYS', 30),
		uploadRateLimit: integer('UPLOAD_RATE_LIMIT', 30),
		uploadRateWindowMs: integer('UPLOAD_RATE_WINDOW_MS', 60_000),
		loginRateLimit: integer('LOGIN_RATE_LIMIT', 10),
		invitationRateLimit: integer('INVITATION_RATE_LIMIT', 10),
		notifyChannel,
		instanceId: process.env.INSTANCE_ID?.trim() || crypto.randomUUID(),
		cookieSecure: envBaseUrl.startsWith('https://'),
		expiredCleanupIntervalMs,
		expiredCleanupBatchSize,
		processingStaleMinutes,
		retainedSourceTtlDays,
		uploadTombstoneTtlMinutes,
		uploadTombstoneMaxRows,
		uploadReconcileIntervalMs,
		clamavEnabled: bool('CLAMAV_ENABLED', false),
		clamavHost: process.env.CLAMAV_HOST?.trim() || '127.0.0.1',
		clamavPort,
		clamavTimeoutMs,
	};
}

export const config = loadConfig();

/**
 * Apply the public origin stored in the database, or fall back to the
 * BASE_URL/WEB_ORIGIN environment pair when it is cleared.
 *
 * `apiOrigins` is mutated in place so every request and WebSocket upgrade sees
 * the current allowlist. Previously allowed origins are kept until restart so an
 * administrator changing the setting is not locked out on the old origin.
 */
export function applyPublicUrl(value: string | null): void {
	const baseUrl = value === null ? envBaseUrl : normalizeHttpOrigin(value);
	if (!baseUrl) {
		throw new Error('Public URL must be an absolute http:// or https:// origin.');
	}

	config.baseUrl = baseUrl;
	config.webOrigin = value === null ? envWebOrigin : baseUrl;
	config.cookieSecure = baseUrl.startsWith('https://');

	const origins = unique([...config.apiOrigins, baseUrl, config.webOrigin, ...developmentOrigins]);
	config.apiOrigins.splice(0, config.apiOrigins.length, ...origins);
}
