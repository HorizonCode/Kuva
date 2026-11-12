#!/usr/bin/env node
/**
 * Interactive Kuva installer. `install.sh` bootstraps this script for
 * one-line installs; it can also be run directly from a checkout.
 *
 * The installer owns every prompt and side effect after bootstrap: source
 * selection, .env generation, Docker validation, image build, startup and
 * health verification.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import {
	access,
	chmod,
	copyFile,
	mkdir,
	readdir,
	readFile,
	realpath,
	rm,
	stat,
	statfs,
	writeFile,
} from 'node:fs/promises';
import { homedir, platform, arch } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
	banner,
	blank,
	error,
	info,
	muted,
	note,
	paint,
	promptTheme,
	skipStep,
	spinner,
	step,
	success,
	warn,
} from './ui.mjs';

const APP_NAME = 'Kuva';
const DEFAULT_PORT = 3001;
const DEFAULT_BRANCH = 'main';
const DEFAULT_REPO = 'HorizonCode/Kuva';
const DEFAULT_TIMEOUT = 300;
const TOTAL_STEPS = 10;
const UPDATE_STEPS = 8;
const UNINSTALL_STEPS = 3;
const INSTALLER_DIR = path.dirname(fileURLToPath(import.meta.url));

let prompts = null;
let currentStep = 'startup';
let interrupted = false;

class InstallError extends Error {
	constructor(message, hint) {
		super(message);
		this.name = 'InstallError';
		this.hint = hint;
	}
}

function usage() {
	console.log(`Kuva installer

Checks prerequisites, installs, updates or uninstalls Kuva, writes a fresh
.env for new installations, builds the Docker images, starts the stack and
verifies the API health endpoint. The prompts use Inquirer and work when
install.sh is piped to bash.

Usage:
  ./install.sh [options]
  node scripts/installer/index.mjs [options]
  ./install.sh --update
  ./install.sh --uninstall [--purge]

Options:
  --dir PATH       Install directory (default: $HOME/kuva for remote installs)
  --repo URL       Repository URL or GitHub owner/repo (default: HorizonCode/Kuva)
  --branch NAME    Branch or tag to install (default: main)
  --port PORT      Public port for the Caddy proxy (default: 3001)
  --url URL        Public HTTP(S) origin, for example https://kuva.example.com
  --timeout SECS   Seconds to wait for a healthy install (default: 300)
  --source-dir DIR Use an existing checkout instead of cloning
  --files-dir PATH Host directory for uploads (default: Docker volume)
  --update         Update an existing installation in place
  --uninstall      Remove the Kuva containers and network (asks about database/Dragonfly data)
  --purge          With --uninstall, also delete all data volumes and .env
  --no-start       Create .env without building or starting containers
  -y, --yes        Unattended: use flags/defaults, never prompt
  --interactive    Force prompts even when stdout is redirected
  -h, --help       Show this help

Environment:
  KUVA_DIR         Same as --dir
  KUVA_REPO        GitHub owner/repo or clone URL (default: HorizonCode/Kuva)
  KUVA_REPO_URL    Full git clone URL (overrides KUVA_REPO)
  KUVA_BRANCH      Same as --branch
  KUVA_PORT        Same as --port
  KUVA_URL         Same as --url
  KUVA_TIMEOUT     Same as --timeout
  KUVA_SOURCE_DIR  Use an existing checkout instead of cloning
  KUVA_FILES_DIR   Same as --files-dir
  KUVA_UPDATE      Same as --update (1/true/yes)
  KUVA_UNINSTALL   Same as --uninstall (1/true/yes)
  KUVA_PURGE       Same as --purge (1/true/yes)

Remote installs default to https://github.com/HorizonCode/Kuva.git. The
repository is currently private; clone it with access and run this from the
checkout. The curl bootstrap works once it is public.

The installer never overwrites an existing .env. Run with --update to rebuild
and restart an existing installation; the update path preserves .env and data
volumes and fast-forwards a clean Git checkout when possible.`);
}

function envValue(name) {
	const value = process.env[name];
	return value === undefined || value === '' ? null : value;
}

function envFlag(name) {
	const value = envValue(name);
	return value !== null && /^(1|true|yes)$/i.test(value);
}

function parseCli(argv) {
	const options = {
		dir: envValue('KUVA_DIR'),
		repo: envValue('KUVA_REPO_URL') ?? envValue('KUVA_REPO'),
		branch: envValue('KUVA_BRANCH'),
		port: envValue('KUVA_PORT'),
		url: envValue('KUVA_URL'),
		timeout: envValue('KUVA_TIMEOUT'),
		sourceDir: envValue('KUVA_SOURCE_DIR'),
		filesDir: envValue('KUVA_FILES_DIR'),
		update: envFlag('KUVA_UPDATE'),
		uninstall: envFlag('KUVA_UNINSTALL'),
		purge: envFlag('KUVA_PURGE'),
		start: true,
		yes: false,
		interactive: false,
	};

	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === '--no-start') {
			options.start = false;
		} else if (argument === '--update') {
			options.update = true;
		} else if (argument === '--uninstall') {
			options.uninstall = true;
		} else if (argument === '--purge') {
			options.purge = true;
		} else if (argument === '-y' || argument === '--yes') {
			options.yes = true;
		} else if (argument === '--interactive') {
			options.interactive = true;
		} else if (argument.startsWith('--dir=')) {
			options.dir = argument.slice('--dir='.length);
		} else if (argument.startsWith('--repo=')) {
			options.repo = argument.slice('--repo='.length);
		} else if (argument.startsWith('--branch=')) {
			options.branch = argument.slice('--branch='.length);
		} else if (argument.startsWith('--port=')) {
			options.port = argument.slice('--port='.length);
		} else if (argument.startsWith('--url=')) {
			options.url = argument.slice('--url='.length);
		} else if (argument.startsWith('--timeout=')) {
			options.timeout = argument.slice('--timeout='.length);
		} else if (argument.startsWith('--source-dir=')) {
			options.sourceDir = argument.slice('--source-dir='.length);
		} else if (argument.startsWith('--files-dir=')) {
			options.filesDir = argument.slice('--files-dir='.length);
		} else if (
			argument === '--dir' ||
			argument === '--repo' ||
			argument === '--branch' ||
			argument === '--files-dir'
		) {
			if (index + 1 >= argv.length) throw new InstallError(`${argument} needs a value.`);
			const key = argument === '--files-dir' ? 'filesDir' : argument.slice(2);
			options[key] = argv[++index];
		} else if (argument === '--port' || argument === '--url' || argument === '--timeout') {
			if (index + 1 >= argv.length) throw new InstallError(`${argument} needs a value.`);
			options[argument.slice(2)] = argv[++index];
		} else if (argument === '--source-dir') {
			if (index + 1 >= argv.length) throw new InstallError('--source-dir needs a path.');
			options.sourceDir = argv[++index];
		} else {
			throw new InstallError(`Unknown option: ${argument}`, 'Run with --help to see every option.');
		}
	}

	if (options.filesDir !== null) options.filesDir = options.filesDir.trim() || null;
	return options;
}

function assertNodeVersion() {
	const [major, minor] = process.versions.node.split('.').map(Number);
	const supported =
		major > 23 ||
		(major === 23 && minor >= 5) ||
		(major === 22 && minor >= 13) ||
		(major === 20 && minor >= 17);
	if (!supported) {
		throw new InstallError(
			`Node.js ${process.versions.node} is too old for the installer.`,
			'Use Node.js 20.17+, 22.13+ or 23.5+.',
		);
	}
}

function portValue(raw) {
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1 || value > 65_535) {
		throw new InstallError('The public port must be a whole number between 1 and 65535.');
	}
	return value;
}

function timeoutValue(raw) {
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 10) {
		throw new InstallError('The timeout must be a whole number of seconds (at least 10).');
	}
	return value;
}

function normalizeOrigin(raw) {
	let value = String(raw).trim();
	if (!value) throw new InstallError('Enter a public URL, for example https://kuva.example.com.');
	value = value.replace(/\/+$/, '');

	let parsed;
	try {
		parsed = new URL(value);
	} catch {
		throw new InstallError('The public URL must be an absolute http:// or https:// origin.');
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new InstallError('The public URL must start with http:// or https://.');
	}
	if (parsed.username || parsed.password) {
		throw new InstallError('The public URL cannot contain a username or password.');
	}
	if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
		throw new InstallError('Enter only the origin, without a path, query or fragment.');
	}

	return parsed.origin;
}

function normalizeRepo(raw) {
	const value = String(raw).trim();
	if (!value) throw new InstallError('A repository is required.');
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith('git@')) return value;
	if (/^[^/\s]+\/[^/\s]+$/.test(value)) {
		return `https://github.com/${value.replace(/\.git$/, '')}.git`;
	}
	throw new InstallError('Repository must be a clone URL or GitHub owner/repo.');
}

function expandPath(raw) {
	if (!raw) return null;
	let value = String(raw);
	if (value === '~') value = homedir();
	else if (value.startsWith('~/')) value = path.join(homedir(), value.slice(2));
	return path.resolve(process.cwd(), value);
}

function resolveFilesDir(raw, installDir) {
	if (!raw) return null;
	let value = String(raw).trim();
	if (!value) return null;
	if (value === '~') value = homedir();
	else if (value.startsWith('~/')) value = path.join(homedir(), value.slice(2));
	return path.isAbsolute(value) ? path.resolve(value) : path.resolve(installDir, value);
}

function shellQuote(value) {
	return /^[A-Za-z0-9_./:@%+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

async function exists(target) {
	try {
		await access(target);
		return true;
	} catch {
		return false;
	}
}

async function isCheckout(dir) {
	if (!(await exists(path.join(dir, 'docker-compose.yml')))) return false;
	if (!(await exists(path.join(dir, '.env.example')))) return false;
	try {
		const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
		return pkg.name === 'kuva';
	} catch {
		return false;
	}
}

async function isConfigured(dir) {
	return (await isCheckout(dir)) && exists(path.join(dir, '.env'));
}

async function findExistingInstallation(options) {
	if (options.sourceDir) return expandPath(options.sourceDir);
	if (options.dir) return expandPath(options.dir);
	if (!options.repo && (await isCheckout(process.cwd()))) return process.cwd();
	return path.join(homedir(), 'kuva');
}

function envFileValue(contents, key) {
	const match = contents.match(new RegExp(`^${key}=(.*)$`, 'm'));
	if (!match) return null;
	let value = match[1].trim();
	if (
		(value.startsWith('"') && value.endsWith('"')) ||
		(value.startsWith("'") && value.endsWith("'"))
	) {
		value = value.slice(1, -1);
	}
	return value || null;
}

function portFromBinding(raw, fallback = DEFAULT_PORT) {
	const match = String(raw ?? '')
		.trim()
		.match(/(?:^|:)(\d+)$/);
	const port = Number(match?.[1]);
	return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : fallback;
}

async function assertCheckout(dir) {
	if (!(await isCheckout(dir))) {
		throw new InstallError(
			`${dir} does not look like a Kuva checkout.`,
			'docker-compose.yml, .env.example and the Kuva package.json are required.',
		);
	}
}

async function assertNotConfigured(dir) {
	if (await exists(path.join(dir, '.env'))) {
		throw new InstallError(
			`An installation already exists at ${dir}.`,
			`Run ./install.sh --update to update it, or choose another directory with --dir/KUVA_DIR.`,
		);
	}
}

function commandOutput(command, args, cwd) {
	const result = spawnSync(command, args, {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	return result.status === 0 ? result.stdout.trim() : '';
}

function findExistingVolume(volumeName) {
	const output = commandOutput('docker', [
		'volume',
		'ls',
		'--filter',
		`name=${volumeName}`,
		'--format',
		'{{.Name}}',
	]);
	const names = output
		.split('\n')
		.map((name) => name.trim())
		.filter(Boolean);
	const projectDefault = `kuva_${volumeName}`;
	if (names.includes(projectDefault)) return projectDefault;
	return names.find((name) => name === volumeName || name.endsWith(`_${volumeName}`)) ?? null;
}

function findExistingDatabaseVolume() {
	return findExistingVolume('kuva-postgres');
}

function findExistingDragonflyVolume() {
	return findExistingVolume('kuva-dragonfly');
}

function commandSucceeds(command, args, cwd) {
	const result = spawnSync(command, args, { cwd, stdio: 'ignore' });
	return result.status === 0;
}

function commandExists(command) {
	return commandOutput('sh', ['-c', `command -v ${shellQuote(command)}`]).length > 0;
}

function isGitCheckout(dir) {
	return commandSucceeds('git', ['rev-parse', '--is-inside-work-tree'], dir);
}

async function promptApi() {
	if (prompts) return prompts;
	try {
		prompts = await import('@inquirer/prompts');
	} catch {
		throw new InstallError(
			'The installer prompt library is not installed.',
			`Run: npm install --prefix ${shellQuote(INSTALLER_DIR)}`,
		);
	}
	return prompts;
}

async function askInput(options) {
	const { input } = await promptApi();
	return input({ ...options, theme: promptTheme });
}

async function askConfirm(message, defaultValue = true) {
	const { confirm } = await promptApi();
	return confirm({ message, default: defaultValue, theme: promptTheme });
}

async function askRepo(defaultValue) {
	return askInput({
		message: 'Repository (owner/repo or git URL)',
		default: defaultValue,
		validate: (value) => (String(value).trim() ? true : 'A repository is required.'),
	});
}

async function askInstallDir(defaultValue) {
	return askInput({
		message: 'Install directory',
		default: defaultValue,
		validate: (value) => (String(value).trim() ? true : 'The install directory cannot be empty.'),
	});
}

async function askBranch(defaultValue) {
	return askInput({
		message: 'Branch or tag',
		default: defaultValue,
		validate: (value) => (String(value).trim() ? true : 'The branch name cannot be empty.'),
	});
}

async function askSelect(options) {
	const { select } = await promptApi();
	return select({ ...options, theme: promptTheme });
}

async function askFilesDir(installDir) {
	for (;;) {
		const mode = await askSelect({
			message: 'Where should uploaded files be stored?',
			choices: [
				{ name: 'Docker-managed volume (recommended)', value: 'volume' },
				{ name: 'Choose a host folder', value: 'browse' },
				{ name: 'Enter a path manually', value: 'manual' },
			],
			default: 'volume',
		});

		if (mode === 'volume') return null;

		if (mode === 'manual') {
			const value = await askInput({
				message: 'Upload files directory',
				default: '',
				validate: (input) =>
					/[\r\n]/.test(String(input)) ? 'Enter a single directory path.' : true,
			});
			return String(value).trim() || null;
		}

		const selection = await chooseFilesDirectory(installDir);
		if (selection) return selection;
		// Cancelled or unreadable: return to the storage choice.
	}
}

async function chooseFilesDirectory(installDir) {
	let fileSelector;
	let ItemType;
	try {
		({ fileSelector, ItemType } = await import('inquirer-file-selector'));
	} catch {
		throw new InstallError(
			'The directory picker is not installed.',
			`Run: npm install --prefix ${shellQuote(INSTALLER_DIR)}`,
		);
	}

	const start = (await nearestExisting(homedir())) ?? installDir;
	try {
		const selection = await fileSelector({
			message: 'Select the uploads folder (Enter on ./ for the current folder)',
			basePath: start,
			type: ItemType.Directory,
			filter: (item) => item.isDirectory,
			pageSize: 12,
			allowCancel: true,
		});
		return selection?.path ?? null;
	} catch (error) {
		if (error?.name === 'ExitPromptError') throw error;
		warn(`Could not browse that folder: ${error instanceof Error ? error.message : String(error)}`);
		return null;
	}
}

async function askPort(defaultValue, start) {
	for (;;) {
		const raw = await askInput({
			message: 'Public port',
			default: defaultValue === undefined ? undefined : String(defaultValue),
			validate: (value) => {
				const port = Number(value);
				return Number.isInteger(port) && port >= 1 && port <= 65_535
					? true
					: 'Enter a whole number between 1 and 65535.';
			},
		});
		const port = portValue(raw);
		if (!start || !(await portInUse(port))) return port;
		warn(`Port ${port} is already in use.`);
		defaultValue = undefined;
	}
}

async function askUrl(defaultValue) {
	const value = await askInput({
		message: 'Public URL (used in links and uploads)',
		default: defaultValue,
		validate: (input) => {
			try {
				normalizeOrigin(input);
				return true;
			} catch (error) {
				return error.message;
			}
		},
	});
	return normalizeOrigin(value);
}

function portInUse(port) {
	return new Promise((resolve) => {
		const server = net.createServer();
		server.once('error', () => resolve(true));
		server.once('listening', () => server.close(() => resolve(false)));
		server.listen({ host: '0.0.0.0', port, exclusive: true });
	});
}

async function nearestExisting(target) {
	let current = target;
	for (;;) {
		try {
			const stats = await stat(current);
			if (stats.isDirectory()) return current;
		} catch {
			// Keep walking up to the nearest existing directory.
		}
		const parent = path.dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

async function checkDisk(target, purpose = 'Docker images and uploads') {
	const existing = await nearestExisting(target);
	if (!existing) return;
	try {
		const stats = await statfs(existing);
		const gib = (stats.bavail * stats.bsize) / 1024 ** 3;
		if (gib < 2) {
			warn(`Only ${gib.toFixed(1)} GiB free under ${existing}; ${purpose} need more.`);
		} else {
			success(`Disk space: ${gib.toFixed(1)} GiB available.`);
		}
	} catch {
		warn('Could not check free disk space.');
	}
}

async function ensureFilesDirectory(filesDir) {
	try {
		await mkdir(filesDir, { recursive: true });
		await access(filesDir, constants.W_OK);
	} catch {
		throw new InstallError(
			`Cannot use ${filesDir} for uploads.`,
			'Create it with write access for the Docker user, or choose another path with --files-dir/KUVA_FILES_DIR.',
		);
	}
	await checkDisk(filesDir, 'uploads');
}

function checkDocker() {
	if (!commandExists('docker')) {
		throw new InstallError(
			'Docker is required. Install Docker Desktop or Docker Engine, then run the installer again.',
			'https://docs.docker.com/get-docker/',
		);
	}
	if (!commandSucceeds('docker', ['info'])) {
		throw new InstallError(
			'Cannot connect to Docker.',
			'Start Docker and make sure your user can access it.',
		);
	}
	if (!commandSucceeds('docker', ['compose', 'version'])) {
		throw new InstallError(
			'Docker Compose v2 is required.',
			"Make sure the 'docker compose' command works.",
		);
	}
	const dockerVersion = commandOutput('docker', ['--version']);
	const composeVersion = commandOutput('docker', ['compose', 'version', '--short']);
	if (dockerVersion) note('Docker', dockerVersion);
	if (composeVersion) note('Compose', composeVersion);
	success('Docker and Docker Compose v2 are available.');
}

async function checkPrerequisites(options, totalSteps = TOTAL_STEPS) {
	currentStep = 'Checking prerequisites';
	step(1, totalSteps, 'Checking prerequisites');
	note('Platform', `${platform()} ${arch()}`);
	note('Node', process.version);

	if (options.start) {
		checkDocker();
	} else {
		info('Skipping Docker checks because startup was disabled.');
	}
}

async function discoverSource(options, interactive) {
	let sourceDir = options.sourceDir ? expandPath(options.sourceDir) : null;
	let installDir;
	let repoUrl = null;
	let branch = options.branch?.trim() || DEFAULT_BRANCH;

	if (sourceDir) {
		await assertCheckout(sourceDir);
		installDir = sourceDir;
		success(`Using the checkout at ${sourceDir}.`);
		return { sourceDir, installDir, repoUrl, branch };
	}

	const currentCheckout = await isCheckout(process.cwd());
	if (currentCheckout && !options.dir && !options.repo) {
		let useCurrent = true;
		if (interactive && !options.update && !options.uninstall) {
			if (await isConfigured(process.cwd())) {
				useCurrent = true;
			} else {
				info('This directory is a Kuva checkout.');
				useCurrent = await askConfirm(`Use ${process.cwd()} as the install directory?`, true);
			}
		}
		if (useCurrent) {
			sourceDir = process.cwd();
			installDir = sourceDir;
			success(`Using the checkout at ${sourceDir}.`);
			return { sourceDir, installDir, repoUrl, branch };
		}
	}

	if (options.update || options.uninstall) {
		installDir = options.dir ? expandPath(options.dir) : path.join(homedir(), 'kuva');
		if (await isCheckout(installDir)) {
			success(`Using the existing installation at ${installDir}.`);
			return { sourceDir: installDir, installDir, repoUrl, branch };
		}
		const action = options.uninstall ? 'uninstall' : 'update';
		throw new InstallError(
			`No existing Kuva installation was found at ${installDir}.`,
			`Use --dir/KUVA_DIR to select the installation, or run without --${action} to install Kuva.`,
		);
	}

	let repoInput = options.repo;
	if (!repoInput) {
		repoInput = interactive ? await askRepo(DEFAULT_REPO) : DEFAULT_REPO;
	}
	repoUrl = normalizeRepo(repoInput);

	installDir = options.dir ? expandPath(options.dir) : path.join(homedir(), 'kuva');
	if (interactive && !options.dir) {
		installDir = expandPath(await askInstallDir(installDir));
	}
	if (interactive && !options.branch) {
		branch = (await askBranch(branch)).trim();
	}
	success(`Remote source: ${repoUrl}`);
	return { sourceDir, installDir, repoUrl, branch };
}

async function configureSettings(options, interactive, source) {
	currentStep = 'Configuring settings';
	step(2, TOTAL_STEPS, 'Configuring settings');

	await checkDisk(source.installDir);

	let port = options.port === null ? DEFAULT_PORT : portValue(options.port);
	if (interactive && options.port === null) port = await askPort(port, options.start);
	if (interactive && options.port !== null) port = portValue(options.port);
	if (options.start && (await portInUse(port))) {
		if (!interactive) {
			throw new InstallError(
				`Port ${port} is already in use.`,
				'Choose another port with --port/KUVA_PORT.',
			);
		}
		port = await askPort(undefined, options.start);
	}
	if (options.start) success(`Port ${port} is available.`);

	let publicUrl = null;
	if (options.url?.trim()) {
		try {
			publicUrl = normalizeOrigin(options.url);
		} catch (error) {
			if (!interactive) throw error;
			warn(error.message);
		}
	}
	if (publicUrl === null) {
		publicUrl = interactive ? await askUrl(`http://localhost:${port}`) : `http://localhost:${port}`;
	}
	success(`Public URL: ${publicUrl}`);

	return { ...source, port, publicUrl };
}

async function configureStorage(options, interactive, source) {
	currentStep = 'Choosing the files location';
	step(3, TOTAL_STEPS, 'Choosing the files location');

	let filesDir = resolveFilesDir(options.filesDir, source.installDir);
	if (interactive && options.filesDir === null) {
		filesDir = resolveFilesDir(await askFilesDir(source.installDir), source.installDir);
	}
	if (filesDir && filesDir === source.installDir) {
		throw new InstallError('The upload files directory must differ from the install directory.');
	}
	if (filesDir) {
		await ensureFilesDirectory(filesDir);
		success(`Upload files directory: ${filesDir}`);
	} else {
		success('Uploads will use the Docker-managed kuva-uploads volume.');
	}
	return filesDir;
}

function printPlan(settings) {
	step(4, TOTAL_STEPS, 'Reviewing the installation plan');
	note(
		'Source',
		settings.sourceDir
			? `existing checkout at ${settings.sourceDir}`
			: `${settings.repoUrl} (branch ${settings.branch})`,
	);
	note('Directory', settings.installDir);
	note('Public URL', settings.publicUrl);
	note('Port', String(settings.port));
	note('Files', settings.filesDir ?? 'Docker volume kuva-uploads');
	if (settings.resetDatabasePassword) {
		note('Database', 'existing volume (password will be reset)');
	}
}

async function confirmPlan(interactive) {
	if (!interactive) return true;
	return askConfirm('Proceed with these settings?', true);
}

async function prepareSource(settings) {
	currentStep = 'Getting the source';
	step(5, TOTAL_STEPS, 'Getting the source');

	if (!settings.sourceDir) {
		if (!commandExists('git')) {
			throw new InstallError(
				'git is required to download Kuva.',
				'Install git, then run the installer again.',
			);
		}

		if (await exists(settings.installDir)) {
			const entries = await readdir(settings.installDir);
			if (entries.length > 0) {
				if (await isCheckout(settings.installDir)) {
					info(`Found a previous Kuva checkout at ${settings.installDir}; continuing with it.`);
				} else {
					throw new InstallError(
						`${settings.installDir} is not empty.`,
						'Choose another path with --dir/KUVA_DIR.',
					);
				}
			}
		}
		if ((await exists(settings.installDir)) && (await readdir(settings.installDir)).length > 0) {
			settings.sourceDir = settings.installDir;
		} else {
			await mkdir(path.dirname(settings.installDir), { recursive: true });
			info(`Cloning ${settings.repoUrl} (branch ${settings.branch})...`);
			try {
				await runCommand(
					'git',
					[
						'clone',
						'--depth',
						'1',
						'--branch',
						settings.branch,
						settings.repoUrl,
						settings.installDir,
					],
					{
						label: 'git clone',
						env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
					},
				);
			} catch {
				throw new InstallError(
					`Could not clone ${settings.repoUrl} (branch ${settings.branch}).`,
					'Check repository access and the branch name. For private repositories, authenticate git or clone it manually and use --source-dir.',
				);
			}
			settings.sourceDir = await realpath(settings.installDir);
		}
	}

	settings.installDir = await realpath(settings.sourceDir);
	await assertCheckout(settings.installDir);
	await assertNotConfigured(settings.installDir);
	success(`Source ready at ${settings.installDir}.`);
}

function setEnv(contents, key, value) {
	const matcher = new RegExp(`^${key}=.*$`, 'm');
	if (matcher.test(contents)) return contents.replace(matcher, `${key}=${value}`);
	return `${contents.replace(/\n*$/, '')}\n${key}=${value}\n`;
}

async function writeConfiguration(settings) {
	currentStep = 'Writing configuration';
	step(6, TOTAL_STEPS, 'Writing configuration');

	const examplePath = path.join(settings.installDir, '.env.example');
	let template = await readFile(examplePath, 'utf8');
	template = template.replace(/^\[TEMPLATE\]\r?\n/, '');

	const postgresPassword = randomBytes(24).toString('hex');
	const sessionSecret = randomBytes(48).toString('hex');
	let contents = template;
	if (settings.filesDir) {
		try {
			await mkdir(settings.filesDir, { recursive: true });
			await access(settings.filesDir, constants.W_OK);
		} catch {
			throw new InstallError(
				`Cannot use ${settings.filesDir} for uploads.`,
				'Create it with write access for the Docker user, or choose another path with --files-dir/KUVA_FILES_DIR.',
			);
		}
		contents = setEnv(contents, 'UPLOADS_HOST_PATH', settings.filesDir);
		success(`Uploads will be stored in ${settings.filesDir}.`);
	} else {
		contents = setEnv(contents, 'UPLOADS_HOST_PATH', '');
		success('Uploads will use the Docker-managed kuva-uploads volume.');
	}
	contents = setEnv(contents, 'BASE_URL', settings.publicUrl);
	contents = setEnv(contents, 'WEB_ORIGIN', settings.publicUrl);
	contents = setEnv(contents, 'PUBLIC_API_URL', '');
	contents = setEnv(contents, 'APP_PORT', String(settings.port));
	contents = setEnv(contents, 'POSTGRES_PASSWORD', postgresPassword);
	contents = setEnv(contents, 'SESSION_SECRET', sessionSecret);
	contents = setEnv(
		contents,
		'DATABASE_URL',
		`postgres://kuva:${postgresPassword}@localhost:5432/kuva`,
	);
	contents = setEnv(
		contents,
		'TEST_DATABASE_URL',
		`postgres://kuva:${postgresPassword}@localhost:5432/kuva_test`,
	);

	const envPath = path.join(settings.installDir, '.env');
	const tempPath = `${envPath}.${process.pid}.tmp`;
	try {
		await writeFile(tempPath, contents, { mode: 0o600, flag: 'wx' });
		await chmod(tempPath, 0o600);
		await copyFile(tempPath, envPath, constants.COPYFILE_EXCL);
		await chmod(envPath, 0o600);
		await rm(tempPath, { force: true });
	} catch (error) {
		await rm(tempPath, { force: true }).catch(() => {});
		throw error;
	}

	settings.envPath = envPath;
	success('Generated a database password and session secret.');
	success(`Configuration saved to ${envPath} (mode 600).`);
}

async function validateConfiguration(settings, stepNumber = 7, totalSteps = TOTAL_STEPS) {
	currentStep = 'Validating configuration';
	step(stepNumber, totalSteps, 'Validating configuration');

	const contents = await readFile(settings.envPath, 'utf8');
	for (const key of ['POSTGRES_PASSWORD', 'SESSION_SECRET', 'BASE_URL', 'WEB_ORIGIN', 'APP_PORT']) {
		if (!new RegExp(`^${key}=.+$`, 'm').test(contents)) {
			throw new InstallError(`${key} is missing from ${settings.envPath}.`);
		}
	}
	success('Required values are present.');

	if (commandExists('docker') && commandSucceeds('docker', ['compose', 'version'])) {
		try {
			await runCommand('docker', ['compose', 'config', '--quiet'], {
				cwd: settings.installDir,
				label: 'Docker Compose validation',
			});
		} catch {
			throw new InstallError(
				'Docker Compose rejected the generated configuration.',
				`Check ${settings.envPath} and the compose file.`,
			);
		}
		success('Docker Compose configuration is valid.');
	} else {
		warn('Docker Compose is unavailable; skipped the compose validation.');
	}
}

async function runCommand(command, args, options = {}) {
	const { cwd, env = process.env, label = `${command} ${args.join(' ')}`, input } = options;
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			cwd,
			stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
			env,
		});
		if (input !== undefined) {
			child.stdin.on('error', () => {});
			child.stdin.end(input);
		}

		const onSigint = () => {
			interrupted = true;
			try {
				child.kill('SIGINT');
			} catch {
				// The child may already have exited.
			}
		};
		const onSigterm = () => {
			interrupted = true;
			try {
				child.kill('SIGTERM');
			} catch {
				// The child may already have exited.
			}
		};
		const cleanup = () => {
			process.off('SIGINT', onSigint);
			process.off('SIGTERM', onSigterm);
		};

		process.once('SIGINT', onSigint);
		process.once('SIGTERM', onSigterm);
		child.once('error', (cause) => {
			cleanup();
			reject(new InstallError(`Could not run ${label}.`, cause.message));
		});
		child.once('exit', (code, signal) => {
			cleanup();
			if (code === 0) {
				resolve();
				return;
			}
			reject(
				new InstallError(
					`${label} failed${code === null ? ` (${signal ?? 'terminated'})` : ` (exit code ${code})`}.`,
				),
			);
		});
	});
}

async function updateSource(settings, interactive) {
	currentStep = 'Updating source';
	step(3, UPDATE_STEPS, 'Updating source');

	if (!isGitCheckout(settings.installDir)) {
		info('The installation is not a Git checkout; using the current source files.');
		return true;
	}

	const changes = commandOutput('git', ['status', '--porcelain'], settings.installDir);
	if (changes) {
		warn('Local changes detected; skipping git pull. The update will use the current checkout.');
		return true;
	}

	const upstream = commandOutput(
		'git',
		['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
		settings.installDir,
	);
	if (!upstream) {
		warn('No Git upstream is configured; skipping git pull.');
		return true;
	}

	try {
		await runCommand('git', ['pull', '--ff-only'], {
			cwd: settings.installDir,
			label: 'git pull',
			env: { ...process.env, GIT_TERMINAL_PROMPT: interactive ? '1' : '0' },
		});
		success('Source updated.');
	} catch (error) {
		if (interrupted) throw error;
		warn(
			`Could not update the source automatically: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		if (interactive) {
			const proceed = await askConfirm('Continue the update with the current checkout?', true);
			if (!proceed) {
				console.log('Update cancelled. Nothing was changed.');
				return false;
			}
		} else {
			warn('Continuing with the current checkout.');
		}
	}
	return true;
}

async function updateInstallation(options, source, interactive) {
	currentStep = 'Preparing the update';
	const envPath = path.join(source.installDir, '.env');
	let contents;
	try {
		contents = await readFile(envPath, 'utf8');
	} catch {
		throw new InstallError(
			`No configuration was found at ${envPath}.`,
			'Run without --update to install Kuva.',
		);
	}

	const appPort = envFileValue(contents, 'APP_PORT');
	const port = portFromBinding(appPort, DEFAULT_PORT);
	const publicUrl = envFileValue(contents, 'BASE_URL') ?? `http://localhost:${port}`;
	const filesDir = envFileValue(contents, 'UPLOADS_HOST_PATH');
	const settings = {
		...source,
		envPath,
		port,
		publicUrl,
		filesDir,
		start: true,
		timeout: timeoutValue(options.timeout ?? DEFAULT_TIMEOUT),
	};
	const databaseVolume = findExistingDatabaseVolume();
	if (databaseVolume) {
		settings.existingDatabaseVolume = databaseVolume;
		settings.resetDatabasePassword = true;
	}

	step(2, UPDATE_STEPS, 'Reviewing the update plan');
	await checkDisk(settings.installDir);
	note('Install', settings.installDir);
	note('Config', `${settings.envPath} (preserved)`);
	note('Public URL', settings.publicUrl);
	note('Port', String(settings.port));
	note('Files', settings.filesDir ?? 'Docker volume kuva-uploads');
	note('Source', isGitCheckout(settings.installDir) ? 'Git checkout' : 'local files');
	if (settings.resetDatabasePassword) {
		note('Database', 'existing volume (password will be reset)');
		warn(
			`Existing database volume ${settings.existingDatabaseVolume} found; its data will be kept and the database password reset to match .env.`,
		);
	}
	if (options.port !== null || options.url !== null || options.filesDir !== null) {
		warn(
			'--port, --url and --files-dir are ignored during an update; the existing .env is preserved.',
		);
	}

	if (interactive) {
		const proceed = await askConfirm('Proceed with this update?', true);
		if (!proceed) {
			console.log('Update cancelled. Nothing was changed.');
			return 0;
		}
	}

	if (!(await updateSource(settings, interactive))) return 0;
	await validateConfiguration(settings, 4, UPDATE_STEPS);
	await buildImages(settings, 5, UPDATE_STEPS);
	await applyDatabaseMigrations(settings, 6, UPDATE_STEPS);
	await startServices(settings, 7, UPDATE_STEPS);
	await verifyInstallation(settings, 8, UPDATE_STEPS);
	printUpdateSuccess(settings);
	return 0;
}

async function removeDataVolumes(settings, volumes) {
	if (!volumes.length) return;
	currentStep = 'Removing database and Dragonfly data';
	try {
		await runCommand('docker', ['volume', 'rm', ...volumes], {
			cwd: settings.installDir,
			label: 'Removing database and Dragonfly volumes',
		});
	} catch {
		throw new InstallError(
			'Could not remove the PostgreSQL and Dragonfly volumes.',
			`Run: docker volume rm ${volumes.map(shellQuote).join(' ')}`,
		);
	}
	success(`Removed ${volumes.join(', ')}.`);
}

async function uninstallInstallation(options, source, interactive) {
	currentStep = 'Preparing the uninstall';
	const envPath = path.join(source.installDir, '.env');
	let contents = '';
	try {
		contents = await readFile(envPath, 'utf8');
	} catch {
		// The uninstall flow only reaches here for a configured installation.
	}
	const filesDir = envFileValue(contents, 'UPLOADS_HOST_PATH');
	const settings = { ...source, envPath, filesDir };
	const dataVolumes = options.purge
		? []
		: [findExistingDatabaseVolume(), findExistingDragonflyVolume()].filter(Boolean);
	let deleteData = false;

	step(2, UNINSTALL_STEPS, 'Reviewing the uninstall plan');
	note('Install', settings.installDir);
	note('Config', options.purge ? `${envPath} (will be deleted)` : `${envPath} (preserved)`);
	note(
		'Data',
		options.purge
			? 'Docker volumes will be deleted'
			: dataVolumes.length
				? 'Docker volumes preserved by default'
				: 'No database or Dragonfly volumes found',
	);
	note(
		'Files',
		filesDir
			? `${filesDir} (host directory, preserved)`
			: options.purge
				? 'kuva-uploads volume (will be deleted)'
				: 'Docker volume kuva-uploads (preserved)',
	);
	if (options.purge) {
		warn('Purge deletes the database, named volumes and .env. This cannot be undone.');
	}
	if (options.filesDir !== null) {
		warn('--files-dir has no effect during an uninstall.');
	}

	if (interactive) {
		const proceed = await askConfirm(
			options.purge
				? 'Remove Kuva and delete all of its data?'
				: 'Remove the Kuva containers and network?',
			false,
		);
		if (!proceed) {
			console.log('Uninstall cancelled. Nothing was changed.');
			return 0;
		}
		if (!options.purge && dataVolumes.length > 0) {
			deleteData = await askConfirm(
				'Delete the PostgreSQL database and Dragonfly data as well? (.env, uploads and Caddy data are kept)',
				false,
			);
			if (deleteData) {
				warn('The PostgreSQL database and Dragonfly data will be deleted. This cannot be undone.');
			}
		}
	}

	currentStep = 'Removing Kuva';
	step(
		3,
		UNINSTALL_STEPS,
		options.purge || deleteData ? 'Removing Kuva and data' : 'Removing Kuva',
	);
	const args = ['compose', 'down'];
	if (options.purge) args.push('-v');
	args.push('--remove-orphans');
	try {
		await runCommand('docker', args, {
			cwd: settings.installDir,
			label: options.purge ? 'Docker Compose purge' : 'Docker Compose teardown',
		});
	} catch {
		throw new InstallError(
			'Could not remove the Kuva containers.',
			`Run: cd ${shellQuote(settings.installDir)} && docker compose down ${options.purge ? '-v ' : ''}--remove-orphans`,
		);
	}

	if (deleteData) {
		await removeDataVolumes(settings, dataVolumes);
	}

	let configRemoved = false;
	if (options.purge) {
		try {
			await rm(envPath, { force: true });
			configRemoved = true;
			success(`Removed ${envPath}.`);
		} catch (error) {
			warn(
				`Could not remove ${envPath}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	printUninstallSuccess(settings, options.purge, configRemoved, deleteData);
	return 0;
}

async function buildImages(settings, stepNumber = 8, totalSteps = TOTAL_STEPS) {
	if (!settings.start) {
		skipStep(stepNumber, totalSteps, 'Building images');
		return;
	}

	currentStep = 'Building images';
	step(stepNumber, totalSteps, 'Building images');
	info('The first build pulls dependencies and can take several minutes.');
	const started = Date.now();

	try {
		await runCommand('docker', ['compose', 'build'], {
			cwd: settings.installDir,
			label: 'Image build',
		});
	} catch {
		throw new InstallError(
			'Image build failed.',
			`Fix the error above, then run: cd ${shellQuote(settings.installDir)} && docker compose up -d --build`,
		);
	}

	success(`Images built in ${Math.round((Date.now() - started) / 1000)}s.`);
}

function quoteSqlIdentifier(value) {
	return `"${String(value).replace(/"/g, '""')}"`;
}

function quoteSqlLiteral(value) {
	return `'${String(value).replace(/'/g, "''")}'`;
}

async function waitForPostgres(settings) {
	const deadline = Date.now() + 120_000;
	let status = 'starting';
	while (Date.now() < deadline) {
		const id = commandOutput('docker', ['compose', 'ps', '-q', 'postgres'], settings.installDir);
		if (id) {
			status = commandOutput('docker', ['inspect', '-f', '{{.State.Health.Status}}', id]) || status;
			if (status === 'healthy') {
				success('PostgreSQL is healthy.');
				return;
			}
			if (status === 'unhealthy') break;
		}
		await sleep(2_000);
	}
	throw new InstallError(
		`PostgreSQL did not become healthy (last status: ${status || 'unknown'}).`,
		`Check the database logs with: cd ${shellQuote(settings.installDir)} && docker compose logs postgres`,
	);
}

function containerField(row, ...keys) {
	for (const key of keys) {
		if (row && row[key] !== undefined && row[key] !== null) return row[key];
	}
	return undefined;
}

function composeContainerRows(settings) {
	const result = spawnSync('docker', ['compose', 'ps', '-a', '--format', 'json'], {
		cwd: settings.installDir,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	if (result.status !== 0) return null;

	const output = (result.stdout ?? '').trim();
	if (!output) return [];

	try {
		const parsed = JSON.parse(output);
		if (Array.isArray(parsed)) return parsed;
		if (parsed && typeof parsed === 'object') return [parsed];
	} catch {
		// Older Compose versions emit one JSON object per line.
	}

	const rows = [];
	for (const line of output.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const parsed = JSON.parse(line);
			if (parsed && typeof parsed === 'object') rows.push(parsed);
		} catch {
			// Ignore malformed lines and report the rows that could be parsed.
		}
	}
	return rows;
}

function composeServiceNames(settings) {
	return commandOutput('docker', ['compose', 'config', '--services'], settings.installDir)
		.split(/\r?\n/)
		.map((service) => service.trim())
		.filter(Boolean);
}

function isOneOffContainer(row) {
	const labels = String(containerField(row, 'Labels', 'labels') ?? '');
	return /(?:^|,)com\.docker\.compose\.oneoff=True(?:,|$)/i.test(labels);
}

function containerProblem(row) {
	const state = String(containerField(row, 'State', 'state') ?? '').toLowerCase();
	const health = String(containerField(row, 'Health', 'health') ?? '').toLowerCase();
	const exitCode = Number(containerField(row, 'ExitCode', 'exitCode'));

	if (state === 'running') {
		if (health === 'starting') return 'health check still starting';
		if (health === 'unhealthy') return 'unhealthy';
		if (health && health !== 'healthy') return `health check ${health}`;
		return null;
	}
	if (state === 'restarting') return 'restarting';
	if (state === 'exited' || state === 'dead') {
		return Number.isFinite(exitCode) && exitCode !== 0 ? `exited with code ${exitCode}` : 'exited';
	}
	if (!state) return 'container not created';
	return state;
}

function containerStatus(row) {
	const state = String(containerField(row, 'State', 'state') ?? 'unknown');
	const health = String(containerField(row, 'Health', 'health') ?? '');
	const exitCode = Number(containerField(row, 'ExitCode', 'exitCode'));
	const parts = [state];
	if (health) parts.push(health);
	if (state !== 'running' && Number.isFinite(exitCode)) parts.push(`exit ${exitCode}`);
	return parts.join(' · ');
}

function inspectComposeServices(settings, { checkMissing = true } = {}) {
	const rows = composeContainerRows(settings);
	if (rows === null) {
		return { available: false, rows: [], failed: [], missing: [] };
	}

	const current = rows.filter((row) => !isOneOffContainer(row));
	const failed = current.filter((row) => containerProblem(row));
	const present = new Set(
		current
			.map((row) => String(containerField(row, 'Service', 'service') ?? '').trim())
			.filter(Boolean),
	);
	const missing = checkMissing
		? composeServiceNames(settings).filter((service) => !present.has(service))
		: [];
	return { available: true, rows: current, failed, missing };
}

/** Health "starting" is normal during boot; only stop waiting on terminal states. */
function terminalContainerProblem(row) {
	const state = String(containerField(row, 'State', 'state') ?? '').toLowerCase();
	const health = String(containerField(row, 'Health', 'health') ?? '').toLowerCase();
	return state === 'exited' || state === 'dead' || state === 'restarting' || health === 'unhealthy';
}

