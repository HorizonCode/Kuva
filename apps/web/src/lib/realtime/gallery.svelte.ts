import type {
	QuotaDTO,
	ResumableUploadSession,
	UploadDTO,
	UploadKindCounts,
	UploadResponse,
} from '@kuva/shared';
import { RESUMABLE_UPLOAD_CHUNK_BYTES, isRecord } from '@kuva/shared';
import { apiErrorMessage, getApi, getApiBaseUrl } from '../api';
import type { RealtimeClient } from './client.svelte';
import { addRecentUpload, mergeRecentUploads, RECENT_UPLOAD_LIMIT } from './recent';
import { toasts } from '../toasts.svelte';

export interface UploadTask {
	id: string;
	name: string;
	kind: 'image' | 'file';
	mode: 'direct' | 'resumable';
	sizeBytes: number;
	progress: number;
	uploadedBytes: number;
	status: 'queued' | 'uploading' | 'done' | 'error';
	error?: string;
	result?: UploadDTO;
	sessionId?: string;
}

const IMAGE_MIME_TYPES = new Set([
	'image/avif',
	'image/gif',
	'image/jpeg',
	'image/png',
	'image/svg+xml',
	'image/webp',
]);
const IMAGE_FILE_NAME_RE = /\.(?:avif|gif|jpe?g|png|svg|webp)$/i;

/**
 * Route only formats the image pipeline can validate to the image endpoint.
 * Other image/* files (BMP, TIFF, HEIC, …) stay regular files instead of failing.
 */
function looksLikeImage(file: File): boolean {
	const type = file.type.trim().toLowerCase();
	if (IMAGE_MIME_TYPES.has(type)) return true;
	return (!type || type === 'application/octet-stream') && IMAGE_FILE_NAME_RE.test(file.name);
}

export interface ShareOptions {
	password?: string;
	deleteOnRead?: boolean;
	previewDisabled?: boolean;
	expiresAt?: string;
	maxDownloads?: number;
}

export interface UpdateShareInput {
	name?: string;
	shareDisabled?: boolean;
	previewDisabled?: boolean;
	expiresAt?: string | null;
	sharePassword?: string | null;
	currentSharePassword?: string;
	maxDownloads?: number | null;
	tags?: string[];
}

export type GalleryFilter = 'all' | 'image' | 'files' | 'link';

const MAX_PARALLEL_UPLOADS = 3;

function parseUploadResponse(text: string): UploadResponse {
	const parsed: unknown = JSON.parse(text);
	if (
		!isRecord(parsed) ||
		!isRecord(parsed.upload) ||
		typeof parsed.upload.id !== 'string' ||
		typeof parsed.deletionUrl !== 'string' ||
		typeof parsed.deleteToken !== 'string'
	) {
		throw new Error('The server returned an unexpected upload response.');
	}
	return parsed as unknown as UploadResponse;
}

function readServerError(text: string, fallback: string): string {
	try {
		const parsed: unknown = JSON.parse(text);
		if (isRecord(parsed) && typeof parsed.message === 'string') return parsed.message;
	} catch {
		// Fall through to the provided fallback.
	}
	return fallback;
}

class RetryableUploadError extends Error {}

function parseResumableSession(text: string): ResumableUploadSession {
	const parsed: unknown = JSON.parse(text);
	if (
		!isRecord(parsed) ||
		typeof parsed.id !== 'string' ||
		typeof parsed.offsetBytes !== 'number' ||
		typeof parsed.sizeBytes !== 'number' ||
		typeof parsed.chunkSize !== 'number' ||
		typeof parsed.expiresAt !== 'string'
	) {
		throw new Error('The server returned an unexpected upload session.');
	}
	return parsed as unknown as ResumableUploadSession;
}

