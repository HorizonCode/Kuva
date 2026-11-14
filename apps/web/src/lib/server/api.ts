import { INTERNAL_API_URL } from '$app/env/private';
import { dev } from '$app/env';

/** Internal API origin used by SvelteKit server loads and actions. */
export function internalApiBaseUrl(): string {
	const configured = INTERNAL_API_URL?.trim();
	if (configured) return configured.replace(/\/+$/, '');
	return dev ? 'http://127.0.0.1:3002' : 'http://api:3001';
}
