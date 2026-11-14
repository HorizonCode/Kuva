<script lang="ts">
	import { onMount } from 'svelte';
	import {
		Activity,
		AlertTriangle,
		ArrowRight,
		Clock,
		Database,
		Eye,
		HardDrive,
		Lock,
		RefreshCw,
		Server,
		ShieldAlert,
		Trash2,
		Upload,
	} from '@lucide/svelte';
	import { UPLOAD_SOURCE_LABELS, formatBytes, relativeTime } from '@kuva/shared';
	import { uploadKindMeta, uploadStatusMeta } from '#lib/admin-meta.ts';
	import Button from '#lib/components/Button.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import { admin } from '#lib/realtime/admin.svelte.ts';
	import { realtime } from '#lib/realtime/client.svelte.ts';
	import { cn } from '#lib/utils.ts';

	const system = $derived(admin.system);
	const stats = $derived(admin.stats);

	const REALTIME_STALE_MS = 30_000;
	const REALTIME_CONNECT_GRACE_MS = 5_000;
	const REALTIME_STARTUP_GRACE_MS = 15_000;

	let now = $state(Date.now());
	let mountedAt = $state(0);

	onMount(() => {
		mountedAt = Date.now();
		now = mountedAt;
		const timer = setInterval(() => {
			now = Date.now();
		}, 5_000);
		return () => clearInterval(timer);
	});

	const realtimeState = $derived.by(() => {
		const last = realtime.lastEventAt;
		const elapsed = mountedAt > 0 ? now - mountedAt : 0;

		if (realtime.status === 'offline') {
			if (mountedAt === 0 || elapsed < REALTIME_CONNECT_GRACE_MS) {
				return { ok: true, tone: 'warn' as const, detail: 'Connecting' };
			}
			return { ok: false, tone: 'error' as const, detail: 'Offline' };
		}

		if (realtime.status === 'reconnecting') {
			if (last === 0 && elapsed < REALTIME_CONNECT_GRACE_MS) {
				return { ok: true, tone: 'warn' as const, detail: 'Connecting' };
			}
			return { ok: false, tone: 'warn' as const, detail: 'Reconnecting' };
		}

		if (!stats) {
			if (elapsed < REALTIME_STARTUP_GRACE_MS) {
				return { ok: true, tone: 'warn' as const, detail: 'Connected · loading stats' };
			}
			return { ok: false, tone: 'warn' as const, detail: 'Connected · no stats' };
		}

		if (last === 0) {
			if (elapsed < REALTIME_STARTUP_GRACE_MS) {
				return {
					ok: true,
					tone: 'warn' as const,
					detail: `${stats.activeConnections} connected · loading stats`,
				};
			}
			return {
				ok: false,
				tone: 'warn' as const,
				detail: `${stats.activeConnections} connected · no live stats`,
			};
		}

		if (now - last > REALTIME_STALE_MS) {
			return {
				ok: false,
				tone: 'warn' as const,
				detail: `${stats.activeConnections} connected · stats stale`,
			};
		}

		return {
			ok: true,
			tone: 'ok' as const,
			detail: `${stats.activeConnections} connected`,
		};
	});

	const serviceTone = {
		ok: { dot: 'bg-green', text: 'text-subtext0' },
		warn: { dot: 'bg-yellow', text: 'text-yellow' },
		error: { dot: 'bg-red', text: 'text-red' },
	} as const;
	const kinds = $derived(system?.uploadsByKind ?? []);
	const kindBytes = $derived(kinds.reduce((sum, kind) => sum + kind.bytes, 0));
	const totalUploads = $derived(kinds.reduce((sum, kind) => sum + kind.count, 0));
	const sources = $derived(system?.uploadsBySource ?? []);
	const sourceTotal = $derived(sources.reduce((sum, source) => sum + source.count, 0));
	const statuses = $derived(system?.uploadsByStatus ?? []);
	const statusTotal = $derived(statuses.reduce((sum, status) => sum + status.count, 0));
	const topUsers = $derived(
		[...admin.users].sort((a, b) => b.storageUsedBytes - a.storageUsedBytes).slice(0, 4),
	);
	const topStorage = $derived(topUsers[0]?.storageUsedBytes ?? 0);
	const totalQuota = $derived(admin.users.reduce((sum, user) => sum + user.quotaBytes, 0));
	const totalStorage = $derived(stats?.totalStorageBytes ?? 0);
	const capacityPercent = $derived(
		totalQuota > 0 ? Math.min(100, (totalStorage / totalQuota) * 100) : 0,
	);
	const metrics = $derived([
		{ label: 'Active uploads', value: system?.activeUploads ?? 0, icon: Upload },
		{ label: 'Views', value: system?.totalViews ?? 0, icon: Eye },
		{ label: 'Protected', value: system?.protectedUploads ?? 0, icon: Lock },
		{ label: 'Expiring', value: system?.expiringUploads ?? 0, icon: Clock },
	]);
	const processing = $derived(system?.processingHealth ?? null);
	const processingIssues = $derived(
		(processing?.staleProcessing ?? 0) > 0 || (processing?.failedLast24h ?? 0) > 0,
	);

	const disk = $derived(system?.disk ?? null);
	const lowSpaceThreshold = $derived(system?.lowSpaceThresholdPercent ?? 90);
	const lowSpace = $derived(disk !== null && disk.usedPercent >= lowSpaceThreshold);
	const diskPercent = $derived(disk ? Math.min(100, Math.max(0, disk.usedPercent)) : 0);
	const diskState = $derived.by(() => {
		if (!disk) {
			return {
				label: 'Unavailable',
				chipClass: 'border-red/20 bg-red/10 text-red',
				dotClass: 'bg-red',
				description: 'Capacity could not be read from the uploads volume.',
			};
		}
		if (!disk.writable) {
			return {
				label: 'Read-only',
				chipClass: 'border-red/20 bg-red/10 text-red',
				dotClass: 'bg-red',
				description: 'The uploads volume is mounted without write access.',
			};
		}
		if (lowSpace) {
			return {
				label: 'Low space',
				chipClass: 'border-yellow/20 bg-yellow/10 text-yellow',
				dotClass: 'bg-yellow',
				description: `This volume is at or above the ${lowSpaceThreshold}% warning threshold.`,
			};
		}
		return {
			label: 'Healthy',
			chipClass: 'border-green/20 bg-green/10 text-green',
			dotClass: 'bg-green',
			description: 'Writable and accepting new uploads.',
		};
	});
	const smart = $derived(system?.smart ?? null);
	const smartState = $derived.by(() => {
		if (!smart) {
			return {
				label: 'Unavailable',
				chipClass: 'border-white/[0.08] bg-white/[0.04] text-overlay0',
				dotClass: 'bg-overlay0',
				textClass: 'text-overlay0',
				description: 'SMART health is unavailable.',
			};
		}
		if (smart.status === 'failing') {
			return {
				label: 'SMART failing',
				chipClass: 'border-red/20 bg-red/10 text-red',
				dotClass: 'bg-red',
				textClass: 'text-red',
				description: 'SMART reports an imminent drive failure.',
			};
		}
		if (smart.status === 'passed') {
			return {
				label: 'Passed',
				chipClass: 'border-green/20 bg-green/10 text-green',
				dotClass: 'bg-green',
				textClass: 'text-green',
				description: 'SMART reports the drive as healthy.',
			};
		}
		if (smart.status === 'unsupported') {
			return {
				label: 'Unsupported',
				chipClass: 'border-yellow/20 bg-yellow/10 text-yellow',
				dotClass: 'bg-yellow',
				textClass: 'text-yellow',
				description: 'The device does not expose a SMART health result.',
			};
		}
		return {
			label: 'Unavailable',
			chipClass: 'border-yellow/20 bg-yellow/10 text-yellow',
			dotClass: 'bg-yellow',
			textClass: 'text-yellow',
			description: 'SMART health could not be read.',
		};
	});
	const diskStatus = $derived(smart?.status === 'failing' ? smartState : diskState);
	const diskBarClass = $derived(
		!disk || !disk.writable || smart?.status === 'failing'
			? 'bg-red'
			: lowSpace
				? 'bg-yellow'
				: 'bg-mauve',
	);

	const services = $derived([
		{
			label: 'API & database',
			ok: Boolean(system),
			tone: system ? ('ok' as const) : ('error' as const),
			detail: system ? `${system.databaseLatencyMs} ms query` : 'Unavailable',
			icon: Database,
		},
		{
			label: 'Invitation store',
			ok: Boolean(system?.invitationStore),
			tone: system?.invitationStore ? ('ok' as const) : ('error' as const),
			detail: system?.invitationStore ? 'Connected' : 'Unavailable',
			icon: Server,
		},
		{
			label: 'Realtime',
			ok: realtimeState.ok,
			tone: realtimeState.tone,
			detail: realtimeState.detail,
			icon: Eye,
		},
		{
			label: 'Uptime',
			ok: Boolean(system),
			tone: system ? ('ok' as const) : ('error' as const),
			detail: system ? formatUptime(system.uptimeSeconds) : 'Unavailable',
			icon: Clock,
		},
	]);
	const serviceIssueCount = $derived(services.filter((service) => !service.ok).length);
	const storageNeedsAttention = $derived(
		!disk || !disk.writable || lowSpace || smart?.status === 'failing',
	);
	const issueCount = $derived(
		serviceIssueCount +
			(storageNeedsAttention ? 1 : 0) +
			((system?.processingHealth.staleProcessing ?? 0) > 0 ? 1 : 0),
	);
	const overallOk = $derived(issueCount === 0);
	const overallDetail = $derived(
		overallOk
			? 'All services and storage checks are passing.'
			: `${issueCount} ${issueCount === 1 ? 'check needs' : 'checks need'} attention.`,
	);

	function formatUptime(seconds: number): string {
		const days = Math.floor(seconds / 86_400);
		const hours = Math.floor((seconds % 86_400) / 3_600);
		const minutes = Math.floor((seconds % 3_600) / 60);
		if (days > 0) return `${days}d ${hours}h`;
		if (hours > 0) return `${hours}h ${minutes}m`;
		return `${minutes}m`;
	}

	function kindPercent(bytes: number): number {
		return kindBytes > 0 ? (bytes / kindBytes) * 100 : 0;
	}

	function sourcePercent(count: number): number {
		return sourceTotal > 0 ? (count / sourceTotal) * 100 : 0;
	}