async function reportContainerFailure(settings, message, fallbackService = null) {
	warn(message);
	if (!commandExists('docker')) return;

	const state = inspectComposeServices(settings);
	if (!state.available) {
		warn('Could not read container status.');
	} else if (!state.rows.length && !state.missing.length) {
		warn('No Kuva containers were found.');
	} else {
		info('Container status:');
		for (const row of state.rows) {
			const service = String(containerField(row, 'Service', 'service') ?? 'unknown');
			const name = String(containerField(row, 'Name', 'Names', 'name') ?? service);
			const problem = containerProblem(row);
			const marker = problem ? paint('red', '✖') : paint('green', '✔');
			console.log(`    ${marker} ${service.padEnd(10)} ${name.padEnd(22)} ${containerStatus(row)}`);
		}
		for (const service of state.missing) {
			console.log(
				`    ${paint('red', '✖')} ${service.padEnd(10)} ${paint('dim', '<not created>')} — no container`,
			);
		}

		const failedServices = [
			...new Set([
				...state.failed.map((row) =>
					String(containerField(row, 'Service', 'service') ?? 'unknown'),
				),
				...state.missing,
			]),
		];
		if (failedServices.length) {
			error(
				`Failed ${failedServices.length === 1 ? 'service' : 'services'}: ${failedServices.join(', ')}.`,
			);
		} else if (fallbackService) {
			error(
				`No container reports a failed state, but the health endpoint did not respond. Check the ${fallbackService} service first.`,
			);
		} else {
			warn('No container is reporting a failed state.');
		}
	}

	blank();
	info('Recent container logs:');
	try {
		await runCommand('docker', ['compose', 'logs', '--tail=80'], {
			cwd: settings.installDir,
			label: 'Container logs',
		});
	} catch {
		warn('Could not read container logs.');
	}
}

