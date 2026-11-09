import { redirect } from '@sveltejs/kit';
import type { UploadDTO } from '@kuva/shared';
import { internalApiBaseUrl } from '$lib/server/api';
import { viewerPath } from '$lib/upload-links';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, request, fetch, url }) => {
	const response = await fetch(
		`${internalApiBaseUrl()}/api/uploads/${encodeURIComponent(params.id)}`,
		{
			headers: {
				accept: 'application/json',
				cookie: request.headers.get('cookie') ?? '',
			},
		},
	).catch(() => null);

	if (!response) redirect(303, '/gallery');
	if (response.status === 401) {
		redirect(303, `/login?next=${encodeURIComponent(url.pathname)}`);
	}
	if (!response.ok) redirect(303, '/gallery');

	const upload = (await response.json().catch(() => null)) as UploadDTO | null;
	if (!upload?.shortId) redirect(303, '/gallery');

	redirect(303, viewerPath(upload));
};
