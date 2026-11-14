import {
	DEFAULT_INSTANCE_SETTINGS,
	INSTANCE_BORDER_RADIUS_DEFAULT,
	INSTANCE_BORDER_RADIUS_MAX,
	INSTANCE_BORDER_RADIUS_MIN,
	type InstanceCustomFont,
	type InstanceFont,
	type InstanceMonoFont,
	type InstanceSettingsDTO,
} from '@kuva/shared';
import { apiErrorMessage, getApi } from './api';

const SANS_FALLBACK =
	"-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO_FALLBACK =
	"ui-monospace, 'SF Mono', Menlo, Monaco, Consolas, 'Liberation Mono', monospace";

const FONT_STACKS: Record<Exclude<InstanceFont | InstanceMonoFont, 'custom'>, string> = {
	unbounded:
		"'Unbounded Variable', 'Unbounded', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
	system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
	mono: "'Space Mono', 'SF Mono', ui-monospace, Menlo, monospace",
	systemMono: "'SF Mono', ui-monospace, Menlo, Monaco, Consolas, 'Liberation Mono', monospace",
	serif:
		"'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', Georgia, 'Times New Roman', serif",
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: string): boolean {
	return HEX_COLOR.test(value.trim());
}

export function instanceFontStack(
	font: string,
	customFont?: InstanceCustomFont | null,
	kind: 'sans' | 'mono' = 'sans',
): string {
	const fallback = kind === 'mono' ? MONO_FALLBACK : SANS_FALLBACK;
	if (font === 'custom' && customFont) {
		const family = customFont.family.replace(/["'\\]/g, '').trim();
		if (family) return `'${family}', ${fallback}`;
	}
	return (
		FONT_STACKS[font as Exclude<InstanceFont | InstanceMonoFont, 'custom'>] ??
		(kind === 'mono' ? FONT_STACKS.systemMono : FONT_STACKS.unbounded)
	);
}

/** Inline @font-face rules so imported families are available as soon as settings change. */
export function instanceFontFace(settings: InstanceSettingsDTO): string {
	const fonts = new Map<string, InstanceCustomFont>();
	for (const font of [settings.customFont, settings.customMonoFont]) {
		if (font) fonts.set(font.version, font);
	}
	return [...fonts.values()]
		.map((font) => {
			const family = font.family.replace(/["\\]/g, '\\$&');
			return `@font-face{font-family:"${family}";src:url("/api/instance/font.woff2?v=${font.version}") format("woff2");font-weight:${font.weight};font-style:normal;font-display:swap;}`;
		})
		.join('');
}

export function previewColor(value: string, fallback: string): string {
	return isHexColor(value) ? value : fallback;
}

function isLightHex(value: string): boolean {
	const hex = value.replace('#', '');
	const r = Number.parseInt(hex.slice(0, 2), 16);
	const g = Number.parseInt(hex.slice(2, 4), 16);
	const b = Number.parseInt(hex.slice(4, 6), 16);
	return (r * 0.299 + g * 0.587 + b * 0.114) / 255 > 0.62;
}

/** CSS custom properties applied to <html> so every app and public page inherits the theme. */
export function instanceThemeVariables(settings: InstanceSettingsDTO): Record<string, string> {
	const accent = previewColor(settings.accentColor, DEFAULT_INSTANCE_SETTINGS.accentColor);
	const bg = previewColor(settings.backgroundColor, DEFAULT_INSTANCE_SETTINGS.backgroundColor);
	const surface = previewColor(settings.surfaceColor, DEFAULT_INSTANCE_SETTINGS.surfaceColor);
	const text = previewColor(settings.textColor, DEFAULT_INSTANCE_SETTINGS.textColor);
	const requestedRadius = Number(settings.borderRadius);
	const radius = Number.isFinite(requestedRadius)
		? Math.min(
				INSTANCE_BORDER_RADIUS_MAX,
				Math.max(INSTANCE_BORDER_RADIUS_MIN, Math.round(requestedRadius)),
			)
		: INSTANCE_BORDER_RADIUS_DEFAULT;
	const radiusScale = radius / INSTANCE_BORDER_RADIUS_DEFAULT;
	const scaledRadius = (base: number) => `${Math.round(base * radiusScale)}px`;
	const cornerShape = settings.cornerShape === 'round' ? 'round' : 'squircle';

	return {
		'--base': bg,
		'--mantle': `color-mix(in srgb, ${bg} 92%, ${text} 8%)`,
		'--crust': `color-mix(in srgb, ${bg} 82%, #000 18%)`,
		'--surface0': surface,
		'--surface1': `color-mix(in srgb, ${surface} 88%, ${text} 12%)`,
		'--surface2': `color-mix(in srgb, ${surface} 76%, ${text} 24%)`,
		'--overlay0': `color-mix(in srgb, ${text} 42%, ${bg} 58%)`,
		'--subtext0': `color-mix(in srgb, ${text} 68%, ${bg} 32%)`,
		'--text': text,
		'--mauve': accent,
		'--lavender': `color-mix(in srgb, ${accent} 62%, ${text} 38%)`,
		'--app-corner-shape': cornerShape,
		'--app-radius': `${radius}px`,
		'--radius': `${radius}px`,
		'--radius-xs': scaledRadius(2),
		'--radius-sm': scaledRadius(4),
		'--radius-md': scaledRadius(6),
		'--radius-lg': scaledRadius(8),
		'--radius-xl': scaledRadius(16),
		'--radius-2xl': scaledRadius(20),
		'--radius-3xl': scaledRadius(24),
		'--radius-4xl': scaledRadius(32),
		'--radius-control-sm': scaledRadius(9),
		'--radius-control': scaledRadius(11),
		'--radius-control-lg': scaledRadius(12),
		'--background': bg,
		'--foreground': text,
		'--card': surface,
		'--card-foreground': text,
		'--popover': `color-mix(in srgb, ${surface} 90%, ${bg} 10%)`,
		'--popover-foreground': text,
		'--primary': text,
		'--primary-foreground': bg,
		'--secondary': `color-mix(in srgb, ${surface} 82%, ${text} 18%)`,
		'--secondary-foreground': text,
		'--muted': `color-mix(in srgb, ${surface} 62%, ${bg} 38%)`,
		'--muted-foreground': `color-mix(in srgb, ${text} 62%, ${bg} 38%)`,
		'--accent': `color-mix(in srgb, ${surface} 58%, ${accent} 42%)`,
		'--accent-foreground': text,
		'--border': `color-mix(in srgb, ${surface} 82%, ${text} 18%)`,
		'--input': `color-mix(in srgb, ${surface} 82%, ${text} 18%)`,
		'--ring': accent,
		'--font-sans': instanceFontStack(settings.font, settings.customFont),
		'--font-mono': instanceFontStack(settings.monoFont, settings.customMonoFont, 'mono'),
	};
}

/** Apply theme variables at runtime; the app is client-rendered, so <html> is always available here. */
export function applyInstanceTheme(settings: InstanceSettingsDTO): void {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;
	for (const [name, value] of Object.entries(instanceThemeVariables(settings))) {
		root.style.setProperty(name, value);
	}
	root.dataset.cornerShape = settings.cornerShape === 'round' ? 'round' : 'squircle';
	root.style.colorScheme = isLightHex(
		previewColor(settings.backgroundColor, DEFAULT_INSTANCE_SETTINGS.backgroundColor),
	)
		? 'light'
		: 'dark';
}

class InstanceStore {
	settings = $state<InstanceSettingsDTO>({ ...DEFAULT_INSTANCE_SETTINGS });
	loading = $state(false);
	loaded = $state(false);
	error = $state<string | null>(null);

	apply(settings: InstanceSettingsDTO): void {
		this.settings = { ...settings };
		this.loaded = true;
		this.error = null;
	}

	async load(force = false): Promise<void> {
		if (this.loading || (this.loaded && !force)) return;
		this.loading = true;
		this.error = null;
		try {
			const { data, error } = await getApi().api.instance.get();
			if (error || !data) {
				this.error = apiErrorMessage(error, 'Could not load instance settings.');
				return;
			}
			this.apply(data);
		} catch (error) {
			this.error = apiErrorMessage(error, 'Could not load instance settings.');
		} finally {
			this.loading = false;
		}
	}
}

export const instance = new InstanceStore();
