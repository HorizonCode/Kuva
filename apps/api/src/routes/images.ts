import {
	escapeHtml,
	formatBytes,
	formatDate,
	type ArchiveEntryPreviewDTO,
	type ArchiveFormat,
	type ArchivePreviewDTO,
	type InstanceSettingsDTO,
	type PublicShareDTO,
} from '@kuva/shared';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Elysia, t } from 'elysia';
import sharp from 'sharp';
import { config, instanceFontPath, readOriginalFile, readThumbnailFile } from '@kuva/lib';
import type { UploadRow } from '@kuva/lib';
import {
	authenticateSession,
	getClientIp,
	readSessionTokenFromRequest,
	verifyPassword,
} from '../lib/auth';
import type { RateLimiter } from '../lib/rate-limit';
import {
	createUnlockToken,
	decryptShareContent,
	decryptSharePayload,
	deriveShareKey,
	readUnlockKey,
	unlockCookie,
} from '../lib/share-crypto';
import type { RealtimeHub } from '@kuva/realtime';
import { claimDownload, consumeUploadOnce, findPublicUploadByShortId } from '../services/uploads';
import { recordShareAccess } from '../services/analytics';
import {
	archiveFormat,
	inspectArchive,
	readArchiveEntry,
	type ArchiveEntryReadResult,
} from '../services/archive';
import type { SystemStatsBroadcaster } from '../services/stats';
import type { ViewCounter } from '../services/views';
import { getInstanceSettings } from '../services/instance';

export interface ImageRouteDeps {
	views: ViewCounter;
	hub: RealtimeHub;
	stats: SystemStatsBroadcaster;
	limiter: RateLimiter;
}

const SHORT_ID_RE = /^[23456789A-HJ-NP-Za-hj-np-z]{4,12}$/;

// SVG is an active document format. Sandboxing it in the unique origin, with
// no scripts or network loads, makes direct navigation as safe as the <img>
// preview. Inline data: images still work for self-contained SVGs.
const SVG_CONTENT_SECURITY_POLICY =
	"default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

function svgResponseHeaders(upload: UploadRow): Record<string, string> {
	return upload.mimeType === 'image/svg+xml'
		? { 'content-security-policy': SVG_CONTENT_SECURITY_POLICY }
		: {};
}

const BRAND_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="106 106 300 300">
	<defs>
		<linearGradient id="kuva-share-logo-gradient" gradientUnits="userSpaceOnUse" x1="119" y1="119" x2="393" y2="393">
			<stop offset="0" stop-color="#d9ceff" />
			<stop offset="1" stop-color="#a48bfa" />
		</linearGradient>
		<mask id="kuva-share-logo-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
			<rect width="512" height="512" fill="#fff" />
			<circle cx="342" cy="170" r="42" fill="#000" />
		</mask>
	</defs>
	<circle cx="256" cy="256" r="122" fill="none" stroke="url(#kuva-share-logo-gradient)" stroke-width="30" mask="url(#kuva-share-logo-mask)" />
	<circle cx="256" cy="256" r="50" fill="url(#kuva-share-logo-gradient)" />
	<circle cx="342" cy="170" r="30" fill="#ffffff" />
</svg>`;
const BRAND_MARK = `data:image/svg+xml,${encodeURIComponent(BRAND_MARK_SVG)}`;

// Link-preview crawlers often fetch with a wildcard Accept header, so identify them by UA too.
const SOCIAL_CRAWLER_RE =
	/(discordbot|twitterbot|facebookexternalhit|slackbot|telegrambot|whatsapp|linkedinbot|pinterestbot|redditbot|skypeuripreview|cardyb)/i;

const SOCIAL_CARD_WIDTH = 1200;
const SOCIAL_CARD_HEIGHT = 630;
const SOCIAL_CARD_PATH = '/og-card.png';

const KUVA_SOCIAL_CARD_DEFS = `<linearGradient id="kuva-mark-gradient" gradientUnits="userSpaceOnUse" x1="119" y1="119" x2="393" y2="393">
			<stop offset="0" stop-color="#d9ceff"/>
			<stop offset="1" stop-color="#a48bfa"/>
		</linearGradient>
		<mask id="kuva-mark-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
			<rect width="512" height="512" fill="#fff"/>
			<circle cx="342" cy="170" r="42" fill="#000"/>
		</mask>`;

const SOCIAL_CARD_LOGO = `<g transform="translate(-52 -52) scale(0.34666667) translate(-106 -106)">
			<circle cx="256" cy="256" r="122" fill="none" stroke="url(#kuva-mark-gradient)" stroke-width="30" mask="url(#kuva-mark-mask)"/>
			<circle cx="256" cy="256" r="50" fill="url(#kuva-mark-gradient)"/>
			<circle cx="342" cy="170" r="30" fill="#ffffff"/>
		</g>`;
const SOCIAL_CARD_LOGO_TOKEN = '{{SOCIAL_CARD_LOGO}}';

// Mirrors packages/doc-viewer/src/documents.ts. Keep this list in sync when
// the viewer adds another public-preview format.
const VIEWABLE_DOCUMENT_EXTENSIONS = new Set(
	(
		'doc docx docm dotx dotm xls xlsx xlsm xltx xltm ppt pptx pptm ppsx ppsm potx potm ' +
		'wps et dps pdf xps oxps ofd odt ott fodt ods ots fods odp otp fodp odg otg fodg ' +
		'pages numbers key csv rtf'
	).split(' '),
);

const VIEWABLE_DOCUMENT_MIME_TYPES = new Set([
	'application/pdf',
	'application/ofd',
	'application/rtf',
	'application/vnd.ms-excel',
	'application/vnd.ms-powerpoint',
	'application/msword',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	'application/vnd.oasis.opendocument.text',
	'application/vnd.oasis.opendocument.spreadsheet',
	'application/vnd.oasis.opendocument.presentation',
	'text/csv',
]);

// The API image ships Inter; keep native fallbacks for local development.
const SOCIAL_CARD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
	<defs>
		<linearGradient id="background" x1="0" y1="0" x2="1" y2="1">
			<stop stop-color="#181825"/>
			<stop offset="1" stop-color="#0f0f11"/>
		</linearGradient>
		<radialGradient id="glow" cx="50%" cy="0%" r="75%">
			<stop stop-color="#cba6f7" stop-opacity=".24"/>
			<stop offset="1" stop-color="#cba6f7" stop-opacity="0"/>
		</radialGradient>
		<linearGradient id="spectrum" x1="0" y1="0" x2="1" y2="0">
			<stop stop-color="#cba6f7"/>
			<stop offset=".34" stop-color="#89b4fa"/>
			<stop offset=".67" stop-color="#a6e3a1"/>
			<stop offset="1" stop-color="#fab387"/>
		</linearGradient>
		<pattern id="grid" width="54" height="54" patternUnits="userSpaceOnUse">
			<path d="M54 0H0V54" fill="none" stroke="#cdd6f4" stroke-opacity=".045"/>
		</pattern>
		${KUVA_SOCIAL_CARD_DEFS}
	</defs>
	<rect width="1200" height="630" fill="url(#background)"/>
	<rect width="1200" height="630" fill="url(#grid)"/>
	<rect width="1200" height="630" fill="url(#glow)"/>
	<circle cx="1010" cy="90" r="210" fill="#cba6f7" fill-opacity=".055"/>
	<circle cx="150" cy="560" r="240" fill="#89b4fa" fill-opacity=".045"/>
	<rect x="32" y="32" width="1136" height="566" rx="36" fill="none" stroke="#cdd6f4" stroke-opacity=".1"/>
	<g transform="translate(513 128)">
		<circle r="76" fill="#cba6f7" fill-opacity=".07"/>
		<circle r="62" fill="none" stroke="#cba6f7" stroke-opacity=".16"/>
		${SOCIAL_CARD_LOGO_TOKEN}
	</g>
	<rect x="534" y="206" width="132" height="6" rx="3" fill="url(#spectrum)"/>
	<g>
		<rect x="70" y="280" width="244" height="256" rx="30" fill="#1e1e2e" fill-opacity=".8" stroke="#cdd6f4" stroke-opacity=".09"/>
		<rect x="118" y="314" width="148" height="148" rx="38" fill="#cba6f7" fill-opacity=".1" stroke="#cba6f7" stroke-opacity=".22"/>
		<g transform="translate(140 336) scale(2.1667)" fill="none" stroke="#cba6f7" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6">
			<rect x="5" y="9" width="38" height="30" rx="6"/>
			<circle cx="16" cy="20" r="4"/>
			<path d="M6.5 35.5 18 24l8 8 5.5-5.5 10 10"/>
		</g>
		<rect x="164" y="486" width="56" height="7" rx="3.5" fill="#cba6f7" fill-opacity=".75"/>
	</g>
	<g>
		<rect x="342" y="280" width="244" height="256" rx="30" fill="#1e1e2e" fill-opacity=".8" stroke="#cdd6f4" stroke-opacity=".09"/>
		<rect x="390" y="314" width="148" height="148" rx="38" fill="#89b4fa" fill-opacity=".1" stroke="#89b4fa" stroke-opacity=".22"/>
		<g transform="translate(412 336) scale(2.1667)" fill="none" stroke="#89b4fa" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6">
			<path d="M14 6h14l9 9v26a3 3 0 0 1-3 3H14a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z"/>
			<path d="M28 6v9h9"/>
			<path d="M17 25h14M17 31.5h14M17 38h9"/>
		</g>
		<rect x="436" y="486" width="56" height="7" rx="3.5" fill="#89b4fa" fill-opacity=".75"/>
	</g>
	<g>
		<rect x="614" y="280" width="244" height="256" rx="30" fill="#1e1e2e" fill-opacity=".8" stroke="#cdd6f4" stroke-opacity=".09"/>
		<rect x="662" y="314" width="148" height="148" rx="38" fill="#a6e3a1" fill-opacity=".1" stroke="#a6e3a1" stroke-opacity=".22"/>
		<g transform="translate(684 336) scale(2.1667)" fill="none" stroke="#a6e3a1" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6">
			<path d="M9 10h30M9 19h30M9 28h30M9 37h14"/>
			<path d="M30 32v11" stroke-width="3.4"/>
		</g>
		<rect x="708" y="486" width="56" height="7" rx="3.5" fill="#a6e3a1" fill-opacity=".75"/>
	</g>
	<g>
		<rect x="886" y="280" width="244" height="256" rx="30" fill="#1e1e2e" fill-opacity=".8" stroke="#cdd6f4" stroke-opacity=".09"/>
		<rect x="934" y="314" width="148" height="148" rx="38" fill="#fab387" fill-opacity=".1" stroke="#fab387" stroke-opacity=".22"/>
		<g transform="translate(956 336) scale(2.1667)" fill="none" stroke="#fab387" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6">
			<path d="M20 26a10 10 0 0 0 15.08 1.08l6-6a10 10 0 0 0-14.14-14.14l-3.44 3.42"/>
			<path d="M28 22a10 10 0 0 0-15.08-1.08l-6 6a10 10 0 0 0 14.14 14.14l3.42-3.42"/>
		</g>
		<rect x="980" y="486" width="56" height="7" rx="3.5" fill="#fab387" fill-opacity=".75"/>
	</g>
</svg>`;

