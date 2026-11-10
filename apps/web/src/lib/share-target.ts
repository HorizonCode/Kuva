const SHARE_CACHE = 'kuva-share-target-v1';
const SHARE_ID_RE = /^[a-f0-9-]{8,64}$/i;

interface SharedFileMetadata {
	path: string;
	name: string;
	type: string;
	size: number;
}

interface SharedTargetMetadata {
	title: string;
	text: string;
	url: string;
	files: SharedFileMetadata[];
}

export interface SharedTarget {
	title: string;
	text: string;
	url: string;
	files: File[];
}

/** Reads a share-target handoff and removes its cache entries afterwards. */
export async function consumeShareTarget(id: string): Promise<SharedTarget | null> {
	if (!SHARE_ID_RE.test(id) || !('caches' in window)) return null;
	const cache = await caches.open(SHARE_CACHE);
	const metadataPath = `/__kuva_share/${id}/metadata`;
	const response = await cache.match(metadataPath);
	if (!response) return null;

	let metadata: SharedTargetMetadata;
	try {
		metadata = (await response.json()) as SharedTargetMetadata;
	} catch {
		await cache.delete(metadataPath);
		return null;
	}

	const files: File[] = [];
	for (const entry of metadata.files ?? []) {
		const fileResponse = await cache.match(entry.path);
		if (!fileResponse) continue;
		const blob = await fileResponse.blob();
		files.push(
			new File([blob], entry.name, {
				type: entry.type || blob.type || 'application/octet-stream',
				lastModified: Date.now(),
			}),
		);
		await cache.delete(entry.path);
	}
	await cache.delete(metadataPath);

	return {
		title: metadata.title ?? '',
		text: metadata.text ?? '',
		url: metadata.url ?? '',
		files,
	};
}
