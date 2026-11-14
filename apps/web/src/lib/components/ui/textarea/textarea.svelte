<script lang="ts">
	import { cn, type WithElementRef, type WithoutChildren } from '#lib/utils.js';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		value = $bindable(),
		class: className,
		'data-slot': dataSlot = 'textarea',
		...restProps
	}: WithoutChildren<WithElementRef<HTMLTextareaAttributes>> = $props();
</script>

<textarea
	bind:this={ref}
	data-slot={dataSlot}
	class={cn(
		'focus-visible:border-ring/45 focus-visible:ring-ring/10 aria-invalid:ring-destructive/20 aria-invalid:border-destructive placeholder:text-overlay0/80 bg-crust/35 flex field-sizing-content min-h-16 w-full rounded-[var(--radius-control-lg)] border border-white/[0.075] px-3 py-2.5 text-[13px] leading-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.025)] transition-[color,background-color,border-color,box-shadow] duration-200 outline-none hover:border-white/[0.12] focus-visible:ring-4 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-3',
		className,
	)}
	bind:value
	{...restProps}></textarea>