type TailoredSocialCardKind = 'image' | 'file' | 'text' | 'link';
type SocialCardKind = 'all' | TailoredSocialCardKind;

const SOCIAL_CARD_ACCENTS: Record<TailoredSocialCardKind, string> = {
	image: '#cba6f7',
	file: '#89b4fa',
	text: '#a6e3a1',
	link: '#fab387',
};

const IMAGE_SOCIAL_CARD_ART = (accent: string): string => `
	<circle cx="600" cy="392" r="238" fill="url(#accent-glow)"/>
	<g transform="translate(600 396)">
		<g transform="rotate(-7) translate(-30 -4)">
			<rect x="-126" y="-96" width="252" height="192" rx="28" fill="#1e1e2e" fill-opacity=".9" stroke="${accent}" stroke-opacity=".14" stroke-width="2"/>
		</g>
		<g transform="rotate(7) translate(30 6)">
			<rect x="-126" y="-96" width="252" height="192" rx="28" fill="#1e1e2e" fill-opacity=".9" stroke="${accent}" stroke-opacity=".2" stroke-width="2"/>
		</g>
		<rect x="-150" y="-116" width="300" height="232" rx="38" fill="#11111b" stroke="${accent}" stroke-opacity=".5" stroke-width="3"/>
		<defs>
			<clipPath id="photo-frame">
				<rect x="-126" y="-92" width="252" height="184" rx="24"/>
			</clipPath>
		</defs>
		<g clip-path="url(#photo-frame)">
			<rect x="-126" y="-92" width="252" height="184" fill="#1e1e2e"/>
			<circle cx="-54" cy="-34" r="22" fill="${accent}" fill-opacity=".8"/>
			<path d="M-126 52 L-38 -18 L18 38 L56 6 L126 66 V92 H-126 Z" fill="${accent}" fill-opacity=".22"/>
			<path d="M-126 78 L-64 40 L-4 78 L40 52 L126 104 H-126 Z" fill="${accent}" fill-opacity=".4"/>
		</g>
		<rect x="-126" y="-92" width="252" height="184" rx="24" fill="none" stroke="${accent}" stroke-opacity=".28" stroke-width="2"/>
	</g>`;

const FILE_SOCIAL_CARD_ART = (accent: string): string => `
	<circle cx="600" cy="392" r="224" fill="url(#accent-glow)"/>
	<g transform="translate(600 398)">
		<g transform="rotate(-8) translate(-30 -4)">
			<rect x="-100" y="-112" width="200" height="224" rx="28" fill="#1e1e2e" fill-opacity=".92" stroke="${accent}" stroke-opacity=".14" stroke-width="2"/>
		</g>
		<g transform="rotate(8) translate(30 6)">
			<rect x="-100" y="-112" width="200" height="224" rx="28" fill="#1e1e2e" fill-opacity=".92" stroke="${accent}" stroke-opacity=".2" stroke-width="2"/>
		</g>
		<path d="M-78 -130H50l60 60V94a32 32 0 0 1-32 32H-78a32 32 0 0 1-32-32V-98a32 32 0 0 1 32-32Z" fill="#11111b" stroke="${accent}" stroke-opacity=".55" stroke-width="3"/>
		<path d="M50 -130v60h60" fill="${accent}" fill-opacity=".1" stroke="${accent}" stroke-opacity=".38" stroke-width="3" stroke-linejoin="round"/>
		<g stroke="#cdd6f4" stroke-linecap="round" stroke-width="10">
			<path d="M-54 -16H62" stroke-opacity=".24"/>
			<path d="M-54 16H30" stroke-opacity=".18"/>
			<path d="M-54 48H56" stroke-opacity=".14"/>
		</g>
		<g transform="translate(110 126)">
			<circle r="56" fill="${accent}"/>
			<path d="M0 -20v40m0 0-14-14m14 14 14-14M-24 32h48" fill="none" stroke="#11111b" stroke-linecap="round" stroke-linejoin="round" stroke-width="7"/>
		</g>
	</g>`;

const TEXT_SOCIAL_CARD_ART = (accent: string): string => `
	<circle cx="600" cy="392" r="250" fill="url(#accent-glow)"/>
	<g transform="translate(600 400)">
		<rect x="-384" y="-132" width="768" height="264" rx="34" fill="#11111b" fill-opacity=".94" stroke="${accent}" stroke-opacity=".3" stroke-width="2"/>
		<g fill="${accent}">
			<circle cx="-342" cy="-94" r="7" fill-opacity=".3"/>
			<circle cx="-316" cy="-94" r="7" fill-opacity=".45"/>
			<circle cx="-290" cy="-94" r="7" fill-opacity=".65"/>
		</g>
		<path d="M-384 -66H384" stroke="#cdd6f4" stroke-opacity=".08" stroke-width="2"/>
		<g stroke="#cdd6f4" stroke-linecap="round" stroke-width="11">
			<path d="M-336 -12H238" stroke-opacity=".26"/>
			<path d="M-336 28H86" stroke-opacity=".17"/>
			<path d="M-336 68H290" stroke-opacity=".22"/>
			<path d="M-336 108H-36" stroke-opacity=".13"/>
		</g>
		<rect x="-16" y="96" width="9" height="30" rx="4.5" fill="${accent}"/>
	</g>`;

const LINK_SOCIAL_CARD_ART = (accent: string): string => `
	<circle cx="600" cy="392" r="236" fill="url(#accent-glow)"/>
	<g transform="translate(600 396)">
		<rect x="-148" y="-148" width="296" height="296" rx="76" fill="#1e1e2e" fill-opacity=".9" stroke="${accent}" stroke-opacity=".26" stroke-width="2"/>
		<g transform="translate(-124 -124) scale(5.1667)" fill="none" stroke="${accent}" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.6">
			<path d="M20 26a10 10 0 0 0 15.08 1.08l6-6a10 10 0 0 0-14.14-14.14l-3.44 3.42"/>
			<path d="M28 22a10 10 0 0 0-15.08-1.08l-6 6a10 10 0 0 0 14.14 14.14l3.42-3.42"/>
		</g>
		<g transform="translate(118 118)">
			<circle r="46" fill="${accent}"/>
			<path d="M-10 10 12-12M12-12H-3M12-12V3" fill="none" stroke="#11111b" stroke-linecap="round" stroke-linejoin="round" stroke-width="6"/>
		</g>
	</g>`;

const SOCIAL_CARD_ART: Record<TailoredSocialCardKind, (accent: string) => string> = {
	image: IMAGE_SOCIAL_CARD_ART,
	file: FILE_SOCIAL_CARD_ART,
	text: TEXT_SOCIAL_CARD_ART,
	link: LINK_SOCIAL_CARD_ART,
};

