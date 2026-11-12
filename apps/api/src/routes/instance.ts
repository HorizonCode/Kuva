import {
	INSTANCE_FONT_ID_PATTERN,
	INSTANCE_FONT_VERSION_PATTERN,
	InstanceSettingsPatchSchema,
	type InstanceCustomFont,
} from '@kuva/shared';
import { applyPublicUrl, readInstanceFont } from '@kuva/lib';
import { Elysia, t } from 'elysia';
import { authPlugin } from '../realtime/auth';
import {
	getInstanceSettings,
	normalizeInstanceSettings,
	saveInstanceSettings,
} from '../services/instance';
import { importFontsource, previewFontsource, searchFontsource } from '../services/fontsource';
import { recordAudit } from '../services/audit';
import { clearShareAnalytics } from '../services/analytics';

const FONT_VERSION_RE = new RegExp(INSTANCE_FONT_VERSION_PATTERN);

/** Imported families are self-hosted, so visitors never contact a font CDN. */
function fontFaceCss(fonts: Array<InstanceCustomFont | null>): string {
	const unique = new Map<string, InstanceCustomFont>();
	for (const font of fonts) {
		if (font) unique.set(font.version, font);
	}
	return [...unique.values()]
		.map((font) => {
			const family = font.family.replace(/["\\]/g, '\\$&');
			return `@font-face{font-family:"${family}";src:url("/api/instance/font.woff2?v=${font.version}") format("woff2");font-weight:${font.weight};font-style:normal;font-display:swap;}`;
		})
		.join('\n');
}

export function createInstanceRoutes() {
	return new Elysia({ name: 'kuva-instance-routes' })
		.use(authPlugin)
		.get(
			'/api/instance',
			async ({ set }) => {
				set.headers['cache-control'] = 'no-store';
				return getInstanceSettings();
			},
			{ detail: { tags: ['Instance'], summary: 'Get public instance branding' } },
		)
		.get(
			'/api/instance/font.css',
			async () => {
				const settings = await getInstanceSettings();
				return new Response(fontFaceCss([settings.customFont, settings.customMonoFont]), {
					headers: {
						'content-type': 'text/css; charset=utf-8',
						'cache-control': 'public, max-age=60, stale-while-revalidate=300',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			{ detail: { tags: ['Instance'], summary: 'Imported instance font stylesheet' } },
		)
		.get(
			'/api/instance/font.woff2',
			async ({ query }) => {
				const version = query.v ?? '';
				if (!FONT_VERSION_RE.test(version)) return new Response('Not found', { status: 404 });
				const file = await readInstanceFont(version);
				if (!file) return new Response('Not found', { status: 404 });
				return new Response(file, {
					headers: {
						'content-type': 'font/woff2',
						'cache-control': 'public, max-age=31536000, immutable',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			{
				query: t.Object({ v: t.Optional(t.String({ maxLength: 64 })) }),
				detail: { tags: ['Instance'], summary: 'Imported instance font file' },
			},
		)
		.get(
			'/api/admin/fontsource',
			async ({ query }) => ({ fonts: await searchFontsource(query.q ?? '') }),
			{
				kuvaAdmin: true,
				query: t.Object({ q: t.Optional(t.String({ maxLength: 64 })) }),
				detail: { tags: ['Instance'], summary: 'Search the Fontsource catalog' },
			},
		)
		.post(
			'/api/admin/fontsource',
			async ({ body }) => ({ font: await importFontsource(body.id) }),
			{
				kuvaAdmin: true,
				body: t.Object({ id: t.String({ pattern: INSTANCE_FONT_ID_PATTERN }) }),
				detail: { tags: ['Instance'], summary: 'Import a Fontsource font' },
			},
		)
		.get(
			'/api/admin/fontsource/preview',
			async ({ query }) => {
				const bytes = await previewFontsource(query.id);
				return new Response(new Blob([bytes.buffer as ArrayBuffer], { type: 'font/woff2' }), {
					headers: {
						'content-type': 'font/woff2',
						'cache-control': 'private, max-age=86400',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			{
				kuvaAdmin: true,
				query: t.Object({ id: t.String({ pattern: INSTANCE_FONT_ID_PATTERN }) }),
				detail: { tags: ['Instance'], summary: 'Preview a Fontsource font' },
			},
		)
		.get('/api/admin/instance', async () => getInstanceSettings(), {
			kuvaAdmin: true,
			detail: { tags: ['Admin'], summary: 'Get instance settings' },
		})
		.patch(
			'/api/admin/instance',
			async ({ body, user: actor }) => {
				const current = await getInstanceSettings();
				const saved = await saveInstanceSettings(
					normalizeInstanceSettings({ ...current, ...body }),
				);
				// Apply after saving so validation failures cannot change the live origin.
				if (saved.publicUrl || current.publicUrl) applyPublicUrl(saved.publicUrl);
				if (current.analyticsEnabled && !saved.analyticsEnabled) await clearShareAnalytics();
				await recordAudit({
					actor,
					action: 'instance.updated',
					targetType: 'instance',
					targetLabel: saved.name,
					metadata: { fields: Object.keys(body) },
				});
				return saved;
			},
			{
				kuvaAdmin: true,
				detail: { tags: ['Admin'], summary: 'Update instance settings' },
				body: InstanceSettingsPatchSchema,
			},
		);
}
