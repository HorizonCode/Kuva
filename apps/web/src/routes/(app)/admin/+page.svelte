<script lang="ts">
	import {
		AlertTriangle,
		ArrowRight,
		Clock,
		Database,
		Eye,
		HardDrive,
		ShieldCheck,
		Upload,
		Users,
	} from '@lucide/svelte';
	import { UPLOAD_SOURCE_LABELS, formatBytes, relativeTime } from '@kuva/shared';
	import { uploadKindMeta, uploadStatusMeta } from '#lib/admin-meta.ts';
	import { auth } from '#lib/auth.svelte.ts';
	import Button from '#lib/components/Button.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import { admin } from '#lib/realtime/admin.svelte.ts';
	import { cn } from '#lib/utils.ts';

	const stats = $derived(admin.stats);
	const recentUsers = $derived(admin.users.slice(0, 4));
	const recentUploads = $derived(admin.activity.slice(0, 6));
	const kinds = $derived(admin.system?.uploadsByKind ?? []);
	const kindBytes = $derived(kinds.reduce((sum, kind) => sum + kind.bytes, 0));
	const kindCount = $derived(kinds.reduce((sum, kind) => sum + kind.count, 0));
	const totalQuota = $derived(admin.users.reduce((sum, user) => sum + user.quotaBytes, 0));
	const totalStorage = $derived(stats?.totalStorageBytes ?? 0);
	const capacityPercent = $derived(
		totalQuota > 0 ? Math.min(100, (totalStorage / totalQuota) * 100) : 0,
	);
	const disabledAccounts = $derived(admin.users.filter((user) => user.disabled).length);
	const nearQuota = $derived(
		admin.users.filter(
			(user) => user.quotaBytes > 0 && user.storageUsedBytes / user.quotaBytes >= 0.9,
		).length,
	);
	const activeInvites = $derived(
		admin.invitations.filter((invitation) => invitation.status === 'active').length,
	);
	const storageFormatter = (value: number): string => formatBytes(value);
	const storagePercent = (bytes: number): number => (kindBytes > 0 ? (bytes / kindBytes) * 100 : 0);

	const alerts = $derived([
		...(disabledAccounts > 0
			? [
					{
						title: `${disabledAccounts} disabled ${disabledAccounts === 1 ? 'account' : 'accounts'}`,
						detail: 'These members cannot sign in or upload.',
						href: '/admin/users',
						tone: 'text-red',
						dot: 'bg-red',
					},
				]
			: []),
		...(nearQuota > 0
			? [
					{
						title: `${nearQuota} ${nearQuota === 1 ? 'account is' : 'accounts are'} near quota`,
						detail: 'Review their limit before uploads start failing.',
						href: '/admin/users',
						tone: 'text-yellow',
						dot: 'bg-yellow',
					},
				]
			: []),
		...(admin.system && admin.system.expiringUploads > 0
			? [
					{
						title: `${admin.system.expiringUploads} ${admin.system.expiringUploads === 1 ? 'upload has' : 'uploads have'} an expiry`,
						detail: 'They will disappear automatically when their time is up.',
						href: '/admin/activity',
						tone: 'text-mauve',
						dot: 'bg-mauve',
					},
				]
			: []),
		...(admin.system && !admin.system.invitationStore
			? [
					{
						title: 'Invitation store is unreachable',
						detail: 'Registration codes cannot be created or redeemed.',
						href: '/admin/system',
						tone: 'text-red',
						dot: 'bg-red',
					},
				]
			: []),
	]);

	function reloadDashboard(): void {
		void admin.load(true);
		void admin.loadActivity(true);
		void admin.loadSystem(true);
	}
</script>

