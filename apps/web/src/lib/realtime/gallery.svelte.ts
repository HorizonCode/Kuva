import type { QuotaDTO, UploadDTO, UploadResponse } from '@kuva/shared';
import { isRecord } from '@kuva/shared';
import { apiErrorMessage, getApi, getApiBaseUrl } from '../api';
import type { RealtimeClient } from './client.svelte';
import { toasts } from '../toasts.svelte';

export interface UploadTask {
	id: string;
	name: string;
	kind: 'image' | 'file';
	sizeBytes: number;
	progress: number;
	status: 'queued' | 'uploading' | 'done' | 'error';
	error?: string;
	result?: UploadDTO;
}

export interface ShareOptions {
	password?: string;
	deleteOnRead?: boolean;
	expiresAt?: string;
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

class GalleryStore {
	uploads = $state<UploadDTO[]>([]);
	quota = $state<QuotaDTO | null>(null);
	tasks = $state<UploadTask[]>([]);
	loading = $state(false);
	loaded = $state(false);
	error = $state<string | null>(null);
	search = $state('');
	kindFilter = $state<GalleryFilter>('all');
	selectedIds = $state<string[]>([]);
	liveAnnouncement = $state('');
	private bound = false;
	private cleanupFns: Array<() => void> = [];
	private announceTimer: ReturnType<typeof setTimeout> | null = null;

	get filtered(): UploadDTO[] {
		const query = this.search.trim().toLowerCase();
		return this.uploads.filter((upload) => {
			if (
				this.kindFilter !== 'all' &&
				!(this.kindFilter === 'files'
					? upload.kind === 'file' || upload.kind === 'text'
					: upload.kind === this.kindFilter)
			) {
				return false;
			}
			if (!query) return true;
			return (
				upload.name.toLowerCase().includes(query) ||
				upload.originalName.toLowerCase().includes(query) ||
				upload.shortId.toLowerCase().includes(query) ||
				(upload.targetUrl?.toLowerCase().includes(query) ?? false)
			);
		});
	}

