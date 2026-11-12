import {
	DEFAULT_INSTANCE_SETTINGS,
	INSTANCE_BORDER_RADIUS_MAX,
	INSTANCE_BORDER_RADIUS_MIN,
	INSTANCE_CORNER_SHAPES,
	INSTANCE_FONTS,
	INSTANCE_MONO_FONTS,
	INSTANCE_FONT_ID_PATTERN,
	INSTANCE_FONT_VERSION_PATTERN,
	INSTANCE_FONT_WEIGHT_PATTERN,
	INSTANCE_LOGO_MAX_BYTES,
	INSTANCE_LOGO_MAX_DATA_URL_LENGTH,
	PUBLIC_URL_MAX_LENGTH,
	normalizeHttpOrigin,
	type InstanceCustomFont,
	type InstanceSettingsDTO,
} from '@kuva/shared';
import { db, instanceSettings, type InstanceSettingsRow } from '@kuva/lib';
import { eq } from 'drizzle-orm';
import { ApiError } from '../lib/errors';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const LOGO_DATA_URL =
	/^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml);base64,([a-z0-9+/]+={0,2})$/i;
const FONT_ID_RE = new RegExp(INSTANCE_FONT_ID_PATTERN);
const FONT_WEIGHT_RE = new RegExp(INSTANCE_FONT_WEIGHT_PATTERN);
const FONT_VERSION_RE = new RegExp(INSTANCE_FONT_VERSION_PATTERN);
const SETTINGS_ID = 1;

function invalid(message: string): never {
	throw new ApiError(422, message, 'validation_error');
}

function trimmed(value: string | undefined, fallback: string, label: string, max: number): string {
	const result = (value ?? fallback).trim();
	if (result.length > max) invalid(`${label} must be ${max} characters or fewer.`);
	return result;
}

function normalizeCustomFont(
	value: InstanceCustomFont | null | undefined,
): InstanceCustomFont | null {
	if (!value) return null;
	const family = typeof value.family === 'string' ? value.family.trim() : '';
	if (!family || family.length > 80)
		invalid('Imported font family names must be 80 characters or fewer.');
	if (!FONT_ID_RE.test(value.id)) invalid('The imported font id is invalid.');
	if (!FONT_WEIGHT_RE.test(value.weight)) invalid('The imported font weight is invalid.');
	if (!FONT_VERSION_RE.test(value.version)) invalid('The imported font version is invalid.');
	return {
		family,
		id: value.id,
		weight: value.weight,
		variable: value.variable === true,
		version: value.version,
	};
}

function normalizeLogo(value: string | null | undefined): string | null {
	const logo = value?.trim() ?? '';
	if (!logo) return null;
	if (logo.length > INSTANCE_LOGO_MAX_DATA_URL_LENGTH) {
		invalid('Logo must be 256 KB or smaller.');
	}
	const match = LOGO_DATA_URL.exec(logo);
	if (!match) invalid('Logo must be a PNG, JPEG, WebP, GIF, AVIF or SVG image.');
	if (Buffer.from(match[1] ?? '', 'base64').byteLength > INSTANCE_LOGO_MAX_BYTES) {
		invalid('Logo must be 256 KB or smaller.');
	}
	return logo;
}

function normalizePublicUrl(value: string | null | undefined): string | null {
	const raw = value?.trim() ?? '';
	if (!raw) return null;
	if (raw.length > PUBLIC_URL_MAX_LENGTH) {
		invalid(`Public URL must be ${PUBLIC_URL_MAX_LENGTH} characters or fewer.`);
	}
	const normalized = normalizeHttpOrigin(raw);
	if (!normalized) {
		invalid(
			'Public URL must be an absolute http:// or https:// origin, without a path, credentials, query or fragment.',
		);
	}
	return normalized;
}