<div>
	<div class="mb-5 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h2 class="text-[19px] font-semibold tracking-[-0.035em]">Overview</h2>
			<p class="text-subtext0 mt-1 text-[12px] leading-5">
				A live snapshot of storage, uploads and the people using this instance.
			</p>
		</div>
		<a
			href="/admin/system"
			class="text-overlay0 hover:text-text inline-flex items-center gap-1.5 text-[10.5px] font-medium transition-colors"
		>
			System details
			<ArrowRight class="size-3" aria-hidden="true" />
		</a>
	</div>

	{#if admin.error || admin.activityError || admin.systemError}
		<div
			class="border-red/15 bg-red/[0.045] mb-5 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between"
		>
			<p class="text-subtext0 text-[11.5px] leading-5">
				{admin.error ?? admin.activityError ?? admin.systemError}
			</p>
			<Button variant="secondary" size="sm" onclick={reloadDashboard}>Try again</Button>
		</div>
	{/if}

	<div class="stagger-grid grid grid-cols-2 gap-3 lg:grid-cols-4">
		{#each [{ label: 'Users', value: stats?.totalUsers ?? admin.users.length, icon: Users, format: undefined }, { label: 'Uploads', value: stats?.totalUploads ?? 0, icon: Upload, format: undefined }, { label: 'Storage', value: stats?.totalStorageBytes ?? 0, icon: HardDrive, format: storageFormatter }, { label: 'Live connections', value: stats?.activeConnections ?? 0, icon: Eye, format: undefined }] as card (card.label)}
			{@const Icon = card.icon}
			{@const displayValue = card.format ? card.format(card.value) : card.value.toLocaleString()}
			<div class="kpi-card">
				<div class="flex items-start justify-between gap-3">
					<p class="stat-label">{card.label}</p>
					<span class="stat-icon"><Icon class="size-3.5" aria-hidden="true" /></span>
				</div>
				<p class="mt-4 text-[27px] leading-none font-semibold tracking-[-0.045em] tabular-nums">
					<MorphText text={displayValue} />
				</p>
			</div>
		{/each}
	</div>

	<div class="mt-6 grid gap-4 xl:grid-cols-[1.2fr_0.8fr]">
		<section class="card overflow-hidden" aria-labelledby="recent-uploads-title">
			<div class="flex items-start justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5">
				<div class="flex items-start gap-3">
					<span
						class="border-lavender/15 bg-lavender/[0.06] text-lavender grid size-9 shrink-0 place-items-center rounded-xl border"
					>
						<Upload class="size-4" aria-hidden="true" />
					</span>
					<div>
						<h3 id="recent-uploads-title" class="text-[13px] font-semibold tracking-[-0.02em]">
							Recent uploads
						</h3>
						<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
							The newest content from every member.
						</p>
					</div>
				</div>
				<a
					href="/admin/activity"
					class="text-overlay0 hover:text-text inline-flex items-center gap-1.5 text-[10.5px] font-medium transition-colors"
				>
					Open activity
					<ArrowRight class="size-3" aria-hidden="true" />
				</a>
			</div>

			{#if admin.activityLoading || (!admin.activityLoaded && !admin.activityError)}
				<div class="space-y-px p-4">
					{#each Array(5) as _, index (index)}
						<div class="flex items-center gap-3 py-3">
							<div class="skeleton size-8 rounded-lg"></div>
							<div class="flex-1 space-y-2">
								<div class="skeleton h-3 w-32 rounded"></div>
								<div class="skeleton h-2.5 w-44 rounded"></div>
							</div>
						</div>
					{/each}
				</div>
			{:else if admin.activityError}
				<div class="p-6 text-center">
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
			{:else if recentUploads.length === 0}
				<div class="text-overlay0 p-10 text-center text-xs">
					No uploads yet. Activity will appear here as soon as someone shares something.
				</div>
			{:else}
				<ul class="divide-y divide-white/[0.045]">
					{#each recentUploads as upload (upload.id)}
						{@const meta = uploadKindMeta[upload.kind]}
						{@const Icon = meta.icon}
						<li class="flex items-center gap-3 px-4 py-3.5 sm:px-5">
							<span
								class={cn(
									'grid size-8 shrink-0 place-items-center rounded-lg border',
									meta.chipClass,
								)}
							>
								<Icon class="size-3.5" aria-hidden="true" />
							</span>
							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-2">
									<p class="text-text truncate text-[11.5px] font-medium">{upload.name}</p>
									{#if upload.status !== 'ready'}
										<span
											class={cn(
												'shrink-0 rounded border px-1.5 py-0.5 text-[8px] font-semibold uppercase',
												uploadStatusMeta[upload.status].chipClass,
											)}
										>
											<MorphText text={uploadStatusMeta[upload.status].label} scale={false} />
										</span>
									{/if}
								</div>
								<p class="text-overlay0 mt-0.5 truncate text-[9.5px]">
									{upload.username} · {UPLOAD_SOURCE_LABELS[upload.source]} · {relativeTime(
										upload.createdAt,
									)}
								</p>
							</div>
							<div class="shrink-0 text-right">
								<p class="text-subtext0 text-[10px] tabular-nums">
									{formatBytes(upload.sizeBytes)}
								</p>
								<p class="text-overlay0 mt-0.5 flex items-center justify-end gap-1 text-[9px]">
									<Eye class="size-2.5" aria-hidden="true" />
									<MorphText text={String(upload.views)} />
								</p>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<section class="card overflow-hidden" aria-labelledby="storage-mix-title">
			<div class="flex items-start justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5">
				<div class="flex items-start gap-3">
					<span
						class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
					>
						<HardDrive class="size-4" aria-hidden="true" />
					</span>
					<div>
						<h3 id="storage-mix-title" class="text-[13px] font-semibold tracking-[-0.02em]">
							Storage mix
						</h3>
						<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
							What is taking up space across the instance.
						</p>
					</div>
				</div>
				<a
					href="/admin/system"
					class="text-overlay0 hover:text-text inline-flex items-center gap-1.5 text-[10.5px] font-medium transition-colors"
				>
					Details
					<ArrowRight class="size-3" aria-hidden="true" />
				</a>
			</div>

			{#if admin.system}
				<div class="p-4 sm:p-5">
					<div class="flex items-end justify-between gap-3">
						<p class="text-[24px] leading-none font-semibold tracking-[-0.04em] tabular-nums">
							{formatBytes(kindBytes)}
						</p>
						<p class="text-overlay0 text-[9.5px]">
							<MorphText text={`${kindCount} uploads`} scale={false} />
						</p>
					</div>

					<div class="bg-surface1/70 mt-4 flex h-2.5 overflow-hidden rounded-full">
						{#each kinds as kind (kind.kind)}
							{@const meta = uploadKindMeta[kind.kind]}
							{#if kind.bytes > 0}
								<div
									class={cn('h-full', meta.barClass)}
									style={`width:${storagePercent(kind.bytes)}%`}
									title={`${meta.label}: ${formatBytes(kind.bytes)}`}
								></div>
							{/if}
						{/each}
					</div>

					<ul class="mt-4 space-y-2.5">
						{#each kinds as kind (kind.kind)}
							{@const meta = uploadKindMeta[kind.kind]}
							{@const Icon = meta.icon}
							<li class="flex items-center gap-2.5">
								<span
									class={cn('grid size-6 place-items-center rounded-md border', meta.chipClass)}
								>
									<Icon class="size-3" aria-hidden="true" />
								</span>
								<span class="text-subtext0 flex-1 text-[10.5px]">{meta.label}</span>
								<span class="text-overlay0 text-[9.5px] tabular-nums">
									<MorphText text={String(kind.count)} />
								</span>
								<span class="text-text w-16 text-right text-[10px] font-medium tabular-nums">
									<MorphText text={formatBytes(kind.bytes)} />
								</span>
							</li>
						{/each}
					</ul>

					<div class="mt-5 border-t border-white/[0.055] pt-4">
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
				</div>
			{:else if admin.systemLoading || (!admin.systemLoaded && !admin.systemError)}
				<div class="space-y-3 p-5">
					<div class="skeleton h-7 w-32 rounded"></div>
					<div class="skeleton h-2.5 w-full rounded-full"></div>
					{#each Array(4) as _, index (index)}
						<div class="skeleton h-6 w-full rounded"></div>
					{/each}
				</div>
			{:else}
				<div class="p-6 text-center">
					<p class="text-subtext0 text-xs">{admin.systemError ?? 'Storage data is unavailable.'}</p>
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
		</section>
	</div>

	<div class="mt-4 grid gap-4 xl:grid-cols-[0.8fr_1.2fr]">
		<section class="card overflow-hidden" aria-labelledby="attention-title">
			<div class="flex items-start gap-3 border-b border-white/[0.055] p-4 sm:p-5">
				<span
					class={cn(
						'grid size-9 shrink-0 place-items-center rounded-xl border',
						alerts.length > 0
							? 'border-yellow/15 bg-yellow/[0.06] text-yellow'
							: 'border-green/15 bg-green/[0.06] text-green',
					)}
				>
					{#if alerts.length > 0}
						<AlertTriangle class="size-4" aria-hidden="true" />
					{:else}
						<ShieldCheck class="size-4" aria-hidden="true" />
					{/if}
				</span>
				<div>
					<h3 id="attention-title" class="text-[13px] font-semibold tracking-[-0.02em]">
						Needs attention
					</h3>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
						Small things worth checking before they grow.
					</p>
				</div>
			</div>

			{#if alerts.length === 0}
				<div class="px-5 py-7">
					<p class="text-green text-[11.5px] font-medium">Everything looks healthy</p>
					<p class="text-overlay0 mt-1.5 text-[10px] leading-5">
						No disabled accounts, quota warnings, expiring uploads or service issues.
					</p>
				</div>
			{:else}
				<ul class="divide-y divide-white/[0.045]">
					{#each alerts as alert (alert.title)}
						<li>
							<a
								href={alert.href}
								class="group flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.025] sm:px-5"
							>
								<span class={cn('mt-1.5 size-1.5 shrink-0 rounded-full', alert.dot)}></span>
								<div class="min-w-0 flex-1">
									<p class={cn('text-[11.5px] font-medium', alert.tone)}>{alert.title}</p>
									<p class="text-overlay0 mt-0.5 text-[9.5px] leading-4">{alert.detail}</p>
								</div>
								<ArrowRight
									class="text-overlay0 group-hover:text-text mt-1 size-3 shrink-0"
									aria-hidden="true"
								/>
							</a>
						</li>
					{/each}
				</ul>
			{/if}

			<div
				class="text-overlay0 flex flex-wrap gap-3 border-t border-white/[0.045] px-4 py-3 text-[9px] sm:px-5"
			>
				<span class="flex items-center gap-1.5">
					<Clock class="size-2.5" aria-hidden="true" />
					<MorphText
						text={`${activeInvites} active ${activeInvites === 1 ? 'invite' : 'invites'}`}
						scale={false}
					/>
				</span>
				<span class="flex items-center gap-1.5">
					<Database class="size-2.5" aria-hidden="true" />
					<MorphText text={`${admin.system?.databaseLatencyMs ?? '—'} ms DB`} scale={false} />
				</span>
			</div>
		</section>

		<section class="card overflow-hidden" aria-labelledby="recent-members-title">
			<div class="flex items-start justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5">
				<div class="flex items-start gap-3">
					<span
						class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
					>
						<Users class="size-4" aria-hidden="true" />
					</span>
					<div>
						<h3 id="recent-members-title" class="text-[13px] font-semibold tracking-[-0.02em]">
							Recent members
						</h3>
						<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
							The newest accounts on this instance.
						</p>
					</div>
				</div>
				<a
					href="/admin/users"
					class="text-overlay0 hover:text-text inline-flex items-center gap-1.5 text-[10.5px] font-medium transition-colors"
				>
					View all
					<ArrowRight class="size-3" aria-hidden="true" />
				</a>
			</div>

			{#if admin.loading || (!admin.loaded && !admin.error)}
				<div class="space-y-px p-4">
					{#each Array(4) as _, index (index)}
						<div class="flex items-center gap-3 py-3">
							<div class="skeleton size-8 rounded-full"></div>
							<div class="flex-1 space-y-2">
								<div class="skeleton h-3 w-28 rounded"></div>
								<div class="skeleton h-2.5 w-40 rounded"></div>
							</div>
						</div>
					{/each}
				</div>
			{:else if recentUsers.length === 0}
				<div class="text-overlay0 p-8 text-center text-xs">No users yet.</div>
			{:else}
				<ul class="divide-y divide-white/[0.045]">
					{#each recentUsers as user (user.id)}
						<li class="flex items-center gap-3 px-4 py-3.5 sm:px-5">
							<div
								class={cn(
									'grid size-8 shrink-0 place-items-center rounded-full border text-[9px] font-bold',
									user.role === 'admin'
										? 'border-mauve/25 bg-mauve/10 text-mauve'
										: 'border-surface1/50 bg-surface0/60 text-subtext0',
								)}
								aria-hidden="true"
							>
								{user.username.slice(0, 2).toUpperCase()}
							</div>
							<div class="min-w-0 flex-1">
								<p class="text-text flex items-center gap-1.5 text-[11.5px] font-medium">
									{user.username}
									{#if user.id === auth.user?.id}
										<span class="text-overlay0 text-[8px] font-normal">(you)</span>
									{/if}
								</p>
								<p class="text-overlay0 mt-0.5 text-[9.5px]">
									<MorphText text={String(user.uploadCount)} />
									{user.uploadCount === 1 ? 'upload' : 'uploads'} · joined {relativeTime(
										user.createdAt,
									)}
								</p>
							</div>
							<span
								class={cn(
									'inline-flex items-center justify-center rounded-md border px-1.5 py-0.5 text-center text-[8px] font-semibold tracking-wide uppercase',
									user.role === 'admin'
										? 'border-mauve/25 bg-mauve/8 text-mauve'
										: 'border-surface1/50 bg-surface0/40 text-subtext0',
								)}
							>
								{user.role}
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>

	<div class="text-overlay0 mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[10px]">
		<span class="flex items-center gap-1.5">
			<Database class="size-3" aria-hidden="true" />
			Stats update live over WebSocket
		</span>
		{#if stats}
			<span>Snapshot {relativeTime(stats.generatedAt)}</span>
		{/if}
	</div>
</div>
