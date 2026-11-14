import { DEFAULT_INSTANCE_SETTINGS, type InstanceSettingsDTO } from '@kuva/shared';
import { internalApiBaseUrl } from '#lib/server/api.ts';
import type { LayoutServerLoad } from './$types';

/** Public share pages need the real instance branding during SSR. */
export const load: LayoutServerLoad = async ({ fetch }) => {
	let instance: InstanceSettingsDTO = { ...DEFAULT_INSTANCE_SETTINGS };
	try {
		const response = await fetch(`${internalApiBaseUrl()}/api/instance`, {
			headers: { accept: 'application/json' },
			cache: 'no-store',
		});
		if (response.ok) instance = (await response.json()) as InstanceSettingsDTO;
	} catch {
		// Keep the default branding when the API is unavailable.
	}
	return { instance };
};
