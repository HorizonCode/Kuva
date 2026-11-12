<script lang="ts">
	import { Eye, RefreshCw, Search, Upload } from '@lucide/svelte';
	import type { UploadKind } from '@kuva/shared';
	import { UPLOAD_KINDS, UPLOAD_SOURCE_LABELS, formatBytes, relativeTime } from '@kuva/shared';
	import { uploadKindMeta, uploadStatusMeta } from '$lib/admin-meta';
	import Button from '$lib/components/Button.svelte';
	import MorphText from '$lib/components/MorphText.svelte';
	import { Input } from '$lib/components/ui/input';
	import { admin } from '$lib/realtime/admin.svelte';
	import { cn } from '$lib/utils';

	type KindFilter = 'all' | UploadKind;

	let filter = $state<KindFilter>('all');

	const filters: Array<{ id: KindFilter; label: string }> = [
		{ id: 'all', label: 'All' },
		...UPLOAD_KINDS.map((kind) => ({ id: kind, label: uploadKindMeta[kind].label })),
	];
	const filtered = $derived(admin.activity);
	const currentLabel = $derived(
		filter === 'all' ? 'uploads' : uploadKindMeta[filter].label.toLowerCase(),
	);
</script>

<div>
	<div class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h2 class="text-[19px] font-semibold tracking-[-0.035em]">Activity</h2>
			<p class="text-subtext0 mt-1 text-[12px] leading-5">
				The latest {admin.activity.length} of {admin.activityTotal} uploads across every account.
			</p>
		</div>
		<Button
			variant="secondary"
			size="sm"
			loading={admin.activityLoading}
			onclick={() => void admin.loadActivity(true)}
		>
			<RefreshCw class="size-3.5" aria-hidden="true" />
			Refresh
		</Button>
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
					data-active={filter === item.id}
					aria-pressed={filter === item.id}
					onclick={() => {
						filter = item.id;
						void admin.setActivityKind(item.id);
					}}
				>
					{item.label}
				</button>
			{/each}
		</div>
		<p class="text-overlay0 text-[10px] tabular-nums">
			{admin.activityTotal}
			{currentLabel}
		</p>
	</div>

	<div class="relative mt-3 max-w-xs">
		<Search
			class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
			aria-hidden="true"
		/>
		<Input
			class="h-9 pl-9 text-[11px]"
			placeholder="Search uploads or owners…"
			aria-label="Search admin activity"
			bind:value={admin.activitySearch}
			onkeydown={(event) =>
				event.key === 'Enter' && void admin.setActivitySearch(admin.activitySearch)}
		/>
	</div>

	<div class="card mt-3 overflow-hidden">
		{#if admin.activityLoading || (!admin.activityLoaded && !admin.activityError)}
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
					{admin.activity.length === 0 ? 'No uploads yet' : 'Nothing in this category'}
				</p>
				<p class="text-overlay0 mt-1.5 max-w-sm text-[10.5px] leading-5">
					{admin.activity.length === 0
						? 'Uploads from every member will appear here as they happen.'
						: `There are no ${currentLabel} in the latest activity.`}
				</p>
			</div>
		{:else}
			<div class="overflow-x-auto">
				<table class="w-full min-w-[900px] border-collapse text-left">
					<thead>
						<tr
							class="text-overlay0 border-b border-white/[0.06] text-[9px] tracking-[0.12em] uppercase"
						>
							<th class="px-4 py-3 font-semibold">Upload</th>
							<th class="px-4 py-3 font-semibold">Owner</th>
							<th class="px-4 py-3 font-semibold">Type</th>
							<th class="px-4 py-3 font-semibold">Size</th>
							<th class="px-4 py-3 font-semibold">Views</th>
							<th class="px-4 py-3 font-semibold">Status</th>
							<th class="px-4 py-3 font-semibold">Source</th>
							<th class="px-4 py-3 text-right font-semibold">Created</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-white/[0.045]">
						{#each filtered as upload (upload.id)}
							{@const meta = uploadKindMeta[upload.kind]}
							{@const Icon = meta.icon}
							<tr class="text-[11.5px] transition-colors hover:bg-white/[0.028]">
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
											<p class="text-text max-w-52 truncate font-medium">{upload.name}</p>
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
								<td class="text-subtext0 px-4 py-3 tabular-nums">{formatBytes(upload.sizeBytes)}</td
								>
								<td class="px-4 py-3">
									<span class="text-subtext0 inline-flex items-center gap-1 tabular-nums">
										<Eye class="text-overlay0 size-3" aria-hidden="true" />
										<MorphText text={String(upload.views)} />
									</span>
								</td>
								<td class="px-4 py-3">
									<span
										class={cn(
											'rounded-md border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide uppercase',
											uploadStatusMeta[upload.status].chipClass,
										)}
									>
										<MorphText text={uploadStatusMeta[upload.status].label} scale={false} />
									</span>
								</td>
								<td class="text-subtext0 px-4 py-3">{UPLOAD_SOURCE_LABELS[upload.source]}</td>
								<td class="text-overlay0 px-4 py-3 text-right">{relativeTime(upload.createdAt)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</div>

	{#if admin.activityHasMore}
		<div class="mt-3 flex justify-center">
			<Button
				variant="secondary"
				size="sm"
				loading={admin.activityLoading}
				onclick={() => void admin.loadMoreActivity()}>Load more</Button
			>
		</div>
	{/if}

	<div class="text-overlay0 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[10px]">
		<span class="flex items-center gap-1.5">
			<Upload class="size-3" aria-hidden="true" />
			Newest first · {admin.activity.length} of {admin.activityTotal} uploads loaded
		</span>
		<span>Refresh for the latest cross-account activity</span>
	</div>
</div>