async function prepareExistingDatabase(settings) {
	if (!settings.existingDatabaseVolume) return;
	currentStep = 'Preparing the existing database';
	info('Starting PostgreSQL to update the preserved database password...');
	try {
		await runCommand('docker', ['compose', 'up', '-d', 'postgres'], {
			cwd: settings.installDir,
			label: 'Starting PostgreSQL',
		});
	} catch {
		throw new InstallError(
			'Could not start PostgreSQL with the existing database volume.',
			'Check docker compose logs postgres and the volume permissions.',
		);
	}
	await waitForPostgres(settings);

	const contents = await readFile(settings.envPath, 'utf8');
	const user = envFileValue(contents, 'POSTGRES_USER') ?? 'kuva';
	const database = envFileValue(contents, 'POSTGRES_DB') ?? 'kuva';
	const password = envFileValue(contents, 'POSTGRES_PASSWORD');
	if (!password) {
		throw new InstallError(`POSTGRES_PASSWORD is missing from ${settings.envPath}.`);
	}
	const sql = `ALTER USER ${quoteSqlIdentifier(user)} WITH PASSWORD ${quoteSqlLiteral(password)};\n`;
	try {
		await runCommand(
			'docker',
			[
				'compose',
				'exec',
				'-T',
				'postgres',
				'psql',
				'-w',
				'-U',
				user,
				'-d',
				database,
				'-v',
				'ON_ERROR_STOP=1',
			],
			{
				cwd: settings.installDir,
				input: sql,
				label: 'Database password update',
			},
		);
	} catch {
		throw new InstallError(
			'Could not update the existing database password.',
			`The database may use a different POSTGRES_USER or POSTGRES_DB. Restore the original .env, or remove the ${settings.existingDatabaseVolume} volume to start with an empty database.`,
		);
	}
	success('Database password updated for the existing data.');
}

