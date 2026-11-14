<script lang="ts">
	import '../app.css';
	import '@fontsource-variable/unbounded/wght.css';
	import '@fontsource/space-mono/400.css';
	import '@fontsource/space-mono/700.css';
	import { browser } from '$app/env';
	import { onNavigate } from '$app/navigation';
	import { onMount } from 'svelte';
	import type { InstanceSettingsDTO } from '@kuva/shared';
	import type { Snippet } from 'svelte';
	import Toaster from '#lib/components/Toaster.svelte';
	import { TooltipProvider } from '#lib/components/ui/tooltip/index.ts';
	import { applyInstanceTheme, instance } from '#lib/instance.svelte.ts';

	let {
		children,
		data,
	}: {
		children: Snippet;
		data: { instance: InstanceSettingsDTO };
	} = $props();

	type ViewTransitionDocument = Document & {
		startViewTransition?: (callback: () => Promise<void>) => unknown;
	};

	// SvelteKit does not start a view transition for client-side navigation by itself.
	// Let the browser animate the route change when it supports the API.
	onNavigate((navigation) => {
		if (navigation.shallow && navigation.type === 'goto') return;
		if (!browser || !navigation.to) return;
		if (navigation.to.url.pathname === navigation.from?.url.pathname) return;
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

		const transitionDocument = document as ViewTransitionDocument;
		if (typeof transitionDocument.startViewTransition !== 'function') return;

		return new Promise<void>((resolve) => {
			try {
				transitionDocument.startViewTransition!(async () => {
					resolve();
					await navigation.complete;
				});
			} catch {
				resolve();
			}
		});
	});

	onMount(() => {
		if (!('serviceWorker' in navigator)) return;
		void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error: unknown) => {
			console.warn('[kuva] service worker registration failed', error);
		});
	});

	$effect(() => {
		if (browser) instance.apply(data.instance);
	});

	$effect(() => {
		if (browser) applyInstanceTheme(instance.settings);
	});

	const fontCssVersion = $derived(
		[
			instance.settings.font === 'custom' ? instance.settings.customFont?.version : null,
			instance.settings.monoFont === 'custom' ? instance.settings.customMonoFont?.version : null,
		]
			.filter(Boolean)
			.join('-'),
	);
</script>

<svelte:head>
	<title>{instance.settings.name}</title>
	<meta name="theme-color" content={instance.settings.backgroundColor} />
	{#if fontCssVersion}
		<link rel="stylesheet" href={`/api/instance/font.css?v=${fontCssVersion}`} />
	{/if}
</svelte:head>

<a class="skip-link" href="#main">Skip to content</a>
<TooltipProvider>
	{@render children()}
</TooltipProvider>
<Toaster />