function tailoredSocialCardSvg(kind: TailoredSocialCardKind): string {
	const accent = SOCIAL_CARD_ACCENTS[kind];
	return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
	<defs>
		<linearGradient id="background" x1="0" y1="0" x2="1" y2="1">
			<stop stop-color="#181825"/>
			<stop offset="1" stop-color="#0f0f11"/>
		</linearGradient>
		<radialGradient id="glow" cx="50%" cy="0%" r="75%">
			<stop stop-color="${accent}" stop-opacity=".16"/>
			<stop offset="1" stop-color="${accent}" stop-opacity="0"/>
		</radialGradient>
		<radialGradient id="accent-glow" cx="50%" cy="50%" r="50%">
			<stop stop-color="${accent}" stop-opacity=".16"/>
			<stop offset="1" stop-color="${accent}" stop-opacity="0"/>
		</radialGradient>
		<pattern id="grid" width="54" height="54" patternUnits="userSpaceOnUse">
			<path d="M54 0H0V54" fill="none" stroke="#cdd6f4" stroke-opacity=".045"/>
		</pattern>
		${KUVA_SOCIAL_CARD_DEFS}
	</defs>
	<rect width="1200" height="630" fill="url(#background)"/>
	<rect width="1200" height="630" fill="url(#grid)"/>
	<rect width="1200" height="630" fill="url(#glow)"/>
	<circle cx="1010" cy="90" r="210" fill="${accent}" fill-opacity=".055"/>
	<circle cx="150" cy="560" r="240" fill="${accent}" fill-opacity=".035"/>
	<rect x="32" y="32" width="1136" height="566" rx="36" fill="none" stroke="#cdd6f4" stroke-opacity=".1"/>
	<g transform="translate(513 128)">
		<circle r="76" fill="${accent}" fill-opacity=".07"/>
		<circle r="62" fill="none" stroke="${accent}" stroke-opacity=".16"/>
		${SOCIAL_CARD_LOGO_TOKEN}
	</g>
	<rect x="534" y="206" width="132" height="6" rx="3" fill="${accent}" fill-opacity=".8"/>
	${SOCIAL_CARD_ART[kind](accent)}
</svg>`;
}

const SOCIAL_CARD_LOGO_DATA_URL =
	/^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml);base64,([a-z0-9+/]+={0,2})$/i;
const socialCardLogoCache = new Map<string, Promise<Buffer | null>>();

function socialCardLogo(logo: string | null): Promise<Buffer | null> {
	if (!logo) return Promise.resolve(null);
	const cached = socialCardLogoCache.get(logo);
	if (cached) return cached;

	const match = SOCIAL_CARD_LOGO_DATA_URL.exec(logo);
	const result = match
		? sharp(Buffer.from(match[1] ?? '', 'base64'))
				.resize(152, 152, {
					fit: 'contain',
					background: { r: 0, g: 0, b: 0, alpha: 0 },
				})
				.png()
				.toBuffer()
				.catch(() => null)
		: Promise.resolve(null);
	socialCardLogoCache.set(logo, result);
	void result.catch(() => socialCardLogoCache.delete(logo));
	return result;
}

const SOCIAL_CARD_FONT_DIR = fileURLToPath(new URL('../../assets/fonts', import.meta.url));
const SOCIAL_CARD_TTF_DIR = join(tmpdir(), 'kuva-social-card-fonts');
const SOCIAL_CARD_NAME_LEFT = 590;
const SOCIAL_CARD_NAME_TOP = 118;
const SOCIAL_CARD_NAME_MAX_WIDTH = 560;
const SOCIAL_CARD_NAME_SIZE = 40;
const SOCIAL_CARD_NAME_COLOR = { r: 205, g: 214, b: 244, alpha: 1 };

interface SocialCardFont {
	family: string;
	file: string | null;
}

const socialCardFontFiles = new Map<string, Promise<string | null>>();

async function existingFontFile(path: string): Promise<string | null> {
	try {
		return (await Bun.file(path).exists()) ? path : null;
	} catch {
		return null;
	}
}

/** Pango in the runtime can use TTF/OTF but not WOFF2, so unpack imported
 * Fontsource files once and cache the result for the process lifetime. */
function socialCardTtf(source: string, cacheKey: string): Promise<string | null> {
	const cached = socialCardFontFiles.get(cacheKey);
	if (cached) return cached;

	const result = (async (): Promise<string | null> => {
		const target = join(SOCIAL_CARD_TTF_DIR, `${cacheKey}.ttf`);
		if (await existingFontFile(target)) return target;

		const temporary = join(SOCIAL_CARD_TTF_DIR, `${cacheKey}.woff2`);
		try {
			await mkdir(SOCIAL_CARD_TTF_DIR, { recursive: true });
			await copyFile(source, temporary);
			const decompressed = Bun.spawnSync(['woff2_decompress', temporary]);
			if (decompressed.exitCode !== 0) return null;
			return (await Bun.file(target).exists()) ? target : null;
		} catch {
			return null;
		} finally {
			await rm(temporary, { force: true }).catch(() => undefined);
		}
	})();

	socialCardFontFiles.set(cacheKey, result);
	return result;
}

function socialCardFontFamily(family: string | null | undefined, fallback: string): string {
	const clean = (family ?? '').replace(/["\\]/g, '').replace(/\s+/g, ' ').trim();
	return clean || fallback;
}

async function socialCardFont(settings: InstanceSettingsDTO): Promise<SocialCardFont> {
	if (settings.font === 'custom' && settings.customFont) {
		const custom = settings.customFont;
		const file = await socialCardTtf(instanceFontPath(custom.version), `custom-${custom.version}`);
		if (file) {
			return { family: socialCardFontFamily(custom.family, 'sans'), file };
		}
	}

	switch (settings.font) {
		case 'unbounded': {
			const file = await existingFontFile(join(SOCIAL_CARD_FONT_DIR, 'unbounded-latin.ttf'));
			if (file) return { family: 'Unbounded', file };
			break;
		}
		case 'mono': {
			const file = await existingFontFile(join(SOCIAL_CARD_FONT_DIR, 'space-mono-latin-700.ttf'));
			if (file) return { family: 'Space Mono', file };
			const fallback = await existingFontFile(
				'/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
			);
			if (fallback) return { family: 'DejaVu Sans Mono', file: fallback };
			break;
		}
		case 'serif': {
			const file = await existingFontFile('/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf');
			if (file) return { family: 'DejaVu Serif', file };
			return { family: 'Georgia', file: null };
		}
		case 'system':
			break;
	}

	const file = await existingFontFile('/usr/share/fonts/opentype/inter/Inter-SemiBold.otf');
	if (file) return { family: 'Inter', file };
	return { family: 'Helvetica', file: null };
}

function socialCardName(name: string): string {
	const characters = Array.from(name.trim());
	const truncated =
		characters.length > 26 ? `${characters.slice(0, 26).join('')}…` : characters.join('');
	return truncated || 'Kuva';
}

interface SocialCardNameImage {
	buffer: Buffer;
	width: number;
}

async function renderSocialCardNameText(
	text: string,
	font: SocialCardFont,
): Promise<SocialCardNameImage> {
	const { data, info } = await sharp({
		text: {
			text,
			font: `${font.family} ${SOCIAL_CARD_NAME_SIZE}`,
			...(font.file ? { fontfile: font.file } : {}),
			rgba: true,
		},
	})
		.png()
		.toBuffer({ resolveWithObject: true });

	const buffer = await sharp({
		create: {
			width: info.width,
			height: info.height,
			channels: 4,
			background: SOCIAL_CARD_NAME_COLOR,
		},
	})
		.composite([{ input: data, blend: 'dest-in' }])
		.png()
		.toBuffer();

	return { buffer, width: info.width };
}

async function socialCardNameImage(
	name: string,
	font: SocialCardFont,
): Promise<SocialCardNameImage> {
	let text = socialCardName(name);
	let image = await renderSocialCardNameText(text, font);

	while (image.width > SOCIAL_CARD_NAME_MAX_WIDTH) {
		const characters = Array.from(text.endsWith('…') ? text.slice(0, -1) : text);
		if (characters.length <= 1) break;
		const keep = Math.max(
			1,
			Math.min(
				characters.length - 1,
				Math.floor((characters.length - 1) * (SOCIAL_CARD_NAME_MAX_WIDTH / image.width)),
			),
		);
		const next = `${characters.slice(0, keep).join('').trimEnd()}…`;
		if (next === text) break;
		text = next;
		image = await renderSocialCardNameText(text, font);
	}

	return image;
}

async function renderSocialCard(
	kind: SocialCardKind,
	settings: InstanceSettingsDTO,
): Promise<Blob> {
	const logo = await socialCardLogo(settings.logo);
	const font = await socialCardFont(settings);
	const name = await socialCardNameImage(settings.name, font);
	const base = kind === 'all' ? SOCIAL_CARD_SVG : tailoredSocialCardSvg(kind);
	const svg = base.replaceAll(SOCIAL_CARD_LOGO_TOKEN, () => (logo ? '' : SOCIAL_CARD_LOGO));
	let image = sharp(Buffer.from(svg));
	if (logo) image = image.composite([{ input: logo, left: 437, top: 52 }]);
	image = image.composite([
		{ input: name.buffer, left: SOCIAL_CARD_NAME_LEFT, top: SOCIAL_CARD_NAME_TOP },
	]);
	const buffer = await image.png().toBuffer();
	return new Blob([new Uint8Array(buffer)], { type: 'image/png' });
}

const socialCardCache = new Map<string, Promise<Blob>>();

function socialCard(kind: SocialCardKind, settings: InstanceSettingsDTO): Promise<Blob> {
	const logoKey = createHash('sha1')
		.update(settings.logo ?? '')
		.digest('hex');
	const fontKey =
		settings.font === 'custom'
			? `custom:${settings.customFont?.version ?? ''}:${settings.customFont?.family ?? ''}`
			: settings.font;
	const cacheKey = `${kind}:${settings.name}:${logoKey}:${fontKey}`;
	let cached = socialCardCache.get(cacheKey);
	if (!cached) {
		cached = renderSocialCard(kind, settings);
		socialCardCache.set(cacheKey, cached);
		void cached.catch(() => socialCardCache.delete(cacheKey));
		if (socialCardCache.size > 32) socialCardCache.clear();
	}
	return cached;
}

function parseSocialCardKind(value: string | null): SocialCardKind {
	if (value === 'image' || value === 'file' || value === 'text' || value === 'link') {
		return value;
	}
	return 'all';
}

function socialCardFontVersion(settings: InstanceSettingsDTO): string {
	return settings.font === 'custom'
		? `custom-${settings.customFont?.version ?? 'none'}`
		: settings.font;
}

function socialCardUrl(kind: TailoredSocialCardKind | undefined, fontVersion: string): string {
	const params = new URLSearchParams();
	if (kind) params.set('kind', kind);
	params.set('v', fontVersion);
	return `${config.baseUrl}${SOCIAL_CARD_PATH}?${params.toString()}`;
}

interface SocialHeadOptions {
	title: string;
	description: string;
	pageUrl: string;
	imageUrl: string;
	imageType: string;
	imageWidth?: number | null;
	imageHeight?: number | null;
	imageAlt?: string;
}

function socialHead({
	title,
	description,
	pageUrl,
	imageUrl,
	imageType,
	imageWidth,
	imageHeight,
	imageAlt,
}: SocialHeadOptions): string {
	const width = imageWidth ? `<meta property="og:image:width" content="${imageWidth}">` : '';
	const height = imageHeight ? `<meta property="og:image:height" content="${imageHeight}">` : '';
	const alt = escapeHtml(imageAlt ?? title);
	return `
	<meta property="og:type" content="website">
	<meta property="og:site_name" content="Kuva">
	<meta property="og:title" content="${escapeHtml(title)}">
	<meta property="og:description" content="${escapeHtml(description)}">
	<meta property="og:url" content="${escapeHtml(pageUrl)}">
	<meta property="og:image" content="${escapeHtml(imageUrl)}">
	<meta property="og:image:secure_url" content="${escapeHtml(imageUrl)}">
	<meta property="og:image:type" content="${escapeHtml(imageType)}">
	${width}
	${height}
	<meta property="og:image:alt" content="${alt}">
	<meta name="twitter:card" content="summary_large_image">
	<meta name="twitter:title" content="${escapeHtml(title)}">
	<meta name="twitter:description" content="${escapeHtml(description)}">
	<meta name="twitter:url" content="${escapeHtml(pageUrl)}">
	<meta name="twitter:image" content="${escapeHtml(imageUrl)}">
	<meta name="twitter:image:alt" content="${alt}">`;
}

function htmlResponse(body: string, status = 200): Response {
	return new Response(body, {
		status,
		headers: {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-cache, no-store, must-revalidate',
			vary: 'Accept, User-Agent',
			'x-content-type-options': 'nosniff',
			'content-security-policy':
				"default-src 'none'; img-src * data: blob:; style-src 'self' 'unsafe-inline'; " +
				"script-src 'self' 'wasm-unsafe-eval'; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; " +
				"base-uri 'none'; form-action 'self'",
		},
	});
}

function shareRedirect(location: string): Response {
	return new Response(null, {
		status: 302,
		headers: {
			location,
			'cache-control': 'no-store',
			'referrer-policy': 'no-referrer',
		},
	});
}

function pageStyles(): string {
	return `
		:root {
			color-scheme: dark; --mantle: #181825; --crust: #11111b; --text: #cdd6f4;
			--overlay0: #7c7c86; --mauve: #cba6f7;
		}
		* { box-sizing: border-box; }
		body {
			margin: 0; min-height: 100vh; background: #1e1e2e; color: #cdd6f4;
			font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", sans-serif;
			display: flex; flex-direction: column;
		}
		body::before {
			content: ""; position: fixed; inset: -20% 10% auto; height: 60vh; pointer-events: none;
			background: radial-gradient(60% 60% at 50% 0%, rgba(203,166,247,.14), transparent 75%);
		}
		header {
			position: relative; z-index: 1; display: flex; align-items: center; justify-content: space-between;
			padding: 20px 28px; border-bottom: 1px solid rgba(69,71,90,.4);
			background: rgba(24,24,37,.72); backdrop-filter: blur(18px);
		}
		.brand { display: flex; align-items: center; gap: 10px; color: #cdd6f4; text-decoration: none; font-weight: 650; letter-spacing: -.02em; }
		.brand-mark { width: 30px; height: 30px; flex: none; display: block; background-image: url("${BRAND_MARK}"); background-repeat: no-repeat; background-position: center; background-size: contain; }
		main { width: min(1180px, calc(100% - 40px)); margin: 0 auto; padding: 40px 0 64px; position: relative; z-index: 1; flex: 1; }
		body.preview-page main { width: min(1920px, calc(100% - 24px)); padding-top: 24px; }
		.stage {
			border: 1px solid rgba(69,71,90,.5); background: #181825; border-radius: 20px; padding: 12px;
			box-shadow: 0 24px 80px rgba(0,0,0,.32);
		}
		.image-wrap { display: grid; place-items: center; min-height: 220px; border-radius: 14px; overflow: hidden; background: #11111b; }
		img { display: block; max-width: 100%; max-height: 72vh; height: auto; object-fit: contain; }
		.meta { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; margin-top: 24px; flex-wrap: wrap; }
		h1 { font-size: clamp(24px, 4vw, 36px); letter-spacing: -.035em; line-height: 1.1; margin: 0 0 8px; color: #cdd6f4; }
		.details { color: #a6adc8; font-size: 14px; display: flex; flex-wrap: wrap; gap: 8px 16px; }
		.details span { display: inline-flex; align-items: center; gap: 6px; }
		.scan-note { display: inline-flex; align-items: flex-start; gap: 7px; margin: 12px 0 0; padding: 6px 10px; border: 1px solid; border-radius: 12px; font-size: 12px; line-height: 1.5; }
		.scan-note strong { font-weight: 650; }
		.scan-note.clean { color: #a6e3a1; border-color: rgba(166,227,161,.22); background: rgba(166,227,161,.07); }
		.scan-note.warning { color: #f9e2af; border-color: rgba(249,226,175,.22); background: rgba(249,226,175,.07); }
		.actions { display: flex; gap: 10px; flex-wrap: wrap; }
		a.button {
			display: inline-flex; align-items: center; gap: 8px; padding: 10px 16px; border-radius: 11px;
			background: #cba6f7; color: #1e1e2e; text-decoration: none; font-weight: 650; font-size: 14px;
			transition: transform .16s ease, box-shadow .16s ease;
		}
		a.button:hover { transform: translateY(-1px); box-shadow: 0 0 26px rgba(203,166,247,.28); }
		a.secondary { background: #313244; color: #cdd6f4; border: 1px solid rgba(69,71,90,.8); }
		.view-count { color: #6c7086; font-size: 13px; margin-top: 18px; }
		.processing { padding: 72px 24px; text-align: center; color: #a6adc8; }
		.spinner { width: 34px; height: 34px; border-radius: 50%; border: 2px solid #313244; border-top-color: #cba6f7; margin: 0 auto 18px; animation: spin 1s linear infinite; }
		@keyframes spin { to { transform: rotate(360deg); } }
		pre.text {
			margin: 0; padding: 24px; border-radius: 14px; background: #11111b; color: #cdd6f4;
			font: 13px/1.75 "SF Mono", "JetBrains Mono", ui-monospace, Menlo, monospace;
			white-space: pre-wrap; word-break: break-word; overflow: auto; max-height: 72vh;
		}
		.paste-stage { padding: 0; overflow: hidden; }
		.paste-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 14px; border-bottom: 1px solid rgba(69,71,90,.45); background: rgba(24,24,37,.72); }
		.paste-language-wrap { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
		.paste-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: #a6e3a1; box-shadow: 0 0 10px rgba(166,227,161,.55); }
		.paste-language { overflow: hidden; color: #a6adc8; font-size: 12px; font-weight: 600; letter-spacing: .01em; text-overflow: ellipsis; white-space: nowrap; }
		.paste-readonly { flex: none; border: 1px solid rgba(69,71,90,.7); border-radius: 999px; padding: 3px 8px; color: #6c7086; font-size: 10px; font-weight: 650; letter-spacing: .08em; text-transform: uppercase; }
		.paste-editor { height: max(420px, calc(100dvh - 230px)); min-height: 420px; background: #181825; }
		.paste-editor[hidden], .paste-source[hidden] { display: none !important; }
		.paste-source { border-radius: 0; height: max(420px, calc(100dvh - 230px)); max-height: none; }
		.doc-stage { padding: 0; overflow: hidden; }
		.doc-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 14px; border-bottom: 1px solid rgba(69,71,90,.45); background: rgba(24,24,37,.72); }
		.doc-file { display: flex; align-items: center; gap: 12px; min-width: 0; }
		.doc-file .file-mark { width: 42px; height: 42px; flex: none; border-radius: 12px; font-size: 10px; }
		.doc-file-text { min-width: 0; }
		.doc-file-name { margin: 0; overflow: hidden; color: #cdd6f4; font-size: 13px; font-weight: 650; letter-spacing: -.01em; text-overflow: ellipsis; white-space: nowrap; }
		.doc-file-meta { margin: 3px 0 0; overflow: hidden; color: #7c7c86; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
		.doc-viewer { min-height: 520px; background: #181825; }
		.doc-viewer[hidden], .doc-fallback[hidden] { display: none !important; }
		.doc-fallback { border-radius: 0; }
		.file-card { display: flex; align-items: center; gap: 20px; padding: 36px 28px; border-radius: 14px; background: #11111b; }
		.file-mark { width: 58px; height: 58px; border-radius: 16px; background: rgba(203,166,247,.12); color: #cba6f7; display: grid; place-items: center; font-weight: 700; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; }
		.file-name { font-size: 20px; font-weight: 650; letter-spacing: -.02em; word-break: break-word; }
		.link-card { padding: 36px 28px; border-radius: 14px; background: #11111b; }
		.link-host { color: #cba6f7; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .12em; }
		.link-url { margin: 12px 0 24px; font-size: clamp(18px, 3vw, 26px); line-height: 1.35; letter-spacing: -.02em; word-break: break-all; }
		.unlock-card { max-width: 500px; margin: 6vh auto 0; padding: 36px; border: 1px solid rgba(69,71,90,.55); border-radius: 20px; background: #181825; box-shadow: 0 24px 80px rgba(0,0,0,.32); }
		.unlock-mark { width: 54px; height: 54px; background: url("${BRAND_MARK}") center / contain no-repeat; margin-bottom: 20px; }
		.unlock-card h1 { font-size: 28px; }
		.unlock-card p { line-height: 1.6; }
		.unlock-form { display: flex; flex-direction: column; gap: 10px; margin-top: 24px; }
		.unlock-form label { color: #a6adc8; font-size: 12px; font-weight: 600; }
		.unlock-form input {
			width: 100%; padding: 11px 13px; border-radius: 10px; border: 1px solid rgba(69,71,90,.9);
			background: #11111b; color: #cdd6f4; font: inherit;
		}
		.unlock-form input:focus { outline: 2px solid rgba(203,166,247,.55); outline-offset: 1px; }
		.unlock-form button {
			margin-top: 4px; padding: 11px 16px; border: 0; border-radius: 10px;
			background: #cba6f7; color: #1e1e2e; font: inherit; font-weight: 700; cursor: pointer;
		}
		.unlock-form button:hover { box-shadow: 0 0 26px rgba(203,166,247,.28); }
		.unlock-error { color: #f38ba8; font-size: 13px; }
		footer { text-align: center; color: #585b70; font-size: 12px; padding: 0 0 32px; }
		@media (max-width: 640px) { header { padding: 16px 20px; } main { padding-top: 24px; } .stage { padding: 8px; border-radius: 16px; } .doc-toolbar { padding: 10px 12px; } .doc-file-meta { display: none; } .file-card, .link-card { padding: 24px 20px; } .unlock-card { padding: 26px 22px; } }
		@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
	`;
}

function shell(
	title: string,
	description: string,
	content: string,
	head = '',
	canonicalUrl = config.baseUrl,
	scripts = '',
	bodyClass = '',
): string {
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<title>${escapeHtml(title)} · Kuva</title>
	<meta name="theme-color" content="#1e1e2e">
	<meta name="description" content="${escapeHtml(description)}">
	<meta name="robots" content="noindex">
	${head}
	<link rel="canonical" href="${escapeHtml(canonicalUrl)}">
	<style>${pageStyles()}</style>
</head>
<body class="${escapeHtml(bodyClass)}">
	<header>
		<a class="brand" href="${config.baseUrl}">
			<span class="brand-mark" aria-hidden="true"></span>
			Kuva
		</a>
		<a class="button secondary" href="${config.baseUrl}">Open Kuva</a>
	</header>
	<main>${content}</main>
	<footer>Hosted with Kuva</footer>
	${scripts}
</body>
</html>`;
}

function isProtected(upload: UploadRow): boolean {
	return upload.passwordHash !== null;
}

function canPreviewDocument(upload: UploadRow): boolean {
	if (
		upload.kind !== 'file' ||
		upload.status !== 'ready' ||
		isProtected(upload) ||
		upload.deleteOnRead
	) {
		return false;
	}
	const extension = upload.extension.trim().toLowerCase();
	if (VIEWABLE_DOCUMENT_EXTENSIONS.has(extension)) return true;
	return VIEWABLE_DOCUMENT_MIME_TYPES.has(upload.mimeType.trim().toLowerCase());
}

const TEXT_FILE_PREVIEW_EXTENSIONS = new Set(['json']);
const TEXT_FILE_PREVIEW_MAX_BYTES = 512 * 1024;

function canPreviewTextFile(upload: UploadRow): boolean {
	if (upload.kind !== 'file' || upload.status !== 'ready' || upload.deleteOnRead) return false;
	if (TEXT_FILE_PREVIEW_EXTENSIONS.has(upload.extension.trim().toLowerCase())) return true;
	const mimeType = upload.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
	return mimeType === 'application/json' || mimeType === 'text/json' || mimeType.endsWith('+json');
}

async function textFilePreview(upload: UploadRow, key: Buffer | null): Promise<string | null> {
	if (!canPreviewTextFile(upload) || upload.sizeBytes > TEXT_FILE_PREVIEW_MAX_BYTES) return null;
	const bytes = await originalBytes(upload);
	if (!bytes) return null;
	const content = isProtected(upload) ? safeDecrypt(bytes, key) : bytes;
	if (!content || content.includes(0)) return null;
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(content);
	} catch {
		return null;
	}
}

const ARCHIVE_PREVIEW_MAX_BYTES = 64 * 1024 * 1024;
const ARCHIVE_ENTRY_RATE_LIMIT = 60;
const ARCHIVE_ENTRY_RATE_WINDOW_MS = 60_000;

interface LoadedArchive {
	content: Uint8Array;
	format: ArchiveFormat;
}

async function loadArchive(upload: UploadRow, key: Buffer | null): Promise<LoadedArchive | null> {
	if (
		upload.kind !== 'file' ||
		upload.status !== 'ready' ||
		upload.deleteOnRead ||
		upload.sizeBytes > ARCHIVE_PREVIEW_MAX_BYTES
	) {
		return null;
	}
	const format = archiveFormat(upload.originalName, upload.extension, upload.mimeType);
	if (!format) return null;
	const bytes = await originalBytes(upload);
	if (!bytes) return null;
	const content = isProtected(upload) ? safeDecrypt(bytes, key) : bytes;
	if (!content) return null;
	return { content, format };
}

async function archiveFilePreview(
	upload: UploadRow,
	key: Buffer | null,
): Promise<ArchivePreviewDTO | null> {
	const archive = await loadArchive(upload, key);
	if (!archive) return null;
	return inspectArchive(archive.content, archive.format);
}

interface ArchiveEntryPreparationError {
	ok: false;
	status: number;
	message: string;
	retryAfterSeconds?: number;
}

type ArchiveEntryPreparation =
	{ ok: true; content: Uint8Array; path: string } | ArchiveEntryPreparationError;

function archiveEntryError(
	status: number,
	message: string,
	retryAfterSeconds?: number,
): ArchiveEntryPreparationError {
	return { ok: false, status, message, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) };
}

async function prepareArchiveEntry(
	shortId: string,
	request: Request,
	deps: ImageRouteDeps,
): Promise<ArchiveEntryPreparation> {
	if (!validShortId(shortId)) return archiveEntryError(404, 'Not found');
	const upload = await findPublicUploadByShortId(shortId, await viewerIdFor(request));
	if (!upload || upload.kind !== 'file' || upload.status !== 'ready' || upload.deleteOnRead) {
		return archiveEntryError(404, 'Not found');
	}

	const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
	if (isProtected(upload) && !key) return archiveEntryError(401, 'Password required');
	if (upload.sizeBytes > ARCHIVE_PREVIEW_MAX_BYTES) {
		return archiveEntryError(413, 'This archive is too large to preview.');
	}
	const format = archiveFormat(upload.originalName, upload.extension, upload.mimeType);
	if (!format) return archiveEntryError(404, 'Not found');

	const path = new URL(request.url).searchParams.get('path');
	if (!path || path.length > 512) return archiveEntryError(400, 'Choose an archive entry.');

	const rate = deps.limiter.check(
		`archive-entry:${upload.shortId}:${getClientIp(request) ?? 'unknown'}`,
		ARCHIVE_ENTRY_RATE_LIMIT,
		ARCHIVE_ENTRY_RATE_WINDOW_MS,
	);
	if (!rate.allowed) {
		return archiveEntryError(429, 'Too many previews. Try again shortly.', rate.retryAfterSeconds);
	}

	const bytes = await originalBytes(upload);
	if (!bytes) return archiveEntryError(404, 'Not found');
	const content = isProtected(upload) ? safeDecrypt(bytes, key) : bytes;
	if (!content) return archiveEntryError(401, 'Password required');
	return { ok: true, content, path };
}

function archiveEntryErrorResponse(error: ArchiveEntryPreparationError, raw: boolean): Response {
	if (raw) {
		return new Response(error.message, {
			status: error.status,
			headers: {
				'content-type': 'text/plain; charset=utf-8',
				'cache-control': 'no-store',
				...(error.retryAfterSeconds ? { 'retry-after': String(error.retryAfterSeconds) } : {}),
			},
		});
	}
	return jsonResponse(
		{ error: error.message },
		error.status,
		error.retryAfterSeconds ? { 'retry-after': String(error.retryAfterSeconds) } : undefined,
	);
}

function decodeArchiveText(data: Uint8Array): string | null {
	if (data.includes(0)) return null;
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(data);
	} catch {
		return null;
	}
}

function archiveEntryResultError(result: Exclude<ArchiveEntryReadResult, { status: 'ok' }>) {
	switch (result.status) {
		case 'not-found':
			return archiveEntryError(404, 'That file is not in this archive.');
		case 'not-previewable':
			return archiveEntryError(415, 'This file type cannot be previewed.');
		case 'encrypted':
			return archiveEntryError(422, 'This archive entry is password protected.');
		case 'too-large':
			return archiveEntryError(413, 'This file is too large to preview.');
		default:
			return archiveEntryError(422, 'This archive entry could not be read.');
	}
}

function archiveEntryBaseName(path: string): string {
	const separator = path.lastIndexOf('/');
	return separator < 0 ? path : path.slice(separator + 1);
}

interface PagePreview {
	title: string;
	description: string;
	head: string;
}

interface PagePreviewOptions {
	title: string;
	description: string;
	imageUrl: string;
	imageType: string;
	imageWidth?: number | null;
	imageHeight?: number | null;
	imageAlt?: string;
}

function shareLabel(kind: UploadRow['kind']): string {
	return kind === 'text' ? 'paste' : kind;
}

function isRestricted(upload: UploadRow): boolean {
	return isProtected(upload) || upload.deleteOnRead;
}

function restrictedPreview(upload: UploadRow, pageUrl: string, fontVersion: string): PagePreview {
	const label = shareLabel(upload.kind);
	const title = `${isProtected(upload) ? 'Protected' : 'One-time'} ${label}`;
	const description = isProtected(upload)
		? `Enter the password to open this ${label} on Kuva.`
		: `This ${label} can only be opened once.`;
	return {
		title,
		description,
		head: socialHead({
			title,
			description,
			pageUrl,
			imageUrl: socialCardUrl(upload.kind, fontVersion),
			imageType: 'image/png',
			imageWidth: SOCIAL_CARD_WIDTH,
			imageHeight: SOCIAL_CARD_HEIGHT,
			imageAlt: `${title} on Kuva`,
		}),
	};
}

function pagePreview(
	upload: UploadRow,
	pageUrl: string,
	options: PagePreviewOptions,
	fontVersion: string,
): PagePreview {
	if (isRestricted(upload)) return restrictedPreview(upload, pageUrl, fontVersion);
	return {
		title: options.title,
		description: options.description,
		head: socialHead({ ...options, pageUrl }),
	};
}

function pagePath(upload: UploadRow): string {
	if (upload.kind === 'image') return `/i/${upload.shortId}`;
	if (upload.kind === 'file') return `/f/${upload.shortId}`;
	if (upload.kind === 'text') return `/p/${upload.shortId}`;
	return `/l/${upload.shortId}`;
}

function scanNote(upload: UploadRow): string {
	if (upload.kind !== 'image' && upload.kind !== 'file') return '';
	if (upload.scanStatus === 'clean') {
		return '<p class="scan-note clean"><span aria-hidden="true">✓</span> Scanned for malicious content</p>';
	}
	if (upload.scanStatus === 'unscanned') {
		return '<p class="scan-note warning"><span aria-hidden="true">!</span><span><strong>Not scanned.</strong> This file could not be checked for malicious content.</span></p>';
	}
	return '';
}

function imagePage(upload: UploadRow, views: number, fontVersion: string): string {
	const rawUrl = `${config.baseUrl}/i/${upload.shortId}/raw`;
	const pageUrl = `${config.baseUrl}/i/${upload.shortId}`;
	const name = escapeHtml(upload.name);
	const description = `${upload.width ?? '?'} × ${upload.height ?? '?'} · ${formatBytes(upload.sizeBytes)} on Kuva`;
	const dimensions =
		upload.width && upload.height ? `${upload.width} × ${upload.height}` : 'Processing';
	const preview = pagePreview(
		upload,
		pageUrl,
		{
			title: upload.name,
			description,
			imageUrl: rawUrl,
			imageType: upload.mimeType,
			imageWidth: upload.width,
			imageHeight: upload.height,
			imageAlt: upload.name,
		},
		fontVersion,
	);

	const content = `
		<div class="stage">
			<div class="image-wrap">
				<img src="${rawUrl}" width="${upload.width ?? 0}" height="${upload.height ?? 0}" alt="${name}" />
			</div>
		</div>
		<div class="meta">
			<div>
				<h1>${name}</h1>
				<div class="details">
					<span>${escapeHtml(dimensions)}</span>
					<span>${formatBytes(upload.sizeBytes)}</span>
					<span>${escapeHtml(upload.mimeType)}</span>
					<span>${escapeHtml(formatDate(upload.createdAt.toISOString()))}</span>
				</div>
				${scanNote(upload)}
			</div>
			<div class="actions">
				<a class="button" href="${rawUrl}" download="${escapeHtml(upload.originalName)}">Download original</a>
				<a class="button secondary" href="${pageUrl}" target="_blank" rel="noreferrer">Permalink</a>
			</div>
		</div>
		<p class="view-count">${views} ${views === 1 ? 'view' : 'views'}</p>`;

	return shell(preview.title, preview.description, content, preview.head, pageUrl);
}

function filePage(upload: UploadRow, fontVersion: string): string {
	const rawUrl = `${config.baseUrl}/f/${upload.shortId}/raw`;
	const pageUrl = `${config.baseUrl}/f/${upload.shortId}`;
	const extension = escapeHtml(upload.extension.toUpperCase());
	const filename = escapeHtml(upload.originalName);
	const description = `${formatBytes(upload.sizeBytes)} ${upload.mimeType} file shared on Kuva`;
	const preview = pagePreview(
		upload,
		pageUrl,
		{
			title: upload.name,
			description,
			imageUrl: socialCardUrl('file', fontVersion),
			imageType: 'image/png',
			imageWidth: SOCIAL_CARD_WIDTH,
			imageHeight: SOCIAL_CARD_HEIGHT,
			imageAlt: `${upload.name} — file preview on Kuva`,
		},
		fontVersion,
	);
	const meta = `
		<div class="meta">
			<div>
				<h1>${escapeHtml(upload.name)}</h1>
				<p class="details">Shared file on Kuva</p>
				${scanNote(upload)}
			</div>
			<div class="actions">
				<a class="button" href="${rawUrl}" download="${filename}">Download file</a>
			</div>
		</div>`;

	if (canPreviewDocument(upload)) {
		const content = `
		<div class="stage doc-stage" data-doc-viewer data-src="${escapeHtml(rawUrl)}" data-filename="${filename}">
			<div class="doc-toolbar">
				<div class="doc-file">
					<span class="file-mark">${extension}</span>
					<div class="doc-file-text">
						<p class="doc-file-name">${escapeHtml(upload.name)}</p>
						<p class="doc-file-meta">${formatBytes(upload.sizeBytes)} · ${escapeHtml(upload.mimeType)}</p>
					</div>
				</div>
				<span class="paste-readonly">Read-only</span>
			</div>
			<div class="doc-viewer" data-doc-viewer-host hidden></div>
			<div class="file-card doc-fallback" data-doc-viewer-fallback>
				<span class="file-mark">${extension}</span>
				<div>
					<p class="file-name">${escapeHtml(upload.name)}</p>
					<p class="details"><span>${formatBytes(upload.sizeBytes)}</span><span>${escapeHtml(upload.mimeType)}</span><span>${escapeHtml(formatDate(upload.createdAt.toISOString()))}</span></p>
				</div>
			</div>
		</div>
		${meta}`;
		const viewerHead = `${preview.head}
	<link rel="stylesheet" href="/vendor/kuva-doc-viewer/doc-viewer.css">`;
		const viewerScript =
			'<script type="module" src="/vendor/kuva-doc-viewer/doc-viewer.js"></script>';
		return shell(
			preview.title,
			preview.description,
			content,
			viewerHead,
			pageUrl,
			viewerScript,
			'preview-page',
		);
	}

	const content = `
		<div class="stage">
			<div class="file-card">
				<span class="file-mark">${extension}</span>
				<div>
					<p class="file-name">${escapeHtml(upload.name)}</p>
					<p class="details"><span>${formatBytes(upload.sizeBytes)}</span><span>${escapeHtml(upload.mimeType)}</span><span>${escapeHtml(formatDate(upload.createdAt.toISOString()))}</span></p>
				</div>
			</div>
		</div>
		${meta}`;
	return shell(preview.title, preview.description, content, preview.head, pageUrl);
}

function textPage(upload: UploadRow, text: string, fontVersion: string): string {
	const rawUrl = `${config.baseUrl}/p/${upload.shortId}/raw`;
	const pageUrl = `${config.baseUrl}/p/${upload.shortId}`;
	const description = `Text paste · ${formatBytes(upload.sizeBytes)} on Kuva`;
	const preview = pagePreview(
		upload,
		pageUrl,
		{
			title: upload.name,
			description,
			imageUrl: socialCardUrl('text', fontVersion),
			imageType: 'image/png',
			imageWidth: SOCIAL_CARD_WIDTH,
			imageHeight: SOCIAL_CARD_HEIGHT,
			imageAlt: `${upload.name} — text paste preview on Kuva`,
		},
		fontVersion,
	);
	const content = `
		<div class="stage paste-stage" data-paste-viewer>
			<div class="paste-toolbar">
				<div class="paste-language-wrap">
					<span class="paste-dot" aria-hidden="true"></span>
					<span class="paste-language" data-paste-language aria-live="polite">Plain text</span>
				</div>
				<span class="paste-readonly">Read-only</span>
			</div>
			<div class="paste-editor" data-paste-editor hidden></div>
			<pre class="text paste-source" data-paste-source>${escapeHtml(text)}</pre>
		</div>
		<div class="meta">
			<div>
				<h1>${escapeHtml(upload.name)}</h1>
				<p class="details">
					<span>${formatBytes(upload.sizeBytes)}</span>
					<span>${escapeHtml(upload.mimeType)}</span>
					<span>${escapeHtml(formatDate(upload.createdAt.toISOString()))}</span>
				</p>
			</div>
			<div class="actions">
				<a class="button" href="${rawUrl}">View raw text</a>
				<a class="button secondary" href="${rawUrl}" download="${escapeHtml(upload.originalName)}">Download</a>
			</div>
		</div>`;
	const editorHead = `${preview.head}
	<link rel="stylesheet" href="/vendor/kuva-code-editor/paste-viewer.css">`;
	const editorScript =
		'<script type="module" src="/vendor/kuva-code-editor/paste-viewer.js"></script>';
	return shell(
		preview.title,
		preview.description,
		content,
		editorHead,
		pageUrl,
		editorScript,
		'preview-page',
	);
}

function linkPage(upload: UploadRow, target: string, fontVersion: string): string {
	const host = (() => {
		try {
			return new URL(target).hostname;
		} catch {
			return 'link';
		}
	})();
	const pageUrl = `${config.baseUrl}/l/${upload.shortId}`;
	const title = `Shared link to ${host}`;
	const preview = pagePreview(
		upload,
		pageUrl,
		{
			title,
			description: target,
			imageUrl: socialCardUrl('link', fontVersion),
			imageType: 'image/png',
			imageWidth: SOCIAL_CARD_WIDTH,
			imageHeight: SOCIAL_CARD_HEIGHT,
			imageAlt: `Shared link to ${host} — preview on Kuva`,
		},
		fontVersion,
	);
	const content = `
		<div class="stage">
			<div class="link-card">
				<p class="link-host">${escapeHtml(host)}</p>
				<p class="link-url">${escapeHtml(target)}</p>
				<a class="button" href="${escapeHtml(target)}" rel="noreferrer nofollow">Continue to link</a>
			</div>
		</div>
		<div class="meta">
			<div>
				<h1>${escapeHtml(title)}</h1>
				<p class="details">
					<span>${escapeHtml(formatDate(upload.createdAt.toISOString()))}</span>
				</p>
			</div>
		</div>`;
	return shell(preview.title, preview.description, content, preview.head, pageUrl);
}

function processingPage(upload: UploadRow): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta http-equiv="refresh" content="2">
	<title>Processing · Kuva</title><style>${pageStyles()}</style></head>
	<body><header><a class="brand" href="${config.baseUrl}"><span class="brand-mark" aria-hidden="true"></span>Kuva</a></header>
	<main><div class="stage"><div class="processing"><div class="spinner"></div><p>Processing ${escapeHtml(upload.originalName)}…</p><p>This page refreshes automatically.</p></div></div></main></body></html>`;
}

function notFoundPage(label = 'Upload'): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
	<title>Not found · Kuva</title><style>${pageStyles()}</style></head><body>
	<header><a class="brand" href="${config.baseUrl}"><span class="brand-mark" aria-hidden="true"></span>Kuva</a></header>
	<main><h1>${escapeHtml(label)} not found</h1><p class="details">This link may have been deleted or never existed.</p></main></body></html>`;
}

function unlockPage(upload: UploadRow, fontVersion: string, error = ''): string {
	const next = pagePath(upload);
	const pageUrl = `${config.baseUrl}${next}`;
	const preview = restrictedPreview(upload, pageUrl, fontVersion);
	const label = shareLabel(upload.kind);
	const content = `
		<div class="unlock-card">
			<div class="unlock-mark" aria-hidden="true"></div>
			<h1>${escapeHtml(preview.title)}</h1>
			<p class="details">This ${label} is protected. Enter its password to open it.</p>
			${error ? `<p class="unlock-error">${escapeHtml(error)}</p>` : ''}
			<form class="unlock-form" method="post" action="/api/shares/${upload.shortId}/unlock">
				<input type="hidden" name="next" value="${escapeHtml(next)}">
				<label for="share-password">Password</label>
				<input id="share-password" name="password" type="password" required maxlength="200" autocomplete="current-password" autofocus>
				<button type="submit">Unlock share</button>
			</form>
		</div>`;
	return shell(preview.title, preview.description, content, preview.head, pageUrl);
}

function oneTimePreviewPage(upload: UploadRow, fontVersion: string): string {
	const pageUrl = `${config.baseUrl}${pagePath(upload)}`;
	const preview = restrictedPreview(upload, pageUrl, fontVersion);
	const label = shareLabel(upload.kind);
	const content = `
		<div class="unlock-card">
			<div class="unlock-mark" aria-hidden="true"></div>
			<h1>${escapeHtml(preview.title)}</h1>
			<p class="details">This ${label} can only be opened once. Continue in your browser to use it.</p>
			<a class="button" href="${escapeHtml(pageUrl)}">Open this ${label}</a>
		</div>`;
	return shell(preview.title, preview.description, content, preview.head, pageUrl);
}

function isSocialCrawler(request: Request): boolean {
	return SOCIAL_CRAWLER_RE.test(request.headers.get('user-agent') ?? '');
}

function wantsHtml(request: Request, allowCrawlers = false): boolean {
	const accept = request.headers.get('accept') ?? '';
	const url = new URL(request.url);
	if (url.searchParams.get('raw') === '1') return false;
	return accept.includes('text/html') || (allowCrawlers && isSocialCrawler(request));
}

function validShortId(value: string): boolean {
	return SHORT_ID_RE.test(value);
}

function safeNextPath(value: unknown, upload: UploadRow): string {
	const fallback = pagePath(upload);
	if (typeof value !== 'string' || !value) return fallback;
	try {
		const next = new URL(value, config.baseUrl);
		if (next.origin !== new URL(config.baseUrl).origin) return fallback;
		return next.pathname === fallback ? next.pathname : fallback;
	} catch {
		return fallback;
	}
}

function attachment(file: Bun.BunFile, upload: UploadRow, inline = false): Response {
	return new Response(file, {
		headers: {
			'content-type': upload.mimeType || 'application/octet-stream',
			'cache-control': upload.shareDisabled
				? 'private, no-store'
				: 'public, max-age=31536000, immutable',
			'accept-ranges': 'bytes',
			'x-content-type-options': 'nosniff',
			'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(upload.originalName)}`,
			vary: 'Accept, User-Agent',
			...svgResponseHeaders(upload),
		},
	});
}

function parseByteRange(
	header: string | null,
	size: number,
): { start: number; end: number } | null | 'invalid' {
	if (!header) return null;
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match) return 'invalid';
	const [, rawStart, rawEnd] = match;
	if (!rawStart && !rawEnd) return 'invalid';

	let start: number;
	let end: number;
	if (!rawStart) {
		const suffix = Number(rawEnd);
		if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
		start = Math.max(0, size - suffix);
		end = size - 1;
	} else {
		start = Number(rawStart);
		end = rawEnd ? Number(rawEnd) : size - 1;
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return 'invalid';
		if (start >= size || end < start) return 'invalid';
		end = Math.min(end, size - 1);
	}
	return start > end ? 'invalid' : { start, end };
}

function partialFileResponse(
	file: Bun.BunFile,
	upload: UploadRow,
	range: { start: number; end: number },
): Response {
	return new Response(file.slice(range.start, range.end + 1), {
		status: 206,
		headers: {
			'content-type': upload.mimeType || 'application/octet-stream',
			'content-length': String(range.end - range.start + 1),
			'content-range': `bytes ${range.start}-${range.end}/${Number(upload.sizeBytes)}`,
			'accept-ranges': 'bytes',
			'cache-control': upload.shareDisabled
				? 'private, no-store'
				: 'public, max-age=31536000, immutable',
			'x-content-type-options': 'nosniff',
			'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(upload.originalName)}`,
			vary: 'Accept, User-Agent',
			...svgResponseHeaders(upload),
		},
	});
}

function binaryResponse(
	data: Uint8Array,
	upload: UploadRow,
	inline: boolean,
	privateShare: boolean,
): Response {
	const bytes = new Uint8Array(data);
	return new Response(
		new Blob([bytes.buffer as ArrayBuffer], {
			type: upload.mimeType || 'application/octet-stream',
		}),
		{
			headers: {
				'content-type': upload.mimeType || 'application/octet-stream',
				'cache-control': privateShare ? 'private, no-store' : 'public, max-age=31536000, immutable',
				'x-content-type-options': 'nosniff',
				'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(upload.originalName)}`,
				vary: 'Accept, User-Agent',
				...svgResponseHeaders(upload),
			},
		},
	);
}

function textResponse(text: string, privateShare: boolean, downloadName?: string): Response {
	return new Response(text, {
		headers: {
			'content-type': 'text/plain; charset=utf-8',
			'cache-control': privateShare ? 'private, no-store' : 'public, max-age=31536000, immutable',
			'x-content-type-options': 'nosniff',
			...(downloadName
				? {
						'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
					}
				: {}),
			vary: 'Accept, User-Agent',
		},
	});
}

async function originalBytes(upload: UploadRow): Promise<Uint8Array | null> {
	const file = await readOriginalFile(upload.shortId, upload.extension);
	return file ? new Uint8Array(await file.arrayBuffer()) : null;
}

function safeDecrypt(data: Uint8Array, key: Buffer | null): Uint8Array | null {
	if (!key) return null;
	try {
		return decryptShareContent(data, key);
	} catch {
		return null;
	}
}

function rawPasswordError(message: string, status = 401, retryAfterSeconds?: number): Response {
	return new Response(message, {
		status,
		headers: {
			'content-type': 'text/plain; charset=utf-8',
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff',
			...(retryAfterSeconds ? { 'retry-after': String(retryAfterSeconds) } : {}),
		},
	});
}

/** Best-effort metrics: a recording failure must never break share delivery. */
async function trackShareAccess(upload: UploadRow, request: Request): Promise<void> {
	if (upload.shareDisabled) return;
	if (upload.status !== 'ready') return;
	const userAgent = request.headers.get('user-agent');
	if (userAgent && SOCIAL_CRAWLER_RE.test(userAgent)) return;
	try {
		await recordShareAccess(upload, {
			ip: getClientIp(request),
			userAgent,
			referrer: request.headers.get('referer'),
		});
	} catch (error) {
		console.error('[kuva] failed to record share analytics', error);
	}
}

async function viewerIdFor(request: Request): Promise<string | null> {
	const session = await authenticateSession(readSessionTokenFromRequest(request));
	return session?.user.id ?? null;
}

/** Owner previews from the gallery must not count as public views. */
async function isOwnerPreview(upload: UploadRow, request: Request): Promise<boolean> {
	const session = await authenticateSession(readSessionTokenFromRequest(request));
	if (session?.user.id !== upload.userId) return false;
	return upload.shareDisabled || new URL(request.url).searchParams.get('preview') === '1';
}

async function resolveRawPasswordKey(
	upload: UploadRow,
	request: Request,
	deps: ImageRouteDeps,
): Promise<{ key: Buffer | null } | { error: Response }> {
	const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
	if (key || !isProtected(upload)) return { key };

	const password = new URL(request.url).searchParams.get('pass');
	if (!password) return { error: rawPasswordError('Password is missing.') };
	if (!upload.passwordHash || !upload.passwordSalt || password.length > 200) {
		return { error: rawPasswordError('Password is wrong.') };
	}

	const rate = deps.limiter.check(
		`raw-password:${upload.shortId}:${getClientIp(request) ?? 'unknown'}`,
		config.loginRateLimit,
		60_000,
	);
	if (!rate.allowed) {
		return {
			error: rawPasswordError(
				'Too many password attempts. Try again shortly.',
				429,
				rate.retryAfterSeconds,
			),
		};
	}

	const valid = await verifyPassword(password, upload.passwordHash);
	if (!valid) return { error: rawPasswordError('Password is wrong.') };
	return { key: deriveShareKey(password, upload.passwordSalt) };
}

function safeText(upload: UploadRow, key: Buffer | null): string | null {
	if (isProtected(upload)) {
		if (!key || !upload.protectedPayload) return null;
		try {
			return decryptSharePayload(upload.protectedPayload, key);
		} catch {
			return null;
		}
	}
	return upload.textContent ?? '';
}

function safeTarget(upload: UploadRow, key: Buffer | null): string | null {
	if (isProtected(upload)) {
		if (!key || !upload.protectedPayload) return null;
		try {
			return decryptSharePayload(upload.protectedPayload, key);
		} catch {
			return null;
		}
	}
	return upload.targetUrl;
}

async function imageResponse(
	upload: UploadRow,
	key: Buffer | null,
	deps: ImageRouteDeps,
	download = false,
): Promise<Response> {
	if (isProtected(upload) && !key) {
		return new Response('Password required', { status: 401 });
	}
	if (upload.status !== 'ready') {
		return new Response('Processing', { status: 425 });
	}
	if (upload.deleteOnRead) {
		const data = await originalBytes(upload);
		if (!data) return new Response('Not found', { status: 404 });
		const content = isProtected(upload) ? safeDecrypt(data, key) : data;
		if (!content) return new Response('Password required', { status: 401 });
		if (!(await consumeUploadOnce(upload, deps))) {
			return new Response('Not found', { status: 404 });
		}
		return binaryResponse(content, upload, !download, true);
	}
	if (isProtected(upload)) {
		const data = await originalBytes(upload);
		if (!data) return new Response('Not found', { status: 404 });
		const content = safeDecrypt(data, key);
		if (!content) return new Response('Password required', { status: 401 });
		if (!(await claimDownload(upload, deps))) return new Response('Not found', { status: 404 });
		return binaryResponse(content, upload, !download, true);
	}
	const file = await readOriginalFile(upload.shortId, upload.extension);
	if (!file) return new Response('Not found', { status: 404 });
	if (!(await claimDownload(upload, deps))) return new Response('Not found', { status: 404 });
	return new Response(file, {
		headers: {
			'content-type': upload.mimeType,
			'cache-control': upload.shareDisabled
				? 'private, no-store'
				: 'public, max-age=31536000, immutable',
			vary: 'Accept, User-Agent',
			'x-content-type-options': 'nosniff',
			'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(upload.originalName)}`,
			...svgResponseHeaders(upload),
		},
	});
}

async function fileResponse(
	upload: UploadRow,
	key: Buffer | null,
	deps: ImageRouteDeps,
	request: Request,
): Promise<Response> {
	if (isProtected(upload) && !key) {
		return new Response('Password required', { status: 401 });
	}
	if (upload.status !== 'ready') {
		return new Response('Processing', { status: 425 });
	}
	if (upload.deleteOnRead) {
		const data = await originalBytes(upload);
		if (!data) return new Response('Not found', { status: 404 });
		const content = isProtected(upload) ? safeDecrypt(data, key) : data;
		if (!content) return new Response('Password required', { status: 401 });
		if (!(await consumeUploadOnce(upload, deps))) {
			return new Response('Not found', { status: 404 });
		}
		return binaryResponse(content, upload, false, true);
	}
	if (isProtected(upload)) {
		const data = await originalBytes(upload);
		if (!data) return new Response('Not found', { status: 404 });
		const content = safeDecrypt(data, key);
		if (!content) return new Response('Password required', { status: 401 });
		if (!(await claimDownload(upload, deps))) return new Response('Not found', { status: 404 });
		return binaryResponse(content, upload, false, true);
	}
	const file = await readOriginalFile(upload.shortId, upload.extension);
	if (!file) return new Response('Not found', { status: 404 });
	const stream = new URL(request.url).searchParams.get('stream') === '1';
	const range = parseByteRange(request.headers.get('range'), Number(upload.sizeBytes));
	if (range === 'invalid') {
		return new Response('Range not satisfiable', {
			status: 416,
			headers: {
				'content-range': `bytes */${Number(upload.sizeBytes)}`,
				'accept-ranges': 'bytes',
			},
		});
	}
	if (range) {
		if (!stream && !(await claimDownload(upload, deps))) {
			return new Response('Not found', { status: 404 });
		}
		return partialFileResponse(file, upload, range);
	}
	if (!stream && !(await claimDownload(upload, deps))) {
		return new Response('Not found', { status: 404 });
	}
	return attachment(file, upload, stream);
}

function jsonResponse(
	body: unknown,
	status = 200,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
			vary: 'Accept, User-Agent',
			'x-content-type-options': 'nosniff',
			...extraHeaders,
		},
	});
}

function publicShareDto(
	upload: UploadRow,
	overrides: Partial<PublicShareDTO> = {},
): PublicShareDTO {
	return {
		shortId: upload.shortId,
		kind: upload.kind,
		name: upload.name,
		originalName: upload.originalName,
		mimeType: upload.mimeType,
		extension: upload.extension,
		sizeBytes: upload.sizeBytes,
		width: upload.width,
		height: upload.height,
		views: Number(upload.views),
		status: upload.status,
		scanStatus: upload.scanStatus,
		createdAt: upload.createdAt.toISOString(),
		passwordProtected: isProtected(upload),
		deleteOnRead: upload.deleteOnRead,
		previewDisabled: upload.previewDisabled,
		locked: false,
		oneTimePreview: false,
		unlockExpired: false,
		private: upload.shareDisabled,
		...overrides,
	};
}

export function createImageRoutes(deps: ImageRouteDeps) {
	return new Elysia({ name: 'kuva-image-routes' })
		.get(
			'/api/shares/:shortId',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return jsonResponse({ error: 'Not found' }, 404);
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.status === 'failed') {
					return jsonResponse({ error: 'Not found' }, 404);
				}
				const previewOnly = new URL(request.url).searchParams.get('preview') === '1';
				const ownerPreview = await isOwnerPreview(upload, request);
				if (!ownerPreview) await trackShareAccess(upload, request);

				const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
				if (isProtected(upload) && !key) {
					return jsonResponse(publicShareDto(upload, { locked: true }));
				}
				if (upload.status === 'processing') return jsonResponse(publicShareDto(upload));

				if (upload.kind === 'image') {
					if (upload.deleteOnRead) {
						return jsonResponse(publicShareDto(upload, { oneTimePreview: true }));
					}
					if (!ownerPreview) deps.views.record(upload.id, upload.userId, Number(upload.views));
					return jsonResponse(
						publicShareDto(upload, ownerPreview ? {} : { views: Number(upload.views) + 1 }),
					);
				}

				if (upload.kind === 'file') {
					if (upload.deleteOnRead) {
						return jsonResponse(publicShareDto(upload, { oneTimePreview: true }));
					}
					if (!ownerPreview) deps.views.record(upload.id, upload.userId, Number(upload.views));
					const views = Number(upload.views) + (ownerPreview ? 0 : 1);
					const text = await textFilePreview(upload, key);
					if (text !== null) return jsonResponse(publicShareDto(upload, { text, views }));
					const archive = await archiveFilePreview(upload, key);
					return jsonResponse(publicShareDto(upload, archive ? { archive, views } : { views }));
				}

				if (upload.kind === 'text') {
					if (upload.deleteOnRead && (previewOnly || isSocialCrawler(request))) {
						return jsonResponse(publicShareDto(upload, { oneTimePreview: true }));
					}
					const text = safeText(upload, key);
					if (text === null) {
						return isProtected(upload)
							? jsonResponse(publicShareDto(upload, { locked: true, unlockExpired: true }))
							: jsonResponse({ error: 'Not found' }, 404);
					}
					if (upload.deleteOnRead && !(await consumeUploadOnce(upload, deps))) {
						return jsonResponse({ error: 'Not found' }, 404);
					}
					if (!upload.deleteOnRead && !ownerPreview) {
						deps.views.record(upload.id, upload.userId, Number(upload.views));
					}
					return jsonResponse(
						publicShareDto(upload, {
							text,
							...(upload.deleteOnRead || ownerPreview ? {} : { views: Number(upload.views) + 1 }),
						}),
					);
				}

				if (upload.kind === 'link') {
					if (upload.deleteOnRead && (previewOnly || isSocialCrawler(request))) {
						return jsonResponse(publicShareDto(upload, { oneTimePreview: true }));
					}
					const target = safeTarget(upload, key);
					if (!target) {
						return isProtected(upload)
							? jsonResponse(publicShareDto(upload, { locked: true, unlockExpired: true }))
							: jsonResponse({ error: 'Not found' }, 404);
					}
					if (upload.deleteOnRead && !(await consumeUploadOnce(upload, deps))) {
						return jsonResponse({ error: 'Not found' }, 404);
					}
					if (!upload.deleteOnRead && !ownerPreview) {
						deps.views.record(upload.id, upload.userId, Number(upload.views));
					}
					return jsonResponse(
						publicShareDto(upload, {
							targetUrl: target,
							...(upload.deleteOnRead || ownerPreview ? {} : { views: Number(upload.views) + 1 }),
						}),
					);
				}

				return jsonResponse({ error: 'Not found' }, 404);
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'Public share data' },
			},
		)
		.get(
			'/api/shares/:shortId/archive/entry',
			async ({ params, request }) => {
				const prepared = await prepareArchiveEntry(params.shortId, request, deps);
				if (!prepared.ok) return archiveEntryErrorResponse(prepared, false);

				const result = await readArchiveEntry(prepared.content, prepared.path);
				if (result.status !== 'ok') {
					return archiveEntryErrorResponse(archiveEntryResultError(result), false);
				}
				if (result.kind !== 'text') {
					return jsonResponse({ error: 'Use the image preview endpoint.' }, 415);
				}
				const text = decodeArchiveText(result.data);
				if (text === null) {
					return jsonResponse({ error: 'This file cannot be previewed as text.' }, 415);
				}
				const preview: ArchiveEntryPreviewDTO = {
					path: result.path,
					kind: 'text',
					mimeType: result.mimeType,
					size: result.size,
					text,
				};
				return jsonResponse(preview);
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'Preview a text entry inside a public archive' },
			},
		)
		.get(
			'/api/shares/:shortId/archive/entry/raw',
			async ({ params, request }) => {
				const prepared = await prepareArchiveEntry(params.shortId, request, deps);
				if (!prepared.ok) return archiveEntryErrorResponse(prepared, true);

				const result = await readArchiveEntry(prepared.content, prepared.path);
				if (result.status !== 'ok') {
					return archiveEntryErrorResponse(archiveEntryResultError(result), true);
				}
				if (result.kind !== 'image') {
					return new Response('This file cannot be previewed as an image.', {
						status: 415,
						headers: { 'content-type': 'text/plain; charset=utf-8' },
					});
				}

				const bytes = new Uint8Array(result.data);
				return new Response(new Blob([bytes.buffer as ArrayBuffer], { type: result.mimeType }), {
					headers: {
						'content-type': result.mimeType,
						'content-length': String(bytes.byteLength),
						'cache-control': 'private, no-store',
						'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(archiveEntryBaseName(result.path))}`,
						'x-content-type-options': 'nosniff',
						'content-security-policy': "default-src 'none'; sandbox",
						'cross-origin-resource-policy': 'same-origin',
						vary: 'Accept, User-Agent',
					},
				});
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'Preview an image entry inside a public archive' },
			},
		)
		.post(
			'/api/shares/:shortId/unlock',
			async ({ params, request, set }) => {
				if (!validShortId(params.shortId)) {
					return htmlResponse(notFoundPage('Share'), 404);
				}
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload) return htmlResponse(notFoundPage('Share'), 404);
				if (!isProtected(upload) || !upload.passwordHash || !upload.passwordSalt) {
					return new Response(null, { status: 303, headers: { location: pagePath(upload) } });
				}

				const fontVersion = socialCardFontVersion(await getInstanceSettings());
				const form = await request.formData().catch(() => null);
				const next = safeNextPath(form?.get('next'), upload);
				const password = form?.get('password');
				if (typeof password !== 'string' || password.length === 0) {
					return htmlResponse(unlockPage(upload, fontVersion, 'Enter the share password.'), 422);
				}

				const rate = deps.limiter.check(
					`share-unlock:${upload.shortId}:${getClientIp(request) ?? 'unknown'}`,
					config.loginRateLimit,
					60_000,
				);
				if (!rate.allowed) {
					set.headers['retry-after'] = String(rate.retryAfterSeconds);
					return htmlResponse(
						unlockPage(upload, fontVersion, 'Too many attempts. Try again in a minute.'),
						429,
					);
				}

				const valid = await verifyPassword(password, upload.passwordHash);
				if (!valid) {
					return htmlResponse(unlockPage(upload, fontVersion, 'That password was incorrect.'), 401);
				}

				const key = deriveShareKey(password, upload.passwordSalt);
				const token = createUnlockToken(upload.shortId, key, upload.passwordSalt);
				return new Response(null, {
					status: 303,
					headers: {
						location: next,
						'set-cookie': unlockCookie(upload.shortId, token),
						'cache-control': 'no-store',
					},
				});
			},
			{ parse: 'none', detail: { tags: ['Files'], summary: 'Unlock a protected share' } },
		)
		.get(
			'/i/:shortId/raw',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return new Response('Not found', { status: 404 });
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.kind !== 'image') return new Response('Not found', { status: 404 });
				const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
				const download = new URL(request.url).searchParams.get('download') === '1';
				if (download && (!isProtected(upload) || key)) await trackShareAccess(upload, request);
				return imageResponse(upload, key, deps, download);
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'Download a shared image' },
			},
		)
		.get(
			'/t/:shortId',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return new Response('Not found', { status: 404 });
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (
					!upload ||
					upload.kind !== 'image' ||
					upload.status !== 'ready' ||
					isProtected(upload) ||
					upload.deleteOnRead
				) {
					return new Response('Not found', { status: 404 });
				}
				const file = await readThumbnailFile(upload.shortId);
				if (!file) return new Response('Not found', { status: 404 });
				return new Response(file, {
					headers: {
						'content-type': 'image/webp',
						'cache-control': upload.shareDisabled
							? 'private, no-store'
							: 'public, max-age=31536000, immutable',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'View an image thumbnail' },
			},
		)
		.get(
			SOCIAL_CARD_PATH,
			async ({ request }) => {
				const kind = parseSocialCardKind(new URL(request.url).searchParams.get('kind'));
				const settings = await getInstanceSettings();
				const png = await socialCard(kind, settings);
				return new Response(png, {
					headers: {
						'content-type': 'image/png',
						'cache-control': 'public, max-age=300, stale-while-revalidate=300',
						'x-content-type-options': 'nosniff',
					},
				});
			},
			{ detail: { tags: ['Files'], summary: 'Social preview card' } },
		)
		.get(
			'/i/:shortId',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return htmlResponse(notFoundPage('Image'), 404);
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.kind !== 'image') return htmlResponse(notFoundPage('Image'), 404);
				const html = wantsHtml(request, true);
				const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
				const fontVersion = html ? socialCardFontVersion(await getInstanceSettings()) : '';
				if (isProtected(upload) && !key) {
					return html
						? htmlResponse(unlockPage(upload, fontVersion))
						: new Response('Password required', { status: 401 });
				}
				if (!html) return imageResponse(upload, key, deps);
				if (upload.status === 'processing') return htmlResponse(processingPage(upload), 202);
				if (upload.status === 'failed') return htmlResponse(notFoundPage('Image'), 404);
				if (upload.deleteOnRead && isSocialCrawler(request)) {
					return htmlResponse(oneTimePreviewPage(upload, fontVersion));
				}
				if (upload.previewDisabled) return shareRedirect(`${pagePath(upload)}/raw?download=1`);
				deps.views.record(upload.id, upload.userId, Number(upload.views));
				return htmlResponse(imagePage(upload, Number(upload.views) + 1, fontVersion));
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'View a shared image' },
			},
		)
		.get(
			'/f/:shortId/raw',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return new Response('Not found', { status: 404 });
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.kind !== 'file') return new Response('Not found', { status: 404 });
				const access = await resolveRawPasswordKey(upload, request, deps);
				if ('error' in access) return access.error;
				if (!(await isOwnerPreview(upload, request))) await trackShareAccess(upload, request);
				return fileResponse(upload, access.key, deps, request);
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'Download a shared file' },
			},
		)
		.get(
			'/f/:shortId',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return htmlResponse(notFoundPage('File'), 404);
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.kind !== 'file') return htmlResponse(notFoundPage('File'), 404);
				const html = wantsHtml(request, true);
				const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
				const fontVersion = html ? socialCardFontVersion(await getInstanceSettings()) : '';
				if (isProtected(upload) && !key) {
					return html
						? htmlResponse(unlockPage(upload, fontVersion))
						: new Response('Password required', { status: 401 });
				}
				if (!html) return fileResponse(upload, key, deps, request);
				if (upload.status === 'processing') return htmlResponse(processingPage(upload), 202);
				if (upload.deleteOnRead && isSocialCrawler(request)) {
					return htmlResponse(oneTimePreviewPage(upload, fontVersion));
				}
				if (upload.previewDisabled) return shareRedirect(`${pagePath(upload)}/raw`);
				return htmlResponse(filePage(upload, fontVersion));
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'View a shared file' },
			},
		)
		.get(
			'/p/:shortId/raw',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return new Response('Not found', { status: 404 });
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.kind !== 'text') return new Response('Not found', { status: 404 });
				const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
				if (isProtected(upload) && !key) return new Response('Password required', { status: 401 });
				await trackShareAccess(upload, request);
				const downloadName =
					new URL(request.url).searchParams.get('download') === '1'
						? upload.originalName
						: undefined;
				const text = safeText(upload, key);
				if (text === null) return new Response('Password required', { status: 401 });
				if (upload.deleteOnRead) {
					if (!(await consumeUploadOnce(upload, deps))) {
						return new Response('Not found', { status: 404 });
					}
					return textResponse(text, true, downloadName);
				}
				if (!(await claimDownload(upload, deps))) return new Response('Not found', { status: 404 });
				return textResponse(text, upload.shareDisabled || isProtected(upload), downloadName);
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'Download a text paste' },
			},
		)
		.get(
			'/p/:shortId',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return htmlResponse(notFoundPage('Paste'), 404);
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.kind !== 'text') return htmlResponse(notFoundPage('Paste'), 404);
				const html = wantsHtml(request, true);
				const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
				const fontVersion = html ? socialCardFontVersion(await getInstanceSettings()) : '';
				if (isProtected(upload) && !key) {
					return html
						? htmlResponse(unlockPage(upload, fontVersion))
						: new Response('Password required', { status: 401 });
				}
				if (html && upload.deleteOnRead && isSocialCrawler(request)) {
					return htmlResponse(oneTimePreviewPage(upload, fontVersion));
				}
				if (html && upload.previewDisabled)
					return shareRedirect(`${pagePath(upload)}/raw?download=1`);
				const text = safeText(upload, key);
				if (text === null)
					return html
						? htmlResponse(
								unlockPage(upload, fontVersion, 'Unlock expired. Enter the password again.'),
								401,
							)
						: new Response('Password required', { status: 401 });
				if (html) {
					if (upload.deleteOnRead && !(await consumeUploadOnce(upload, deps))) {
						return new Response('Not found', { status: 404 });
					}
					return htmlResponse(textPage(upload, text, fontVersion));
				}
				if (upload.deleteOnRead) {
					if (!(await consumeUploadOnce(upload, deps))) {
						return new Response('Not found', { status: 404 });
					}
					return textResponse(text, true);
				}
				if (!(await claimDownload(upload, deps))) return new Response('Not found', { status: 404 });
				return textResponse(text, upload.shareDisabled || isProtected(upload));
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'View a text paste' },
			},
		)
		.get(
			'/l/:shortId',
			async ({ params, request }) => {
				if (!validShortId(params.shortId)) return htmlResponse(notFoundPage('Link'), 404);
				const upload = await findPublicUploadByShortId(params.shortId, await viewerIdFor(request));
				if (!upload || upload.kind !== 'link') return htmlResponse(notFoundPage('Link'), 404);
				const fontVersion = socialCardFontVersion(await getInstanceSettings());
				const key = readUnlockKey(request, upload.shortId, upload.passwordSalt);
				if (isProtected(upload) && !key) return htmlResponse(unlockPage(upload, fontVersion));
				if (upload.deleteOnRead && isSocialCrawler(request)) {
					return htmlResponse(oneTimePreviewPage(upload, fontVersion));
				}
				const target = safeTarget(upload, key);
				if (!target) {
					return isProtected(upload)
						? htmlResponse(
								unlockPage(upload, fontVersion, 'Unlock expired. Enter the password again.'),
								401,
							)
						: htmlResponse(notFoundPage('Link'), 404);
				}
				if (upload.deleteOnRead && !(await consumeUploadOnce(upload, deps))) {
					return htmlResponse(notFoundPage('Link'), 404);
				}
				if (upload.previewDisabled) return shareRedirect(target);
				return htmlResponse(linkPage(upload, target, fontVersion));
			},
			{
				params: t.Object({ shortId: t.String() }),
				detail: { tags: ['Files'], summary: 'View a shared link' },
			},
		);
}
