import { error } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';

export const handle: Handle = async ({ event, resolve }) => {
	const isSetupRequest =
		(event.request.method === 'GET' || event.request.method === 'HEAD') &&
		/^\/setup(?:\/__data\.json)?\/?$/.test(event.url.pathname);

	if (isSetupRequest) {
		const response = await fetch(new URL('/api/setup/status', event.url.origin), {
			headers: { accept: 'application/json' },
			cache: 'no-store',
			signal: AbortSignal.timeout(2_000),
		}).catch(() => null);

		if (response?.ok) {
			const status = (await response.json().catch(() => null)) as { needsSetup?: boolean } | null;

			if (status?.needsSetup === false) {
				// The wizard creates the administrator before its instance-settings steps.
				// Keep /setup available to that authenticated admin if the page is reloaded.
				const cookie = event.request.headers.get('cookie');
				const session = await fetch(new URL('/api/auth/me', event.url.origin), {
					headers: { accept: 'application/json', ...(cookie ? { cookie } : {}) },
					cache: 'no-store',
					signal: AbortSignal.timeout(2_000),
				}).catch(() => null);
				if (!session?.ok) error(404, 'Not found');
			}
		}
	}

	return resolve(event);
};
