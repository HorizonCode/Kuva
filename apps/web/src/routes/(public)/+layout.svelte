<script lang="ts">
	import { page } from '$app/state';
	import type { InstanceSettingsDTO } from '@kuva/shared';
	import type { Snippet } from 'svelte';
	import { ArrowUpRight } from '@lucide/svelte';
	import Logo from '#lib/components/Logo.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';

	let {
		children,
		data,
	}: {
		children: Snippet;
		data: { instance: InstanceSettingsDTO };
	} = $props();

	const brand = $derived(data.instance);
	const fullscreen = $derived(page.data.fullscreen === true);
</script>

<div
	class={fullscreen
		? 'bg-page text-text flex h-dvh flex-col overflow-hidden'
		: 'bg-page text-text flex min-h-screen flex-col overflow-x-clip'}
>
	<header
		class="vt-public-header glass sticky top-0 z-30 shrink-0 border-x-0 border-t-0 border-b border-white/[0.055]"
	>
		<div
			class="mx-auto flex h-16 w-full max-w-[1480px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8"
		>
			<Logo href="/" size={28} name={brand.name} logo={brand.logo} />
			<UiButton variant="secondary" size="sm" href="/">
				Open {brand.name}
				<ArrowUpRight class="size-3.5" aria-hidden="true" />
			</UiButton>
		</div>
	</header>
	{#if fullscreen}
		<main id="main" class="min-h-0 flex-1 overflow-hidden">{@render children()}</main>
	{:else}
		<main id="main" class="mx-auto w-full max-w-[1480px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
			{@render children()}
		</main>
		<footer class="vt-public-footer text-overlay0 px-4 pb-8 text-center text-[10px]">
			Hosted with {brand.name}
		</footer>
	{/if}
</div>
