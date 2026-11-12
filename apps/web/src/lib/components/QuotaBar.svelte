<script lang="ts">
	import type { QuotaDTO } from '@kuva/shared';
	import { formatBytes } from '@kuva/shared';
	import MorphText from '$lib/components/MorphText.svelte';
	import ProgressRing from '$lib/components/ProgressRing.svelte';
	import { Progress } from '$lib/components/ui/progress';
	import { cn } from '$lib/utils';

	let {
		quota,
		compact = false,
		class: className = '',
	}: {
		quota: QuotaDTO | null;
		compact?: boolean;
		class?: string;
	} = $props();

	let percent = $derived(
		quota && quota.quotaBytes > 0
			? Math.min(100, Math.max(0, (quota.usedBytes / quota.quotaBytes) * 100))
			: 0,
	);

	const tone = $derived<'mauve' | 'yellow' | 'red'>(
		percent >= 95 ? 'red' : percent >= 80 ? 'yellow' : 'mauve',
	);

	const indicatorTone = $derived(
		tone === 'red'
			? '[&>[data-slot=progress-indicator]]:bg-red'
			: tone === 'yellow'
				? '[&>[data-slot=progress-indicator]]:bg-yellow'
				: '',
	);
</script>

<div class={cn('w-full', className)}>
	{#if quota}
		{#if compact}
			<div class="flex items-center gap-3">
				<ProgressRing progress={percent} size={44} stroke={4} tone={tone} />
				<div class="min-w-0 flex-1">
					<p class="text-overlay0 text-[9px] font-semibold tracking-[0.14em] uppercase">
						Storage
					</p>
					<p
						class="text-text mt-1.5 text-[12px] leading-none font-semibold whitespace-nowrap tabular-nums"
					>
						<MorphText text={formatBytes(quota.usedBytes)} />
					</p>
					<p class="text-overlay0 mt-1 text-[9.5px] leading-none whitespace-nowrap tabular-nums">
						of <MorphText text={formatBytes(quota.quotaBytes)} />
					</p>
				</div>
			</div>
		{:else}
			<div class="mb-2 flex items-baseline justify-between gap-2">
				<span class="text-subtext0 text-xs">Storage</span>
				<span class="text-overlay0 text-[11px] tabular-nums">
					<span class="text-subtext0"><MorphText text={formatBytes(quota.usedBytes)} /></span>
					of <MorphText text={formatBytes(quota.quotaBytes)} />
				</span>
			</div>
			<Progress
				value={percent}
				aria-label="Storage used"
				aria-valuetext={`${formatBytes(quota.usedBytes)} of ${formatBytes(quota.quotaBytes)}`}
				class={cn(
					'[&>[data-slot=progress-indicator]]:bg-mauve bg-white/[0.06] h-2',
					indicatorTone,
				)}
			/>
		{/if}
	{:else}
		{#if compact}
			<div class="flex items-center gap-3" aria-hidden="true">
				<div class="skeleton size-11 shrink-0 rounded-full"></div>
				<div class="min-w-0 flex-1 space-y-2">
					<div class="skeleton h-1.5 w-12 rounded"></div>
					<div class="skeleton h-2.5 w-20 rounded"></div>
					<div class="skeleton h-1.5 w-16 rounded"></div>
				</div>
			</div>
		{:else}
			<div class="mb-2 flex items-center justify-between">
				<div class="skeleton h-2.5 w-14 rounded"></div>
				<div class="skeleton h-2.5 w-24 rounded"></div>
			</div>
			<div class="skeleton h-2 w-full rounded-full"></div>
		{/if}
	{/if}
</div>
