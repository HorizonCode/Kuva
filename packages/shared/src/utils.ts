/** Small, dependency-free helpers shared across apps. */

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'] as const;
const UNIT_PROMOTION = 1000;

/**
 * Uses binary divisors to match stored quotas, but promotes a unit once its
 * value reaches 1,000 so 1,000 GB reads as 1 TB.
 */
export function formatBytes(bytes: number, fractionDigits = 1): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
	let exponent = Math.min(
		Math.floor(Math.log(bytes) / Math.log(1024)),
		BYTE_UNITS.length - 1,
	);
	let value = bytes / 1024 ** exponent;
	const displayDigits = exponent === 0 ? 0 : fractionDigits;
	if (
		Number(value.toFixed(displayDigits)) >= UNIT_PROMOTION &&
		exponent < BYTE_UNITS.length - 1
	) {
		exponent += 1;
		value /= 1024;
	}
	return `${value.toFixed(exponent === 0 ? 0 : fractionDigits)} ${BYTE_UNITS[exponent]}`;
}

export function formatCount(value: number): string {
	return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(
		value,
	);
}

export function formatDate(value: string, locale = 'en-US'): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '—';
	return new Intl.DateTimeFormat(locale, {
		dateStyle: 'medium',
		timeStyle: 'short',
	}).format(date);
}

export function relativeTime(value: string, now = Date.now()): string {
	const target = new Date(value).getTime();
	if (Number.isNaN(target)) return '—';
	const delta = Math.max(0, now - target);
	const seconds = Math.floor(delta / 1000);
	if (seconds < 45) return 'just now';
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days}d ago`;
	return formatDate(value, 'en-US');
}

export function percent(used: number, total: number): number {
	if (total <= 0) return 0;
	return Math.min(100, Math.max(0, (used / total) * 100));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Normalize a public HTTP(S) origin, or return null when the value is not an origin. */
export function normalizeHttpOrigin(value: string): string | null {
	const raw = value.trim();
	if (!raw) return null;
	try {
		const url = new URL(raw);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		if (url.username || url.password) return null;
		if (url.pathname !== '/' || url.search || url.hash) return null;
		return url.origin;
	} catch {
		return null;
	}
}

export function truncate(value: string, max = 40): string {
	if (value.length <= max) return value;
	return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function safeFilename(value: string): string {
	const cleaned = value
		.replace(/[/\\?%*:|"<>]/g, '-')
		.replace(/\s+/g, ' ')
		.trim();
	return cleaned.length > 0 ? cleaned.slice(0, 180) : 'image';
}

export function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
	return `${count} ${count === 1 ? singular : plural}`;
}
