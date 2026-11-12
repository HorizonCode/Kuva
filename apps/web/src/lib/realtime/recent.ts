export interface RecentUpload {
	id: string;
	createdAt: string;
}

export const RECENT_UPLOAD_LIMIT = 5;

function sortAndLimit<T extends RecentUpload>(uploads: Iterable<T>): T[] {
	return [...uploads]
		.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
		.slice(0, RECENT_UPLOAD_LIMIT);
}

export function addRecentUpload<T extends RecentUpload>(uploads: T[], upload: T): T[] {
	const byId = new Map(uploads.map((item) => [item.id, item]));
	byId.set(upload.id, upload);
	return sortAndLimit(byId.values());
}

/**
 * Refresh the list from the server without discarding local changes made
 * while the request was in flight. Current entries that are new or replaced
 * take precedence, and entries removed during the request stay removed.
 */
export function mergeRecentUploads<T extends RecentUpload>(
	fetched: T[],
	current: T[],
	previous: ReadonlyMap<string, T>,
): T[] {
	const merged = new Map(fetched.map((upload) => [upload.id, upload]));
	const currentIds = new Set(current.map((upload) => upload.id));

	for (const upload of current) {
		if (previous.get(upload.id) !== upload) {
			merged.set(upload.id, upload);
		}
	}
	for (const id of previous.keys()) {
		if (!currentIds.has(id)) merged.delete(id);
	}

	return sortAndLimit(merged.values());
}
