import { error, fail, redirect } from '@sveltejs/kit';
import { isDocumentViewable } from '@kuva/doc-viewer';
import type { PublicShareDTO } from '@kuva/shared';
import { internalApiBaseUrl } from '#lib/server/api.ts';
import { fileMediaKind } from '#lib/file-preview.ts';
import type { Actions, PageServerLoad } from './$types';

const SHARE_KINDS = {
	i: 'image',
	f: 'file',
	p: 'text',
	l: 'link',
} as const;

type ShareType = keyof typeof SHARE_KINDS;

function expectedKind(type: string): (typeof SHARE_KINDS)[ShareType] | null {
	return SHARE_KINDS[type as ShareType] ?? null;
}

function unlockCookie(value: string) {
	const [pair, ...attributes] = value.split(';');
	const separator = pair.indexOf('=');
	if (separator < 0) return null;
	const name = pair.slice(0, separator).trim();
	let cookieValue: string;
	try {
		cookieValue = decodeURIComponent(pair.slice(separator + 1).trim());
	} catch {
		cookieValue = pair.slice(separator + 1).trim();
	}
	const maxAgeAttribute = attributes
		.map((attribute) => attribute.trim().toLowerCase())
		.find((attribute) => attribute.startsWith('max-age='));
	const maxAge = maxAgeAttribute ? Number(maxAgeAttribute.split('=')[1]) : 1800;
	return {
		name,
		value: cookieValue,
		maxAge: Number.isFinite(maxAge) ? maxAge : 1800,
	};
}

export const load: PageServerLoad = async ({
	params,
	request,
	fetch,
	setHeaders,
	url,
	getClientAddress,
}) => {
	const kind = expectedKind(params.type);
	if (!kind) error(404, 'Share not found');

	let clientAddress = '';
	try {
		clientAddress = getClientAddress();
	} catch {
		// Some adapters do not expose a client address.
	}

	const shareUrl = new URL(
		`${internalApiBaseUrl()}/api/shares/${encodeURIComponent(params.shortId)}`,
	);
	if (url.searchParams.get('open') !== '1') shareUrl.searchParams.set('preview', '1');

	let response: Response;
	try {
		response = await fetch(shareUrl, {
			headers: {
				accept: 'application/json',
				cookie: request.headers.get('cookie') ?? '',
				'user-agent': request.headers.get('user-agent') ?? '',
				referer: request.headers.get('referer') ?? '',
				...(clientAddress ? { 'x-forwarded-for': clientAddress } : {}),
			},
		});
	} catch {
		error(502, 'Share temporarily unavailable');
	}

	if (response.status === 404) error(404, 'Share not found');
	if (!response.ok) error(502, 'Share temporarily unavailable');

	const share = (await response.json()) as PublicShareDTO;
	if (share.kind !== kind) error(404, 'Share not found');

	setHeaders({ 'cache-control': 'private, no-store' });
	if (
		!share.private &&
		share.previewDisabled &&
		share.status === 'ready' &&
		!share.locked &&
		!share.oneTimePreview
	) {
		if (share.kind === 'link') {
			if (!share.targetUrl) error(404, 'Share not found');
			redirect(302, share.targetUrl, { external: true });
		}
		const download = share.kind === 'image' || share.kind === 'text' ? '?download=1' : '';
		redirect(302, `/${params.type}/${share.shortId}/raw${download}`);
	}

	const fullscreen =
		!share.locked &&
		!share.oneTimePreview &&
		share.status === 'ready' &&
		(share.kind === 'text' ||
			(share.kind === 'file' &&
				(isDocumentViewable(share.extension || share.originalName, share.mimeType) ||
					fileMediaKind(share) !== null ||
					typeof share.text === 'string' ||
					share.archive !== undefined)));

	return { share, fullscreen };
};

export const actions: Actions = {
	unlock: async ({ request, params, cookies, url, fetch, getClientAddress }) => {
		const form = await request.formData();
		const password = form.get('password');
		if (typeof password !== 'string' || password.length === 0) {
			return fail(422, { error: 'Enter the share password.' });
		}

		const headers: Record<string, string> = {
			accept: 'text/html',
			'content-type': 'application/x-www-form-urlencoded',
			cookie: request.headers.get('cookie') ?? '',
		};
		try {
			headers['x-forwarded-for'] = getClientAddress();
		} catch {
			// Some adapters do not expose a client address.
		}

		let response: Response;
		try {
			response = await fetch(
				`${internalApiBaseUrl()}/api/shares/${encodeURIComponent(params.shortId)}/unlock`,
				{
					method: 'POST',
					headers,
					body: new URLSearchParams({ password }).toString(),
					redirect: 'manual',
				},
			);
		} catch {
			return fail(502, { error: 'Could not reach the share service.' });
		}

		if (response.status === 303) {
			const setCookie = response.headers.get('set-cookie');
			const parsed = setCookie ? unlockCookie(setCookie) : null;
			if (!parsed) return fail(502, { error: 'The unlock did not complete.' });
			cookies.set(parsed.name, parsed.value, {
				path: '/',
				httpOnly: true,
				sameSite: 'lax',
				secure: url.protocol === 'https:',
				maxAge: parsed.maxAge,
			});
			redirect(303, url.pathname);
		}

		const messages: Record<number, string> = {
			401: 'That password was incorrect.',
			404: 'Share not found.',
			422: 'Enter the share password.',
			429: 'Too many attempts. Try again in a minute.',
		};
		const status = response.status >= 400 && response.status < 600 ? response.status : 400;
		return fail(status, { error: messages[status] ?? 'Could not unlock this share.' });
	},
};
