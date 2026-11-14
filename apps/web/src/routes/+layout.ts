import { DEFAULT_INSTANCE_SETTINGS, type InstanceSettingsDTO } from '@kuva/shared';
import { getApi } from '#lib/api.ts';

export const ssr = false;
export const prerender = false;

export async function load(): Promise<{ instance: InstanceSettingsDTO }> {
	try {
		const { data } = await getApi().api.instance.get();
		return { instance: data ?? { ...DEFAULT_INSTANCE_SETTINGS } };
	} catch {
		return { instance: { ...DEFAULT_INSTANCE_SETTINGS } };
	}
}
