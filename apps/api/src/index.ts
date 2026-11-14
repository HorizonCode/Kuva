import { applyPublicUrl, ensureStorage } from '@kuva/lib';
import { closeDatabase } from '@kuva/lib';
import { runMigrations } from './db/migrate';
import { config } from '@kuva/lib';
import { createApp } from './app';
import { getInstanceSettings } from './services/instance';
import { inspectSmartStartup } from './services/smart-health';

async function main(): Promise<void> {
	await runMigrations();
	await ensureStorage();
	try {
		const smartStartup = await inspectSmartStartup();
		if (smartStartup.ready && smartStartup.smartctlPath) {
			console.log(`[kuva] SMART startup check passed: ${smartStartup.message}`);
		} else {
			console.warn(`[kuva] SMART startup check: ${smartStartup.message}`);
		}
	} catch (error) {
		console.warn('[kuva] SMART startup check could not be completed', error);
	}

	const settings = await getInstanceSettings();
	if (settings.publicUrl) {
		try {
			applyPublicUrl(settings.publicUrl);
		} catch (error) {
			console.warn('[kuva] stored public URL is invalid; using BASE_URL', error);
		}
	}

	const runtime = createApp();
	await runtime.bridge.start();

	runtime.app.listen({ port: config.port, hostname: config.host });
	const server = runtime.app.server;
	if (!server) throw new Error('Bun server was not created');

	runtime.hub.attachServer(server);
	runtime.hub.startHeartbeat();
	runtime.stats.start();
	runtime.reconciler.start();
	runtime.smart.start();

	console.log(`[kuva] API listening on http://${config.host}:${server.port}`);
	console.log(`[kuva] OpenAPI docs at ${config.baseUrl}/api/docs`);
	console.log(`[kuva] Uploads stored in ${config.storagePath}`);

	let stopping = false;
	const shutdown = async (signal: string): Promise<void> => {
		if (stopping) return;
		stopping = true;
		console.log(`\n[kuva] ${signal} received; shutting down.`);
		runtime.stats.stop();
		runtime.reconciler.stop();
		runtime.smart.stop();
		await runtime.views.stop();
		runtime.hub.stop();
		await runtime.app.stop();
		runtime.limiter.stop();
		await runtime.bridge.stop();
		await closeDatabase();
		process.exit(0);
	};

	process.once('SIGINT', () => void shutdown('SIGINT'));
	process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

try {
	await main();
} catch (error) {
	console.error('[kuva] failed to start', error);
	await closeDatabase().catch(() => undefined);
	process.exit(1);
}