async function applyDatabaseMigrations(settings, stepNumber = 6, totalSteps = UPDATE_STEPS) {
	currentStep = 'Applying database migrations';
	step(stepNumber, totalSteps, 'Applying database migrations');

	if (settings.resetDatabasePassword) {
		await prepareExistingDatabase(settings);
	} else {
		currentStep = 'Preparing the database';
		info('Starting PostgreSQL...');
		try {
			await runCommand('docker', ['compose', 'up', '-d', 'postgres'], {
				cwd: settings.installDir,
				label: 'Starting PostgreSQL',
			});
		} catch {
			throw new InstallError(
				'Could not start PostgreSQL for the schema update.',
				'Check docker compose logs postgres and the volume permissions.',
			);
		}
		await waitForPostgres(settings);
	}
	settings.databasePrepared = true;

	currentStep = 'Applying database migrations';
	try {
		await runCommand(
			'docker',
			['compose', 'run', '--rm', '--no-deps', 'api', 'bun', 'src/scripts/migrate.ts'],
			{
				cwd: settings.installDir,
				label: 'Database migration',
			},
		);
	} catch {
		throw new InstallError(
			'Database migrations failed.',
			`Run: cd ${shellQuote(settings.installDir)} && docker compose run --rm --no-deps api bun src/scripts/migrate.ts`,
		);
	}
	success('Database schema is up to date.');
}

