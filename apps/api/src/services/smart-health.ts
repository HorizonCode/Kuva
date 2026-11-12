import { access, constants, stat } from 'node:fs/promises';
import { isRecord, type StorageSmartHealth } from '@kuva/shared';
import { config } from '@kuva/lib';

const DF_TIMEOUT_MS = 2_000;
const SMARTCTL_TIMEOUT_MS = 4_000;
const DISKUTIL_TIMEOUT_MS = 2_000;
const MAX_MESSAGE_LENGTH = 240;

interface CommandResult {
	code: number;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}

type SmartStatus = StorageSmartHealth['status'];
type SmartExtras = Pick<
	StorageSmartHealth,
	'model' | 'serial' | 'temperatureCelsius' | 'powerOnHours'
>;

function smartResult(
	status: SmartStatus,
	device: string | null,
	message: string | null,
	extras: Partial<SmartExtras> = {},
): StorageSmartHealth {
	return {
		status,
		device,
		model: extras.model ?? null,
		serial: extras.serial ?? null,
		temperatureCelsius: extras.temperatureCelsius ?? null,
		powerOnHours: extras.powerOnHours ?? null,
		message,
		checkedAt: new Date().toISOString(),
	};
}

function unavailable(device: string | null, message: string): StorageSmartHealth {
	return smartResult('unavailable', device, message);
}

function compactMessage(value: string): string | null {
	const message = value.replace(/\s+/g, ' ').trim();
	return message ? message.slice(0, MAX_MESSAGE_LENGTH) : null;
}

async function runCommand(
	command: string,
	args: string[],
	timeoutMs: number,
): Promise<CommandResult | null> {
	try {
		const process = Bun.spawn([command, ...args], {
			stdin: 'ignore',
			stdout: 'pipe',
			stderr: 'pipe',
		});
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				process.kill();
			} catch {
				// The process may already have exited.
			}
		}, timeoutMs);
		try {
			const [stdout, stderr, code] = await Promise.all([
				new Response(process.stdout).text(),
				new Response(process.stderr).text(),
				process.exited,
			]);
			return { code, stdout, stderr, timedOut };
		} finally {
			clearTimeout(timer);
		}
	} catch {
		return null;
	}
}

async function resolveDevice(): Promise<{ device: string | null; message: string | null }> {
	if (config.smartDevice) return { device: config.smartDevice, message: null };
	const df = Bun.which('df');
	if (!df) {
		return { device: null, message: 'df is not available, so the uploads block device could not be found.' };
	}
	const result = await runCommand(df, ['-P', config.storagePath], DF_TIMEOUT_MS);
	if (!result) return { device: null, message: 'Could not inspect the uploads path with df.' };
	if (result.timedOut) return { device: null, message: 'Resolving the uploads block device timed out.' };
	if (result.code !== 0) {
		return { device: null, message: compactMessage(result.stderr) ?? 'Could not resolve the uploads block device.' };
	}
	const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
	const last = lines[lines.length - 1];
	const source = last?.trim().split(/\s+/)[0] ?? null;
	if (!source?.startsWith('/dev/')) {
		return {
			device: null,
			message: 'The uploads path is not on a local block device, so SMART cannot be checked.',
		};
	}
	return { device: source, message: null };
}

/** Tries the mounted partition first, then its parent block device. */
function candidateDevices(device: string): string[] {
	const candidates = [device];
	let base: string | null = null;
	if (/^\/dev\/disk\d+s\d+$/.test(device)) base = device.replace(/s\d+$/, '');
	else if (/^\/dev\/nvme\d+n\d+p\d+$/.test(device)) base = device.replace(/p\d+$/, '');
	else if (/^\/dev\/mmcblk\d+p\d+$/.test(device)) base = device.replace(/p\d+$/, '');
	else if (/^\/dev\/(?:sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+)\d+$/.test(device)) {
		base = device.replace(/\d+$/, '');
	}
	if (base && base !== device) candidates.push(base);
	return candidates;
}

export interface SmartStartupCheck {
	smartctlPath: string | null;
	diskutilPath: string | null;
	device: string | null;
	deviceAccessible: boolean;
	ready: boolean;
	message: string;
}

async function isReadableBlockDevice(device: string): Promise<boolean> {
	try {
		const metadata = await stat(device);
		if (!metadata.isBlockDevice()) return false;
		await access(device, constants.R_OK);
		return true;
	} catch {
		return false;
	}
}

