import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testDatabaseUrl) {
	throw new Error(
		'TEST_DATABASE_URL is required for tests. Copy .env.example to .env and start docker-compose.dev.yml.',
	);
}

const storagePath = fileURLToPath(new URL('./.test-storage/', import.meta.url));

const testRedisUrl = process.env.TEST_REDIS_URL?.trim() || 'redis://127.0.0.1:6379/15';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = testDatabaseUrl;
process.env.REDIS_URL = testRedisUrl;
process.env.SESSION_SECRET = 'kuva-test-session-secret-not-for-production';
process.env.BASE_URL = 'http://127.0.0.1:0';
process.env.WEB_ORIGIN = 'http://127.0.0.1:0';
process.env.STORAGE_PATH = storagePath;
process.env.UPLOAD_RATE_LIMIT = '500';
process.env.LOGIN_RATE_LIMIT = '500';
process.env.ALLOWED_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml';
process.env.INVITATION_RATE_LIMIT = '5';
process.env.STRIP_METADATA = 'true';

await rm(storagePath, { recursive: true, force: true });

const { pingInvitationStore } = await import('@kuva/lib');
try {
	await pingInvitationStore();
} catch (error) {
	throw new Error(
		`Dragonfly is required for tests at ${testRedisUrl}. Start it with docker compose -f docker-compose.dev.yml up -d.`,
		{ cause: error },
	);
}

const { runMigrations } = await import('../src/db/migrate');
await runMigrations();