</script>

<div>
	<div class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h2 class="text-[19px] font-semibold tracking-[-0.035em]">System</h2>
			<p class="text-subtext0 mt-1 text-[12px] leading-5">
				Service health, storage and usage at a glance.
			</p>
		</div>
		<Button
			variant="secondary"
			size="sm"
			loading={admin.systemLoading}
			onclick={() => void admin.loadSystem(true)}
		>
			<RefreshCw class="size-3.5" aria-hidden="true" />
			Refresh
		</Button>
	</div>

	{#if admin.systemError}
		<div
			class="border-red/15 bg-red/[0.045] mb-5 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between"
		>
			<div class="flex items-start gap-2.5">
				<AlertTriangle class="text-red mt-0.5 size-4 shrink-0" aria-hidden="true" />
				<p class="text-subtext0 text-[11.5px] leading-5">{admin.systemError}</p>
			</div>
			<Button variant="secondary" size="sm" onclick={() => void admin.loadSystem(true)}>
				Try again
			</Button>
		</div>
	{/if}

	{#if !system && (admin.systemLoading || (!admin.systemLoaded && !admin.systemError))}
		<div class="card p-5">
			<div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
				{#each Array(4) as _, index (index)}
					<div>
						<div class="skeleton h-2.5 w-16 rounded"></div>
						<div class="skeleton mt-3 h-6 w-24 rounded"></div>
					</div>
				{/each}
			</div>
			<div class="skeleton mt-5 h-24 w-full rounded-xl"></div>
		</div>
	{:else if system}
		<section class="card overflow-hidden" aria-labelledby="system-health-title">
			<div class="grid lg:grid-cols-[220px_1fr]">
				<div class="border-b border-white/[0.055] p-4 sm:p-5 lg:border-r lg:border-b-0">
					<p class="eyebrow">System health</p>
					<div class="mt-3 flex items-center gap-2.5">
						<span class={cn('size-2 rounded-full', overallOk ? 'bg-green' : 'bg-red')}></span>
						<h3
							id="system-health-title"
							class={cn('text-[18px] font-semibold tracking-[-0.035em]', !overallOk && 'text-red')}
						>
							<MorphText text={overallOk ? 'Operational' : 'Attention needed'} scale={false} />
						</h3>
					</div>
					<p class="text-overlay0 mt-2 max-w-52 text-[10.5px] leading-5">{overallDetail}</p>
					<p class="text-overlay0 mt-4 font-mono text-[9px]">
						Snapshot {relativeTime(system.generatedAt)}
					</p>
					{#if stats}
						<p class="text-overlay0 mt-2 font-mono text-[9px] leading-4">
							Deletions: {stats.pendingDeletionTombstones} pending
							{#if stats.oldestPendingDeletionAt}
								· oldest {relativeTime(stats.oldestPendingDeletionAt)}
							{/if}
							· {stats.pendingFileDeletions} file cleanup queued
							{#if stats.failedFileDeletions > 0}
								· {stats.failedFileDeletions} failing
							{/if}
						</p>
					{/if}
				</div>

				<div class="grid grid-cols-2">
					{#each services as service, index (service.label)}
						{@const Icon = service.icon}
						{@const tone = serviceTone[service.tone]}
						<div
							class={cn(
								'p-4 sm:p-5',
								index % 2 === 1 && 'border-l border-white/[0.055]',
								index >= 2 && 'border-t border-white/[0.055]',
							)}
						>
							<div class="flex items-start gap-2.5">
								<span
									class="text-subtext0 grid size-7 shrink-0 place-items-center rounded-lg border border-white/[0.055] bg-white/[0.035]"
								>
									<Icon class="size-3.5" aria-hidden="true" />
								</span>
								<div class="min-w-0">
									<p class="stat-label">{service.label}</p>
									<p class="mt-1 flex items-center gap-1.5 text-[10.5px]">
										<span class={cn('size-1.5 shrink-0 rounded-full', tone.dot)}></span>
										{#if service.label === 'Realtime'}
											<MorphText text={service.detail} class={tone.text} scale={false} />
										{:else}
											<span class={tone.text}>
												{service.detail}
											</span>
										{/if}
									</p>
								</div>
							</div>
						</div>
					{/each}
				</div>
			</div>

			<div class="grid grid-cols-2 border-t border-white/[0.055] lg:grid-cols-4">
				{#each metrics as metric, index (metric.label)}
					{@const Icon = metric.icon}
					{@const displayValue = metric.value.toLocaleString()}
					<div
						class={cn(
							'p-4 sm:px-5',
							index % 2 === 1 && 'border-l border-white/[0.055]',
							index >= 2 && 'border-t border-white/[0.055] lg:border-t-0',
							index > 0 && 'lg:border-l lg:border-white/[0.055]',
						)}
					>
						<div class="flex items-center gap-1.5">
							<Icon class="text-overlay0 size-3" aria-hidden="true" />
							<p class="stat-label">{metric.label}</p>
						</div>
						<p class="mt-2 text-[23px] leading-none font-semibold tracking-[-0.045em] tabular-nums">
							<MorphText text={displayValue} />
						</p>
					</div>
				{/each}
			</div>
			<div
				class="text-overlay0 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.055] px-4 py-2.5 text-[9px] sm:px-5"
			>
				<span class="inline-flex items-center gap-1.5">
					<Upload class="size-3" aria-hidden="true" />
					Active uploads
					<span class="text-subtext0 font-semibold tabular-nums">{system.activeUploads}</span>
				</span>
				<span class="inline-flex items-center gap-1.5">
					<Trash2 class="size-3" aria-hidden="true" />
					Trash
					<span class="text-subtext0 font-semibold tabular-nums">{system.trashedUploads}</span>
				</span>
				<a
					href="/admin/activity?attention=1"
					class="text-yellow inline-flex items-center gap-1.5 hover:underline"
				>
					<ShieldAlert class="size-3" aria-hidden="true" />
					Needs attention
					<span class="font-semibold tabular-nums">{system.attentionCount}</span>
				</a>
			</div>
		</section>

		<section
			class={cn('card mt-4 overflow-hidden', smart?.status === 'failing' && 'border-red/25')}
			aria-labelledby="storage-title"
		>
			<div
				class="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5"
			>
				<div class="flex items-start gap-3">
					<span
						class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
					>
						<HardDrive class="size-4" aria-hidden="true" />
					</span>
					<div>
						<h3 id="storage-title" class="text-[13px] font-semibold tracking-[-0.02em]">Storage</h3>
						<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
							Uploads volume, SMART health and content mix.
						</p>
					</div>
				</div>
				<span
					class={cn(
						'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-[8px] font-semibold tracking-[0.08em] uppercase',
						diskStatus.chipClass,
					)}
				>
					<span class={cn('size-1.5 rounded-full', diskStatus.dotClass)}></span>
					{diskStatus.label}
				</span>
			</div>

			<div class="grid lg:grid-cols-[1.1fr_0.9fr]">
				<div class="p-4 sm:p-5">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<p class="stat-label">Uploads volume</p>
						<span class="text-overlay0 font-mono text-[9px] tracking-[0.06em] uppercase">
							{disk ? (disk.writable ? 'Writable' : 'Read-only') : 'Unavailable'}
						</span>
					</div>
					<p
						class="text-overlay0 mt-1 truncate font-mono text-[9px]"
						title={disk?.path ?? 'Path unavailable'}
					>
						{disk?.path ?? 'Path unavailable'}
					</p>

					{#if disk}
						<div class="mt-4 grid grid-cols-3 gap-2">
							<div>
								<p class="text-overlay0 text-[9px]">Capacity</p>
								<p class="mt-1 text-[14px] font-semibold tabular-nums">
									<MorphText text={formatBytes(disk.totalBytes)} scale={false} />
								</p>
							</div>
							<div>
								<p class="text-overlay0 text-[9px]">Used</p>
								<p class="mt-1 text-[14px] font-semibold tabular-nums">
									<MorphText text={formatBytes(disk.usedBytes)} scale={false} />
									<span class="text-overlay0 ml-1 text-[9px] font-normal">
										<MorphText text={`${Math.round(diskPercent)}%`} />
									</span>
								</p>
							</div>
							<div>
								<p class="text-overlay0 text-[9px]">Available</p>
								<p class="mt-1 text-[14px] font-semibold tabular-nums">
									<MorphText text={formatBytes(disk.availableBytes)} scale={false} />
								</p>
							</div>
						</div>
						<div class="bg-surface1/70 mt-4 h-2 overflow-hidden rounded-full">
							<div
								class={cn('h-full rounded-full transition-[width]', diskBarClass)}
								style={`width:${diskPercent}%`}
							></div>
						</div>
						<p class="text-overlay0 mt-2 text-[9.5px] leading-4">{diskStatus.description}</p>
					{:else}
						<p class="text-overlay0 mt-4 text-[10px] leading-5">{diskState.description}</p>
					{/if}

					<div class="mt-4 rounded-xl border border-white/[0.055] bg-white/[0.02] p-3">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="flex items-center gap-2">
								<Activity class="text-overlay0 size-3.5" aria-hidden="true" />
								<p class="stat-label">SMART health</p>
							</div>
							<span
								class="inline-flex items-center gap-1.5 text-[9px] font-semibold tracking-[0.06em] uppercase"
							>
								<span class={cn('size-1.5 rounded-full', smartState.dotClass)}></span>
								<span class={smartState.textClass}>
									<MorphText text={smartState.label} scale={false} />
								</span>
							</span>
						</div>
						<p class="text-overlay0 mt-2 text-[9.5px] leading-4">
							{smart?.message ?? smartState.description}
						</p>
						{#if smart}
							<p class="text-overlay0 mt-1.5 font-mono text-[8.5px] tracking-[0.04em] uppercase">
								Auto-checked {relativeTime(smart.checkedAt)}
							</p>
						{/if}
						{#if smart && (smart.device || smart.model || smart.temperatureCelsius !== null || smart.powerOnHours !== null)}
							<div
								class="text-overlay0 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[9px]"
							>
								{#if smart.device}
									<span class="max-w-[14rem] truncate" title={smart.device}>{smart.device}</span>
								{/if}
								{#if smart.model}
									<span class="max-w-[16rem] truncate" title={smart.model}>{smart.model}</span>
								{/if}
								{#if smart.temperatureCelsius !== null}
									<span>{smart.temperatureCelsius} °C</span>
								{/if}
								{#if smart.powerOnHours !== null}
									<span>{Math.round(smart.powerOnHours).toLocaleString()} h</span>
								{/if}
							</div>
						{/if}
					</div>
				</div>

				<div
					class="border-t border-white/[0.055] p-4 sm:p-5 lg:border-t-0 lg:border-l lg:border-white/[0.055]"
				>
					<div class="flex items-end justify-between gap-3">
						<div>
							<p class="stat-label">Content mix</p>
							<p
								class="mt-1 text-[22px] leading-none font-semibold tracking-[-0.04em] tabular-nums"
							>
								{formatBytes(kindBytes)}
							</p>
						</div>
						<p class="text-overlay0 text-[9.5px]">
							{totalUploads}
							{totalUploads === 1 ? 'upload' : 'uploads'}
						</p>
					</div>

					<div class="bg-surface1/70 mt-3 flex h-2.5 overflow-hidden rounded-full">
						{#each kinds as kind (kind.kind)}
							{@const meta = uploadKindMeta[kind.kind]}
							{#if kind.bytes > 0}
								<div
									class={cn('h-full', meta.barClass)}
									style={`width:${kindPercent(kind.bytes)}%`}
									title={`${meta.label}: ${formatBytes(kind.bytes)}`}
								></div>
							{/if}
						{/each}
					</div>

					<ul class="mt-4 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
						{#each kinds as kind (kind.kind)}
							{@const meta = uploadKindMeta[kind.kind]}
							<li class="flex min-w-0 items-center gap-2">
								<span class={cn('size-2 shrink-0 rounded-full', meta.barClass)}></span>
								<span class="text-subtext0 min-w-0 flex-1 truncate text-[10px]">
									{meta.label}
								</span>
								<span class="text-overlay0 text-[9px] tabular-nums">
									<MorphText text={String(kind.count)} />
								</span>
								<span class="text-text w-14 text-right text-[9.5px] font-medium tabular-nums">
									<MorphText text={formatBytes(kind.bytes)} scale={false} />
								</span>
							</li>
						{/each}
					</ul>

					<div class="mt-4 border-t border-white/[0.055] pt-3">
						<div class="flex items-center justify-between text-[9.5px]">
							<span class="text-overlay0">Allocated capacity</span>
							<span class="text-subtext0 tabular-nums">
								<MorphText text={`${formatBytes(totalStorage)} / ${formatBytes(totalQuota)}`} />
							</span>
						</div>
						<div class="bg-surface1/70 mt-2 h-1.5 overflow-hidden rounded-full">
							<div class="bg-mauve h-full rounded-full" style={`width:${capacityPercent}%`}></div>
						</div>
					</div>

					<div class="mt-4 flex flex-wrap items-center gap-1.5">
						<span class="text-overlay0 mr-auto text-[9px]"
							>Upload state · all rows · {statusTotal}</span
						>
						{#each statuses as status (status.status)}
							<a
								href={`/admin/activity?status=${status.status}&deleted=all`}
								class={cn(
									'inline-flex items-center rounded-full border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide uppercase',
									uploadStatusMeta[status.status].chipClass,
								)}
							>
								{uploadStatusMeta[status.status].label}
								<span class="ml-1 opacity-70">{status.count}</span>
							</a>
						{/each}
					</div>
				</div>
			</div>
		</section>

		<section
			class={cn('card mt-4 overflow-hidden', processingIssues && 'border-yellow/20')}
			aria-labelledby="processing-title"
		>
			<div
				class="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5"
			>
				<div class="flex items-start gap-3">
					<span
						class={cn(
							'grid size-9 shrink-0 place-items-center rounded-xl border',
							processingIssues
								? 'border-yellow/20 bg-yellow/[0.06] text-yellow'
								: 'border-green/20 bg-green/[0.06] text-green',
						)}
					>
						<AlertTriangle class="size-4" aria-hidden="true" />
					</span>
					<div>
						<h3 id="processing-title" class="text-[13px] font-semibold tracking-[-0.02em]">
							Processing health
						</h3>
						<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
							Uploads currently in the queue and recent terminal outcomes.
						</p>
					</div>
				</div>
				<a
					href="/admin/activity?status=failed"
					class="text-overlay0 hover:text-text inline-flex items-center gap-1.5 text-[10px] font-medium"
				>
					Review failures
					<ArrowRight class="size-3" aria-hidden="true" />
				</a>
			</div>
			<div class="grid grid-cols-2 lg:grid-cols-4">
				{#each [{ label: 'Processing', value: processing?.processing ?? 0, tone: 'text-text' }, { label: 'Stale > 30m', value: processing?.staleProcessing ?? 0, tone: (processing?.staleProcessing ?? 0) > 0 ? 'text-yellow' : 'text-text' }, { label: 'Failed · 24h', value: processing?.failedLast24h ?? 0, tone: (processing?.failedLast24h ?? 0) > 0 ? 'text-red' : 'text-text' }, { label: 'Quarantined · 24h', value: processing?.quarantinedLast24h ?? 0, tone: (processing?.quarantinedLast24h ?? 0) > 0 ? 'text-red' : 'text-text' }] as item, index (item.label)}
					<div
						class={cn(
							'p-4 sm:px-5',
							index % 2 === 1 && 'border-l border-white/[0.055]',
							index >= 2 && 'border-t border-white/[0.055] lg:border-t-0',
							index > 0 && 'lg:border-l lg:border-white/[0.055]',
						)}
					>
						<p class="stat-label">{item.label}</p>
						<p
							class={cn(
								'mt-2 text-[23px] leading-none font-semibold tracking-[-0.045em] tabular-nums',
								item.tone,
							)}
						>
							<MorphText text={String(item.value)} />
						</p>
					</div>
				{/each}
			</div>
			{#if processing?.oldestProcessingAt}
				<p class="text-overlay0 border-t border-white/[0.055] px-4 py-2.5 text-[9px] sm:px-5">
					Oldest processing upload started {relativeTime(processing.oldestProcessingAt)}.
				</p>
			{/if}
		</section>

		<div class="mt-4 grid gap-4 xl:grid-cols-[0.9fr_1.1fr]">
			<section class="card overflow-hidden" aria-labelledby="sources-title">
				<div class="border-b border-white/[0.055] p-4 sm:p-5">
					<h3 id="sources-title" class="text-[13px] font-semibold tracking-[-0.02em]">
						Upload sources
					</h3>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">Where uploads originate.</p>
				</div>
				<ul class="divide-y divide-white/[0.045]">
					{#each sources as source (source.source)}
						<li class="px-4 py-3 sm:px-5">
							<div class="flex items-center justify-between gap-3">
								<span class="text-subtext0 text-[10.5px]">
									{UPLOAD_SOURCE_LABELS[source.source]}
								</span>
								<span class="text-text text-[10px] font-medium tabular-nums">
									{source.count}
									<span class="text-overlay0 ml-1 text-[9px]">
										{sourcePercent(source.count).toFixed(0)}%
									</span>
								</span>
							</div>
							<div class="bg-surface1/60 mt-1.5 h-1.5 overflow-hidden rounded-full">
								<div
									class="bg-lavender h-full rounded-full"
									style={`width:${sourcePercent(source.count)}%`}
								></div>
							</div>
						</li>
					{/each}
				</ul>
			</section>

			<section class="card overflow-hidden" aria-labelledby="leaders-title">
				<div
					class="flex items-start justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5"
				>
					<div>
						<h3 id="leaders-title" class="text-[13px] font-semibold tracking-[-0.02em]">
							Storage leaders
						</h3>
						<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
							Accounts using the most of their allocated space.
						</p>
					</div>
					<a
						href="/admin/users"
						class="text-overlay0 hover:text-text inline-flex items-center gap-1.5 text-[10.5px] font-medium transition-colors"
					>
						All users
						<ArrowRight class="size-3" aria-hidden="true" />
					</a>
				</div>

				{#if topUsers.length === 0}
					<div class="text-overlay0 p-8 text-center text-xs">No accounts yet.</div>
				{:else}
					<ul class="divide-y divide-white/[0.045]">
						{#each topUsers as user (user.id)}
							{@const relative = topStorage > 0 ? (user.storageUsedBytes / topStorage) * 100 : 0}
							<li class="flex items-center gap-3 px-4 py-3 sm:px-5">
								<div
									class="text-subtext0 border-surface1/50 bg-surface0/60 grid size-7 shrink-0 place-items-center rounded-full border text-[8px] font-bold"
									aria-hidden="true"
								>
									{user.username.slice(0, 2).toUpperCase()}
								</div>
								<div class="min-w-0 flex-1">
									<div class="flex items-center justify-between gap-3">
										<p class="text-text truncate text-[10.5px] font-medium">{user.username}</p>
										<p class="text-subtext0 text-[9px] tabular-nums">
											<MorphText text={formatBytes(user.storageUsedBytes)} scale={false} />
											<span class="text-overlay0">of {formatBytes(user.quotaBytes)}</span>
										</p>
									</div>
									<div class="bg-surface1/60 mt-1.5 h-1 overflow-hidden rounded-full">
										<div class="bg-mauve h-full rounded-full" style={`width:${relative}%`}></div>
									</div>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		</div>
	{:else}
		<div class="card p-10 text-center">
			<p class="text-subtext0 text-xs">System health is unavailable.</p>
			<Button
				variant="secondary"
				size="sm"
				class="mt-3"
				onclick={() => void admin.loadSystem(true)}
			>
				Try again
			</Button>
		</div>
	{/if}
</div>
