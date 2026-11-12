<script lang="ts">
	import type { QuotaDTO } from '@kuva/shared';
	import { formatBytes } from '@kuva/shared';
	import MorphText from '$lib/components/MorphText.svelte';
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

	const indicatorTone = $derived(
		percent >= 95
			? '[&>[data-slot=progress-indicator]]:bg-red'
			: percent >= 80
				? '[&>[data-slot=progress-indicator]]:bg-yellow'
				: '',
	);
</script>

<div class={cn('w-full', className)}>
	{#if quota}
		<div
			class={cn(
				'mb-2',
				compact ? 'flex flex-col gap-0.5' : 'flex items-baseline justify-between gap-2',
			)}
		>
			<span class={compact ? 'text-subtext0 text-[11px] font-medium' : 'text-subtext0 text-xs'}>
				Storage
			</span>
			<span
				class={cn(
					'text-overlay0 text-[11px] tabular-nums',
					compact && 'whitespace-nowrap',
				)}
			>
				<span class="text-subtext0"><MorphText text={formatBytes(quota.usedBytes)} /></span>
				of <MorphText text={formatBytes(quota.quotaBytes)} />
			</span>
		</div>
		<Progress
			value={percent}
			aria-label="Storage used"
			aria-valuetext={`${formatBytes(quota.usedBytes)} of ${formatBytes(quota.quotaBytes)}`}
			class={cn(
				'[&>[data-slot=progress-indicator]]:bg-mauve bg-white/[0.06]',
				compact ? 'h-1.5' : 'h-2',
				indicatorTone,
			)}
		/>
	{:else}
		<div class="mb-2 flex items-center justify-between">
			<div class="skeleton h-2.5 w-14 rounded"></div>
			<div class="skeleton h-2.5 w-24 rounded"></div>
		</div>
		<div class="skeleton h-1.5 w-full rounded-full"></div>
	{/if}
</div>
