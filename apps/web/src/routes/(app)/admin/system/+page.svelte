<script lang="ts">
	import {
		AlertTriangle,
		ArrowRight,
		Clock,
		Database,
		Eye,
		HardDrive,
		Lock,
		RefreshCw,
		Server,
		Users,
	} from '@lucide/svelte';
	import { UPLOAD_SOURCE_LABELS, formatBytes, relativeTime } from '@kuva/shared';
	import { uploadKindMeta, uploadStatusMeta } from '$lib/admin-meta';
	import AnimatedNumber from '$lib/components/AnimatedNumber.svelte';
	import Button from '$lib/components/Button.svelte';
	import { admin } from '$lib/realtime/admin.svelte';
	import { cn } from '$lib/utils';

	const system = $derived(admin.system);
	const stats = $derived(admin.stats);
	const kinds = $derived(system?.uploadsByKind ?? []);
	const kindBytes = $derived(kinds.reduce((sum, kind) => sum + kind.bytes, 0));
	const sources = $derived(system?.uploadsBySource ?? []);
	const sourceTotal = $derived(sources.reduce((sum, source) => sum + source.count, 0));
	const statuses = $derived(system?.uploadsByStatus ?? []);
	const statusTotal = $derived(statuses.reduce((sum, status) => sum + status.count, 0));
	const topUsers = $derived(
		[...admin.users].sort((a, b) => b.storageUsedBytes - a.storageUsedBytes).slice(0, 5),
	);
	const topStorage = $derived(topUsers[0]?.storageUsedBytes ?? 0);
	const totalQuota = $derived(admin.users.reduce((sum, user) => sum + user.quotaBytes, 0));
	const totalStorage = $derived(stats?.totalStorageBytes ?? 0);
	const capacityPercent = $derived(
		totalQuota > 0 ? Math.min(100, (totalStorage / totalQuota) * 100) : 0,
	);
	const storageFormatter = (value: number): string => formatBytes(value);

	const services = $derived([
		{
			label: 'API & database',
			ok: Boolean(system),
			detail: system ? `${system.databaseLatencyMs} ms query` : 'Unavailable',
			icon: Database,
		},
		{
			label: 'Invitation store',
			ok: Boolean(system?.invitationStore),
			detail: system?.invitationStore ? 'Connected' : 'Unavailable',
			icon: Server,
		},
		{
			label: 'Realtime',
			ok: Boolean(stats),
			detail: `${stats?.activeConnections ?? 0} connected`,
			icon: Eye,
		},
		{
			label: 'Uptime',
			ok: Boolean(system),
			detail: system ? formatUptime(system.uptimeSeconds) : 'Unavailable',
			icon: Clock,
		},
	]);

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
				Service health, storage composition and the accounts using the most space.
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
		<div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
			{#each Array(4) as _, index (index)}
				<div class="card p-5">
					<div class="skeleton h-2.5 w-20 rounded"></div>
					<div class="skeleton mt-4 h-6 w-28 rounded"></div>
				</div>
			{/each}
		</div>
	{:else if system}
		<div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
			{#each services as service (service.label)}
				{@const Icon = service.icon}
				<div class="card p-4">
					<div class="flex items-center justify-between gap-2">
						<span
							class="text-subtext0 grid size-7 place-items-center rounded-lg border border-white/[0.055] bg-white/[0.035]"
						>
							<Icon class="size-3.5" aria-hidden="true" />
						</span>
						<span
							class={cn(
								'inline-flex items-center gap-1.5 text-[8px] font-semibold tracking-[0.08em] uppercase',
								service.ok ? 'text-green' : 'text-red',
							)}
						>
							<span class={cn('size-1.5 rounded-full', service.ok ? 'bg-green' : 'bg-red')}></span>
							{service.ok ? 'Online' : 'Issue'}
						</span>
					</div>
					<p class="stat-label mt-4">{service.label}</p>
					<p class="mt-1 text-[12px] font-medium">{service.detail}</p>
				</div>
			{/each}
		</div>

		<div class="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
			{#each [{ label: 'Total views', value: system.totalViews, icon: Eye, format: undefined }, { label: 'Protected', value: system.protectedUploads, icon: Lock, format: undefined }, { label: 'Expiring', value: system.expiringUploads, icon: Clock, format: undefined }, { label: 'Storage used', value: system.uploadsByKind.reduce((sum, kind) => sum + kind.bytes, 0), icon: HardDrive, format: storageFormatter }] as metric (metric.label)}
				{@const Icon = metric.icon}
				<div class="kpi-card">
					<div class="flex items-start justify-between gap-3">
						<p class="stat-label">{metric.label}</p>
						<span class="stat-icon"><Icon class="size-3.5" aria-hidden="true" /></span>
					</div>
					<p class="mt-4 text-[27px] leading-none font-semibold tracking-[-0.045em] tabular-nums">
						<AnimatedNumber value={metric.value} format={metric.format} />
					</p>
				</div>
			{/each}
		</div>

		<div class="mt-4 grid gap-4 xl:grid-cols-[1.15fr_0.85fr]">
			<section class="card overflow-hidden" aria-labelledby="storage-profile-title">
				<div class="border-b border-white/[0.055] p-4 sm:p-5">
					<h3 id="storage-profile-title" class="text-[13px] font-semibold tracking-[-0.02em]">
						Storage profile
					</h3>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
						How {formatBytes(kindBytes)} is distributed across content types.
					</p>
				</div>
				<div class="p-4 sm:p-5">
					<div class="bg-surface1/70 flex h-3 overflow-hidden rounded-full">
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
					<ul class="mt-5 space-y-3">
						{#each kinds as kind (kind.kind)}
							{@const meta = uploadKindMeta[kind.kind]}
							{@const Icon = meta.icon}
							<li class="flex items-center gap-3">
								<span
									class={cn('grid size-7 place-items-center rounded-lg border', meta.chipClass)}
								>
									<Icon class="size-3.5" aria-hidden="true" />
								</span>
								<div class="min-w-0 flex-1">
									<div class="flex items-center justify-between gap-3">
										<span class="text-subtext0 text-[10.5px]">{meta.label}</span>
										<span class="text-text text-[10px] font-medium tabular-nums">
											{formatBytes(kind.bytes)}
										</span>
									</div>
									<div class="bg-surface1/60 mt-1.5 h-1 overflow-hidden rounded-full">
										<div
											class={cn('h-full rounded-full', meta.barClass)}
											style={`width:${kindPercent(kind.bytes)}%`}
										></div>
									</div>
								</div>
								<span class="text-overlay0 w-10 text-right text-[9px] tabular-nums"
									>{kind.count}</span
								>
							</li>
						{/each}
					</ul>
					<div class="mt-5 border-t border-white/[0.055] pt-4">
						<div class="flex items-center justify-between text-[9.5px]">
							<span class="text-overlay0">Allocated capacity</span>
							<span class="text-subtext0 tabular-nums">
								{formatBytes(totalStorage)} / {formatBytes(totalQuota)}
							</span>
						</div>
						<div class="bg-surface1/70 mt-2 h-1.5 overflow-hidden rounded-full">
							<div class="bg-mauve h-full rounded-full" style={`width:${capacityPercent}%`}></div>
						</div>
					</div>
				</div>
			</section>

			<section class="card overflow-hidden" aria-labelledby="sources-title">
				<div class="border-b border-white/[0.055] p-4 sm:p-5">
					<h3 id="sources-title" class="text-[13px] font-semibold tracking-[-0.02em]">
						Upload sources
					</h3>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
						Where uploads originate across the instance.
					</p>
				</div>
				<ul class="divide-y divide-white/[0.045]">
					{#each sources as source (source.source)}
						<li class="px-4 py-3.5 sm:px-5">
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
							<div class="bg-surface1/60 mt-2 h-1.5 overflow-hidden rounded-full">
								<div
									class="bg-lavender h-full rounded-full"
									style={`width:${sourcePercent(source.count)}%`}
								></div>
							</div>
						</li>
					{/each}
				</ul>
				<div class="text-overlay0 border-t border-white/[0.045] px-4 py-3 text-[9px] sm:px-5">
					{sourceTotal} total {sourceTotal === 1 ? 'upload' : 'uploads'}
				</div>
			</section>
		</div>

		<div class="mt-4 grid gap-4 xl:grid-cols-[0.8fr_1.2fr]">
			<section class="card overflow-hidden" aria-labelledby="status-title">
				<div class="border-b border-white/[0.055] p-4 sm:p-5">
					<h3 id="status-title" class="text-[13px] font-semibold tracking-[-0.02em]">
						Processing status
					</h3>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
						Current state of every upload row.
					</p>
				</div>
				<ul class="divide-y divide-white/[0.045]">
					{#each statuses as status (status.status)}
						<li class="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
							<span
								class={cn(
									'rounded-md border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide uppercase',
									uploadStatusMeta[status.status].chipClass,
								)}
							>
								{uploadStatusMeta[status.status].label}
							</span>
							<div class="flex items-center gap-3">
								<span class="text-subtext0 text-[10px] tabular-nums">
									{statusTotal > 0 ? Math.round((status.count / statusTotal) * 100) : 0}%
								</span>
								<span class="text-text w-8 text-right text-[11px] font-medium tabular-nums">
									{status.count}
								</span>
							</div>
						</li>
					{/each}
				</ul>
				<div class="text-overlay0 border-t border-white/[0.045] px-4 py-3 text-[9px] sm:px-5">
					{statusTotal} total {statusTotal === 1 ? 'upload' : 'uploads'}
				</div>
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
							<li class="flex items-center gap-3 px-4 py-3.5 sm:px-5">
								<div
									class="text-subtext0 border-surface1/50 bg-surface0/60 grid size-8 shrink-0 place-items-center rounded-full border text-[9px] font-bold"
									aria-hidden="true"
								>
									{user.username.slice(0, 2).toUpperCase()}
								</div>
								<div class="min-w-0 flex-1">
									<div class="flex items-center justify-between gap-3">
										<p class="text-text truncate text-[11px] font-medium">{user.username}</p>
										<p class="text-subtext0 text-[9.5px] tabular-nums">
											{formatBytes(user.storageUsedBytes)}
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

				<div
					class="text-overlay0 flex items-center gap-1.5 border-t border-white/[0.045] px-4 py-3 text-[9px] sm:px-5"
				>
					<Users class="size-2.5" aria-hidden="true" />
					{admin.users.length}
					{admin.users.length === 1 ? 'account' : 'accounts'} · {formatBytes(totalQuota)} allocated
				</div>
			</section>
		</div>

		<div class="text-overlay0 mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[10px]">
			<span class="flex items-center gap-1.5">
				<Database class="size-3" aria-hidden="true" />
				Snapshot {relativeTime(system.generatedAt)}
			</span>
			<span>Refreshes on demand</span>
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
