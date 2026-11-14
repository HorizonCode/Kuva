<script lang="ts">
	import { instance } from '#lib/instance.svelte.ts';
	import { cn } from '#lib/utils.ts';

	let {
		size = 30,
		showWordmark = true,
		href = '/',
		class: className = '',
		name,
		logo,
	}: {
		size?: number;
		showWordmark?: boolean;
		href?: string | null;
		class?: string;
		name?: string;
		logo?: string | null;
	} = $props();

	const displayName = $derived(name ?? instance.settings.name);
	const displayLogo = $derived(logo === undefined ? instance.settings.logo : logo);
</script>

<a
	{href}
	class={cn(
		'group/logo inline-flex items-center gap-2.5 rounded-xl transition-opacity hover:opacity-90',
		className,
	)}
	aria-label={`${displayName} home`}
>
	<img
		src={displayLogo ?? '/kuva-logo.svg'}
		alt=""
		width={size}
		height={size}
		style={`width:${size}px;height:${size}px;object-fit:contain`}
		class="shrink-0 select-none"
		draggable="false"
		aria-hidden="true"
	/>
	{#if showWordmark}
		<span class="text-text text-[17px] font-semibold tracking-[-0.04em]">
			{displayName}
		</span>
	{/if}
</a>

<style>
	a {
		text-decoration: none;
	}
</style>
