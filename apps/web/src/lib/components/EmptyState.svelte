<script lang="ts">
	import { Image } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { Card, CardContent } from '#lib/components/ui/card/index.ts';

	let {
		title,
		description,
		children,
	}: {
		title: string;
		description: string;
		children?: Snippet;
	} = $props();
</script>

<Card class="relative items-center overflow-hidden px-6 py-20 text-center">
	<div
		class="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_60%_at_50%_0%,rgba(255,255,255,0.045),transparent_72%)]"
		aria-hidden="true"
	></div>
	<CardContent class="relative items-center gap-0">
		<div class="relative mb-5 grid size-20 place-items-center">
			<div
				class="absolute inset-0 rounded-[var(--radius-4xl)] border border-white/[0.07] bg-white/[0.025] shadow-[0_18px_40px_-24px_rgba(0,0,0,0.9)]"
			></div>
			<div class="border-mauve/15 bg-mauve/[0.055] absolute size-12 rounded-2xl border"></div>
			<Image class="text-mauve relative size-6" aria-hidden="true" />
		</div>
		<h3 class="text-text text-[17px] font-semibold tracking-[-0.03em]">{title}</h3>
		<p class="text-subtext0 mt-2 max-w-sm text-[12.5px] leading-6">{description}</p>
		{#if children}
			<div class="mt-5 flex flex-wrap justify-center gap-2">
				{@render children()}
			</div>
		{/if}
	</CardContent>
</Card>
