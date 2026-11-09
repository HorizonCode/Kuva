<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLInputAttributes, HTMLInputTypeAttribute } from 'svelte/elements';

	type InputType = Exclude<HTMLInputTypeAttribute, 'file'>;

	type Props = WithElementRef<
		Omit<HTMLInputAttributes, 'type'> &
			({ type: 'file'; files?: FileList } | { type?: InputType; files?: undefined })
	>;

	let {
		ref = $bindable(null),
		value = $bindable(),
		type,
		files = $bindable(),
		class: className,
		'data-slot': dataSlot = 'input',
		...restProps
	}: Props = $props();
</script>

{#if type === 'file'}
	<input
		bind:this={ref}
		data-slot={dataSlot}
		class={cn(
			'aria-invalid:ring-destructive/20 aria-invalid:border-destructive file:text-foreground placeholder:text-overlay0/80 bg-crust/35 focus-visible:border-ring/45 focus-visible:ring-ring/10 h-10 w-full min-w-0 rounded-[var(--radius-control-lg)] border border-white/[0.075] px-3 py-1.5 text-[13px] shadow-[inset_0_1px_0_rgba(255,255,255,0.025)] transition-[color,background-color,border-color,box-shadow] duration-200 outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium hover:border-white/[0.12] focus-visible:ring-4 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-3',
			className,
		)}
		type="file"
		bind:files
		bind:value
		{...restProps}
	/>
{:else}
	<input
		bind:this={ref}
		data-slot={dataSlot}
		class={cn(
			'aria-invalid:ring-destructive/20 aria-invalid:border-destructive file:text-foreground placeholder:text-overlay0/80 bg-crust/35 focus-visible:border-ring/45 focus-visible:ring-ring/10 h-10 w-full min-w-0 rounded-[var(--radius-control-lg)] border border-white/[0.075] px-3 py-1.5 text-[13px] shadow-[inset_0_1px_0_rgba(255,255,255,0.025)] transition-[color,background-color,border-color,box-shadow] duration-200 outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium hover:border-white/[0.12] focus-visible:ring-4 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-3',
			className,
		)}
		{type}
		bind:value
		{...restProps}
	/>
{/if}
