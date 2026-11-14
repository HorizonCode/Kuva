import {
	UPLOAD_FAILURE_CODES,
	type AdminActivityDTO,
	type AdminStatusBreakdown,
	type AdminSystemDTO,
	type AdminUserDTO,
	type InvitationDTO,
	type SystemStats,
	type UploadDTO,
	type UploadFailureCode,
	type UploadKind,
	type UploadSource,
	type UploadStatus,
	type VirusScanStatus,
} from '@kuva/shared';
import { apiErrorMessage, getApi } from '../api';
import { toasts } from '../toasts.svelte';
import type { RealtimeClient } from './client.svelte';

export type ActivityDeletedScope = 'active' | 'trash' | 'all';

export interface ActivityFilterPatch {
	search?: string;
	kind?: UploadKind | 'all';
	status?: UploadStatus | 'all';
	scanStatus?: VirusScanStatus | 'all';
	source?: UploadSource | 'all';
	failureCode?: UploadFailureCode | 'all';
	owner?: string;
	from?: string;
	to?: string;
	attention?: boolean;
	deleted?: ActivityDeletedScope;
}

class AdminStore {
	users = $state<AdminUserDTO[]>([]);
	stats = $state<SystemStats | null>(null);
	invitations = $state<InvitationDTO[]>([]);
	activity = $state<AdminActivityDTO[]>([]);
	activityTotal = $state(0);
	activityActiveTotal = $state(0);
	activityStatusCounts = $state<AdminStatusBreakdown[]>([]);
	activityAttentionCount = $state(0);
	activitySearch = $state('');
	activityKind = $state<UploadKind | 'all'>('all');
	activityStatus = $state<UploadStatus | 'all'>('all');
	activityScanStatus = $state<VirusScanStatus | 'all'>('all');
	activitySource = $state<UploadSource | 'all'>('all');
	activityFailureCode = $state<UploadFailureCode | 'all'>('all');
	activityOwner = $state('');
	activityFrom = $state('');
	activityTo = $state('');
	activityTzOffset = new Date().getTimezoneOffset();
	activityAttention = $state(false);
	activityDeleted = $state<ActivityDeletedScope>('active');
	activityNextCursor = $state<string | null>(null);
	activityHasMore = $state(false);
	activityLastSyncedAt = $state(0);
	private activityLimit = 50;
	private activityRequest = 0;
	private activityCountsRequest = 0;
	private activityCountsPending = false;
	private activityCountsTimer: ReturnType<typeof setTimeout> | null = null;
	private activityTombstones = new Map<string, number>();
	system = $state<AdminSystemDTO | null>(null);
	loading = $state(false);
	loaded = $state(false);
	invitationsLoading = $state(false);
	invitationsLoaded = $state(false);
	activityLoading = $state(false);
	activityRefreshing = $state(false);
	activityLoadingMore = $state(false);
	activityLoaded = $state(false);
	systemLoading = $state(false);
	systemLoaded = $state(false);
	error = $state<string | null>(null);
	invitationsError = $state<string | null>(null);
	activityError = $state<string | null>(null);
	activityRefreshError = $state<string | null>(null);
	activityMoreError = $state<string | null>(null);
	systemError = $state<string | null>(null);
	private bound = false;
	private cleanupFns: Array<() => void> = [];

	get totalUsers(): number {
		return this.users.length;
	}

