#!/usr/bin/env bun
/**
 * Runs the API, cleanup worker and SvelteKit dev servers together with inherited stdout.
 * The root .env is loaded by Bun before this script starts, so both children
 * receive DATABASE_URL, SESSION_SECRET and the rest.
 *
 * The browser only talks to the web dev server. Vite proxies API, media and
 * realtime traffic to the API on a fixed internal port, so cookies and image
 * URLs work on one origin even when the shell exports PORT=0.
 */
import { claimDevServer, releaseDevServer } from './dev-process';

try {
	claimDevServer();
} catch (error) {
	console.error(`[kuva] ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
process.on('exit', () => releaseDevServer());

const webPort = Number(process.env.DEV_WEB_PORT ?? 3001);
const apiPort = Number(process.env.DEV_API_PORT ?? 3002);
const publicOrigin = process.env.DEV_PUBLIC_ORIGIN ?? `http://localhost:${webPort}`;

const apiEnv = {
	...process.env,
	PORT: String(apiPort),
	HOST: '127.0.0.1',
	BASE_URL: publicOrigin,
	WEB_ORIGIN: publicOrigin,
};

const webEnv = {
	...process.env,
	DEV_WEB_PORT: String(webPort),
	PUBLIC_API_URL: '',
	API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
	INTERNAL_API_URL: `http://127.0.0.1:${apiPort}`,
};

console.log(`[kuva] web and API on ${publicOrigin} (API proxied from :${apiPort})`);

const children = [
	Bun.spawn(['bun', 'run', 'dev'], {
		cwd: `${import.meta.dir}/../apps/api`,
		env: apiEnv,
		stdout: 'inherit',
		stderr: 'inherit',
		stdin: 'inherit',
	}),
	Bun.spawn(['bun', 'run', 'dev'], {
		cwd: `${import.meta.dir}/../apps/web`,
		env: webEnv,
		stdout: 'inherit',
		stderr: 'inherit',
		stdin: 'inherit',
	}),
	Bun.spawn(['bun', 'run', 'dev'], {
		cwd: `${import.meta.dir}/../apps/cleanup`,
		env: process.env,
		stdout: 'inherit',
		stderr: 'inherit',
		stdin: 'inherit',
	}),
];

let shuttingDown = false;

function shutdown(code = 0) {
	if (shuttingDown) return;
	shuttingDown = true;
	for (const child of children) {
		try {
			child.kill();
		} catch {
			// The process may already have exited.
		}
	}
	process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const result = await Promise.race(children.map((child) => child.exited));
console.error(`\n[kuva] A development process exited (code ${result}). Shutting down.`);
shutdown(result === 0 ? 0 : 1);
