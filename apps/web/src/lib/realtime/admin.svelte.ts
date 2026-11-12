import type {
	AdminActivityDTO,
	AdminSystemDTO,
	AdminUserDTO,
	InvitationDTO,
	SystemStats,
	UploadKind,
} from '@kuva/shared';
import { apiErrorMessage, getApi } from '../api';
import { toasts } from '../toasts.svelte';
import type { RealtimeClient } from './client.svelte';

class AdminStore {
	users = $state<AdminUserDTO[]>([]);
	stats = $state<SystemStats | null>(null);
	invitations = $state<InvitationDTO[]>([]);
	activity = $state<AdminActivityDTO[]>([]);
	activityTotal = $state(0);
	activitySearch = $state('');
	activityKind = $state<UploadKind | 'all'>('all');
	activityOffset = $state(0);
	activityHasMore = $state(false);
	private activityLimit = 50;
	system = $state<AdminSystemDTO | null>(null);
	loading = $state(false);
	loaded = $state(false);
	invitationsLoading = $state(false);
	invitationsLoaded = $state(false);
	activityLoading = $state(false);
	activityLoaded = $state(false);
	systemLoading = $state(false);
	systemLoaded = $state(false);
	error = $state<string | null>(null);
	invitationsError = $state<string | null>(null);
	activityError = $state<string | null>(null);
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
					case 'upload.quarantined':
						toasts.error(
							'Upload quarantined',
							`${event.payload.username}: ${event.payload.upload.name} · ${event.payload.reason}`,
						);
						if (this.activityLoaded) void this.loadActivity(true);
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
		if (this.activityLoading) return;
		if (this.activityLoaded && !force) return;
		if (force) this.activityOffset = 0;
		this.activityLoading = true;
		this.activityError = null;
		try {
			const { data, error } = await getApi().api.admin.activity.get({
				query: {
					limit: this.activityLimit,
					offset: this.activityOffset,
					...(this.activitySearch.trim() ? { search: this.activitySearch.trim() } : {}),
					...(this.activityKind !== 'all' ? { kind: this.activityKind } : {}),
				},
			});
			if (error || !data) {
				throw new Error(apiErrorMessage(error, 'Could not load recent activity.'));
			}
			this.activity = data.uploads;
			this.activityTotal = data.total;
			this.activityHasMore = data.uploads.length < data.total;
			this.activityLoaded = true;
		} catch (error) {
			this.activityError = apiErrorMessage(error, 'Could not load recent activity.');
		} finally {
			this.activityLoading = false;
		}
	}

	async setActivitySearch(search: string): Promise<void> {
		this.activitySearch = search;
		await this.loadActivity(true);
	}

	async setActivityKind(kind: UploadKind | 'all'): Promise<void> {
		this.activityKind = kind;
		await this.loadActivity(true);
	}

	async loadMoreActivity(): Promise<void> {
		if (this.activityLoading || !this.activityHasMore) return;
		this.activityOffset += this.activityLimit;
		this.activityLoading = true;
		try {
			const { data, error } = await getApi().api.admin.activity.get({
				query: {
					limit: this.activityLimit,
					offset: this.activityOffset,
					...(this.activitySearch.trim() ? { search: this.activitySearch.trim() } : {}),
					...(this.activityKind !== 'all' ? { kind: this.activityKind } : {}),
				},
			});
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not load more activity.'));
			this.activity = [...this.activity, ...data.uploads];
			this.activityTotal = data.total;
			this.activityHasMore = this.activity.length < data.total;
		} catch (error) {
			this.activityError = apiErrorMessage(error, 'Could not load more activity.');
		} finally {
			this.activityLoading = false;
		}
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
}

export const admin = new AdminStore();