	bind(events: RealtimeClient): void {
		if (this.bound) return;
		this.bound = true;
		this.cleanupFns.push(
			events.onAny((event) => {
				switch (event.type) {
					case 'user.created':
					case 'user.updated':
						this.upsert(event.payload.user);
						break;
					case 'user.deleted':
						this.users = this.users.filter((user) => user.id !== event.payload.id);
						break;
					case 'invitation.created':
					case 'invitation.revoked':
						this.upsertInvitation(event.payload.invitation);
						break;
					case 'system.stats':
						this.stats = event.payload.stats;
						break;
					case 'system.smart':
						if (this.system) this.system = { ...this.system, smart: event.payload.smart };
						break;
					case 'upload.created':
					case 'upload.processing':
					case 'upload.processed':
					case 'upload.updated':
					case 'upload.trashed':
					case 'upload.restored':
						this.upsertActivity(event.payload.upload);
						this.scheduleActivityCountsRefresh();
						break;
					case 'upload.deleted':
						this.tombstoneActivity(event.payload.id);
						this.removeActivity(event.payload.id);
						this.scheduleActivityCountsRefresh();
						break;
					case 'upload.views':
						this.setActivityViews(event.payload.id, event.payload.views);
						break;
					case 'upload.failed':
						toasts.error('Upload processing failed', event.payload.statusReason);
						if (event.payload.upload) this.upsertActivity(event.payload.upload);
						else this.markActivityFailed(event.payload);
						this.scheduleActivityCountsRefresh();
						break;
					case 'upload.quarantined':
						toasts.error(
							'Upload quarantined',
							`${event.payload.upload.name} from ${event.payload.username} was flagged: ${event.payload.reason}`,
						);
						this.upsertActivity(event.payload.upload, {
							statusReason: event.payload.reason,
						});
						this.scheduleActivityCountsRefresh();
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
			const [usersResult, statsResult] = await Promise.all([
				getApi().api.admin.users.get(),
				getApi().api.admin.stats.get(),
			]);
			if (usersResult.error || !usersResult.data) {
				this.error = apiErrorMessage(usersResult.error, 'Could not load users.');
				return;
			}
			this.users = usersResult.data.users;
			if (statsResult.data) this.stats = statsResult.data;
			this.loaded = true;
		} catch (error) {
			this.error = apiErrorMessage(error, 'Could not load the admin panel.');
		} finally {
			this.loading = false;
		}
	}

	async loadInvitations(force = false): Promise<void> {
		if (this.invitationsLoading) return;
		if (this.invitationsLoaded && !force) return;
		this.invitationsLoading = true;
		this.invitationsError = null;
		try {
			const { data, error } = await getApi().api.admin.invitations.get();
			if (error || !data) {
				throw new Error(apiErrorMessage(error, 'Could not load invitation codes.'));
			}
			this.invitations = data.invitations;
			this.invitationsLoaded = true;
		} catch (error) {
			this.invitationsError = apiErrorMessage(error, 'Could not load invitation codes.');
		} finally {
			this.invitationsLoading = false;
		}
	}

	async loadActivity(force = false): Promise<void> {
		if (this.activityLoaded && !force) return;
		const request = ++this.activityRequest;
		const hasRows = this.activity.length > 0;
		if (hasRows) this.activityRefreshing = true;
		else this.activityLoading = true;
		this.activityError = null;
		this.activityRefreshError = null;
		this.activityMoreError = null;
		try {
			const { data, error } = await getApi().api.admin.activity.get({
				query: this.activityQuery(),
			});
			if (request !== this.activityRequest) return;
			if (error || !data) {
				throw new Error(apiErrorMessage(error, 'Could not load recent activity.'));
			}
			this.activity = data.uploads;
			this.activityTotal = data.total;
			this.activityActiveTotal = data.activeTotal;
			this.activityStatusCounts = data.statusCounts;
			this.activityAttentionCount = data.attentionCount;
			this.activityNextCursor = data.nextCursor;
			this.activityHasMore = Boolean(data.nextCursor);
			this.activityLoaded = true;
			this.activityLastSyncedAt = Date.now();
			if (this.activityCountsPending) this.queueActivityCountsRefresh();
		} catch (error) {
			if (request !== this.activityRequest) return;
			const message = apiErrorMessage(error, 'Could not load recent activity.');
			if (hasRows) this.activityRefreshError = message;
			else this.activityError = message;
		} finally {
			if (request === this.activityRequest) {
				this.activityLoading = false;
				this.activityRefreshing = false;
			}
		}
	}

	async setActivitySearch(search: string): Promise<void> {
		await this.setActivityFilters({ search });
	}

	async setActivityKind(kind: UploadKind | 'all'): Promise<void> {
		await this.setActivityFilters({ kind });
	}

	async setActivityFilters(patch: ActivityFilterPatch): Promise<void> {
		if (patch.search !== undefined) this.activitySearch = patch.search;
		if (patch.kind !== undefined) this.activityKind = patch.kind;
		if (patch.status !== undefined) this.activityStatus = patch.status;
		if (patch.scanStatus !== undefined) this.activityScanStatus = patch.scanStatus;
		if (patch.source !== undefined) this.activitySource = patch.source;
		if (patch.failureCode !== undefined) this.activityFailureCode = patch.failureCode;
		if (patch.owner !== undefined) this.activityOwner = patch.owner;
		if (patch.from !== undefined) this.activityFrom = patch.from;
		if (patch.to !== undefined) this.activityTo = patch.to;
		if (patch.attention !== undefined) this.activityAttention = patch.attention;
		if (patch.deleted !== undefined) this.activityDeleted = patch.deleted;
		await this.loadActivity(true);
	}

	async resetActivityFilters(): Promise<void> {
		this.activitySearch = '';
		this.activityKind = 'all';
		this.activityStatus = 'all';
		this.activityScanStatus = 'all';
		this.activitySource = 'all';
		this.activityFailureCode = 'all';
		this.activityOwner = '';
		this.activityFrom = '';
		this.activityTo = '';
		this.activityAttention = false;
		this.activityDeleted = 'active';
		await this.loadActivity(true);
	}

	applyActivityQuery(params: URLSearchParams): void {
		const kind = params.get('kind');
		const status = params.get('status');
		const scanStatus = params.get('scanStatus');
		const source = params.get('source');
		const deleted = params.get('deleted');
		this.activitySearch = params.get('search')?.trim() ?? '';
		this.activityKind =
			kind === 'image' || kind === 'file' || kind === 'text' || kind === 'link' ? kind : 'all';
		this.activityStatus =
			status === 'processing' ||
			status === 'ready' ||
			status === 'failed' ||
			status === 'quarantined'
				? status
				: 'all';
		this.activityScanStatus =
			scanStatus === 'unscanned' || scanStatus === 'clean' || scanStatus === 'infected'
				? scanStatus
				: 'all';
		this.activitySource =
			source === 'web' || source === 'sharex' || source === 'xerahs' || source === 'api'
				? source
				: 'all';
		const failureCode = params.get('failureCode');
		this.activityFailureCode = UPLOAD_FAILURE_CODES.includes(failureCode as UploadFailureCode)
			? (failureCode as UploadFailureCode)
			: 'all';
		this.activityOwner = params.get('owner')?.trim() ?? '';
		this.activityFrom = params.get('from') ?? '';
		this.activityTo = params.get('to') ?? '';
		this.activityAttention = params.get('attention') === '1';
		this.activityDeleted = deleted === 'trash' || deleted === 'all' ? deleted : 'active';
	}

	async loadMoreActivity(): Promise<void> {
		if (this.activityLoadingMore || !this.activityNextCursor) return;
		const request = this.activityRequest;
		this.activityLoadingMore = true;
		this.activityMoreError = null;
		try {
			const { data, error } = await getApi().api.admin.activity.get({
				query: this.activityQuery(this.activityNextCursor),
			});
			if (request !== this.activityRequest) return;
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not load more activity.'));
			const known = new Set(this.activity.map((upload) => upload.id));
			this.activity = [...this.activity, ...data.uploads.filter((upload) => !known.has(upload.id))];
			this.activityTotal = data.total;
			this.activityActiveTotal = data.activeTotal;
			this.activityStatusCounts = data.statusCounts;
			this.activityAttentionCount = data.attentionCount;
			this.activityNextCursor = data.nextCursor;
			this.activityHasMore = Boolean(data.nextCursor);
			this.activityLastSyncedAt = Date.now();
		} catch (error) {
			if (request !== this.activityRequest) return;
			this.activityMoreError = apiErrorMessage(error, 'Could not load more activity.');
		} finally {
			this.activityLoadingMore = false;
		}
	}

	async exportActivityRows(): Promise<AdminActivityDTO[]> {
		const rows: AdminActivityDTO[] = [];
		const seen = new Set<string>();
		let cursor: string | undefined;
		for (let page = 0; page < 200; page += 1) {
			const { data, error } = await getApi().api.admin.activity.get({
				query: this.activityQuery(cursor),
			});
			if (error || !data) {
				throw new Error(apiErrorMessage(error, 'Could not load activity for export.'));
			}
			for (const upload of data.uploads) {
				if (seen.has(upload.id)) continue;
				seen.add(upload.id);
				rows.push(upload);
			}
			if (!data.nextCursor) return rows;
			cursor = data.nextCursor;
		}
		throw new Error('Too many matching uploads to export. Narrow the filters and try again.');
	}

	async loadSystem(force = false): Promise<void> {
		if (this.systemLoading) return;
		if (this.systemLoaded && !force) return;
		this.systemLoading = true;
		this.systemError = null;
		try {
			const { data, error } = await getApi().api.admin.system.get();
			if (error || !data) {
				throw new Error(apiErrorMessage(error, 'Could not load system health.'));
			}
			this.system = data;
			this.systemLoaded = true;
		} catch (error) {
			this.systemError = apiErrorMessage(error, 'Could not load system health.');
		} finally {
			this.systemLoading = false;
		}
	}

	async resync(): Promise<void> {
		const work: Promise<void>[] = [this.load(true)];
		if (this.invitationsLoaded) work.push(this.loadInvitations(true));
		if (this.activityLoaded) work.push(this.loadActivity(true));
		if (this.systemLoaded) work.push(this.loadSystem(true));
		await Promise.all(work);
	}

	upsert(user: AdminUserDTO): void {
		const index = this.users.findIndex((item) => item.id === user.id);
		if (index >= 0) this.users[index] = user;
		else this.users = [user, ...this.users];
	}

	remove(id: string): void {
		this.users = this.users.filter((user) => user.id !== id);
	}

	upsertInvitation(invitation: InvitationDTO): void {
		const index = this.invitations.findIndex((item) => item.id === invitation.id);
		if (index >= 0) this.invitations[index] = invitation;
		else this.invitations = [invitation, ...this.invitations];
	}

	removeActivity(id: string): void {
		const index = this.activity.findIndex((item) => item.id === id);
		if (index < 0) return;
		this.activity = this.activity.filter((item) => item.id !== id);
		this.activityTotal = Math.max(0, this.activityTotal - 1);
		this.activityHasMore = Boolean(this.activityNextCursor);
	}

	private tombstoneActivity(id: string): void {
		this.activityTombstones.set(id, Date.now());
		if (this.activityTombstones.size > 500) {
			const oldest = this.activityTombstones.keys().next().value;
			if (oldest) this.activityTombstones.delete(oldest);
		}
	}

	private scheduleActivityCountsRefresh(): void {
		this.activityCountsPending = true;
		if (!this.activityLoaded) return;
		this.queueActivityCountsRefresh();
	}

	private queueActivityCountsRefresh(): void {
		if (this.activityCountsTimer) clearTimeout(this.activityCountsTimer);
		this.activityCountsTimer = setTimeout(() => {
			this.activityCountsTimer = null;
			void this.refreshActivityCounts();
		}, 250);
	}

	/** Keep facet counts current after realtime changes without reloading the visible page. */
	async refreshActivityCounts(): Promise<void> {
		if (!this.activityLoaded) return;
		const request = this.activityRequest;
		const countsRequest = ++this.activityCountsRequest;
		try {
			const { data, error } = await getApi().api.admin.activity.counts.get({
				query: this.activityCountsQuery(),
			});
			if (countsRequest !== this.activityCountsRequest || request !== this.activityRequest) return;
			if (error || !data) return;
			this.activityTotal = data.total;
			this.activityActiveTotal = data.activeTotal;
			this.activityStatusCounts = data.statusCounts;
			this.activityAttentionCount = data.attentionCount;
			this.activityLastSyncedAt = Date.now();
			this.activityCountsPending = false;
		} catch {
			// Background count refresh: keep the last known counts for the next event or refresh.
		}
	}

	private activityQuery(cursor?: string) {
		return {
			limit: this.activityLimit,
			...(cursor ? { cursor } : {}),
			...(this.activitySearch.trim() ? { search: this.activitySearch.trim() } : {}),
			...(this.activityKind !== 'all' ? { kind: this.activityKind } : {}),
			...(this.activityStatus !== 'all' ? { status: this.activityStatus } : {}),
			...(this.activityScanStatus !== 'all' ? { scanStatus: this.activityScanStatus } : {}),
			...(this.activitySource !== 'all' ? { source: this.activitySource } : {}),
			...(this.activityFailureCode !== 'all' ? { failureCode: this.activityFailureCode } : {}),
			...(this.activityOwner.trim() ? { owner: this.activityOwner.trim() } : {}),
			...(this.activityFrom ? { from: this.activityFrom } : {}),
			...(this.activityTo ? { to: this.activityTo } : {}),
			...(this.activityFrom || this.activityTo ? { tzOffset: this.activityTzOffset } : {}),
			...(this.activityAttention ? { attention: true } : {}),
			...(this.activityDeleted !== 'active' ? { deleted: this.activityDeleted } : {}),
		};
	}

	private activityCountsQuery() {
		return this.activityQuery();
	}

	private activityFromUpload(
		upload: UploadDTO,
		overrides: Partial<AdminActivityDTO> = {},
	): AdminActivityDTO {
		const existing = this.activity.find((item) => item.id === upload.id);
		return {
			id: upload.id,
			shortId: upload.shortId,
			userId: upload.userId ?? existing?.userId ?? '',
			username:
				this.users.find((user) => user.id === upload.userId)?.username ??
				existing?.username ??
				'Unknown',
			kind: upload.kind,
			name: upload.name,
			originalName: upload.originalName,
			mimeType: upload.mimeType,
			sizeBytes: upload.sizeBytes,
			views: upload.views,
			downloads: upload.downloads,
			maxDownloads: upload.maxDownloads,
			status: upload.status,
			scanStatus: upload.scanStatus,
			statusReason: upload.statusReason,
			failureCode: upload.failureCode,
			retainedUntil: upload.retainedUntil ?? existing?.retainedUntil ?? null,
			source: upload.source,
			folderId: upload.folderId,
			folderName: existing?.folderName ?? null,
			passwordProtected: upload.passwordProtected,
			expiresAt: upload.expiresAt,
			deletedAt: upload.deletedAt,
			createdAt: upload.createdAt,
			updatedAt: upload.updatedAt,
			...overrides,
		};
	}

	private activityMatches(upload: AdminActivityDTO): boolean {
		if (this.activityKind !== 'all' && upload.kind !== this.activityKind) return false;
		if (this.activityStatus !== 'all' && upload.status !== this.activityStatus) return false;
		if (this.activityScanStatus !== 'all' && upload.scanStatus !== this.activityScanStatus)
			return false;
		if (this.activitySource !== 'all' && upload.source !== this.activitySource) return false;
		if (this.activityFailureCode !== 'all' && upload.failureCode !== this.activityFailureCode)
			return false;
		if (
			this.activityAttention &&
			upload.status !== 'failed' &&
			upload.status !== 'quarantined' &&
			!(upload.status === 'ready' && upload.scanStatus === 'unscanned')
		)
			return false;
		if (this.activityDeleted === 'active' && upload.deletedAt !== null) return false;
		if (this.activityDeleted === 'trash' && upload.deletedAt === null) return false;
		if (
			this.activityOwner.trim() &&
			!upload.username.toLowerCase().includes(this.activityOwner.trim().toLowerCase())
		)
			return false;
		const created = Date.parse(upload.createdAt);
		if (this.activityFrom) {
			const from = Date.parse(`${this.activityFrom}T00:00:00.000Z`);
			if (!Number.isNaN(from) && !Number.isNaN(created) && created < from) return false;
		}
		if (this.activityTo) {
			const to = Date.parse(`${this.activityTo}T23:59:59.999Z`);
			if (!Number.isNaN(to) && !Number.isNaN(created) && created > to) return false;
		}
		const search = this.activitySearch.trim().toLowerCase();
		if (
			search &&
			!`${upload.name} ${upload.originalName} ${upload.shortId} ${upload.username}`
				.toLowerCase()
				.includes(search)
		)
			return false;
		return true;
	}

	private upsertActivity(upload: UploadDTO, overrides: Partial<AdminActivityDTO> = {}): void {
		if (!this.activityLoaded) return;
		const row = this.activityFromUpload(upload, overrides);
		const index = this.activity.findIndex((item) => item.id === row.id);
		const incomingUpdatedAt = Date.parse(row.updatedAt);
		const tombstone = this.activityTombstones.get(row.id);
		if (Number.isFinite(incomingUpdatedAt) && tombstone !== undefined) {
			if (incomingUpdatedAt <= tombstone) return;
			this.activityTombstones.delete(row.id);
		}
		if (index >= 0) {
			const currentUpdatedAt = Date.parse(this.activity[index]!.updatedAt);
			if (
				Number.isFinite(incomingUpdatedAt) &&
				Number.isFinite(currentUpdatedAt) &&
				incomingUpdatedAt < currentUpdatedAt
			) {
				return;
			}
		}
		if (!this.activityMatches(row)) {
			if (index >= 0) this.removeActivity(row.id);
			return;
		}
		if (index >= 0) {
			this.activity[index] = row;
			return;
		}
		this.activity = [row, ...this.activity].sort(
			(a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
		);
		this.activityTotal += 1;
		this.activityHasMore = Boolean(this.activityNextCursor);
	}

	private setActivityViews(id: string, views: number): void {
		const index = this.activity.findIndex((item) => item.id === id);
		if (index >= 0) this.activity[index] = { ...this.activity[index]!, views };
	}

	private markActivityFailed(payload: {
		id: string;
		statusReason: string;
		failureCode: string | null;
		updatedAt: string;
	}): void {
		const index = this.activity.findIndex((item) => item.id === payload.id);
		if (index < 0) {
			if (this.activityLoaded) void this.loadActivity(true);
			return;
		}
		const current = this.activity[index]!;
		if (Date.parse(payload.updatedAt) < Date.parse(current.updatedAt)) return;
		const row: AdminActivityDTO = {
			...current,
			status: 'failed',
			statusReason: payload.statusReason,
			failureCode: (payload.failureCode ?? 'processing_failed') as UploadFailureCode,
			updatedAt: payload.updatedAt,
			// A retained retry source still occupies quota; only clear the size
			// when the row no longer has a recoverable source.
			sizeBytes: current.retainedUntil ? current.sizeBytes : 0,
		};
		if (!this.activityMatches(row)) {
			this.removeActivity(payload.id);
			this.scheduleActivityCountsRefresh();
			return;
		}
		this.activity[index] = row;
		this.scheduleActivityCountsRefresh();
	}
}

export const admin = new AdminStore();
