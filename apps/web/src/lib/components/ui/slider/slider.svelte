<script lang="ts">
	import { Slider as SliderPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';

	type Props = {
		id?: string;
		value?: number;
		min?: number;
		max?: number;
		step?: number;
		disabled?: boolean;
		class?: string;
		'aria-label'?: string;
		onValueChange?: (value: number) => void;
	};

	let {
		value = $bindable(0),
		min = 0,
		max = 100,
		step = 1,
		class: className,
		...restProps
	}: Props = $props();
</script>

<SliderPrimitive.Root
	type="single"
	bind:value
	{min}
	{max}
	{step}
	data-slot="slider"
	class={cn(
		'relative flex h-5 w-full touch-none items-center select-none data-disabled:opacity-50',
		className,
	)}
	{...restProps}
>
	<span class="bg-muted absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full"></span>
	<SliderPrimitive.Range class="bg-primary absolute h-1.5 rounded-full" />
	<SliderPrimitive.Thumb
		index={0}
		class="border-primary bg-background focus-visible:ring-ring block size-4 shrink-0 rounded-full border-2 shadow-sm transition-[color,box-shadow] focus-visible:ring-4 focus-visible:outline-none"
	/>
</SliderPrimitive.Root>