function parseChunkOffset(text: string): number {
	const parsed: unknown = JSON.parse(text);
	if (!isRecord(parsed) || typeof parsed.offsetBytes !== 'number') {
		throw new RetryableUploadError('The server did not confirm the upload offset.');
	}
	return parsed.offsetBytes;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function shareHeaders(options?: ShareOptions): Record<string, string> {
	const headers: Record<string, string> = {};
	if (options?.password) headers['X-Kuva-Share-Password'] = options.password;
	if (options?.deleteOnRead) headers['X-Kuva-Delete-On-Read'] = '1';
	if (options?.previewDisabled) headers['X-Kuva-No-Preview'] = '1';
	if (options?.expiresAt) headers['X-Kuva-Expires-At'] = options.expiresAt;
	if (options?.maxDownloads) headers['X-Kuva-Max-Downloads'] = String(options.maxDownloads);
	return headers;
}

class GalleryStore {
	uploads = $state<UploadDTO[]>([]);
	recentUploads = $state<UploadDTO[]>([]);
	recentLoading = $state(false);
	recentLoaded = $state(false);
	quota = $state<QuotaDTO | null>(null);
	tasks = $state<UploadTask[]>([]);
	loading = $state(false);
	loaded = $state(false);
	error = $state<string | null>(null);
	total = $state(0);
	counts = $state<UploadKindCounts>({ all: 0, image: 0, files: 0, link: 0 });
	tags = $state<string[]>([]);
	tagFilter = $state('');
	loadingMore = $state(false);
	search = $state('');
	kindFilter = $state<GalleryFilter>('all');
	selectedIds = $state<string[]>([]);
	trashUploads = $state<UploadDTO[]>([]);
	trashLoading = $state(false);
	trashLoaded = $state(false);
	liveAnnouncement = $state('');
	private bound = false;
	private cleanupFns: Array<() => void> = [];
	private announceTimer: ReturnType<typeof setTimeout> | null = null;
	private uploadInputs = new Map<
		string,
		{ file: File; kind: 'image' | 'file'; options?: ShareOptions; folderId?: string | null }
	>();
	private activeXhrs = new Map<string, XMLHttpRequest>();
	private cancelled = new Set<string>();
	private recentRefreshQueued = false;

	get filtered(): UploadDTO[] {
		return this.uploads;
	}

	get kindCounts(): UploadKindCounts {
		return this.counts;
	}

	get hasMore(): boolean {
		return this.uploads.length < this.total;
	}

	private query(offset: number): Record<string, string | number> {
		return {
			limit: 60,
			offset,
			...(this.search.trim() ? { search: this.search.trim() } : {}),
			...(this.kindFilter !== 'all' ? { kind: this.kindFilter } : {}),
			...(this.tagFilter ? { tag: this.tagFilter } : {}),
		};
	}

	get selected(): UploadDTO[] {
		return this.uploads.filter((upload) => this.selectedIds.includes(upload.id));
	}

	get selectedBytes(): number {
		return this.selected.reduce((total, upload) => total + upload.sizeBytes, 0);
	}

	get uploadProgress(): number {
		const active = this.tasks.filter(
			(task) => task.status === 'queued' || task.status === 'uploading',
		);
		if (active.length === 0) return 0;
		return active.reduce((total, task) => total + task.progress, 0) / active.length;
	}

	get isUploading(): boolean {
		return this.tasks.some((task) => task.status === 'queued' || task.status === 'uploading');
	}

	get trashCount(): number {
		return this.trashUploads.length;
	}

	bind(events: RealtimeClient): void {
		if (this.bound) return;
		this.bound = true;
		this.cleanupFns.push(
			events.onAny((event) => {
				switch (event.type) {
					case 'upload.created': {
						this.upsertAny(event.payload.upload, true);
						const source = event.payload.upload.source;
						if (source === 'sharex' || source === 'xerahs') {
							const label = source === 'xerahs' ? 'XerahS' : 'ShareX';
							toasts.info(
								`${label} upload received`,
								`${event.payload.upload.name} is now in your gallery.`,
							);
							this.announce(`New upload received from ${label}.`);
						}
						break;
					}
					case 'upload.processing':
					case 'upload.processed':
					case 'upload.updated':
						this.upsertAny(event.payload.upload);
						if (event.type === 'upload.processed') this.announce('An image finished processing.');
						break;
					case 'upload.trashed': {
						this.remove(event.payload.upload.id);
						this.removeRecent(event.payload.upload.id, true);
						this.upsertTrash(event.payload.upload);
						this.announce('An upload was moved to trash.');
						break;
					}
					case 'upload.restored': {
						this.removeFromTrash(event.payload.upload.id);
						this.upsert(event.payload.upload);
						this.announce('An upload was restored.');
						break;
					}
					case 'upload.deleted': {
						const existed =
							this.uploads.some((upload) => upload.id === event.payload.id) ||
							this.recentUploads.some((upload) => upload.id === event.payload.id) ||
							this.trashUploads.some((upload) => upload.id === event.payload.id);
						this.remove(event.payload.id);
						this.removeRecent(event.payload.id, true);
						this.removeFromTrash(event.payload.id);
						if (existed) this.announce('An upload was deleted.');
						break;
					}
					case 'upload.views': {
						this.uploads = this.uploads.map((upload) =>
							upload.id === event.payload.id ? { ...upload, views: event.payload.views } : upload,
						);
						break;
					}
					case 'quota.updated':
						this.quota = event.payload.quota;
						break;
					default:
						break;
				}
			}),
		);
	}

	async load(force = false): Promise<void> {
		if (this.loading) return;
		if (this.loaded && !force) return;
		this.loading = true;
		this.error = null;
		try {
			const [sync, list, tagList] = await Promise.all([
				getApi().api.realtime.sync.get(),
				getApi().api.uploads.get({ query: this.query(0) as never }),
				getApi().api.uploads.tags.get(),
			]);
			if (sync.error || !sync.data) {
				this.error = apiErrorMessage(sync.error, 'Could not load your gallery.');
				return;
			}
			if (list.error || !list.data) {
				this.error = apiErrorMessage(list.error, 'Could not load your gallery.');
				return;
			}
			this.quota = sync.data.quota;
			this.uploads = list.data.uploads;
			this.total = list.data.total;
			this.counts = list.data.counts;
			this.tags = tagList.data?.tags ?? [];
			this.loaded = true;
			this.selectedIds = this.selectedIds.filter((id) =>
				list.data!.uploads.some((upload) => upload.id === id),
			);
		} catch (error) {
			this.error = apiErrorMessage(error, 'Could not load your gallery.');
		} finally {
			this.loading = false;
		}
	}

	async reload(): Promise<void> {
		this.loaded = false;
		await this.load(true);
	}

	async loadRecent(force = false): Promise<void> {
		if (this.recentLoading) {
			if (force) this.recentRefreshQueued = true;
			return;
		}
		if (this.recentLoaded && !force) return;
		const previous = new Map(this.recentUploads.map((upload) => [upload.id, upload]));
		this.recentLoading = true;
		try {
			const { data, error } = await getApi().api.uploads.get({
				query: { limit: RECENT_UPLOAD_LIMIT },
			});
			if (error || !data) return;
			this.recentUploads = mergeRecentUploads(data.uploads, this.recentUploads, previous);
			this.recentLoaded = true;
		} catch {
			// Keep whatever is known; live uploads can still refresh it.
		} finally {
			this.recentLoading = false;
			if (this.recentRefreshQueued) {
				this.recentRefreshQueued = false;
				void this.loadRecent(true);
			}
		}
	}

	async setKindFilter(filter: GalleryFilter): Promise<void> {
		this.kindFilter = filter;
		await this.reload();
	}

	async setTagFilter(tag: string): Promise<void> {
		this.tagFilter = tag;
		await this.reload();
	}

	async loadMore(): Promise<void> {
		if (this.loadingMore || !this.hasMore) return;
		this.loadingMore = true;
		try {
			const { data, error } = await getApi().api.uploads.get({
				query: this.query(this.uploads.length) as never,
			});
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not load more uploads.'));
			const seen = new Set(this.uploads.map((upload) => upload.id));
			this.uploads = [...this.uploads, ...data.uploads.filter((upload) => !seen.has(upload.id))];
			this.total = data.total;
			this.counts = data.counts;
		} catch (error) {
			toasts.error('Could not load more uploads', apiErrorMessage(error, 'Please try again.'));
		} finally {
			this.loadingMore = false;
		}
	}

	async resync(): Promise<void> {
		this.loaded = false;
		await this.load(true);
	}

	async bulkShare(input: {
		shareDisabled?: boolean;
		previewDisabled?: boolean;
		expiresAt?: string | null;
	}): Promise<boolean> {
		const ids = [...this.selectedIds];
		if (ids.length === 0) return false;
		try {
			const { data, error } = await getApi().api.uploads['bulk-share'].post({ ids, ...input });
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not update those shares.'));
			for (const upload of data.uploads) this.upsert(upload);
			toasts.success(
				`${data.uploads.length} ${data.uploads.length === 1 ? 'share' : 'shares'} updated`,
				'The new share settings are live.',
			);
			return true;
		} catch (error) {
			toasts.error('Could not update share settings', apiErrorMessage(error, 'Please try again.'));
			return false;
		}
	}

	async fetchUpload(id: string): Promise<UploadDTO | null> {
		const existing = this.findKnownUpload(id);
		if (existing) return existing;
		const { data, error } = await getApi().api.uploads({ id }).get();
		if (error || !data) return null;
		this.upsert(data);
		return data;
	}

	private findKnownUpload(id: string): UploadDTO | undefined {
		return (
			this.uploads.find((upload) => upload.id === id) ??
			this.recentUploads.find((upload) => upload.id === id)
		);
	}

	private recordRecent(upload: UploadDTO, isNew = false): void {
		if (upload.deletedAt) {
			this.removeRecent(upload.id, true);
			return;
		}
		if (!isNew && !this.recentUploads.some((item) => item.id === upload.id)) return;
		this.recentUploads = addRecentUpload(this.recentUploads, upload);
	}

	private removeRecent(id: string, backfill = false): boolean {
		const next = this.recentUploads.filter((upload) => upload.id !== id);
		if (next.length === this.recentUploads.length) return false;
		this.recentUploads = next;
		if (backfill) void this.loadRecent(true);
		return true;
	}

	private adjustCounts(kind: UploadDTO['kind'], delta: number): void {
		const key = kind === 'image' ? 'image' : kind === 'file' || kind === 'text' ? 'files' : 'link';
		const counts = { ...this.counts, all: Math.max(0, this.counts.all + delta) };
		counts[key] = Math.max(0, counts[key] + delta);
		this.counts = counts;
	}

	private matchesActiveFilters(upload: UploadDTO): boolean {
		if (this.kindFilter === 'image' && upload.kind !== 'image') return false;
		if (this.kindFilter === 'files' && upload.kind !== 'file' && upload.kind !== 'text') {
			return false;
		}
		if (this.kindFilter === 'link' && upload.kind !== 'link') return false;

		const search = this.search.trim().toLowerCase();
		if (search) {
			const haystack = `${upload.name}\n${upload.originalName}\n${upload.shortId}`.toLowerCase();
			if (!haystack.includes(search)) return false;
		}

		const tag = this.tagFilter.trim().toLowerCase();
		if (tag && !upload.tags.includes(tag)) return false;
		return true;
	}

	upsert(upload: UploadDTO, isNew = false): void {
		this.recordRecent(upload, isNew);
		if (upload.deletedAt) {
			this.remove(upload.id);
			this.upsertTrash(upload);
			return;
		}
		this.removeFromTrash(upload.id);
		const matches = this.matchesActiveFilters(upload);
		const index = this.uploads.findIndex((item) => item.id === upload.id);
		if (index < 0) {
			if (!matches) return;
			this.uploads = [upload, ...this.uploads];
			this.total += 1;
			this.adjustCounts(upload.kind, 1);
			return;
		}
		if (!matches) {
			this.remove(upload.id);
			return;
		}
		const previous = this.uploads[index];
		this.uploads[index] = upload;
		if (previous.kind !== upload.kind) {
			this.adjustCounts(previous.kind, -1);
			this.adjustCounts(upload.kind, 1);
		}
	}

	upsertAny(upload: UploadDTO, isNew = false): void {
		this.upsert(upload, isNew);
	}

	upsertTrash(upload: UploadDTO): void {
		if (!upload.deletedAt) return;
		const index = this.trashUploads.findIndex((item) => item.id === upload.id);
		if (index >= 0) {
			this.trashUploads[index] = upload;
		} else {
			this.trashUploads = [upload, ...this.trashUploads];
		}
		this.trashUploads.sort(
			(a, b) =>
				new Date(b.deletedAt ?? b.updatedAt).getTime() -
				new Date(a.deletedAt ?? a.updatedAt).getTime(),
		);
	}

	remove(id: string): void {
		const removed = this.uploads.find((upload) => upload.id === id);
		this.uploads = this.uploads.filter((upload) => upload.id !== id);
		if (removed) {
			this.total = Math.max(0, this.total - 1);
			this.adjustCounts(removed.kind, -1);
		}
		this.selectedIds = this.selectedIds.filter((selected) => selected !== id);
	}

	removeFromTrash(id: string): void {
		this.trashUploads = this.trashUploads.filter((upload) => upload.id !== id);
	}

	async loadTrash(force = false): Promise<void> {
		if (this.trashLoading) return;
		if (this.trashLoaded && !force) return;
		this.trashLoading = true;
		try {
			const { data, error } = await getApi().api.uploads.get({ query: { trash: true } });
			if (error || !data) {
				toasts.error('Could not load trash', apiErrorMessage(error, 'Please try again.'));
				return;
			}
			this.trashUploads = data.uploads;
			this.trashLoaded = true;
		} catch (error) {
			toasts.error('Could not load trash', apiErrorMessage(error, 'Please try again.'));
		} finally {
			this.trashLoading = false;
		}
	}

	async restoreFromTrash(id: string, notify = true): Promise<boolean> {
		try {
			const { data, error } = await getApi().api.uploads({ id }).restore.post();
			if (error || !data) {
				if (notify) {
					toasts.error(
						'Could not restore upload',
						apiErrorMessage(error, 'The upload is still in the trash.'),
					);
				}
				return false;
			}
			this.removeFromTrash(id);
			this.upsert(data);
			if (notify) toasts.success('Upload restored', `${data.name} is back in your gallery.`);
			return true;
		} catch (error) {
			if (notify) {
				toasts.error(
					'Could not restore upload',
					apiErrorMessage(error, 'The upload is still in the trash.'),
				);
			}
			return false;
		}
	}

	async deletePermanently(id: string, notify = true): Promise<boolean> {
		try {
			const { error } = await getApi().api.uploads({ id }).permanent.delete();
			if (error) {
				if (notify) {
					toasts.error(
						'Could not delete upload',
						apiErrorMessage(error, 'The upload is still in the trash.'),
					);
				}
				return false;
			}
			this.removeFromTrash(id);
			if (notify) {
				toasts.success('Upload permanently deleted', 'This upload cannot be recovered.');
			}
			return true;
		} catch (error) {
			if (notify) {
				toasts.error(
					'Could not delete upload',
					apiErrorMessage(error, 'The upload is still in the trash.'),
				);
			}
			return false;
		}
	}

	async emptyTrash(): Promise<boolean> {
		try {
			const response = await fetch(`${getApiBaseUrl()}/api/uploads/trash`, {
				method: 'DELETE',
				credentials: 'include',
			});
			if (!response.ok) {
				const text = await response.text();
				toasts.error('Could not empty trash', readServerError(text, 'Please try again.'));
				return false;
			}
			this.trashUploads = [];
			toasts.success('Trash emptied', 'All deleted uploads were permanently removed.');
			return true;
		} catch (error) {
			toasts.error('Could not empty trash', apiErrorMessage(error, 'Please try again.'));
			return false;
		}
	}

	setSelected(id: string, selected: boolean): void {
		if (selected) {
			if (!this.selectedIds.includes(id)) this.selectedIds = [...this.selectedIds, id];
		} else {
			this.selectedIds = this.selectedIds.filter((value) => value !== id);
		}
	}

	toggleSelected(id: string): void {
		this.setSelected(id, !this.selectedIds.includes(id));
	}

	clearSelection(): void {
		this.selectedIds = [];
	}

	selectAllVisible(): void {
		this.selectedIds = [...new Set([...this.selectedIds, ...this.filtered.map((u) => u.id)])];
	}

	async deleteOne(id: string): Promise<boolean> {
		const snapshot = [...this.uploads];
		const trashSnapshot = [...this.trashUploads];
		const recentSnapshot = [...this.recentUploads];
		const totalSnapshot = this.total;
		const countsSnapshot = { ...this.counts };
		const upload = snapshot.find((item) => item.id === id);
		this.remove(id);
		const leftRecent = this.removeRecent(id);
		if (upload) this.upsertTrash({ ...upload, deletedAt: new Date().toISOString() });
		try {
			const { error } = await getApi().api.uploads({ id }).delete();
			if (error) {
				this.uploads = snapshot;
				this.trashUploads = trashSnapshot;
				this.recentUploads = recentSnapshot;
				this.total = totalSnapshot;
				this.counts = countsSnapshot;
				toasts.error(
					'Could not move upload to trash',
					apiErrorMessage(error, 'The upload is still in your library.'),
				);
				return false;
			}
			if (leftRecent) void this.loadRecent(true);
			toasts.success(
				'Moved to trash',
				upload ? `${upload.name} can be restored from Trash.` : 'You can restore it from Trash.',
			);
			return true;
		} catch (error) {
			this.uploads = snapshot;
			this.trashUploads = trashSnapshot;
			this.recentUploads = recentSnapshot;
			this.total = totalSnapshot;
			this.counts = countsSnapshot;
			toasts.error(
				'Could not move upload to trash',
				apiErrorMessage(error, 'The upload is still in your library.'),
			);
			return false;
		}
	}

	async deleteSelected(): Promise<boolean> {
		const ids = [...this.selectedIds];
		if (ids.length === 0) return false;
		const snapshot = [...this.uploads];
		const trashSnapshot = [...this.trashUploads];
		const recentSnapshot = [...this.recentUploads];
		const deletedAt = new Date().toISOString();
		let leftRecent = false;
		for (const upload of this.selected) this.upsertTrash({ ...upload, deletedAt });
		this.uploads = this.uploads.filter((upload) => !ids.includes(upload.id));
		for (const id of ids) leftRecent = this.removeRecent(id) || leftRecent;
		this.selectedIds = [];
		try {
			const { error } = await getApi().api.uploads['bulk-delete'].post({ ids });
			if (error) {
				this.uploads = snapshot;
				this.trashUploads = trashSnapshot;
				this.recentUploads = recentSnapshot;
				toasts.error(
					ids.length === 1 ? 'Could not move upload to trash' : 'Could not move uploads to trash',
					apiErrorMessage(
						error,
						ids.length === 1
							? 'The upload is still in your library.'
							: 'Your uploads are still in your library.',
					),
				);
				return false;
			}
			if (leftRecent) void this.loadRecent(true);
			toasts.success(
				`${ids.length} ${ids.length === 1 ? 'upload' : 'uploads'} moved to trash`,
				ids.length === 1 ? 'You can restore it from Trash.' : 'You can restore them from Trash.',
			);
			await this.reload();
			return true;
		} catch (error) {
			this.uploads = snapshot;
			this.trashUploads = trashSnapshot;
			this.recentUploads = recentSnapshot;
			toasts.error(
				ids.length === 1 ? 'Could not move upload to trash' : 'Could not move uploads to trash',
				apiErrorMessage(
					error,
					ids.length === 1
						? 'The upload is still in your library.'
						: 'Your uploads are still in your library.',
				),
			);
			return false;
		}
	}

	async rename(id: string, name: string): Promise<boolean> {
		const clean = name.trim();
		if (!clean) {
			toasts.error('Name required', 'Enter a name before saving.');
			return false;
		}
		const previous = this.findKnownUpload(id);
		if (!previous) return false;
		this.upsert({ ...previous, name: clean });
		try {
			const { data, error } = await getApi().api.uploads({ id }).patch({ name: clean });
			if (error || !data) {
				this.upsert(previous);
				toasts.error(
					'Could not rename upload',
					apiErrorMessage(error, 'The previous name is still in use.'),
				);
				return false;
			}
			this.upsert(data);
			return true;
		} catch (error) {
			this.upsert(previous);
			toasts.error(
				'Could not rename upload',
				apiErrorMessage(error, 'The previous name is still in use.'),
			);
			return false;
		}
	}

	async updateShare(
		id: string,
		input: UpdateShareInput,
	): Promise<{ upload: UploadDTO } | { error: string }> {
		const previous = this.findKnownUpload(id);
		if (!previous) return { error: 'Upload not found.' };
		const optimistic: UploadDTO = {
			...previous,
			...(input.name !== undefined ? { name: input.name } : {}),
			...(input.shareDisabled !== undefined ? { shareDisabled: input.shareDisabled } : {}),
			...(input.previewDisabled !== undefined ? { previewDisabled: input.previewDisabled } : {}),
			...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
			...(input.maxDownloads !== undefined ? { maxDownloads: input.maxDownloads } : {}),
			...(input.tags !== undefined ? { tags: input.tags } : {}),
			...(input.sharePassword !== undefined
				? {
						passwordProtected: input.sharePassword !== null,
						thumbnailUrl: input.sharePassword !== null ? null : previous.thumbnailUrl,
					}
				: {}),
		};
		this.upsert(optimistic);
		try {
			const { data, error } = await getApi().api.uploads({ id }).patch(input);
			if (error || !data) {
				this.upsert(previous);
				return { error: apiErrorMessage(error, 'Share settings could not be saved.') };
			}
			this.upsert(data);
			return { upload: data };
		} catch (error) {
			this.upsert(previous);
			return { error: apiErrorMessage(error, 'Share settings could not be saved.') };
		}
	}

	async uploadFiles(
		files: File[],
		options?: ShareOptions,
		folderId?: string | null,
	): Promise<void> {
		const accepted: Array<{ file: File; kind: 'image' | 'file'; task: UploadTask }> = [];
		let reservedBytes = this.quota?.usedBytes ?? 0;

		for (const file of files) {
			const kind = looksLikeImage(file) ? 'image' : 'file';
			if (this.quota && reservedBytes + file.size > this.quota.quotaBytes && file.size > 0) {
				toasts.error('Not enough storage', `${file.name} would go over your storage limit.`);
				continue;
			}
			reservedBytes += file.size;
			accepted.push({
				file,
				kind,
				task: {
					id: crypto.randomUUID(),
					name: file.name,
					kind,
					mode: file.size >= RESUMABLE_UPLOAD_CHUNK_BYTES ? 'resumable' : 'direct',
					sizeBytes: file.size,
					progress: 0,
					uploadedBytes: 0,
					status: 'queued',
				},
			});
		}

		if (accepted.length === 0) return;
		for (const item of accepted) {
			this.uploadInputs.set(item.task.id, {
				file: item.file,
				kind: item.kind,
				options,
				folderId,
			});
			this.cancelled.delete(item.task.id);
		}
		this.tasks = [...this.tasks, ...accepted.map((item) => item.task)];

		const queue = [...accepted];
		const workerCount = Math.max(1, Math.min(MAX_PARALLEL_UPLOADS, queue.length));
		await Promise.all(
			Array.from({ length: workerCount }, async () => {
				for (;;) {
					const next = queue.shift();
					if (!next) return;
					await this.uploadOne(next.file, next.task.id, next.kind, options, folderId);
				}
			}),
		);
	}

	async uploadText(text: string, options?: ShareOptions): Promise<boolean> {
		return this.sendRaw('/api/upload/text', text, 'text/plain', 'Text uploaded', options);
	}

	async createLink(url: string, options?: ShareOptions): Promise<boolean> {
		return this.sendRaw(
			'/api/share',
			new URLSearchParams({ url }).toString(),
			'application/x-www-form-urlencoded',
			'Share link created',
			options,
		);
	}

	private async sendRaw(
		path: string,
		body: string,
		contentType: string,
		successMessage: string,
		options?: ShareOptions,
	): Promise<boolean> {
		try {
			const headers: Record<string, string> = {
				'content-type': contentType,
				'X-Kuva-Source': 'web',
			};
			if (options?.password) headers['X-Kuva-Share-Password'] = options.password;
			if (options?.deleteOnRead) headers['X-Kuva-Delete-On-Read'] = '1';
			if (options?.previewDisabled) headers['X-Kuva-No-Preview'] = '1';
			if (options?.expiresAt) headers['X-Kuva-Expires-At'] = options.expiresAt;
			if (options?.maxDownloads) {
				headers['X-Kuva-Max-Downloads'] = String(options.maxDownloads);
			}
			const response = await fetch(`${getApiBaseUrl()}${path}`, {
				method: 'POST',
				credentials: 'include',
				headers,
				body,
			});
			const text = await response.text();
			if (!response.ok) {
				toasts.error(
					'Could not upload',
					readServerError(text, 'The server could not accept this upload.'),
				);
				return false;
			}
			const parsed = parseUploadResponse(text);
			this.upsert(parsed.upload, true);
			toasts.success(successMessage, parsed.upload.url);
			return true;
		} catch (error) {
			toasts.error(
				'Could not upload',
				error instanceof Error ? error.message : 'Check your connection and try again.',
			);
			return false;
		}
	}

	private async uploadOne(
		file: File,
		taskId: string,
		kind: 'image' | 'file',
		options?: ShareOptions,
		folderId?: string | null,
	): Promise<void> {
		this.patchTask(taskId, { status: 'uploading', error: undefined });
		try {
			const upload =
				file.size >= RESUMABLE_UPLOAD_CHUNK_BYTES
					? await this.uploadResumable(file, taskId, kind, options, folderId)
					: await this.uploadDirect(file, taskId, kind, options, folderId);
			this.uploadInputs.delete(taskId);
			this.upsert(upload, true);
			this.patchTask(taskId, {
				progress: 100,
				uploadedBytes: upload.sizeBytes,
				status: 'done',
				result: upload,
			});
			toasts.success('Upload complete', `${upload.name} is now in your gallery.`);
		} catch (error) {
			if (this.cancelled.has(taskId)) return;
			const message =
				error instanceof Error ? error.message : 'Check your connection and try again.';
			this.patchTask(taskId, { status: 'error', error: message });
			toasts.error('Could not upload file', message);
		}
	}

	private uploadDirect(
		file: File,
		taskId: string,
		kind: 'image' | 'file',
		options?: ShareOptions,
		folderId?: string | null,
	): Promise<UploadDTO> {
		return new Promise((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			this.activeXhrs.set(taskId, xhr);
			xhr.open(
				'POST',
				`${getApiBaseUrl()}${kind === 'image' ? '/api/upload' : '/api/upload/file'}`,
			);
			xhr.withCredentials = true;
			xhr.setRequestHeader('X-Kuva-Source', 'web');
			if (folderId) xhr.setRequestHeader('X-Kuva-Folder-Id', folderId);
			for (const [name, value] of Object.entries(shareHeaders(options))) {
				xhr.setRequestHeader(name, value);
			}

			xhr.upload.addEventListener('progress', (event) => {
				if (!event.lengthComputable) return;
				this.patchTask(taskId, {
					progress: Math.min(99, Math.round((event.loaded / event.total) * 100)),
					uploadedBytes: event.loaded,
				});
			});

			xhr.addEventListener('load', () => {
				this.activeXhrs.delete(taskId);
				if (xhr.status >= 200 && xhr.status < 300) {
					try {
						resolve(parseUploadResponse(xhr.responseText).upload);
					} catch (error) {
						reject(error);
					}
					return;
				}
				reject(
					new Error(
						readServerError(xhr.responseText, `The server returned an error (${xhr.status}).`),
					),
				);
			});

			xhr.addEventListener('error', () => {
				this.activeXhrs.delete(taskId);
				reject(new Error('Check your connection and try again.'));
			});
			xhr.addEventListener('abort', () => {
				this.activeXhrs.delete(taskId);
				reject(new DOMException('Upload cancelled.', 'AbortError'));
			});

			const form = new FormData();
			form.append('file', file);
			xhr.send(form);
		});
	}

	private async uploadResumable(
		file: File,
		taskId: string,
		kind: 'image' | 'file',
		options?: ShareOptions,
		folderId?: string | null,
	): Promise<UploadDTO> {
		const task = this.tasks.find((item) => item.id === taskId);
		let sessionId = task?.sessionId;
		let offset = task?.uploadedBytes ?? 0;

		if (sessionId) {
			try {
				const remote = await this.fetchResumableSession(sessionId);
				offset = remote.offsetBytes;
			} catch {
				sessionId = undefined;
				offset = 0;
			}
		}

		if (!sessionId) {
			const session = await this.createResumableSession(file, kind, folderId);
			sessionId = session.id;
			offset = session.offsetBytes;
			this.patchTask(taskId, {
				sessionId,
				uploadedBytes: offset,
				progress: Math.round((offset / file.size) * 100),
			});
		}

		let failures = 0;
		while (offset < file.size) {
			this.throwIfCancelled(taskId);
			const end = Math.min(offset + RESUMABLE_UPLOAD_CHUNK_BYTES, file.size);
			try {
				offset = await this.sendChunk(
					sessionId,
					file.slice(offset, end),
					offset,
					file.size,
					taskId,
				);
				failures = 0;
				this.patchTask(taskId, {
					uploadedBytes: offset,
					progress: Math.min(99, Math.round((offset / file.size) * 100)),
				});
			} catch (error) {
				this.throwIfCancelled(taskId);
				if (!(error instanceof RetryableUploadError) || failures >= 4) throw error;
				failures += 1;
				await sleep(600 * 2 ** (failures - 1));
				try {
					const remote = await this.fetchResumableSession(sessionId);
					offset = remote.offsetBytes;
					this.patchTask(taskId, {
						uploadedBytes: offset,
						progress: Math.min(99, Math.round((offset / file.size) * 100)),
					});
				} catch {
					// Keep the last known offset and let the retry decide.
				}
			}
		}

		return (await this.finishResumable(sessionId, options)).upload;
	}

	private async createResumableSession(
		file: File,
		kind: 'image' | 'file',
		folderId?: string | null,
	): Promise<ResumableUploadSession> {
		const response = await fetch(`${getApiBaseUrl()}/api/uploads/resumable`, {
			method: 'POST',
			credentials: 'include',
			headers: {
				'content-type': 'application/json',
				'X-Kuva-Source': 'web',
				...(folderId ? { 'X-Kuva-Folder-Id': folderId } : {}),
			},
			body: JSON.stringify({
				name: file.name,
				kind,
				mimeType: file.type || 'application/octet-stream',
				sizeBytes: file.size,
			}),
		});
		const text = await response.text();
		if (!response.ok) {
			throw new Error(readServerError(text, `Could not start upload (${response.status})`));
		}
		return parseResumableSession(text);
	}

	private async fetchResumableSession(id: string): Promise<ResumableUploadSession> {
		const response = await fetch(
			`${getApiBaseUrl()}/api/uploads/resumable/${encodeURIComponent(id)}`,
			{ credentials: 'include' },
		);
		const text = await response.text();
		if (!response.ok) {
			throw new Error(readServerError(text, `Could not resume upload (${response.status})`));
		}
		return parseResumableSession(text);
	}

	private sendChunk(
		sessionId: string,
		chunk: Blob,
		offset: number,
		total: number,
		taskId: string,
	): Promise<number> {
		return new Promise((resolve, reject) => {
			const xhr = new XMLHttpRequest();
			this.activeXhrs.set(taskId, xhr);
			xhr.open(
				'PATCH',
				`${getApiBaseUrl()}/api/uploads/resumable/${encodeURIComponent(sessionId)}`,
			);
			xhr.withCredentials = true;
			xhr.timeout = 120_000;
			xhr.setRequestHeader('Content-Type', 'application/octet-stream');
			xhr.setRequestHeader('Upload-Offset', String(offset));

			xhr.upload.addEventListener('progress', (event) => {
				if (!event.lengthComputable) return;
				this.patchTask(taskId, {
					progress: Math.min(99, Math.round(((offset + event.loaded) / total) * 100)),
				});
			});

			xhr.addEventListener('load', () => {
				this.activeXhrs.delete(taskId);
				if (xhr.status >= 200 && xhr.status < 300) {
					try {
						resolve(parseChunkOffset(xhr.responseText));
					} catch (error) {
						reject(error);
					}
					return;
				}
				const message = readServerError(
					xhr.responseText,
					`The server returned an error (${xhr.status}).`,
				);
				if (xhr.status === 409 || xhr.status >= 500) {
					reject(new RetryableUploadError(message));
					return;
				}
				reject(new Error(message));
			});

			xhr.addEventListener('error', () => {
				this.activeXhrs.delete(taskId);
				reject(new RetryableUploadError('Check your connection and try again.'));
			});
			xhr.addEventListener('timeout', () => {
				this.activeXhrs.delete(taskId);
				reject(new RetryableUploadError('The upload chunk timed out.'));
			});
			xhr.addEventListener('abort', () => {
				this.activeXhrs.delete(taskId);
				reject(new DOMException('Upload cancelled.', 'AbortError'));
			});

			xhr.send(chunk);
		});
	}

	private async finishResumable(
		sessionId: string,
		options?: ShareOptions,
	): Promise<UploadResponse> {
		const response = await fetch(
			`${getApiBaseUrl()}/api/uploads/resumable/${encodeURIComponent(sessionId)}/complete`,
			{
				method: 'POST',
				credentials: 'include',
				headers: { 'X-Kuva-Source': 'web', ...shareHeaders(options) },
			},
		);
		const text = await response.text();
		if (!response.ok) {
			throw new Error(readServerError(text, `Could not finish upload (${response.status})`));
		}
		return parseUploadResponse(text);
	}

	private throwIfCancelled(taskId: string): void {
		if (this.cancelled.has(taskId)) {
			throw new DOMException('Upload cancelled.', 'AbortError');
		}
	}

	private patchTask(id: string, patch: Partial<UploadTask>): void {
		this.tasks = this.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task));
	}

	retryTask(id: string): void {
		const input = this.uploadInputs.get(id);
		const task = this.tasks.find((item) => item.id === id);
		if (!input || !task) return;
		this.cancelled.delete(id);
		this.patchTask(id, {
			status: 'queued',
			error: undefined,
			progress: task.mode === 'resumable' ? task.progress : 0,
			uploadedBytes: task.mode === 'resumable' ? task.uploadedBytes : 0,
		});
		void this.uploadOne(input.file, id, input.kind, input.options, input.folderId);
	}

	cancelTask(id: string): void {
		const task = this.tasks.find((item) => item.id === id);
		if (!task) return;
		this.cancelled.add(id);
		this.activeXhrs.get(id)?.abort();
		this.activeXhrs.delete(id);
		if (task.sessionId) {
			void fetch(`${getApiBaseUrl()}/api/uploads/resumable/${encodeURIComponent(task.sessionId)}`, {
				method: 'DELETE',
				credentials: 'include',
			}).catch(() => undefined);
		}
		this.uploadInputs.delete(id);
		this.tasks = this.tasks.filter((item) => item.id !== id);
	}

	dismissTask(id: string): void {
		const task = this.tasks.find((item) => item.id === id);
		if (!task) return;
		if (task.status === 'queued' || task.status === 'uploading') {
			this.cancelTask(id);
			return;
		}
		this.uploadInputs.delete(id);
		this.cancelled.delete(id);
		this.tasks = this.tasks.filter((task) => task.id !== id);
	}

	clearFinishedTasks(): void {
		for (const task of this.tasks) {
			if (task.status === 'done' || task.status === 'error') {
				this.uploadInputs.delete(task.id);
				this.cancelled.delete(task.id);
			}
		}
		this.tasks = this.tasks.filter(
			(task) => task.status === 'queued' || task.status === 'uploading',
		);
	}

	async copyLink(url: string, label = 'Link copied'): Promise<void> {
		try {
			await navigator.clipboard.writeText(url);
			toasts.success(label, 'Ready to paste.');
		} catch {
			toasts.error('Could not copy to clipboard', 'Copy the link manually instead.');
		}
	}

	private announce(message: string): void {
		this.liveAnnouncement = '';
		if (this.announceTimer) clearTimeout(this.announceTimer);
		this.announceTimer = setTimeout(() => {
			this.liveAnnouncement = message;
		}, 30);
	}

	destroy(): void {
		for (const cleanup of this.cleanupFns) cleanup();
		this.cleanupFns = [];
		this.bound = false;
		if (this.announceTimer) clearTimeout(this.announceTimer);
	}
}

export const gallery = new GalleryStore();
