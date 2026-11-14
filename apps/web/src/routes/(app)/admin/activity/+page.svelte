<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		AlertTriangle,
		Copy,
		Download,
		ExternalLink,
		Eye,
		FilterX,
		RefreshCw,
		RotateCcw,
		Search,
		ShieldAlert,
		ShieldCheck,
		Trash2,
		Upload,
		X,
	} from '@lucide/svelte';
	import type {
		AdminActivityDTO,
		AdminUploadEvent,
		AuditEventDTO,
		UploadFailureCode,
		UploadKind,
		UploadStatus,
		VirusScanStatus,
	} from '@kuva/shared';
	import {
		AUDIT_ACTION_LABELS,
		UPLOAD_FAILURE_CODES,
		UPLOAD_FAILURE_CODE_LABELS,
		UPLOAD_KINDS,
		UPLOAD_LIFECYCLE_EVENT_LABELS,
		UPLOAD_SOURCES,
		UPLOAD_SOURCE_LABELS,
		UPLOAD_STATUSES,
		formatBytes,
		relativeTime,
	} from '@kuva/shared';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import { uploadKindMeta, uploadStatusMeta } from '#lib/admin-meta.ts';
	import Button from '#lib/components/Button.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { admin } from '#lib/realtime/admin.svelte.ts';
	import { realtime } from '#lib/realtime/client.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { cn, copyText } from '#lib/utils.ts';

	type KindFilter = 'all' | UploadKind;
	type ActivityAction = 'trash' | 'restore' | 'delete';
	type BulkAction = 'trash' | 'restore' | 'delete';
	type ActivityPreset = 'all' | 'attention' | 'failed' | 'quarantined' | 'trash';

	const filters: Array<{ id: KindFilter; label: string }> = [
		{ id: 'all', label: 'All' },
		...UPLOAD_KINDS.map((kind) => ({ id: kind, label: uploadKindMeta[kind].label })),
	];
	const scanMeta: Record<
		VirusScanStatus,
		{ label: string; chipClass: string; description: string }
	> = {
		clean: {
			label: 'Clean',
			chipClass: 'border-green/20 bg-green/[0.06] text-green',
			description: 'The virus scanner found no threats.',
		},
		unscanned: {
			label: 'Unscanned',
			chipClass: 'border-yellow/20 bg-yellow/[0.06] text-yellow',
			description: 'This upload was stored without a completed virus scan.',
		},
		infected: {
			label: 'Infected',
			chipClass: 'border-red/25 bg-red/[0.07] text-red',
			description: 'The virus scanner flagged this upload.',
		},
	};
	let selected = $state<AdminActivityDTO | null>(null);
	let auditEvents = $state<AuditEventDTO[]>([]);
	let lifecycleEvents = $state<AdminUploadEvent[]>([]);
	let auditLoading = $state(false);
	let lifecycleLoading = $state(false);
	let auditError = $state('');
	let lifecycleError = $state('');
	let actionLoading = $state<ActivityAction | null>(null);
	let rescanLoading = $state(false);
	let retryLoading = $state(false);
	let exportLoading = $state(false);
	let confirmAction = $state<'trash' | 'restore' | 'delete' | null>(null);
	let selectedIds = $state<string[]>([]);
	let bulkAction = $state<BulkAction | null>(null);
	let bulkLoading = $state<BulkAction | null>(null);
	let lastUrlSearch: string | null = null;
	let lastFallbackAt = 0;
	let previousRealtimeStatus = realtime.status;
	let currentOrigin = $state('');
	const filtered = $derived(admin.activity);
	const selectedCount = $derived(selectedIds.length);
	const allVisibleSelected = $derived(
		filtered.length > 0 && filtered.every((upload) => selectedIds.includes(upload.id)),
	);
	const selectedRows = $derived(
		selectedIds
			.map((id) => admin.activity.find((upload) => upload.id === id))
			.filter((upload): upload is AdminActivityDTO => Boolean(upload)),
	);
	const selectedTrashed = $derived(
		selectedRows.length > 0 && selectedRows.every((upload) => upload.deletedAt !== null),
	);
	const selectedActive = $derived(
		selectedRows.length > 0 && selectedRows.every((upload) => upload.deletedAt === null),
	);
	const realtimeLabel = $derived(
		realtime.status === 'connected'
			? 'Live'
			: realtime.status === 'reconnecting'
				? 'Reconnecting'
				: 'Offline',
	);
	const syncLabel = $derived(
		admin.activityLastSyncedAt > 0
			? relativeTime(new Date(admin.activityLastSyncedAt).toISOString())
			: 'not yet',
	);
	const selectedDetail = $derived.by(() => {
		const current = selected;
		return current ? (admin.activity.find((upload) => upload.id === current.id) ?? current) : null;
	});
	const selectedRetryable = $derived(
		selectedDetail !== null &&
			selectedDetail.deletedAt === null &&
			(selectedDetail.status === 'failed' || selectedDetail.status === 'quarantined') &&
			(selectedDetail.kind === 'image' || selectedDetail.kind === 'file') &&
			!selectedDetail.passwordProtected &&
			selectedDetail.retainedUntil !== null,
	);
	const hasFilters = $derived(
		admin.activitySearch.trim() !== '' ||
			admin.activityKind !== 'all' ||
			admin.activityStatus !== 'all' ||
			admin.activityScanStatus !== 'all' ||
			admin.activitySource !== 'all' ||
			admin.activityFailureCode !== 'all' ||
			admin.activityOwner.trim() !== '' ||
			admin.activityFrom !== '' ||
			admin.activityTo !== '' ||
			admin.activityAttention ||
			admin.activityDeleted !== 'active',
	);
	const hasAudit = $derived(auditEvents.length > 0);
	function statusCount(status: UploadStatus): number {
		return admin.activityStatusCounts.find((item) => item.status === status)?.count ?? 0;
	}

	async function applyFilters(): Promise<void> {
		await syncUrl();
		await admin.loadActivity(true);
		selectedIds = [];
	}

	async function toggleAttention(): Promise<void> {
		admin.activityAttention = !admin.activityAttention;
		if (admin.activityAttention) admin.activityStatus = 'all';
		await applyFilters();
	}

	async function setStatus(status: UploadStatus | 'all'): Promise<void> {
		admin.activityStatus = status;
		admin.activityAttention = false;
		await applyFilters();
	}

	async function setFailureCode(code: UploadFailureCode | 'all'): Promise<void> {
		admin.activityFailureCode = code;
		await applyFilters();
	}

	async function applyPreset(preset: ActivityPreset): Promise<void> {
		admin.activitySearch = '';
		admin.activityKind = 'all';
		admin.activityScanStatus = 'all';
		admin.activitySource = 'all';
		admin.activityFailureCode = 'all';
		admin.activityOwner = '';
		admin.activityFrom = '';
		admin.activityTo = '';
		admin.activityStatus = 'all';
		admin.activityAttention = false;
		admin.activityDeleted = 'active';
		if (preset === 'attention') admin.activityAttention = true;
		if (preset === 'failed') admin.activityStatus = 'failed';
		if (preset === 'quarantined') admin.activityStatus = 'quarantined';
		if (preset === 'trash') admin.activityDeleted = 'trash';
		await applyFilters();
	}

	async function clearFilters(): Promise<void> {
		admin.activitySearch = '';
		admin.activityKind = 'all';
		admin.activityStatus = 'all';
		admin.activityScanStatus = 'all';
		admin.activitySource = 'all';
		admin.activityFailureCode = 'all';
		admin.activityOwner = '';
		admin.activityFrom = '';
		admin.activityTo = '';
		admin.activityAttention = false;
		admin.activityDeleted = 'active';
		await applyFilters();
	}

	async function syncUrl(): Promise<void> {
		const params = new SvelteURLSearchParams();
		if (admin.activitySearch.trim()) params.set('search', admin.activitySearch.trim());
		if (admin.activityKind !== 'all') params.set('kind', admin.activityKind);
		if (admin.activityStatus !== 'all') params.set('status', admin.activityStatus);
		if (admin.activityScanStatus !== 'all') params.set('scanStatus', admin.activityScanStatus);
		if (admin.activitySource !== 'all') params.set('source', admin.activitySource);
		if (admin.activityFailureCode !== 'all') params.set('failureCode', admin.activityFailureCode);
		if (admin.activityOwner.trim()) params.set('owner', admin.activityOwner.trim());
		if (admin.activityFrom) params.set('from', admin.activityFrom);
		if (admin.activityTo) params.set('to', admin.activityTo);
		if (admin.activityAttention) params.set('attention', '1');
		if (admin.activityDeleted !== 'active') params.set('deleted', admin.activityDeleted);
		const query = params.toString();
		if (query === (lastUrlSearch ?? '')) return;
		lastUrlSearch = query;
		await goto(`${page.url.pathname}${query ? `?${query}` : ''}`, {
			replaceState: true,
		});
	}

	function buildPublicUrl(upload: AdminActivityDTO): string {
		const prefix =
			upload.kind === 'image'
				? 'i'
				: upload.kind === 'file'
					? 'f'
					: upload.kind === 'text'
						? 'p'
						: 'l';
		return `${currentOrigin}/${prefix}/${upload.shortId}`;
	}

	async function openDetail(upload: AdminActivityDTO): Promise<void> {
		selected = upload;
		auditEvents = [];
		lifecycleEvents = [];
		auditError = '';
		lifecycleError = '';
		auditLoading = true;
		lifecycleLoading = true;
		await Promise.all([loadAudit(upload.id), loadLifecycle(upload.id)]);
	}

	async function loadAudit(uploadId: string): Promise<void> {
		try {
			const { data, error } = await getApi().api.admin.audit.get({
				query: { targetId: uploadId, limit: 100 },
			});
			if (selected?.id !== uploadId) return;
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not load audit history.'));
			auditEvents = data.events;
		} catch (error) {
			if (selected?.id === uploadId) {
				auditError = apiErrorMessage(error, 'Could not load audit history.');
			}
		} finally {
			if (selected?.id === uploadId) auditLoading = false;
		}
	}

	async function loadLifecycle(uploadId: string): Promise<void> {
		try {
			const { data, error } = await getApi().api.admin.activity({ id: uploadId }).events.get();
			if (selected?.id !== uploadId) return;
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not load status history.'));
			lifecycleEvents = data.events;
		} catch (error) {
			if (selected?.id === uploadId) {
				lifecycleError = apiErrorMessage(error, 'Could not load status history.');
			}
		} finally {
			if (selected?.id === uploadId) lifecycleLoading = false;
		}
	}

	function closeDetail(): void {
		selected = null;
		confirmAction = null;
	}

	async function retrySelected(): Promise<void> {
		const target = selectedDetail;
		if (!target || retryLoading) return;
		retryLoading = true;
		try {
			const { data, error } = await getApi().api.admin.activity({ id: target.id }).retry.post();
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not retry the upload.'));
			await Promise.all([admin.loadActivity(true), loadLifecycle(target.id), loadAudit(target.id)]);
			const current = admin.activity.find((upload) => upload.id === target.id);
			selected = current ?? {
				...target,
				status: data.upload.status,
				scanStatus: data.upload.scanStatus,
				statusReason: data.upload.statusReason,
				failureCode: data.upload.failureCode,
				retainedUntil: data.upload.retainedUntil,
				sizeBytes: data.upload.sizeBytes,
				updatedAt: data.upload.updatedAt,
			};
			if (data.released) {
				toasts.success('Source released', data.message);
			} else {
				toasts.info('Source not released', data.message);
			}
		} catch (error) {
			toasts.error('Could not retry upload', apiErrorMessage(error, 'Please try again.'));
			await Promise.all([admin.loadActivity(true), loadLifecycle(target.id), loadAudit(target.id)]);
		} finally {
			retryLoading = false;
		}
	}

	async function rescanSelected(): Promise<void> {
		const target = selectedDetail;
		if (!target || rescanLoading) return;
		rescanLoading = true;
		try {
			const { data, error } = await getApi().api.admin.activity({ id: target.id }).rescan.post();
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not rescan the upload.'));
			await Promise.all([admin.loadActivity(true), loadLifecycle(target.id), loadAudit(target.id)]);
			const current = admin.activity.find((upload) => upload.id === target.id);
			selected = current ?? {
				...target,
				status: data.upload.status,
				scanStatus: data.upload.scanStatus,
				statusReason: data.upload.statusReason,
				failureCode: data.upload.failureCode,
				sizeBytes: data.upload.sizeBytes,
				updatedAt: data.upload.updatedAt,
			};
			toasts.success(
				data.quarantined ? 'Upload quarantined' : 'Scan complete',
				data.quarantined
					? 'The rescan found a threat and quarantined the upload.'
					: 'The upload was scanned and is clean.',
			);
		} catch (error) {
			toasts.error('Could not rescan upload', apiErrorMessage(error, 'Please try again.'));
		} finally {
			rescanLoading = false;
		}
	}

	function toggleSelection(id: string): void {
		selectedIds = selectedIds.includes(id)
			? selectedIds.filter((item) => item !== id)
			: [...selectedIds, id];
	}

	function toggleAllVisible(): void {
		selectedIds = allVisibleSelected ? [] : filtered.map((upload) => upload.id);
	}

	async function runBulk(): Promise<void> {
		const action = bulkAction;
		if (!action || selectedIds.length === 0 || bulkLoading) return;
		bulkLoading = action;
		try {
			const ids = [...selectedIds];
			const { error } =
				action === 'trash'
					? await getApi().api.admin.activity.bulk.trash.post({ ids })
					: action === 'restore'
						? await getApi().api.admin.activity.bulk.restore.post({ ids })
						: await getApi().api.admin.activity.bulk.delete.post({ ids });
			if (error) throw new Error(apiErrorMessage(error, 'Could not update the selected uploads.'));
			toasts.success(
				action === 'trash'
					? 'Moved to trash'
					: action === 'restore'
						? 'Uploads restored'
						: 'Uploads deleted',
				`${ids.length} ${ids.length === 1 ? 'upload' : 'uploads'} updated.`,
			);
			selectedIds = [];
			bulkAction = null;
			await admin.loadActivity(true);
		} catch (error) {
			toasts.error('Bulk action failed', apiErrorMessage(error, 'Please try again.'));
		} finally {
			bulkLoading = null;
		}
	}

	async function exportActivity(): Promise<void> {
		if (exportLoading) return;
		exportLoading = true;
		try {
			const uploads = await admin.exportActivityRows();
			const payload = JSON.stringify(
				{
					exportedAt: new Date().toISOString(),
					view: 'admin-activity',
					total: uploads.length,
					uploads,
				},
				null,
				2,
			);
			const blob = new Blob([payload], { type: 'application/json' });
			const url = URL.createObjectURL(blob);
			const link = document.createElement('a');
			link.href = url;
			link.download = `kuva-activity-${new Date().toISOString().slice(0, 10)}.json`;
			link.click();
			URL.revokeObjectURL(url);
		} catch (error) {
			toasts.error('Could not export activity', apiErrorMessage(error, 'Please try again.'));
		} finally {
			exportLoading = false;
		}
	}

	async function copyLink(upload: AdminActivityDTO): Promise<void> {
		try {
			await copyText(buildPublicUrl(upload));
			toasts.success('Link copied', 'The public share link is on your clipboard.');
		} catch {
			toasts.error('Could not copy link', 'Copy the value from the detail panel.');
		}
	}

	async function runConfirmedAction(): Promise<void> {
		const target = selected;
		const action = confirmAction;
		if (!target || !action) return;
		actionLoading = action;
		try {
			const api = getApi().api.admin.activity({ id: target.id });
			if (action === 'trash') {
				const { error } = await api.trash.post();
				if (error) throw new Error(apiErrorMessage(error, 'Could not move the upload to trash.'));
				toasts.success('Moved to trash', `${target.name} can be restored from Trash.`);
			} else if (action === 'restore') {
				const { error } = await api.restore.post();
				if (error) throw new Error(apiErrorMessage(error, 'Could not restore the upload.'));
				toasts.success('Upload restored', `${target.name} is active again.`);
			} else {
				const { error } = await api.delete();
				if (error) throw new Error(apiErrorMessage(error, 'Could not delete the upload.'));
				toasts.success('Upload deleted', `${target.name} was permanently deleted.`);
			}
			confirmAction = null;
			selected = null;
			await admin.loadActivity(true);
		} catch (error) {
			toasts.error('Could not update upload', apiErrorMessage(error, 'Please try again.'));
		} finally {
			actionLoading = null;
		}
	}

	function confirmLabel(): string {
		return confirmAction === 'delete' ? 'Delete permanently' : 'Move to trash';
	}

	function confirmDescription(): string {
		if (!selectedDetail) return '';
		return confirmAction === 'delete'
			? `${selectedDetail.name} will be permanently removed, including its files and share links.`
			: `${selectedDetail.name} will be moved to the owner's trash and can be restored later.`;
	}

	onMount(() => {
		currentOrigin = window.location.origin;
		const timer = setInterval(() => {
			if (document.visibilityState !== 'visible') return;
			void admin.refreshActivityCounts();
			if (realtime.status !== 'connected' && Date.now() - lastFallbackAt > 60_000) {
				lastFallbackAt = Date.now();
				void admin.loadActivity(true);
			}
		}, 20_000);
		const onVisibility = () => {
			if (document.visibilityState === 'visible') void admin.refreshActivityCounts();
		};
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisibility);
		};
	});

	$effect(() => {
		const status = realtime.status;
		if (status === 'connected' && previousRealtimeStatus !== 'connected') {
			void admin.loadActivity(true);
		}
		previousRealtimeStatus = status;
	});

	$effect(() => {
		const visibleIds = new Set(admin.activity.map((upload) => upload.id));
		const next = selectedIds.filter((id) => visibleIds.has(id));
		if (next.length !== selectedIds.length) selectedIds = next;
	});

	$effect(() => {
		const search = page.url.search;
		if (lastUrlSearch !== null && search === lastUrlSearch) return;
		lastUrlSearch = search;
		admin.applyActivityQuery(new SvelteURLSearchParams(search));
		void admin.loadActivity(true);
	});
