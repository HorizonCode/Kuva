<script lang="ts">
	import { tweened } from 'svelte/motion';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from '#lib/utils.ts';

	let {
		value,
		format = (n: number) => new Intl.NumberFormat().format(Math.round(n)),
	}: {
		value: number;
		format?: (value: number) => string;
	} = $props();

	const display = tweened(0, {
		duration: prefersReducedMotion() ? 0 : 480,
		easing: cubicOut,
	});

	$effect(() => {
		void display.set(value);
	});
</script>

<span class="tabular-nums">{format($display)}</span>