/** Merge partial input with the current/default settings and validate every field. */
export function normalizeInstanceSettings(
	input?: Partial<InstanceSettingsDTO> | null,
): InstanceSettingsDTO {
	const merged: InstanceSettingsDTO = {
		name: input?.name ?? DEFAULT_INSTANCE_SETTINGS.name,
		logo: input?.logo ?? DEFAULT_INSTANCE_SETTINGS.logo,
		publicUrl: input?.publicUrl ?? DEFAULT_INSTANCE_SETTINGS.publicUrl,
		headline: input?.headline ?? DEFAULT_INSTANCE_SETTINGS.headline,
		headlineAccent: input?.headlineAccent ?? DEFAULT_INSTANCE_SETTINGS.headlineAccent,
		description: input?.description ?? DEFAULT_INSTANCE_SETTINGS.description,
		footerText: input?.footerText ?? DEFAULT_INSTANCE_SETTINGS.footerText,
		accentColor: input?.accentColor ?? DEFAULT_INSTANCE_SETTINGS.accentColor,
		backgroundColor: input?.backgroundColor ?? DEFAULT_INSTANCE_SETTINGS.backgroundColor,
		surfaceColor: input?.surfaceColor ?? DEFAULT_INSTANCE_SETTINGS.surfaceColor,
		textColor: input?.textColor ?? DEFAULT_INSTANCE_SETTINGS.textColor,
		cornerShape: input?.cornerShape ?? DEFAULT_INSTANCE_SETTINGS.cornerShape,
		borderRadius: input?.borderRadius ?? DEFAULT_INSTANCE_SETTINGS.borderRadius,
		font: input?.font ?? DEFAULT_INSTANCE_SETTINGS.font,
		customFont: input?.customFont ?? DEFAULT_INSTANCE_SETTINGS.customFont,
		monoFont: input?.monoFont ?? DEFAULT_INSTANCE_SETTINGS.monoFont,
		customMonoFont: input?.customMonoFont ?? DEFAULT_INSTANCE_SETTINGS.customMonoFont,
		analyticsEnabled: input?.analyticsEnabled ?? DEFAULT_INSTANCE_SETTINGS.analyticsEnabled,
	};

	const name = trimmed(merged.name, DEFAULT_INSTANCE_SETTINGS.name, 'Instance name', 64);
	if (!name) invalid('Instance name is required.');
	if (name.length < 2) invalid('Instance name must be at least 2 characters.');

	const result: InstanceSettingsDTO = {
		...merged,
		name,
		logo: normalizeLogo(merged.logo),
		publicUrl: normalizePublicUrl(merged.publicUrl),
		customFont: normalizeCustomFont(merged.customFont),
		customMonoFont: normalizeCustomFont(merged.customMonoFont),
		headline: trimmed(merged.headline, DEFAULT_INSTANCE_SETTINGS.headline, 'Headline', 80),
		headlineAccent: trimmed(
			merged.headlineAccent,
			DEFAULT_INSTANCE_SETTINGS.headlineAccent,
			'Accent line',
			80,
		),
		description: trimmed(
			merged.description,
			DEFAULT_INSTANCE_SETTINGS.description,
			'Description',
			400,
		),
		footerText: trimmed(
			merged.footerText,
			DEFAULT_INSTANCE_SETTINGS.footerText,
			'Footer text',
			160,
		),
	};

	for (const [key, label] of [
		['accentColor', 'Accent color'],
		['backgroundColor', 'Background color'],
		['surfaceColor', 'Surface color'],
		['textColor', 'Text color'],
	] as const) {
		if (!HEX_COLOR.test(result[key])) {
			invalid(`${label} must be a six-digit hex color, for example #c9b8ff.`);
		}
	}

	if (!INSTANCE_CORNER_SHAPES.includes(result.cornerShape)) {
		invalid('Choose a supported corner shape.');
	}
	if (
		!Number.isInteger(result.borderRadius) ||
		result.borderRadius < INSTANCE_BORDER_RADIUS_MIN ||
		result.borderRadius > INSTANCE_BORDER_RADIUS_MAX
	) {
		invalid(
			`Corner radius must be a whole number between ${INSTANCE_BORDER_RADIUS_MIN} and ${INSTANCE_BORDER_RADIUS_MAX}.`,
		);
	}

	if (result.font === 'custom') {
		if (!result.customFont) invalid('Import a Fontsource font before choosing the custom font.');
	} else if (!INSTANCE_FONTS.some((font) => font.id === result.font)) {
		invalid('Choose one of the available instance fonts.');
	}

	if (result.monoFont === 'custom') {
		if (!result.customMonoFont) {
			invalid('Import a Fontsource font before choosing the custom monospace font.');
		}
	} else if (!INSTANCE_MONO_FONTS.some((font) => font.id === result.monoFont)) {
		invalid('Choose one of the available monospace fonts.');
	}

	return result;
}

function toDTO(row: InstanceSettingsRow): InstanceSettingsDTO {
	return {
		name: row.name,
		logo: row.logo ?? null,
		publicUrl: row.publicUrl ?? null,
		headline: row.headline,
		headlineAccent: row.headlineAccent,
		description: row.description,
		footerText: row.footerText,
		accentColor: row.accentColor,
		backgroundColor: row.backgroundColor,
		surfaceColor: row.surfaceColor,
		textColor: row.textColor,
		cornerShape: row.cornerShape as InstanceSettingsDTO['cornerShape'],
		borderRadius: row.borderRadius,
		font: row.font as InstanceSettingsDTO['font'],
		customFont: row.customFont ?? null,
		monoFont: row.monoFont as InstanceSettingsDTO['monoFont'],
		customMonoFont: row.customMonoFont ?? null,
		analyticsEnabled: row.analyticsEnabled,
	};
}

export async function getInstanceSettings(): Promise<InstanceSettingsDTO> {
	const [row] = await db
		.select()
		.from(instanceSettings)
		.where(eq(instanceSettings.id, SETTINGS_ID))
		.limit(1);
	return row ? toDTO(row) : { ...DEFAULT_INSTANCE_SETTINGS };
}

/** Insert or replace the singleton settings row. */
export async function saveInstanceSettings(
	input: Partial<InstanceSettingsDTO>,
): Promise<InstanceSettingsDTO> {
	const settings = normalizeInstanceSettings(input);
	const [row] = await db
		.insert(instanceSettings)
		.values({ id: SETTINGS_ID, ...settings, updatedAt: new Date() })
		.onConflictDoUpdate({
			target: instanceSettings.id,
			set: { ...settings, updatedAt: new Date() },
		})
		.returning();
	if (!row) throw new Error('Could not save instance settings');
	return toDTO(row);
}

export const INSTANCE_SETTINGS_ID = SETTINGS_ID;
