import { createHash } from 'node:crypto';
import {
	INSTANCE_FONT_ID_PATTERN,
	INSTANCE_FONT_MAX_BYTES,
	type InstanceCustomFont,
} from '@kuva/shared';
import { pruneInstanceFonts, writeInstanceFont } from '@kuva/lib';
import { ApiError } from '../lib/errors';

const FONTLIST_URL = 'https://api.fontsource.org/fontlist?family';
const FONTS_URL = 'https://api.fontsource.org/v1/fonts';
const FONT_CDN_PREFIX = 'https://cdn.jsdelivr.net/fontsource/fonts/';
const FONTLIST_TTL_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const FONT_ID_RE = new RegExp(INSTANCE_FONT_ID_PATTERN);

export interface FontsourceMatch {
	id: string;
	family: string;
}

interface FontsourceVariant {
	url?: Record<string, string>;
}

type FontsourceVariants = Record<string, Record<string, Record<string, FontsourceVariant>>>;

interface FontsourceFont {
	id: string;
	family?: string;
	subsets?: string[];
	weights?: number[];
	defSubset?: string;
	/** Upstream font version (for example `v20`), not the CDN release tag. */
	version?: string;
	/** npm package version used to tag Fontsource CDN releases (for example `5.3.0`). */
	npmVersion?: string;
	variable?: boolean;
	variants?: FontsourceVariants;
}

let fontListCache: { loadedAt: number; fonts: FontsourceMatch[] } | null = null;
let fontListPending: Promise<FontsourceMatch[]> | null = null;
const PREVIEW_CACHE_LIMIT = 48;
const previewCache = new Map<string, Uint8Array>();

function unavailable(): ApiError {
	return new ApiError(
		502,
		'Fontsource is unavailable right now. Try again in a moment.',
		'fontsource_unavailable',
	);
}

async function loadFontList(fetcher: typeof fetch): Promise<FontsourceMatch[]> {
	const cached = fontListCache;
	if (cached && Date.now() - cached.loadedAt < FONTLIST_TTL_MS) return cached.fonts;
	if (!fontListPending) {
		fontListPending = (async () => {
			let response: Response;
			try {
				response = await fetcher(FONTLIST_URL, {
					headers: { accept: 'application/json' },
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				});
			} catch {
				throw unavailable();
			}
			if (!response.ok) throw unavailable();
			const list = (await response.json()) as Record<string, string>;
			const fonts = Object.entries(list)
				.filter(
					([id, family]) => FONT_ID_RE.test(id) && typeof family === 'string' && family.trim(),
				)
				.map(([id, family]) => ({ id, family: family.trim() }));
			fontListCache = { loadedAt: Date.now(), fonts };
			return fonts;
		})().finally(() => {
			fontListPending = null;
		});
	}
	return fontListPending;
}

/** Type-ahead search over the Fontsource catalog, prefix matches first. */
export async function searchFontsource(
	query: string,
	fetcher: typeof fetch = fetch,
): Promise<FontsourceMatch[]> {
	const term = query.trim().toLowerCase();
	if (term.length < 2) return [];
	const fonts = await loadFontList(fetcher);
	const matches: { score: number; font: FontsourceMatch }[] = [];
	for (const font of fonts) {
		const family = font.family.toLowerCase();
		const id = font.id.toLowerCase();
		const score =
			id.startsWith(term) || family.startsWith(term)
				? 2
				: id.includes(term) || family.includes(term)
					? 1
					: 0;
		if (score > 0) matches.push({ score, font });
	}
	matches.sort(
		(left, right) => right.score - left.score || left.font.family.localeCompare(right.font.family),
	);
	return matches.slice(0, 12).map((match) => match.font);
}