async function startServices(settings, stepNumber = 9, totalSteps = TOTAL_STEPS) {
	if (!settings.start) {
		skipStep(stepNumber, totalSteps, 'Starting services');
		return;
	}

	currentStep = 'Starting services';
	step(stepNumber, totalSteps, 'Starting services');
	if (settings.resetDatabasePassword && !settings.databasePrepared) {
		await prepareExistingDatabase(settings);
		currentStep = 'Starting services';
	}
	try {
		await runCommand('docker', ['compose', 'up', '-d'], {
			cwd: settings.installDir,
			label: 'Starting services',
		});
	} catch {
		await reportContainerFailure(settings, 'Startup failed; inspecting the containers.');
		throw new InstallError(
			'Docker Compose could not start Kuva.',
			`Run: cd ${shellQuote(settings.installDir)} && docker compose logs`,
		);
	}
	success('Containers started.');
}

async function waitForHealth(localUrl, timeoutSeconds, settings = null) {
	const bar = spinner('Waiting for the API health endpoint');
	const deadline = Date.now() + timeoutSeconds * 1000;
	let nextContainerCheck = 0;

	while (Date.now() < deadline) {
		if (settings && Date.now() >= nextContainerCheck) {
			nextContainerCheck = Date.now() + 5_000;
			const state = inspectComposeServices(settings, { checkMissing: false });
			if (state.available && state.failed.some((row) => terminalContainerProblem(row))) {
				bar.stop();
				return { healthy: false, failedEarly: true };
			}
		}

		try {
			const response = await fetch(`${localUrl}/api/health`, {
				signal: AbortSignal.timeout(2_000),
			});
			if (response.ok) {
				bar.stop();
				return { healthy: true, failedEarly: false };
			}
		} catch {
			// Keep polling until the configured timeout.
		}
		await sleep(2_000);
	}

	bar.stop();
	return { healthy: false, failedEarly: false };
}