</script>

<div>
	<div class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h2 class="text-[19px] font-semibold tracking-[-0.035em]">Activity</h2>
			<p class="text-subtext0 mt-1 text-[12px] leading-5">
				Showing {admin.activity.length} of {admin.activityTotal} matching uploads.
				{#if admin.activityDeleted !== 'trash'}
					<span class="text-overlay0"> · {admin.activityActiveTotal} not trashed</span>
				{/if}
			</p>
			<p class="text-overlay0 mt-1 flex flex-wrap items-center gap-1.5 text-[9px]">
				<span
					class={cn(
						'size-1.5 rounded-full',
						realtime.status === 'connected' ? 'bg-green' : 'bg-yellow',
					)}
				></span>
				{realtimeLabel} · synced {syncLabel}
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<button
				type="button"
				class={cn(
					'inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-[10.5px] font-semibold transition-colors',
					admin.activityAttention
						? 'border-yellow/30 bg-yellow/10 text-yellow'
						: 'text-subtext0 border-white/[0.08] bg-white/[0.025] hover:bg-white/[0.05]',
				)}
				aria-pressed={admin.activityAttention}
				onclick={() => void toggleAttention()}
			>
				<AlertTriangle class="size-3.5" aria-hidden="true" />
				Needs attention
				<span class="text-overlay0 tabular-nums">{admin.activityAttentionCount}</span>
			</button>
			<Button
				variant="secondary"
				size="sm"
				loading={exportLoading}
				onclick={() => void exportActivity()}
			>
				<Download class="size-3.5" aria-hidden="true" />
				Export
			</Button>
			<Button
				variant="secondary"
				size="sm"
				loading={admin.activityRefreshing}
				onclick={() => void admin.loadActivity(true)}
			>
				<RefreshCw class="size-3.5" aria-hidden="true" />
				Refresh
			</Button>
		</div>
	</div>

	<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
		<div
			class="segmented max-w-full overflow-x-auto"
			role="group"
			aria-label="Filter activity by type"
		>
			{#each filters as item (item.id)}
				<button
					type="button"
					class="segment"
					data-active={admin.activityKind === item.id}
					aria-pressed={admin.activityKind === item.id}
					onclick={() => {
						admin.activityKind = item.id;
						void applyFilters();
					}}
				>
					{item.label}
				</button>
			{/each}
		</div>
		<p class="text-overlay0 text-[10px] tabular-nums">
			{admin.activityTotal}
			{admin.activityKind === 'all'
				? 'uploads'
				: uploadKindMeta[admin.activityKind].label.toLowerCase()}
		</p>
	</div>

	<div class="mt-2 flex flex-wrap items-center gap-1.5">
		<span class="text-overlay0 mr-1 text-[9px] font-semibold tracking-[0.1em] uppercase">
			Presets
		</span>
		{#each [{ id: 'all', label: 'All active' }, { id: 'attention', label: 'Needs attention' }, { id: 'failed', label: 'Failed' }, { id: 'quarantined', label: 'Quarantined' }, { id: 'trash', label: 'Trash' }] as preset (preset.id)}
			<button
				type="button"
				class="border-surface1/50 bg-surface0/30 text-overlay0 hover:text-text rounded-full border px-2.5 py-1 text-[9px] font-medium transition-colors"
				onclick={() => void applyPreset(preset.id as ActivityPreset)}
			>
				{preset.label}
			</button>
		{/each}
	</div>

	<div
		class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.25fr)_repeat(4,minmax(0,0.75fr))]"
	>
		<div class="relative">
			<Search
				class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
				aria-hidden="true"
			/>
			<Input
				class="h-9 pl-9 text-[11px]"
				placeholder="Search uploads or owners…"
				aria-label="Search admin activity"
				bind:value={admin.activitySearch}
				onkeydown={(event) => event.key === 'Enter' && void applyFilters()}
			/>
		</div>
		<select
			class="border-surface1/50 bg-surface0/40 h-9 rounded-lg border px-2 text-[10.5px]"
			aria-label="Filter activity by status"
			value={admin.activityStatus}
			onchange={(event) => void setStatus(event.currentTarget.value as UploadStatus | 'all')}
		>
			<option value="all">All statuses</option>
			{#each UPLOAD_STATUSES as status (status)}
				<option value={status}>
					{uploadStatusMeta[status].label} ({statusCount(status)})
				</option>
			{/each}
		</select>
		<select
			class="border-surface1/50 bg-surface0/40 h-9 rounded-lg border px-2 text-[10.5px]"
			aria-label="Filter activity by scan status"
			bind:value={admin.activityScanStatus}
			onchange={() => void applyFilters()}
		>
			<option value="all">Any scan state</option>
			<option value="unscanned">Unscanned</option>
			<option value="clean">Clean</option>
			<option value="infected">Infected</option>
		</select>
		<select
			class="border-surface1/50 bg-surface0/40 h-9 rounded-lg border px-2 text-[10.5px]"
			aria-label="Filter activity by source"
			bind:value={admin.activitySource}
			onchange={() => void applyFilters()}
		>
			<option value="all">Any source</option>
			{#each UPLOAD_SOURCES as source (source)}
				<option value={source}>{UPLOAD_SOURCE_LABELS[source]}</option>
			{/each}
		</select>
		<select
			class="border-surface1/50 bg-surface0/40 h-9 rounded-lg border px-2 text-[10.5px]"
			aria-label="Filter activity by retention state"
			bind:value={admin.activityDeleted}
			onchange={() => void applyFilters()}
		>
			<option value="active">Active uploads</option>
			<option value="trash">Trash</option>
			<option value="all">Active and trash</option>
		</select>
	</div>

	<div
		class="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
	>
		<label class="text-overlay0 flex items-center gap-2 text-[10px]">
			<span class="shrink-0">Owner</span>
			<Input
				class="h-9 text-[11px]"
				placeholder="Any owner"
				list="activity-owners"
				bind:value={admin.activityOwner}
				onkeydown={(event) => event.key === 'Enter' && void applyFilters()}
			/>
			<datalist id="activity-owners">
				{#each admin.users as user (user.id)}
					<option value={user.username}></option>
				{/each}
			</datalist>
		</label>
		<label class="text-overlay0 flex items-center gap-2 text-[10px]">
			<span class="shrink-0">Failure</span>
			<select
				class="border-surface1/50 bg-surface0/40 h-9 min-w-0 flex-1 rounded-lg border px-2 text-[10.5px]"
				aria-label="Filter activity by failure reason"
				value={admin.activityFailureCode}
				onchange={(event) =>
					void setFailureCode(event.currentTarget.value as UploadFailureCode | 'all')}
			>
				<option value="all">Any failure</option>
				{#each UPLOAD_FAILURE_CODES as code (code)}
					<option value={code}>{UPLOAD_FAILURE_CODE_LABELS[code]}</option>
				{/each}
			</select>
		</label>
		<label class="text-overlay0 flex items-center gap-2 text-[10px]">
			<span class="shrink-0" title="Your local timezone"
				>From <span class="text-overlay0/70">local</span></span
			>
			<Input
				class="h-9 text-[11px]"
				type="date"
				bind:value={admin.activityFrom}
				onchange={() => void applyFilters()}
			/>
		</label>
		<label class="text-overlay0 flex items-center gap-2 text-[10px]">
			<span class="shrink-0" title="Your local timezone"
				>To <span class="text-overlay0/70">local</span></span
			>
			<Input
				class="h-9 text-[11px]"
				type="date"
				bind:value={admin.activityTo}
				onchange={() => void applyFilters()}
			/>
		</label>
		{#if hasFilters}
			<Button
				variant="ghost"
				size="sm"
				class="justify-self-start"
				onclick={() => void clearFilters()}
			>
				<FilterX class="size-3.5" aria-hidden="true" />
				Clear filters
			</Button>
		{/if}
	</div>

	{#if admin.activityRefreshError}
		<div
			class="border-red/15 bg-red/[0.045] mt-4 flex items-center justify-between gap-3 rounded-xl border px-3 py-2"
		>
			<p class="text-red text-[10.5px]">{admin.activityRefreshError}</p>
			<Button variant="ghost" size="sm" onclick={() => void admin.loadActivity(true)}>Retry</Button>
		</div>
	{/if}

	{#if selectedCount > 0}
		<div
			class="border-mauve/20 bg-mauve/[0.055] mt-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2"
		>
			<p class="text-subtext0 mr-auto text-[10.5px]">
				{selectedCount} selected
			</p>
			{#if selectedActive}
				<Button
					variant="secondary"
					size="sm"
					loading={bulkLoading === 'trash'}
					onclick={() => (bulkAction = 'trash')}
				>
					<Trash2 class="size-3.5" aria-hidden="true" />
					Move to trash
				</Button>
			{/if}
			{#if selectedTrashed}
				<Button
					variant="secondary"
					size="sm"
					loading={bulkLoading === 'restore'}
					onclick={() => (bulkAction = 'restore')}
				>
					<RotateCcw class="size-3.5" aria-hidden="true" />
					Restore
				</Button>
				<Button
					variant="danger"
					size="sm"
					loading={bulkLoading === 'delete'}
					onclick={() => (bulkAction = 'delete')}
				>
					<Trash2 class="size-3.5" aria-hidden="true" />
					Delete
				</Button>
			{/if}
			<button
				type="button"
				class="text-overlay0 hover:text-text rounded-md p-1.5"
				aria-label="Clear selection"
				onclick={() => (selectedIds = [])}
			>
				<X class="size-3.5" aria-hidden="true" />
			</button>
		</div>
	{/if}

	<div class="card mt-3 overflow-hidden">
		{#if admin.activityLoading}
			<div class="space-y-px">
				{#each Array(6) as _, index (index)}
					<div class="flex items-center gap-4 p-4">
						<div class="skeleton size-8 rounded-lg"></div>
						<div class="flex-1 space-y-2">
							<div class="skeleton h-3 w-36 rounded"></div>
							<div class="skeleton h-2.5 w-52 rounded"></div>
						</div>
						<div class="skeleton h-4 w-16 rounded"></div>
					</div>
				{/each}
			</div>
		{:else if admin.activityError}
			<div class="p-8 text-center">
				<p class="text-subtext0 text-xs">{admin.activityError}</p>
				<Button
					variant="secondary"
					size="sm"
					class="mt-3"
					onclick={() => void admin.loadActivity(true)}
				>
					Try again
				</Button>
			</div>
		{:else if filtered.length === 0}
			<div class="flex flex-col items-center px-6 py-14 text-center">
				<span
					class="border-lavender/15 bg-lavender/[0.055] text-lavender grid size-12 place-items-center rounded-2xl border"
				>
					<Upload class="size-5" aria-hidden="true" />
				</span>
				<p class="mt-4 text-[13px] font-semibold">
					{admin.activityTotal === 0 ? 'No uploads match this view' : 'No activity loaded'}
				</p>
				<p class="text-overlay0 mt-1.5 max-w-sm text-[10.5px] leading-5">
					{hasFilters
						? 'Try clearing a filter or widening the date range.'
						: 'Uploads from every member will appear here as they happen.'}
				</p>
			</div>
		{:else}
			<div class="relative hidden overflow-x-auto lg:block">
				<table class="w-full min-w-[1080px] border-collapse text-left">
					<thead>
						<tr
							class="text-overlay0 border-b border-white/[0.06] text-[9px] tracking-[0.12em] uppercase"
						>
							<th class="w-8 px-3 py-3">
								<input
									type="checkbox"
									class="accent-mauve size-3.5 cursor-pointer"
									checked={allVisibleSelected}
									aria-label="Select all visible uploads"
									onchange={toggleAllVisible}
								/>
							</th>
							<th class="px-4 py-3 font-semibold">Upload</th>
							<th class="px-4 py-3 font-semibold">Owner</th>
							<th class="px-4 py-3 font-semibold">Type</th>
							<th class="px-4 py-3 font-semibold">Size</th>
							<th class="px-4 py-3 font-semibold">Views</th>
							<th class="px-4 py-3 font-semibold">Source</th>
							<th class="px-4 py-3 font-semibold">Created</th>
							<th class="px-4 py-3 text-right font-semibold">
								<span class="sr-only">Actions</span>
							</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-white/[0.045]">
						{#each filtered as upload (upload.id)}
							{@const meta = uploadKindMeta[upload.kind]}
							{@const Icon = meta.icon}
							{@const scan = scanMeta[upload.scanStatus]}
							<tr class="text-[11.5px] transition-colors hover:bg-white/[0.028]">
								<td class="px-3 py-3">
									<input
										type="checkbox"
										class="accent-mauve size-3.5 cursor-pointer"
										checked={selectedIds.includes(upload.id)}
										aria-label={`Select ${upload.name}`}
										onchange={() => toggleSelection(upload.id)}
									/>
								</td>
								<td class="px-4 py-3">
									<div class="flex items-center gap-2.5">
										<span
											class={cn(
												'grid size-8 shrink-0 place-items-center rounded-lg border',
												meta.chipClass,
											)}
										>
											<Icon class="size-3.5" aria-hidden="true" />
										</span>
										<div class="min-w-0">
											<div class="flex flex-wrap items-center gap-1.5">
												<p class="text-text max-w-56 truncate font-medium">{upload.name}</p>
												{#if upload.status !== 'ready'}
													<span
														class={cn(
															'shrink-0 rounded border px-1.5 py-0.5 text-[8px] font-semibold uppercase',
															uploadStatusMeta[upload.status].chipClass,
														)}
														title={upload.statusReason ?? undefined}
													>
														<MorphText text={uploadStatusMeta[upload.status].label} scale={false} />
													</span>
												{/if}
												{#if upload.failureCode}
													<span
														class="border-yellow/20 bg-yellow/[0.06] text-yellow shrink-0 rounded border px-1.5 py-0.5 text-[8px] font-medium"
														title={upload.failureCode}
													>
														{UPLOAD_FAILURE_CODE_LABELS[upload.failureCode as UploadFailureCode] ??
															upload.failureCode}
													</span>
												{/if}
												{#if upload.scanStatus === 'unscanned' || upload.scanStatus === 'infected'}
													<span
														class={cn(
															'shrink-0 rounded border px-1.5 py-0.5 text-[8px] font-semibold uppercase',
															scan.chipClass,
														)}
														title={scan.description}
													>
														{upload.scanStatus === 'infected' ? 'Infected' : 'Unscanned'}
													</span>
												{/if}
												{#if upload.deletedAt}
													<span
														class="border-surface1/50 bg-surface0/60 text-overlay0 shrink-0 rounded border px-1.5 py-0.5 text-[8px] font-semibold uppercase"
													>
														Trashed
													</span>
												{/if}
											</div>
											<p class="text-overlay0 mt-0.5 font-mono text-[9px]">{upload.shortId}</p>
										</div>
									</div>
								</td>
								<td class="text-subtext0 px-4 py-3">{upload.username}</td>
								<td class="px-4 py-3">
									<span
										class={cn(
											'rounded-md border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide uppercase',
											meta.chipClass,
										)}
									>
										{meta.singular}
									</span>
								</td>
								<td class="text-subtext0 px-4 py-3 tabular-nums">
									{upload.status === 'ready' || upload.retainedUntil
										? formatBytes(upload.sizeBytes)
										: '—'}
								</td>
								<td class="px-4 py-3">
									<span class="text-subtext0 inline-flex items-center gap-1 tabular-nums">
										<Eye class="text-overlay0 size-3" aria-hidden="true" />
										<MorphText text={String(upload.views)} />
									</span>
								</td>
								<td class="text-subtext0 px-4 py-3">{UPLOAD_SOURCE_LABELS[upload.source]}</td>
								<td class="text-overlay0 px-4 py-3">{relativeTime(upload.createdAt)}</td>
								<td class="px-4 py-3 text-right">
									<button
										type="button"
										class="text-overlay0 hover:text-text rounded-md p-1.5 transition-colors"
										aria-label={`View details for ${upload.name}`}
										onclick={() => void openDetail(upload)}
									>
										<ExternalLink class="size-3.5" aria-hidden="true" />
									</button>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>

			<div class="divide-y divide-white/[0.045] lg:hidden">
				{#each filtered as upload (upload.id)}
					{@const meta = uploadKindMeta[upload.kind]}
					{@const Icon = meta.icon}
					<div class="flex gap-3 p-4">
						<input
							type="checkbox"
							class="accent-mauve mt-1 size-3.5 shrink-0 cursor-pointer"
							checked={selectedIds.includes(upload.id)}
							aria-label={`Select ${upload.name}`}
							onchange={() => toggleSelection(upload.id)}
						/>
						<div class="min-w-0 flex-1">
							<div class="flex items-start gap-2.5">
								<span
									class={cn(
										'grid size-8 shrink-0 place-items-center rounded-lg border',
										meta.chipClass,
									)}
								>
									<Icon class="size-3.5" aria-hidden="true" />
								</span>
								<div class="min-w-0 flex-1">
									<p class="text-text truncate text-[12px] font-medium">{upload.name}</p>
									<p class="text-overlay0 mt-0.5 truncate text-[9.5px]">
										{upload.username} · {UPLOAD_SOURCE_LABELS[upload.source]} · {relativeTime(
											upload.createdAt,
										)}
									</p>
								</div>
								<button
									type="button"
									class="text-overlay0 hover:text-text shrink-0 rounded-md p-1.5"
									aria-label={`View details for ${upload.name}`}
									onclick={() => void openDetail(upload)}
								>
									<ExternalLink class="size-3.5" aria-hidden="true" />
								</button>
							</div>
							<div class="mt-2 flex flex-wrap items-center gap-1.5">
								<span
									class={cn(
										'rounded border px-1.5 py-0.5 text-[8px] font-semibold uppercase',
										uploadStatusMeta[upload.status].chipClass,
									)}
									title={upload.statusReason ?? undefined}
								>
									{uploadStatusMeta[upload.status].label}
								</span>
								{#if upload.failureCode}
									<span
										class="border-yellow/20 bg-yellow/[0.06] text-yellow rounded border px-1.5 py-0.5 text-[8px] font-medium"
									>
										{UPLOAD_FAILURE_CODE_LABELS[upload.failureCode as UploadFailureCode] ??
											upload.failureCode}
									</span>
								{/if}
								{#if upload.scanStatus !== 'clean'}
									<span
										class={cn(
											'rounded border px-1.5 py-0.5 text-[8px] font-semibold uppercase',
											scanMeta[upload.scanStatus].chipClass,
										)}
									>
										{scanMeta[upload.scanStatus].label}
									</span>
								{/if}
								{#if upload.deletedAt}
									<span
										class="border-surface1/50 bg-surface0/60 text-overlay0 rounded border px-1.5 py-0.5 text-[8px] font-semibold uppercase"
									>
										Trashed
									</span>
								{/if}
								<span class="text-overlay0 text-[9px] tabular-nums">
									{upload.status === 'ready'
										? formatBytes(upload.sizeBytes)
										: upload.retainedUntil
											? `${formatBytes(upload.sizeBytes)} retained`
											: 'No retained source'}
								</span>
								<span
									class="text-overlay0 ml-auto inline-flex items-center gap-1 text-[9px] tabular-nums"
								>
									<Eye class="size-3" aria-hidden="true" />
									{upload.views}
								</span>
							</div>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</div>

	{#if admin.activityMoreError}
		<div class="mt-3 flex items-center justify-center gap-3">
			<p class="text-red text-[10.5px]">{admin.activityMoreError}</p>
			<Button variant="ghost" size="sm" onclick={() => void admin.loadMoreActivity()}>Retry</Button>
		</div>
	{:else if admin.activityHasMore}
		<div class="mt-3 flex justify-center">
			<Button
				variant="secondary"
				size="sm"
				loading={admin.activityLoadingMore}
				onclick={() => void admin.loadMoreActivity()}
			>
				Load more
			</Button>
		</div>
	{/if}

	<div class="text-overlay0 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[10px]">
		<span class="flex items-center gap-1.5">
			<Upload class="size-3" aria-hidden="true" />
			Newest first · {admin.activity.length} of {admin.activityTotal} uploads loaded
		</span>
		<span class="flex items-center gap-1.5">
			<span
				class={cn(
					'size-1.5 rounded-full',
					realtime.status === 'connected' ? 'bg-green' : 'bg-yellow',
				)}
			></span>
			{realtimeLabel} · synced {syncLabel}
		</span>
	</div>
</div>

<Sheet
	open={selected !== null}
	title={selectedDetail?.name ?? 'Upload details'}
	description={selectedDetail ? `${selectedDetail.kind} by ${selectedDetail.username}` : undefined}
	onclose={closeDetail}
>
	{#if selectedDetail}
		{@const meta = uploadKindMeta[selectedDetail.kind]}
		{@const scan = scanMeta[selectedDetail.scanStatus]}
		<div class="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
			<div class="flex flex-wrap items-center gap-2">
				<span
					class={cn(
						'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9px] font-semibold uppercase',
						uploadStatusMeta[selectedDetail.status].chipClass,
					)}
				>
					{uploadStatusMeta[selectedDetail.status].label}
				</span>
				<span
					class={cn(
						'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9px] font-semibold uppercase',
						scan.chipClass,
					)}
					title={scan.description}
				>
					{#if selectedDetail.scanStatus === 'clean'}
						<ShieldCheck class="size-3" aria-hidden="true" />
					{:else}
						<ShieldAlert class="size-3" aria-hidden="true" />
					{/if}
					{scan.label}
				</span>
				{#if selectedDetail.deletedAt}
					<span
						class="border-surface1/50 bg-surface0/60 text-overlay0 rounded-full border px-2.5 py-1 text-[9px] font-semibold uppercase"
					>
						Trashed {relativeTime(selectedDetail.deletedAt)}
					</span>
				{/if}
			</div>

			{#if selectedDetail.statusReason}
				<div class="border-yellow/20 bg-yellow/[0.055] rounded-xl border p-3">
					<p class="text-yellow text-[9px] font-semibold tracking-[0.1em] uppercase">
						Status reason
					</p>
					<p class="text-subtext0 mt-1 text-[10.5px] leading-5">{selectedDetail.statusReason}</p>
					{#if selectedDetail.failureCode}
						<p class="text-overlay0 mt-1 font-mono text-[9px]">
							{UPLOAD_FAILURE_CODE_LABELS[selectedDetail.failureCode as UploadFailureCode] ??
								selectedDetail.failureCode}
						</p>
					{/if}
				</div>
			{/if}

			<dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-[10.5px]">
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Owner</dt>
					<dd class="text-subtext0 mt-1">{selectedDetail.username}</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Type</dt>
					<dd class="text-subtext0 mt-1">{meta.singular}</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Source</dt>
					<dd class="text-subtext0 mt-1">{UPLOAD_SOURCE_LABELS[selectedDetail.source]}</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Size</dt>
					<dd class="text-subtext0 mt-1">
						{selectedDetail.status === 'ready' || selectedDetail.retainedUntil
							? formatBytes(selectedDetail.sizeBytes)
							: 'No retained source'}
					</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Source retention</dt>
					<dd class="text-subtext0 mt-1">
						{#if selectedDetail.retainedUntil}
							Isolated until {relativeTime(selectedDetail.retainedUntil)}
						{:else if selectedDetail.status === 'failed' || selectedDetail.status === 'quarantined'}
							Not retained
						{:else}
							—
						{/if}
					</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Uploaded</dt>
					<dd class="text-subtext0 mt-1">{relativeTime(selectedDetail.createdAt)}</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Updated</dt>
					<dd class="text-subtext0 mt-1">{relativeTime(selectedDetail.updatedAt)}</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Views</dt>
					<dd class="text-subtext0 mt-1 tabular-nums">{selectedDetail.views}</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Downloads</dt>
					<dd class="text-subtext0 mt-1 tabular-nums">
						{selectedDetail.downloads}{selectedDetail.maxDownloads !== null
							? ` / ${selectedDetail.maxDownloads}`
							: ''}
					</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Folder</dt>
					<dd class="text-subtext0 mt-1">{selectedDetail.folderName ?? 'No folder'}</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Expires</dt>
					<dd class="text-subtext0 mt-1">
						{selectedDetail.expiresAt ? relativeTime(selectedDetail.expiresAt) : 'Never'}
					</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Protection</dt>
					<dd class="text-subtext0 mt-1">
						{selectedDetail.passwordProtected ? 'Password protected' : 'Public link'}
					</dd>
				</div>
				<div>
					<dt class="text-overlay0 text-[9px] tracking-[0.1em] uppercase">Short ID</dt>
					<dd class="text-subtext0 mt-1 font-mono text-[9.5px]">{selectedDetail.shortId}</dd>
				</div>
			</dl>

			<div class="border-t border-white/[0.06] pt-4">
				<div class="flex items-center justify-between gap-3">
					<p class="text-overlay0 text-[9px] font-semibold tracking-[0.1em] uppercase">
						Status history
					</p>
					{#if lifecycleLoading}
						<span class="text-overlay0 text-[9px]">Loading…</span>
					{/if}
				</div>
				{#if lifecycleError}
					<p class="text-red mt-2 text-[10px]">{lifecycleError}</p>
				{:else if !lifecycleLoading && lifecycleEvents.length === 0}
					<p class="text-overlay0 mt-2 text-[10px] leading-5">
						No lifecycle events for this upload.
					</p>
				{:else}
					<ul class="mt-2 divide-y divide-white/[0.045]">
						{#each lifecycleEvents as event (event.id)}
							<li class="flex items-start gap-2.5 py-2">
								<span
									class={cn(
										'mt-0.5 size-1.5 shrink-0 rounded-full',
										uploadStatusMeta[event.status].barClass ?? 'bg-overlay0',
									)}
								></span>
								<div class="min-w-0 flex-1">
									<p class="text-[10.5px] font-medium">
										{UPLOAD_LIFECYCLE_EVENT_LABELS[event.event]}
										<span class="text-overlay0 ml-1.5 text-[9px] font-normal">
											{uploadStatusMeta[event.status].label}
										</span>
									</p>
									{#if event.reason}
										<p class="text-overlay0 mt-0.5 text-[9px] leading-4">{event.reason}</p>
									{/if}
									<p class="text-overlay0 mt-0.5 text-[9px]">
										{event.actorUsername ?? 'System'}
									</p>
								</div>
								<span class="text-overlay0 shrink-0 text-[9px]"
									>{relativeTime(event.createdAt)}</span
								>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="border-t border-white/[0.06] pt-4">
				<div class="flex items-center justify-between gap-3">
					<p class="text-overlay0 text-[9px] font-semibold tracking-[0.1em] uppercase">
						Audit history
					</p>
					{#if auditLoading}
						<span class="text-overlay0 text-[9px]">Loading…</span>
					{/if}
				</div>
				{#if auditError}
					<p class="text-red mt-2 text-[10px]">{auditError}</p>
				{:else if !auditLoading && !hasAudit}
					<p class="text-overlay0 mt-2 text-[10px] leading-5">No audit events for this upload.</p>
				{:else if hasAudit}
					<ul class="mt-2 divide-y divide-white/[0.045]">
						{#each auditEvents as event (event.id)}
							<li class="flex items-start justify-between gap-3 py-2">
								<div class="min-w-0">
									<p class="text-[10.5px] font-medium">{AUDIT_ACTION_LABELS[event.action]}</p>
									<p class="text-overlay0 mt-0.5 truncate text-[9px]">
										{event.actorUsername ?? 'System'}{event.ip ? ` · ${event.ip}` : ''}
									</p>
								</div>
								<span class="text-overlay0 shrink-0 text-[9px]"
									>{relativeTime(event.createdAt)}</span
								>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</div>

		<div class="border-t border-white/[0.06] p-4">
			<div class="flex flex-wrap gap-2">
				<Button
					variant="secondary"
					size="sm"
					disabled={selectedDetail.status !== 'ready' || selectedDetail.deletedAt !== null}
					onclick={() => void copyLink(selectedDetail)}
				>
					<Copy class="size-3.5" aria-hidden="true" />
					Copy link
				</Button>
				{#if selectedDetail.status === 'ready' && selectedDetail.deletedAt === null && (selectedDetail.kind === 'image' || selectedDetail.kind === 'file')}
					<Button
						variant="secondary"
						size="sm"
						loading={rescanLoading}
						disabled={selectedDetail.passwordProtected}
						title={selectedDetail.passwordProtected
							? 'Encrypted files cannot be rescanned'
							: 'Run the virus scanner again'}
						onclick={() => void rescanSelected()}
					>
						<ShieldCheck class="size-3.5" aria-hidden="true" />
						Rescan
					</Button>
				{/if}
				{#if selectedRetryable}
					<Button
						variant="secondary"
						size="sm"
						loading={retryLoading}
						title={selectedDetail.status === 'quarantined'
							? 'The source is released only if a fresh scan is clean'
							: 'Rescan and process the retained source again'}
						onclick={() => void retrySelected()}
					>
						<RefreshCw class="size-3.5" aria-hidden="true" />
						{selectedDetail.status === 'quarantined' ? 'Recheck & release' : 'Retry processing'}
					</Button>
				{/if}
				{#if selectedDetail.status === 'ready' && !selectedDetail.deletedAt}
					<a
						href={buildPublicUrl(selectedDetail)}
						target="_blank"
						rel="noreferrer"
						class="border-surface1/50 bg-surface0/40 text-subtext0 hover:text-text inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[10.5px] font-medium transition-colors"
					>
						<ExternalLink class="size-3.5" aria-hidden="true" />
						Open page
					</a>
				{/if}
				{#if selectedDetail.deletedAt}
					<Button
						variant="secondary"
						size="sm"
						loading={actionLoading === 'restore'}
						onclick={() => {
							confirmAction = 'restore';
							void runConfirmedAction();
						}}
					>
						<RotateCcw class="size-3.5" aria-hidden="true" />
						Restore
					</Button>
					<Button
						variant="danger"
						size="sm"
						loading={actionLoading === 'delete'}
						onclick={() => (confirmAction = 'delete')}
					>
						<Trash2 class="size-3.5" aria-hidden="true" />
						Delete permanently
					</Button>
				{:else}
					<Button
						variant="danger"
						size="sm"
						loading={actionLoading === 'trash'}
						onclick={() => (confirmAction = 'trash')}
					>
						<Trash2 class="size-3.5" aria-hidden="true" />
						Move to trash
					</Button>
				{/if}
			</div>
			{#if selectedRetryable}
				<p class="text-overlay0 mt-2 text-[9px] leading-4">
					The retained source is isolated from public links and remains charged to the owner's
					quota. Retrying always runs the scanner first; the source is released only after a clean
					scan and successful processing.
				</p>
			{:else if (selectedDetail.status === 'failed' || selectedDetail.status === 'quarantined') && selectedDetail.passwordProtected}
				<p class="text-overlay0 mt-2 text-[9px] leading-4">
					Password-protected sources are encrypted at rest and are not retained for retry. The owner
					must upload the file again.
				</p>
			{:else if selectedDetail.status === 'failed' || selectedDetail.status === 'quarantined'}
				<p class="text-overlay0 mt-2 text-[9px] leading-4">
					No retained source is available; it was not kept or has expired. The owner must upload the
					file again. The status history records the cause.
				</p>
			{/if}
			<p class="text-overlay0 mt-2 text-[9px]">Admin changes are recorded in the audit log.</p>
		</div>
	{/if}
</Sheet>

<ConfirmDialog
	open={confirmAction === 'trash' || confirmAction === 'delete'}
	title={confirmAction === 'delete' ? 'Delete upload permanently?' : 'Move upload to trash?'}
	description={confirmDescription()}
	confirmLabel={confirmLabel()}
	loading={actionLoading !== null}
	onconfirm={() => void runConfirmedAction()}
	onclose={() => (confirmAction = null)}
/>

<ConfirmDialog
	open={bulkAction !== null}
	title={bulkAction === 'delete'
		? 'Delete selected uploads permanently?'
		: bulkAction === 'restore'
			? 'Restore selected uploads?'
			: 'Move selected uploads to trash?'}
	description={`${selectedCount} selected ${selectedCount === 1 ? 'upload' : 'uploads'} will be updated.`}
	confirmLabel={bulkAction === 'delete'
		? 'Delete permanently'
		: bulkAction === 'restore'
			? 'Restore'
			: 'Move to trash'}
	loading={bulkLoading !== null}
	onconfirm={() => void runBulk()}
	onclose={() => (bulkAction = null)}
/>
