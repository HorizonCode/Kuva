import { styleText } from 'node:util';

const colorEnabled =
	Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';

export function paint(format, text) {
	if (!colorEnabled) return text;
	return styleText(format, text);
}

const marks = {
	info: () => paint('magenta', '◆'),
	success: () => paint('green', '✔'),
	warn: () => paint('yellow', '!'),
	error: () => paint('red', '✖'),
};

export function banner() {
	console.log('');
	console.log(`  ${paint(['bold', 'magenta'], 'K U V A')}  ${paint('dim', 'self-hosted sharing')}`);
	console.log(`  ${paint('magenta', '─'.repeat(54))}`);
}

export function step(number, total, title) {
	console.log('');
	console.log(
		`  ${paint('magenta', `[${String(number).padStart(2)}/${total}]`)} ${paint('bold', title)}`,
	);
}

export function skipStep(number, total, title) {
	console.log('');
	console.log(
		`  ${paint('dim', `[${String(number).padStart(2)}/${total}]`)} ${paint('dim', title)}`,
	);
	console.log(`  ${paint('dim', 'Skipped because startup was disabled.')}`);
}

export function note(label, value) {
	console.log(`  ${paint('dim', label.padEnd(12))} ${value}`);
}

export function info(message) {
	console.log(`  ${marks.info()} ${message}`);
}

export function success(message) {
	console.log(`  ${marks.success()} ${message}`);
}

export function warn(message) {
	console.log(`  ${marks.warn()} ${paint('yellow', message)}`);
}

export function error(message) {
	console.log(`  ${marks.error()} ${paint('red', message)}`);
}

export function muted(message) {
	console.log(`  ${paint('dim', message)}`);
}

export function blank() {
	console.log('');
}

export const promptTheme = {
	prefix: {
		idle: paint('magenta', '◆'),
		done: paint('green', '◇'),
	},
	style: {
		answer: (text) => paint(['bold', 'magenta'], text),
		message: (text) => paint('bold', text),
		error: (text) => paint('red', `✖ ${text}`),
		defaultAnswer: (text) => paint('dim', `(${text})`),
		help: (text) => paint('dim', text),
		highlight: (text) => paint('magenta', text),
		key: (text) => paint('cyan', paint('bold', `<${text}>`)),
	},
};

export function spinner(label) {
	if (!process.stdout.isTTY) {
		return { stop() {} };
	}

	const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
	const started = Date.now();
	let frame = 0;
	let stopped = false;
	const timer = setInterval(() => {
		const seconds = Math.floor((Date.now() - started) / 1000);
		process.stdout.write(
			`\r  ${paint('magenta', frames[frame++ % frames.length])} ${label} ${paint('dim', `${seconds}s`)}`,
		);
	}, 100);

	return {
		stop() {
			if (stopped) return;
			stopped = true;
			clearInterval(timer);
			process.stdout.write('\r\x1b[2K');
		},
	};
}
