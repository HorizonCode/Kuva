const SHARE_CACHE = 'kuva-share-target-v1';
const SHARE_PATH = '/share-target';

self.addEventListener('install', () => {
	self.skipWaiting();
});

self.addEventListener('activate', (event) => {
	event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
	const url = new URL(event.request.url);
	if (
		event.request.method !== 'POST' ||
		url.origin !== self.location.origin ||
		url.pathname !== SHARE_PATH
	) {
		return;
	}
	event.respondWith(handleShare(event.request));
});

async function handleShare(request) {
	try {
		const form = await request.formData();
		const files = form
			.getAll('files')
			.filter((value) => typeof value !== 'string' && value.size >= 0);
		const id = crypto.randomUUID();
		const cache = await caches.open(SHARE_CACHE);
		const metadata = {
			title: typeof form.get('title') === 'string' ? form.get('title') : '',
			text: typeof form.get('text') === 'string' ? form.get('text') : '',
			url: typeof form.get('url') === 'string' ? form.get('url') : '',
			files: [],
		};

		for (const [index, file] of files.entries()) {
			const path = `/__kuva_share/${id}/${index}`;
			await cache.put(
				path,
				new Response(await file.arrayBuffer(), {
					headers: {
						'content-type': file.type || 'application/octet-stream',
					},
				}),
			);
			metadata.files.push({
				path,
				name: file.name || `shared-file-${index + 1}`,
				type: file.type || 'application/octet-stream',
				size: file.size,
			});
		}

		await cache.put(
			`/__kuva_share/${id}/metadata`,
			new Response(JSON.stringify(metadata), {
				headers: { 'content-type': 'application/json' },
			}),
		);

		return Response.redirect(`/upload?share=${encodeURIComponent(id)}`, 303);
	} catch (error) {
		console.error('[kuva] share target failed', error);
		return Response.redirect('/upload?shareError=1', 303);
	}
}