async function loadFont(id: string, fetcher: typeof fetch): Promise<FontsourceFont> {
	let response: Response;
	try {
		response = await fetcher(`${FONTS_URL}/${encodeURIComponent(id)}`, {
			headers: { accept: 'application/json' },
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch {
		throw unavailable();
	}
	if (response.status === 404) {
		throw new ApiError(404, 'That font is not in the Fontsource catalog.', 'font_not_found');
	}
	if (!response.ok) throw unavailable();
	return (await response.json()) as FontsourceFont;
}

function isFontCdnUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return (
			url.protocol === 'https:' &&
			url.hostname === 'cdn.jsdelivr.net' &&
			url.pathname.startsWith('/fontsource/fonts/')
		);
	} catch {
		return false;
	}
}

function pickSubset(font: FontsourceFont): string {
	const subsets = Array.isArray(font.subsets) ? font.subsets : [];
	if (subsets.includes('latin')) return 'latin';
	if (font.defSubset && subsets.includes(font.defSubset)) return font.defSubset;
	return subsets[0] ?? 'latin';
}

interface FontCandidate {
	url: string;
	weight: string;
	variable: boolean;
}

/** Variable first (one file covers every weight), then a static 400 fallback. */
function fontCandidates(font: FontsourceFont, fontId: string, subset: string): FontCandidate[] {
	const weights = Array.isArray(font.weights) ? font.weights : [];
	const candidates: FontCandidate[] = [];

	if (font.variable) {
		const variableUrl = (tag: string) =>
			`${FONT_CDN_PREFIX}${fontId}:vf@${encodeURIComponent(tag)}/${subset}-wght-normal.woff2`;
		// CDN releases are tagged with the npm package version; the API's `version`
		// field is the upstream font version and does not resolve on the CDN.
		const tag = font.npmVersion?.trim();
		if (tag) candidates.push({ url: variableUrl(tag), weight: '100 900', variable: true });
		if (tag !== 'latest') {
			candidates.push({ url: variableUrl('latest'), weight: '100 900', variable: true });
		}
	}

	const staticWeight = weights.includes(400) ? 400 : (weights[0] ?? 400);
	const staticUrl = font.variants?.[String(staticWeight)]?.normal?.[subset]?.url?.woff2;
	if (staticUrl && isFontCdnUrl(staticUrl)) {
		candidates.push({ url: staticUrl, weight: String(staticWeight), variable: false });
	}

	return candidates;
}

/**
 * Downloads one family for the admin picker so results can be shown in their own
 * typeface. Bytes stay in memory, so repeated searches never re-download a font.
 */
export async function previewFontsource(
	id: string,
	fetcher: typeof fetch = fetch,
): Promise<Uint8Array> {
	const fontId = id.trim().toLowerCase();
	if (!FONT_ID_RE.test(fontId)) {
		throw new ApiError(422, 'Choose a font from the Fontsource catalog.', 'validation_error');
	}
	const cached = previewCache.get(fontId);
	if (cached) return cached;
	const font = await loadFont(fontId, fetcher);
	const subset = pickSubset(font);
	for (const candidate of fontCandidates(font, fontId, subset)) {
		const bytes = await downloadFont(candidate.url, fetcher);
		if (!bytes) continue;
		previewCache.set(fontId, bytes);
		if (previewCache.size > PREVIEW_CACHE_LIMIT) {
			const oldest = previewCache.keys().next().value;
			if (oldest) previewCache.delete(oldest);
		}
		return bytes;
	}
	throw unavailable();
}

async function downloadFont(url: string, fetcher: typeof fetch): Promise<Uint8Array | null> {
	let response: Response;
	try {
		response = await fetcher(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2) });
	} catch {
		return null;
	}
	if (!response.ok) return null;
	const declared = Number(response.headers.get('content-length') ?? '0');
	if (Number.isFinite(declared) && declared > INSTANCE_FONT_MAX_BYTES) {
		throw new ApiError(413, 'That font file is larger than 1 MB.', 'font_too_large');
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength < 4 || bytes.byteLength > INSTANCE_FONT_MAX_BYTES) {
		throw new ApiError(413, 'That font file is larger than 1 MB.', 'font_too_large');
	}
	if (String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0) !== 'wOF2') {
		throw new ApiError(
			502,
			'Fontsource returned an unexpected font file.',
			'fontsource_unavailable',
		);
	}
	return bytes;
}

/**
 * Downloads a Fontsource family once and stores it on this instance. Variable fonts
 * use the `wght` axis so headings and body copy share one compact file.
 */
export async function importFontsource(
	id: string,
	fetcher: typeof fetch = fetch,
): Promise<InstanceCustomFont> {
	const fontId = id.trim().toLowerCase();
	if (!FONT_ID_RE.test(fontId)) {
		throw new ApiError(422, 'Choose a font from the Fontsource catalog.', 'validation_error');
	}

	const font = await loadFont(fontId, fetcher);
	const subset = pickSubset(font);
	const candidates = fontCandidates(font, fontId, subset);

	for (const candidate of candidates) {
		const bytes = await downloadFont(candidate.url, fetcher);
		if (!bytes) continue;
		const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
		await writeInstanceFont(hash, bytes);
		await pruneInstanceFonts();
		const family = typeof font.family === 'string' ? font.family : fontId;
		return {
			family: family.trim().slice(0, 80) || fontId,
			id: fontId,
			weight: candidate.weight,
			variable: candidate.variable,
			version: hash,
		};
	}

	throw unavailable();
}
