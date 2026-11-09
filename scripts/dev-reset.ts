#!/usr/bin/env bun
/**
 * Rebuilds local development state: stops the dev server started by
 * `bun run dev`, removes the dev Postgres and Dragonfly volumes, starts fresh
 * containers, applies migrations and runs the dev server in the foreground.
 *
 * Uploaded files under STORAGE_PATH are intentionally left in place.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stopTrackedDevServer } from './dev-process';

const root = join(import.meta.dir, '..');
const compose = ['docker', 'compose', '-f', 'docker-compose.dev.yml'];

function fail(message: string): never {
	console.error(`[kuva] ${message}`);
	process.exit(1);
}

function port(name: string, fallback: number): number {
	const raw = process.env[name];
	const value = raw === undefined ? fallback : Number(raw);
	if (!Number.isInteger(value) || value < 1 || value > 65_535) {
		fail(`${name} must be a port between 1 and 65535.`);
	}
	return value;
}

async function canBind(value: number): Promise<boolean> {
	let server;
	try {
		server = Bun.serve({
			hostname: '127.0.0.1',
			port: value,
			fetch: () => new Response(null, { status: 204 }),
		});
	} catch {
		return false;
	}
	await server.stop(true);
	return true;
}

async function waitForFreePorts(ports: Array<{ label: string; value: number }>): Promise<void> {
	const deadline = Date.now() + 10_000;
	let busy: string[] = [];

	while (Date.now() < deadline) {
		const results = await Promise.all(
			ports.map(async (entry) => ({ ...entry, free: await canBind(entry.value) })),
		);
		busy = results.filter((entry) => !entry.free).map((entry) => `${entry.label} :${entry.value}`);
		if (busy.length === 0) return;
		await Bun.sleep(150);
	}

	fail(
		`${busy.join(', ')} is still in use. Stop the process using it and run bun run dev:reset again.`,
	);
}

async function run(label: string, args: string[]): Promise<void> {
	console.log(`\n[kuva] ${label}`);
	const child = Bun.spawn(args, {
		cwd: root,
		env: process.env,
		stdin: 'inherit',
		stdout: 'inherit',
		stderr: 'inherit',
	});
	const code = await child.exited;
	if (code !== 0) fail(`${label} failed (exit code ${code}).`);
}

async function startDev(): Promise<number> {
	const child = Bun.spawn(['bun', 'run', 'dev'], {
		cwd: root,
		env: process.env,
		stdin: 'inherit',
		stdout: 'inherit',
		stderr: 'inherit',
	});

	const forward = (signal: 'SIGINT' | 'SIGTERM') => {
		try {
			child.kill(signal);
		} catch {
			// The child may already have exited.
		}
	};
	const onSigint = () => forward('SIGINT');
	const onSigterm = () => forward('SIGTERM');
	process.on('SIGINT', onSigint);
	process.on('SIGTERM', onSigterm);

	try {
		return await child.exited;
	} finally {
		process.off('SIGINT', onSigint);
		process.off('SIGTERM', onSigterm);
	}
}

async function main(): Promise<number> {
	if (!existsSync(join(root, '.env'))) {
		fail('Missing .env. Copy .env.example to .env and configure the database first.');
	}
	if (!process.env.DATABASE_URL?.trim()) {
		fail('DATABASE_URL is not set. Check the root .env file.');
	}

	const webPort = port('DEV_WEB_PORT', 3001);
	const apiPort = port('DEV_API_PORT', 3002);
	if (webPort === apiPort) fail('DEV_WEB_PORT and DEV_API_PORT must be different.');

	await stopTrackedDevServer();
	await waitForFreePorts([
		{ label: 'DEV_WEB_PORT', value: webPort },
		{ label: 'DEV_API_PORT', value: apiPort },
	]);

	console.log('\n[kuva] Recreating local Postgres and Dragonfly data.');
	console.log('[kuva] This removes all local users, upload records, invitations and sessions.');
	await run('removing dev containers and volumes', [...compose, 'down', '-v', '--remove-orphans']);
	await run('starting dev services', [...compose, 'up', '-d', '--wait']);
	await run('applying migrations', ['bun', 'run', 'db:migrate']);

	console.log('\n[kuva] Local data is fresh. Uploaded files were not removed.');
	console.log('[kuva] Starting the app. Press Ctrl+C to stop.\n');
	return startDev();
}

try {
	process.exitCode = await main();
} catch (error) {
	console.error(`[kuva] ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
}
