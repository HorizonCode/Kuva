import { error, fail, redirect } from '@sveltejs/kit';
import type { PublicFolderDTO } from '@kuva/shared';
import { internalApiBaseUrl } from '#lib/server/api.ts';
import type { Actions, PageServerLoad } from './$types';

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
	let clientAddress = '';
	try {
		clientAddress = getClientAddress();
	} catch {
		// Some adapters do not expose a client address.
	}

	const folderUrl = new URL(
		`${internalApiBaseUrl()}/api/public/folders/${encodeURIComponent(params.shortId)}`,
	);
	const folder = url.searchParams.get('folder');
	if (folder) folderUrl.searchParams.set('folder', folder);

	let response: Response;
	try {
		response = await fetch(folderUrl, {
			headers: {
				accept: 'application/json',
				cookie: request.headers.get('cookie') ?? '',
				...(clientAddress ? { 'x-forwarded-for': clientAddress } : {}),
			},
		});
	} catch {
		error(502, 'Folder temporarily unavailable');
	}

	if (response.status === 404) error(404, 'Folder not found');
	if (!response.ok) error(502, 'Folder temporarily unavailable');

	const data = (await response.json()) as PublicFolderDTO;
	setHeaders({ 'cache-control': 'private, no-store' });
	return { folder: data };
};

export const actions: Actions = {
	unlock: async ({ request, params, cookies, url, fetch, getClientAddress }) => {
		const form = await request.formData();
		const password = form.get('password');
		if (typeof password !== 'string' || password.length === 0) {
			return fail(422, { error: 'Enter the folder password.' });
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
				`${internalApiBaseUrl()}/api/public/folders/${encodeURIComponent(params.shortId)}/unlock`,
				{
					method: 'POST',
					headers,
					body: new URLSearchParams({ password }).toString(),
					redirect: 'manual',
				},
			);
		} catch {
			return fail(502, { error: 'Could not reach the folder service.' });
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
			redirect(303, `${url.pathname}${url.search}`);
		}

		const messages: Record<number, string> = {
			401: 'That password was incorrect.',
			404: 'Folder not found.',
			422: 'Enter the folder password.',
			429: 'Too many attempts. Try again in a minute.',
		};
		const status = response.status >= 400 && response.status < 600 ? response.status : 400;
		return fail(status, { error: messages[status] ?? 'Could not unlock this folder.' });
	},
};