async function checkEndpoint(localUrl, endpoint, label) {
	try {
		const response = await fetch(`${localUrl}${endpoint}`, {
			redirect: 'manual',
			signal: AbortSignal.timeout(8_000),
		});
		const code = response.status;
		if (code >= 200 && code < 400) success(`${label} is responding (${code}).`);
		else warn(`${label} returned ${code}; check 'docker compose logs web caddy'.`);
	} catch {
		warn(`${label} did not respond; check 'docker compose logs web caddy'.`);
	}
}

async function verifyInstallation(settings, stepNumber = 10, totalSteps = TOTAL_STEPS) {
	currentStep = 'Verifying the installation';
	step(stepNumber, totalSteps, 'Verifying the installation');
	const localUrl = `http://127.0.0.1:${settings.port}`;
	info(`Waiting up to ${settings.timeout}s for the API health endpoint...`);

	const health = await waitForHealth(localUrl, settings.timeout, settings);
	if (!health.healthy) {
		const message = health.failedEarly
			? 'A container stopped while Kuva was starting.'
			: `Kuva did not become healthy within ${settings.timeout}s.`;
		if (commandExists('docker')) {
			await reportContainerFailure(settings, message, health.failedEarly ? null : 'api');
		} else {
			warn(message);
		}
		throw new InstallError(
			'The installation did not become healthy.',
			`Inspect the logs with: cd ${shellQuote(settings.installDir)} && docker compose logs`,
		);
	}

	success('The API is healthy.');
	await checkEndpoint(localUrl, '/', 'Web app');
	await checkEndpoint(localUrl, '/api/docs', 'API docs');

	if (commandExists('docker')) {
		blank();
		try {
			await runCommand('docker', ['compose', 'ps'], {
				cwd: settings.installDir,
				label: 'Container status',
			});
		} catch {
			warn('Could not read container status.');
		}
	}
}

