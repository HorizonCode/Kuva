<script lang="ts">
	import MorphText from '#lib/components/MorphText.svelte';
	import { realtime } from '#lib/realtime/client.svelte.ts';
	import { cn } from '#lib/utils.ts';

	let { showLabel = true, class: className = '' }: { showLabel?: boolean; class?: string } =
		$props();

	const labels = {
		connected: 'Live',
		reconnecting: 'Reconnecting',
		offline: 'Offline',
	} as const;

	let label = $derived(labels[realtime.status]);
</script>

<div
	class={cn('inline-flex items-center gap-2', className)}
	title={`Realtime: ${label}`}
	aria-label={`Realtime connection: ${label}`}
>
	<span class="relative flex size-2.5 shrink-0" aria-hidden="true">
		{#if realtime.status === 'connected'}
			<span class="bg-green/25 absolute inset-0 rounded-full motion-safe:animate-ping"></span>
			<span class="bg-green relative size-2.5 rounded-full shadow-[0_0_8px_rgba(166,227,161,0.55)]"
			></span>
		{:else if realtime.status === 'reconnecting'}
			<span class="bg-yellow/25 absolute inset-0 animate-pulse rounded-full"></span>
			<span class="bg-yellow relative size-2.5 rounded-full"></span>
		{:else}
			<span class="border-overlay0 bg-surface1 relative size-2.5 rounded-full border"></span>
		{/if}
	</span>
	{#if showLabel}
		<span
			class="text-overlay0 text-[11px] font-medium transition-colors"
			class:text-green={realtime.status === 'connected'}
			aria-live="polite"
		>
			<MorphText text={label} scale={false} />
		</span>
	{/if}
</div>
