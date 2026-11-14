import { redirect } from '@sveltejs/kit';
import { DEFAULT_INSTANCE_SETTINGS, type InstanceSettingsDTO } from '@kuva/shared';
import { internalApiBaseUrl } from '#lib/server/api.ts';

const LOGO_DATA_URL =
	/^data:(image\/(?:png|jpeg|webp|gif|avif|svg\+xml));base64,([a-z0-9+/]+={0,2})$/i;

export const GET = async ({ fetch, setHeaders }) => {
	let settings: InstanceSettingsDTO = { ...DEFAULT_INSTANCE_SETTINGS };
	try {
		const response = await fetch(`${internalApiBaseUrl()}/api/instance`, {
			headers: { accept: 'application/json' },
			cache: 'no-store',
		});
		if (response.ok) settings = (await response.json()) as InstanceSettingsDTO;
	} catch {
		// Fall back to the bundled favicon when the API is unavailable.
	}

	const match = settings.logo ? LOGO_DATA_URL.exec(settings.logo) : null;
	if (!match) redirect(307, '/favicon.svg');

	const bytes = Buffer.from(match[2] ?? '', 'base64');
	if (bytes.byteLength === 0) redirect(307, '/favicon.svg');

	setHeaders({
		'content-type': match[1] ?? 'image/png',
		'cache-control': 'public, max-age=60, must-revalidate',
		'x-content-type-options': 'nosniff',
	});
	return new Response(new Uint8Array(bytes));
};