function printManage(settings) {
	console.log(`  ${paint('bold', 'Manage')}`);
	muted(`Logs:    cd ${shellQuote(settings.installDir)} && docker compose logs -f`);
	muted(`Status:  cd ${shellQuote(settings.installDir)} && docker compose ps`);
	muted(`Stop:    cd ${shellQuote(settings.installDir)} && docker compose down`);
	muted(`Update:  cd ${shellQuote(settings.installDir)} && ./install.sh --update`);
}

function printSuccess(settings) {
	blank();
	console.log(`  ${paint('green', '✔')} ${paint('bold', `${APP_NAME} is ready.`)}`);
	blank();
	note('Setup', `${settings.publicUrl}/setup`);
	note('App', settings.publicUrl);
	note('Docs', `${settings.publicUrl}/api/docs`);
	note('Install', settings.installDir);
	note('Config', `${settings.envPath} (mode 600)`);
	note('Files', settings.filesDir ?? 'Docker volume kuva-uploads');
	blank();
	console.log(`  ${paint('bold', 'Next steps')}`);
	muted('1. Open the setup URL and create the administrator account.');
	muted('2. Add ShareX or XerahS uploaders under Settings → Uploaders.');
	if (settings.publicUrl.startsWith('https://')) {
		muted(
			`3. Keep your TLS proxy in front of Kuva; forward every path to 127.0.0.1:${settings.port}.`,
		);
	} else if (!/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(settings.publicUrl)) {
		muted('3. Put a TLS-terminating proxy in front before exposing Kuva publicly.');
	}
	blank();
	printManage(settings);
	blank();
	muted(
		`Back up ${settings.envPath}, the kuva-postgres volume and ${settings.filesDir ?? 'the kuva-uploads volume'}.`,
	);
	blank();
}

