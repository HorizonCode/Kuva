<script lang="ts">
	import { untrack } from 'svelte';
	import { TextMorph as Morph, type TextMorphOptions } from 'torph';

	type Props = Omit<TextMorphOptions, 'element'> & {
		text: string;
		class?: string;
		style?: string;
		as?: string;
	};

	let {
		text,
		locale = 'en',
		duration = 400,
		ease = 'cubic-bezier(0.19, 1, 0.22, 1)',
		scale = true,
		numbers = true,
		debug = false,
		disabled = false,
		respectReducedMotion = true,
		onAnimationStart,
		onAnimationComplete,
		onAnimationCancel,
		as = 'span',
		class: className = '',
		style = '',
	}: Props = $props();

	let element = $state<HTMLElement>();
	let morph: Morph | null = null;

	const options = $derived({
		locale,
		duration,
		ease,
		scale,
		numbers,
		debug,
		disabled,
		respectReducedMotion,
		onAnimationStart,
		onAnimationComplete,
		onAnimationCancel,
	});
	const configKey = $derived(JSON.stringify(options));

	$effect(() => {
		configKey;
		if (!element) return;

		const instance = new Morph({ element, ...options });
		morph = instance;
		untrack(() => instance.update(text));

		return () => {
			morph = null;
			instance.destroy();
		};
	});

	$effect(() => {
		if (morph) morph.update(text);
	});
</script>

<svelte:element this={as} bind:this={element} class={className} {style}>{text}</svelte:element>