	get kindCounts(): Record<GalleryFilter, number> {
		const counts: Record<GalleryFilter, number> = {
			all: this.uploads.length,
			image: 0,
			files: 0,
			link: 0,
		};
		for (const upload of this.uploads) {
			const bucket = upload.kind === 'file' || upload.kind === 'text' ? 'files' : upload.kind;
			counts[bucket] += 1;
		}
		return counts;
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

	bind(events: RealtimeClient): void {
		if (this.bound) return;
		this.bound = true;
		this.cleanupFns.push(
			events.onAny((event) => {
				switch (event.type) {
					case 'upload.created': {
						this.upsert(event.payload.upload);
						const source = event.payload.upload.source;
						if (source === 'sharex' || source === 'xerahs') {
							const label = source === 'xerahs' ? 'XerahS' : 'ShareX';
							toasts.info(`New upload from ${label}`, event.payload.upload.name);
							this.announce(`New upload received from ${label}.`);
						}
						break;
					}
					case 'upload.processing':
					case 'upload.processed':
					case 'upload.updated':
						this.upsert(event.payload.upload);
						if (event.type === 'upload.processed') this.announce('An image finished processing.');
						break;
					case 'upload.deleted': {
						const existed = this.uploads.some((upload) => upload.id === event.payload.id);
						this.remove(event.payload.id);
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
			const { data, error } = await getApi().api.realtime.sync.get();
			if (error || !data) {
				this.error = apiErrorMessage(error, 'Could not load your gallery.');
				return;
			}
			this.uploads = data.uploads;
			this.quota = data.quota;
			this.loaded = true;
			this.selectedIds = this.selectedIds.filter((id) =>
				data.uploads.some((upload) => upload.id === id),
			);
		} catch (error) {
			this.error = apiErrorMessage(error, 'Could not load your gallery.');
		} finally {
			this.loading = false;
		}
	}

	async resync(): Promise<void> {
		this.loaded = false;
		await this.load(true);
	}

	async fetchUpload(id: string): Promise<UploadDTO | null> {
		const existing = this.uploads.find((upload) => upload.id === id);
		if (existing) return existing;
		const { data, error } = await getApi().api.uploads({ id }).get();
		if (error || !data) return null;
		this.upsert(data);
		return data;
	}

	upsert(upload: UploadDTO): void {
		const index = this.uploads.findIndex((item) => item.id === upload.id);
		if (index >= 0) {
			this.uploads[index] = upload;
		} else {
			this.uploads = [upload, ...this.uploads];
		}
	}

	remove(id: string): void {
		this.uploads = this.uploads.filter((upload) => upload.id !== id);
		this.selectedIds = this.selectedIds.filter((selected) => selected !== id);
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
		const upload = snapshot.find((item) => item.id === id);
		this.remove(id);
		try {
			const { error } = await getApi().api.uploads({ id }).delete();
			if (error) {
				this.uploads = snapshot;
				toasts.error('Delete failed', apiErrorMessage(error, 'The upload was restored.'));
				return false;
			}
			toasts.success('Upload deleted', upload?.name);
			return true;
		} catch (error) {
			this.uploads = snapshot;
			toasts.error('Delete failed', apiErrorMessage(error, 'The upload was restored.'));
			return false;
		}
	}

	async deleteSelected(): Promise<boolean> {
		const ids = [...this.selectedIds];
		if (ids.length === 0) return false;
		const snapshot = [...this.uploads];
		this.uploads = this.uploads.filter((upload) => !ids.includes(upload.id));
		this.selectedIds = [];
		try {
			const { error } = await getApi().api.uploads['bulk-delete'].post({ ids });
			if (error) {
				this.uploads = snapshot;
				toasts.error('Bulk delete failed', apiErrorMessage(error, 'Your uploads were restored.'));
				return false;
			}
			toasts.success(`${ids.length} ${ids.length === 1 ? 'upload' : 'uploads'} deleted`);
			return true;
		} catch (error) {
			this.uploads = snapshot;
			toasts.error('Bulk delete failed', apiErrorMessage(error, 'Your uploads were restored.'));
			return false;
		}
	}

	async rename(id: string, name: string): Promise<boolean> {
		const clean = name.trim();
		if (!clean) {
			toasts.error('Name cannot be empty');
			return false;
		}
		const previous = this.uploads.find((upload) => upload.id === id);
		if (!previous) return false;
		this.upsert({ ...previous, name: clean });
		try {
			const { data, error } = await getApi().api.uploads({ id }).patch({ name: clean });
			if (error || !data) {
				this.upsert(previous);
				toasts.error('Rename failed', apiErrorMessage(error, 'The old name was restored.'));
				return false;
			}
			this.upsert(data);
			return true;
		} catch (error) {
			this.upsert(previous);
			toasts.error('Rename failed', apiErrorMessage(error, 'The old name was restored.'));
			return false;
		}
	}

	async uploadFiles(
		files: File[],
		forcedKind?: 'image' | 'file',
		options?: ShareOptions,
	): Promise<void> {
		const accepted: Array<{ file: File; kind: 'image' | 'file'; task: UploadTask }> = [];
		let reservedBytes = this.quota?.usedBytes ?? 0;

		for (const file of files) {
			const kind = forcedKind ?? (file.type.startsWith('image/') ? 'image' : 'file');
			if (kind === 'image' && !file.type.startsWith('image/')) {
				toasts.error(
					'Not an image',
					`${file.name} is not an image. Drop it on the file uploader instead.`,
				);
				continue;
			}
			if (this.quota && reservedBytes + file.size > this.quota.quotaBytes && file.size > 0) {
				toasts.error('Storage quota exceeded', `${file.name} would exceed your quota.`);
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
					sizeBytes: file.size,
					progress: 0,
					status: 'queued',
				},
			});
		}

		if (accepted.length === 0) return;
		this.tasks = [...this.tasks, ...accepted.map((item) => item.task)];

		const queue = [...accepted];
		const workerCount = Math.max(1, Math.min(MAX_PARALLEL_UPLOADS, queue.length));
		await Promise.all(
			Array.from({ length: workerCount }, async () => {
				for (;;) {
					const next = queue.shift();
					if (!next) return;
					await this.uploadOne(next.file, next.task.id, next.kind, options);
				}
			}),
		);
	}

	async uploadText(text: string, options?: ShareOptions): Promise<boolean> {
		return this.sendRaw('/api/upload/text', text, 'text/plain', 'Text uploaded', options);
	}

	async createLink(
		url: string,
		mode: 'short' | 'share' = 'short',
		options?: ShareOptions,
	): Promise<boolean> {
		return this.sendRaw(
			mode === 'share' ? '/api/share' : '/api/shorten',
			new URLSearchParams({ url }).toString(),
			'application/x-www-form-urlencoded',
			mode === 'share' ? 'Share page created' : 'Short link created',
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
			if (options?.expiresAt) headers['X-Kuva-Expires-At'] = options.expiresAt;
			const response = await fetch(`${getApiBaseUrl()}${path}`, {
				method: 'POST',
				credentials: 'include',
				headers,
				body,
			});
			const text = await response.text();
			if (!response.ok) {
				toasts.error('Upload failed', readServerError(text, `Upload failed (${response.status})`));
				return false;
			}
			const parsed = parseUploadResponse(text);
			this.upsert(parsed.upload);
			toasts.success(successMessage, parsed.upload.url);
			return true;
		} catch (error) {
			toasts.error('Upload failed', error instanceof Error ? error.message : 'Network error.');
			return false;
		}
	}

	private async uploadOne(
		file: File,
		taskId: string,
		kind: 'image' | 'file',
		options?: ShareOptions,
	): Promise<void> {
		this.patchTask(taskId, { status: 'uploading' });

		return new Promise((resolve) => {
			const xhr = new XMLHttpRequest();
			xhr.open(
				'POST',
				`${getApiBaseUrl()}${kind === 'image' ? '/api/upload' : '/api/upload/file'}`,
			);
			xhr.withCredentials = true;
			xhr.setRequestHeader('X-Kuva-Source', 'web');
			if (options?.password) xhr.setRequestHeader('X-Kuva-Share-Password', options.password);
			if (options?.deleteOnRead) xhr.setRequestHeader('X-Kuva-Delete-On-Read', '1');
			if (options?.expiresAt) xhr.setRequestHeader('X-Kuva-Expires-At', options.expiresAt);

			xhr.upload.addEventListener('progress', (event) => {
				if (!event.lengthComputable) return;
				const progress = Math.round((event.loaded / event.total) * 100);
				this.patchTask(taskId, { progress });
			});

			xhr.addEventListener('load', () => {
				if (xhr.status >= 200 && xhr.status < 300) {
					try {
						const response = parseUploadResponse(xhr.responseText);
						this.upsert(response.upload);
						this.patchTask(taskId, {
							progress: 100,
							status: 'done',
							result: response.upload,
						});
						toasts.success('Upload complete', response.upload.name);
					} catch (error) {
						const message = error instanceof Error ? error.message : 'Unexpected response';
						this.patchTask(taskId, { status: 'error', error: message });
						toasts.error('Upload failed', message);
					}
				} else {
					const message = readServerError(xhr.responseText, `Upload failed (${xhr.status})`);
					this.patchTask(taskId, { status: 'error', error: message });
					toasts.error('Upload failed', message);
				}
				resolve();
			});

			xhr.addEventListener('error', () => {
				this.patchTask(taskId, {
					status: 'error',
					error: 'Network error while uploading.',
				});
				toasts.error('Upload failed', 'Network error while uploading.');
				resolve();
			});

			const form = new FormData();
			form.append('file', file);
			xhr.send(form);
		});
	}

	private patchTask(id: string, patch: Partial<UploadTask>): void {
		this.tasks = this.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task));
	}

	dismissTask(id: string): void {
		this.tasks = this.tasks.filter((task) => task.id !== id);
	}

	clearFinishedTasks(): void {
		this.tasks = this.tasks.filter(
			(task) => task.status === 'queued' || task.status === 'uploading',
		);
	}

	async copyLink(url: string, label = 'Link copied'): Promise<void> {
		try {
			await navigator.clipboard.writeText(url);
			toasts.success(label);
		} catch {
			toasts.error('Could not copy link');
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