/** Startup-only diagnostic; the scheduled check performs the actual SMART read. */
export async function inspectSmartStartup(): Promise<SmartStartupCheck> {
	const smartctlPath = Bun.which('smartctl');
	const diskutilPath = process.platform === 'darwin' ? Bun.which('diskutil') : null;
	const resolved = await resolveDevice();
	const candidates = resolved.device
		? config.smartDevice
			? [resolved.device]
			: candidateDevices(resolved.device)
		: [];

	let device: string | null = null;
	for (const candidate of candidates) {
		if (await isReadableBlockDevice(candidate)) {
			device = candidate;
			break;
		}
	}

	const tool = smartctlPath
		? `smartctl=${smartctlPath}`
		: diskutilPath
			? `smartctl is not installed; diskutil=${diskutilPath}`
			: 'smartctl is not installed and no diskutil fallback is available';
	const accessMessage = device
		? `uploads block device=${device} (readable)`
		: resolved.device
			? `uploads block device=${candidates.join(' or ')} (not readable)`
			: (resolved.message ?? 'The uploads block device could not be found.');
	const message = `${tool}; ${accessMessage}`;

	return {
		smartctlPath,
		diskutilPath,
		device: device ?? resolved.device,
		deviceAccessible: device !== null,
		ready: device !== null && Boolean(smartctlPath ?? diskutilPath),
		message: message.endsWith('.') ? message : `${message}.`,
	};
}

