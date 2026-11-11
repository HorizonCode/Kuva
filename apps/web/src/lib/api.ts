import { env } from '$env/dynamic/public';
import { browser } from '$app/environment';
import type { App } from '@kuva/api';
import { treaty } from '@elysiajs/eden';

function trimTrailingSlash(value: string): string {
	return value.replace(/\/$/, '');
}

export function getApiBaseUrl(): string {
	const configured = env.PUBLIC_API_URL?.trim();
	if (configured) return trimTrailingSlash(configured);
	if (browser) return window.location.origin;
	return 'http://localhost:3001';
}

export function apiDocsUrl(): string {
	return `${getApiBaseUrl()}/api/docs`;
}

function createClient() {
	return treaty<App>(getApiBaseUrl(), {
		// Shared DTO dates are ISO strings. Disable Eden's HTTP date reviver so
		// responses match the declared types. Realtime messages also pass through
		// normalizeRealtimeMessage because Eden's WebSocket wrapper ignores this.
		parseDate: false,
		fetch: {
			credentials: 'include',
		},
	});
}

type ApiClient = ReturnType<typeof createClient>;

let client: ApiClient | null = null;
let clientBase: string | null = null;

export function getApi(): ApiClient {
	const base = getApiBaseUrl();
	if (!client || clientBase !== base) {
		client = createClient();
		clientBase = base;
	}
	return client;
}

export function apiErrorMessage(error: unknown, fallback = 'Something went wrong.'): string {
	if (typeof error === 'string') return error;
	if (typeof error !== 'object' || error === null) return fallback;

	if ('value' in error) {
		const value = error.value;
		if (typeof value === 'string') return value;
		if (typeof value === 'object' && value !== null) {
			if ('message' in value && typeof value.message === 'string') return value.message;
			if ('error' in value && typeof value.error === 'string') return value.error;
		}
	}
	if ('message' in error && typeof error.message === 'string') return error.message;
	return fallback;
}
