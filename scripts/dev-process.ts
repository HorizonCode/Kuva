/**
 * Tracks the development server's PID so `bun run dev:reset` can stop only the
 * instance started by `bun run dev`. A stale PID file is ignored rather than
 * trusting a recycled PID.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PID_FILE = join(import.meta.dir, '..', '.kuva-dev.pid');

function readPid(): number | null {
	if (!existsSync(PID_FILE)) return null;
	const pid = Number(readFileSync(PID_FILE, 'utf8').trim());
	return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function processCommand(pid: number): string {
	const result = Bun.spawnSync(['ps', '-p', String(pid), '-o', 'command='], {
		stdout: 'pipe',
		stderr: 'ignore',
	});
	return result.exitCode === 0 ? result.stdout.toString().trim() : '';
}

function isDevProcess(pid: number): boolean {
	if (!isProcessAlive(pid)) return false;
	const command = processCommand(pid);
	return /\bbun(?:\.exe)?\b/.test(command) && /(scripts[\\/]dev\.ts|\brun\s+dev\b)/.test(command);
}

export function trackedDevServerPid(): number | null {
	const pid = readPid();
	if (pid === null) return null;
	if (isDevProcess(pid)) return pid;
	try {
		unlinkSync(PID_FILE);
	} catch {
		// Another cleanup may have removed it already.
	}
	return null;
}

export function claimDevServer(pid = process.pid): void {
	const existing = trackedDevServerPid();
	if (existing !== null && existing !== pid) {
		throw new Error(`Another dev server is already running (pid ${existing}). Stop it first.`);
	}
	writeFileSync(PID_FILE, `${pid}\n`, { mode: 0o600 });
}

export function releaseDevServer(pid = process.pid): void {
	if (readPid() !== pid) return;
	try {
		unlinkSync(PID_FILE);
	} catch {
		// The file is already gone.
	}
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!isProcessAlive(pid)) return true;
		await Bun.sleep(100);
	}
	return !isProcessAlive(pid);
}

export async function stopTrackedDevServer(timeoutMs = 10_000): Promise<number | null> {
	const pid = trackedDevServerPid();
	if (pid === null) return null;

	console.log(`[kuva] stopping dev server (pid ${pid})`);
	try {
		process.kill(pid, 'SIGTERM');
	} catch {
		// It may have exited between the liveness check and the signal.
	}

	if (await waitForExit(pid, timeoutMs)) {
		releaseDevServer(pid);
		return pid;
	}

	console.warn(
		`[kuva] dev server did not exit within ${Math.round(timeoutMs / 1000)}s; sending SIGKILL.`,
	);
	try {
		process.kill(pid, 'SIGKILL');
	} catch {
		// It may have exited while the timeout was being reported.
	}
	await waitForExit(pid, 2_000);
	releaseDevServer(pid);
	return pid;
}