function parseSmartctlJson(text: string): Record<string, unknown> | null {
	const start = text.indexOf('{');
	const end = text.lastIndexOf('}');
	if (start < 0 || end <= start) return null;
	try {
		const parsed: unknown = JSON.parse(text.slice(start, end + 1));
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function stringValue(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	if (typeof value === 'string' && value.trim()) {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

function collectSmartMessages(value: unknown): string | null {
	if (!Array.isArray(value)) return null;
	const messages = value
		.map((item) => (isRecord(item) && typeof item.string === 'string' ? item.string.trim() : ''))
		.filter(Boolean);
	return messages.length > 0 ? compactMessage(messages.join(' ')) : null;
}

function parseSmartctlResult(result: CommandResult, device: string): StorageSmartHealth {
	const parsed = parseSmartctlJson(result.stdout);
	const model =
		(parsed && (stringValue(parsed.model_name) ?? stringValue(parsed.model_family))) ?? null;
	const serial = parsed ? stringValue(parsed.serial_number) : null;
	const temperatureCelsius =
		parsed && isRecord(parsed.temperature) ? numberValue(parsed.temperature.current) : null;
	const powerOnHours =
		parsed && isRecord(parsed.power_on_time) ? numberValue(parsed.power_on_time.hours) : null;
	const extras = { model, serial, temperatureCelsius, powerOnHours };

	if (parsed && isRecord(parsed.smart_status)) {
		const passed = parsed.smart_status.passed;
		if (typeof passed === 'boolean') {
			const messages = collectSmartMessages(parsed.messages);
			return smartResult(
				passed ? 'passed' : 'failing',
				device,
				messages ?? (passed ? null : 'SMART reports the drive as failing.'),
				extras,
			);
		}
	}

	const text = `${result.stdout}\n${result.stderr}`;
	const overall =
		/SMART overall-health self-assessment test result:\s*(PASSED|FAILED)/i.exec(text) ??
		/SMART Health Status:\s*(OK|FAILED)/i.exec(text);
	if (overall) {
		const failed = overall[1].toUpperCase() === 'FAILED';
		return smartResult(
			failed ? 'failing' : 'passed',
			device,
			failed ? 'SMART reports the drive as failing.' : null,
			extras,
		);
	}

	if (result.timedOut) return unavailable(device, 'The SMART check timed out.');
	if (/permission denied|operation not permitted|must be root|requires root|insufficient permission/i.test(text)) {
		return unavailable(
			device,
			'SMART requires access to the block device. Run the API with permission to read it.',
		);
	}
	if (/unable to detect device type|SMART support is:\s*Unavailable|not supported/i.test(text)) {
		return smartResult(
			'unsupported',
			device,
			'The device does not expose a SMART health result.',
			extras,
		);
	}
	if ((result.code & 24) !== 0) {
		return smartResult(
			'failing',
			device,
			'SMART reports a prefailure condition on the drive.',
			extras,
		);
	}
	if (result.code === 0) {
		return smartResult(
			'unsupported',
			device,
			'The device did not return a SMART health result.',
			extras,
		);
	}
	return unavailable(
		device,
		compactMessage(text) ?? `smartctl exited with code ${result.code}.`,
	);
}

function smartctlArgs(mode: '-a' | '-H', device: string): string[] {
	const args = [mode, '-j'];
	if (config.smartDeviceType) args.push('-d', config.smartDeviceType);
	args.push(device);
	return args;
}

async function checkWithSmartctl(
	command: string,
	device: string,
): Promise<StorageSmartHealth> {
	const result = await runCommand(command, smartctlArgs('-a', device), SMARTCTL_TIMEOUT_MS);
	if (!result) return unavailable(device, 'Could not run smartctl.');
	const health = parseSmartctlResult(result, device);
	if (health.status === 'passed' || health.status === 'failing') return health;

	// Some SATA devices behind a SAT/SCSI bridge expose health through -H but
	// not the full attribute set requested by -a. Retry the health-only query.
	const healthResult = await runCommand(command, smartctlArgs('-H', device), SMARTCTL_TIMEOUT_MS);
	if (!healthResult) return health;
	const healthOnly = parseSmartctlResult(healthResult, device);
	if (healthOnly.status !== 'passed' && healthOnly.status !== 'failing') return health;
	return {
		...healthOnly,
		model: health.model ?? healthOnly.model,
		serial: health.serial ?? healthOnly.serial,
		temperatureCelsius:
			health.temperatureCelsius !== null && health.temperatureCelsius > 0
				? health.temperatureCelsius
				: healthOnly.temperatureCelsius,
		powerOnHours: health.powerOnHours ?? healthOnly.powerOnHours,
	};
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function plistString(text: string, key: string): string | null {
	const match = new RegExp(
		`<key>${escapeRegex(key)}</key>\\s*<string>([\\s\\S]*?)</string>`,
	).exec(text);
	if (!match) return null;
	const value = match[1]
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&')
		.trim();
	return value || null;
}

async function checkWithDiskutil(
	command: string,
	device: string,
): Promise<StorageSmartHealth> {
	const result = await runCommand(command, ['info', '-plist', device], DISKUTIL_TIMEOUT_MS);
	if (!result) return unavailable(device, 'Could not run diskutil.');
	if (result.timedOut) return unavailable(device, 'The diskutil SMART check timed out.');
	if (result.code !== 0) {
		return unavailable(
			device,
			compactMessage(result.stderr) ?? `diskutil exited with code ${result.code}.`,
		);
	}

	const smartStatus = plistString(result.stdout, 'SMARTStatus');
	const node = plistString(result.stdout, 'DeviceNode') ?? device;
	const model = plistString(result.stdout, 'MediaName');
	const serial = plistString(result.stdout, 'DeviceSerialNumber');
	const extras = { model, serial, temperatureCelsius: null, powerOnHours: null };
	if (!smartStatus) {
		return smartResult(
			'unsupported',
			node,
			'The device does not expose a SMART status through diskutil.',
			extras,
		);
	}
	const normalized = smartStatus.toLowerCase();
	if (normalized === 'verified') {
		return smartResult('passed', node, null, extras);
	}
	if (normalized === 'failing') {
		return smartResult('failing', node, 'diskutil reports the drive as failing.', extras);
	}
	if (normalized.includes('not supported')) {
		return smartResult(
			'unsupported',
			node,
			'The device does not expose a SMART status.',
			extras,
		);
	}
	return unavailable(node, `diskutil reports SMART status: ${smartStatus}.`);
}

export class SmartHealthMonitor {
	private health: StorageSmartHealth | null = null;
	private pending: Promise<StorageSmartHealth> | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;

	constructor(
		private readonly intervalMs: number,
		private readonly inspect: () => Promise<StorageSmartHealth> = inspectUploadSmart,
		private readonly onCheck?: (health: StorageSmartHealth) => void,
	) {}

	start(): void {
		if (this.timer) return;
		if (this.intervalMs > 0) {
			this.timer = setInterval(() => void this.refresh(), this.intervalMs);
			this.timer.unref?.();
		}
		void this.refresh();
	}

	/** Returns the cached report, or waits for the initial/background check. */
	async get(): Promise<StorageSmartHealth> {
		return this.health ?? this.refresh();
	}

	async refresh(): Promise<StorageSmartHealth> {
		if (this.pending) return this.pending;
		this.pending = Promise.resolve()
			.then(() => this.inspect())
			.then((health) => {
				this.health = health;
				try {
					this.onCheck?.(health);
				} catch (error) {
					console.error('[kuva] SMART health change handler failed', error);
				}
				return health;
			})
			.catch((error: unknown) => {
				const detail =
					error instanceof Error
						? (compactMessage(error.message) ?? 'unknown error')
						: 'unknown error';
				const health = unavailable(null, `SMART check failed: ${detail}`);
				this.health = health;
				return health;
			})
			.finally(() => {
				this.pending = null;
			});
		return this.pending;
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}
}

export async function inspectUploadSmart(): Promise<StorageSmartHealth> {
	try {
		const resolved = await resolveDevice();
		if (!resolved.device) {
			return unavailable(null, resolved.message ?? 'The uploads block device could not be found.');
		}

		const smartctl = Bun.which('smartctl');
		const diskutil = process.platform === 'darwin' ? Bun.which('diskutil') : null;
		if (!smartctl && !diskutil) {
			return unavailable(
				resolved.device,
				'Install smartmontools (smartctl) on the API host to enable SMART checks.',
			);
		}

		const devices = config.smartDevice ? [resolved.device] : candidateDevices(resolved.device);
		let fallback: StorageSmartHealth | null = null;

		if (smartctl) {
			for (const device of devices) {
				const result = await checkWithSmartctl(smartctl, device);
				if (result.status === 'passed' || result.status === 'failing') return result;
				fallback ??= result;
			}
		}

		if (diskutil) {
			for (const device of devices) {
				const result = await checkWithDiskutil(diskutil, device);
				if (result.status === 'passed' || result.status === 'failing') return result;
				fallback ??= result;
			}
		}

		return fallback ?? unavailable(resolved.device, 'SMART health is unavailable.');
	} catch (error) {
		return unavailable(
			null,
			error instanceof Error
				? `SMART check failed: ${compactMessage(error.message) ?? 'unknown error'}`
				: 'SMART check failed.',
		);
	}
}