function printUpdateSuccess(settings) {
	blank();
	console.log(`  ${paint('green', '✔')} ${paint('bold', 'Kuva update complete.')}`);
	blank();
	note('App', settings.publicUrl);
	note('Docs', `${settings.publicUrl}/api/docs`);
	note('Install', settings.installDir);
	note('Config', `${settings.envPath} (preserved)`);
	note('Database', 'schema up to date');
	note('Files', settings.filesDir ?? 'Docker volume kuva-uploads');
	blank();
	printManage(settings);
	blank();
	muted('The existing .env and data volumes were preserved.');
	blank();
}

function printUninstallSuccess(settings, purge, configRemoved, deleteData) {
	blank();
	console.log(`  ${paint('green', '✔')} ${paint('bold', 'Kuva uninstalled.')}`);
	blank();
	note('Install', settings.installDir);
	note(
		'Config',
		purge
			? configRemoved
				? 'removed'
				: `${settings.envPath} (could not be removed)`
			: `${settings.envPath} (preserved)`,
	);
	note(
		'Data',
		purge
			? 'Docker volumes removed'
			: deleteData
				? 'PostgreSQL and Dragonfly data removed'
				: 'Docker volumes preserved',
	);
	note(
		'Files',
		settings.filesDir
			? `${settings.filesDir} (host directory preserved)`
			: purge
				? 'kuva-uploads volume removed'
				: 'Docker volume kuva-uploads preserved',
	);
	blank();
	muted('The source checkout was not deleted.');
	if (!purge) {
		muted(
			deleteData
				? 'The .env, uploads and Caddy data were preserved.'
				: 'Run with --purge to delete all data volumes and .env as well.',
		);
	}
	if (purge && settings.filesDir) muted('The host upload directory was not deleted.');
	muted('The Docker images were not removed.');
	blank();
}

function printNoStart(settings) {
	blank();
	console.log(`  ${paint('green', '✔')} ${paint('bold', 'Configuration is ready.')}`);
	blank();
	note('Config', settings.envPath);
	note('Public URL', settings.publicUrl);
	note('Files', settings.filesDir ?? 'Docker volume kuva-uploads');
	if (settings.resetDatabasePassword) {
		warn(
			'The preserved database password was not updated because startup was skipped. Run ./install.sh --update before starting Kuva.',
		);
	}
	blank();
	console.log(`  Start Kuva with:`);
	console.log(`    cd ${shellQuote(settings.installDir)} && docker compose up -d --build`);
	blank();
	console.log(`  Then open ${settings.publicUrl}/setup to create the administrator account.`);
	blank();
}

async function main() {
	const argv = process.argv.slice(2);
	if (argv.includes('-h') || argv.includes('--help')) {
		banner();
		usage();
		return 0;
	}

	assertNodeVersion();
	const options = parseCli(argv);
	if (options.timeout !== null) timeoutValue(options.timeout);
	if (options.port !== null) portValue(options.port);
	if (options.branch !== null && !options.branch.trim()) {
		throw new InstallError('The branch name cannot be empty.');
	}
	if (options.update && options.uninstall) {
		throw new InstallError('--update and --uninstall cannot be used together.');
	}
	if (options.purge && !options.uninstall) {
		throw new InstallError('--purge can only be used with --uninstall.');
	}
	if ((options.update || options.uninstall) && !options.start) {
		throw new InstallError(
			'--no-start cannot be used with --update or --uninstall.',
			'Remove --no-start to rebuild or remove the existing installation.',
		);
	}

	const hasTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
	const interactive = !options.yes && (options.interactive || hasTty);
	if (options.interactive && !hasTty) {
		throw new InstallError(
			'--interactive needs a terminal.',
			'Run the installer in a terminal instead of redirecting stdin/stdout.',
		);
	}
	if (options.uninstall && !interactive && !options.yes) {
		throw new InstallError(
			'Uninstall needs confirmation.',
			'Run with --yes for an unattended uninstall.',
		);
	}

	banner();
	const existingCandidate = await findExistingInstallation(options);
	const candidateConfigured = existingCandidate ? await isConfigured(existingCandidate) : false;
	const candidateSteps = candidateConfigured
		? options.uninstall
			? UNINSTALL_STEPS
			: UPDATE_STEPS
		: TOTAL_STEPS;
	await checkPrerequisites(options, candidateSteps);

	currentStep = 'Detecting the installation';
	const source = await discoverSource(options, interactive);
	const installed = await isConfigured(source.installDir);

	if (installed) {
		if (!options.start) {
			throw new InstallError(
				'--no-start cannot be used with an update or uninstall.',
				'Remove --no-start to rebuild or remove the existing installation.',
			);
		}
		if (options.uninstall) {
			return await uninstallInstallation(options, source, interactive);
		}
		if (!options.update) {
			if (!interactive) {
				throw new InstallError(
					`An installation already exists at ${source.installDir}.`,
					'Run with --update to update it, or choose another directory with --dir/KUVA_DIR.',
				);
			}
			const shouldUpdate = await askConfirm(
				`Kuva is already installed at ${source.installDir}. Update it in place?`,
				true,
			);
			if (!shouldUpdate) {
				console.log('Update cancelled. Nothing was changed.');
				return 0;
			}
		}
		return await updateInstallation(options, source, interactive);
	}

	if (options.uninstall) {
		throw new InstallError(
			`No existing Kuva installation was found at ${source.installDir}.`,
			'Run without --uninstall to install Kuva, or point --dir/KUVA_DIR at an installation containing .env.',
		);
	}

	if (options.update) {
		throw new InstallError(
			`No existing Kuva installation was found at ${source.installDir}.`,
			'Run without --update to install, or point --dir/KUVA_DIR at an installation containing .env.',
		);
	}

	const settings = await configureSettings(options, interactive, source);
	if (!settings) return 0;
	settings.filesDir = await configureStorage(options, interactive, source);
	settings.start = options.start;
	settings.timeout = timeoutValue(options.timeout ?? DEFAULT_TIMEOUT);
	if (settings.start) {
		const databaseVolume = findExistingDatabaseVolume();
		if (databaseVolume) {
			settings.existingDatabaseVolume = databaseVolume;
			settings.resetDatabasePassword = true;
			warn(
				`Existing database volume ${databaseVolume} found; its data will be kept and the database password reset to match the new .env.`,
			);
		}
	}
	printPlan(settings);
	if (!(await confirmPlan(interactive))) {
		console.log('Installation cancelled. Nothing was changed.');
		return 0;
	}

	await prepareSource(settings);
	await writeConfiguration(settings);
	await validateConfiguration(settings);

	if (settings.start && interactive) {
		settings.start = await askConfirm('Build and start Kuva now?', true);
	}

	if (!settings.start) {
		skipStep(8, TOTAL_STEPS, 'Building images');
		skipStep(9, TOTAL_STEPS, 'Starting services');
		skipStep(10, TOTAL_STEPS, 'Verifying the installation');
		printNoStart(settings);
		return 0;
	}

	await buildImages(settings);
	await startServices(settings);
	await verifyInstallation(settings);
	printSuccess(settings);
	return 0;
}

try {
	process.exitCode = await main();
} catch (cause) {
	if (interrupted) {
		error('Installation cancelled.');
		process.exitCode = 130;
	} else if (cause?.name === 'ExitPromptError') {
		error('Installation cancelled.');
		process.exitCode = 130;
	} else {
		const message = cause instanceof Error ? cause.message : String(cause);
		console.error('');
		console.error(
			`  ${paint('red', '✖')} ${paint('bold', `Installation stopped during "${currentStep}".`)}`,
		);
		console.error(`    ${message}`);
		if (cause instanceof InstallError && cause.hint)
			console.error(`    ${paint('dim', cause.hint)}`);
		process.exitCode = 1;
	}
}
