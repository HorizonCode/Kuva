<script lang="ts">
	import { page } from '$app/state';
	import { ArrowLeft, SearchX } from '@lucide/svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { Card } from '#lib/components/ui/card/index.ts';
	import { instance } from '#lib/instance.svelte.ts';

	const status = $derived(page.status);
	const message = $derived(
		page.error?.message ?? 'This share may have expired, been opened already, or never existed.',
	);
</script>

<svelte:head>
	<title>{status} · {instance.settings.name}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<Card class="mx-auto mt-[8vh] w-full max-w-[500px] items-center gap-0 p-8 text-center sm:p-10">
	<div class="bg-mauve/10 text-mauve grid size-14 place-items-center rounded-2xl">
		<SearchX class="size-6" aria-hidden="true" />
	</div>
	<p class="text-mauve mt-5 font-mono text-[9px] font-semibold tracking-[0.14em] uppercase">
		{status}
	</p>
	<h1 class="text-text mt-1 text-2xl font-semibold tracking-[-0.035em]">Share unavailable</h1>
	<p class="text-subtext0 mt-2 text-[13px] leading-6">{message}</p>
	<UiButton class="mt-6" href="/">
		<ArrowLeft class="size-3.5" aria-hidden="true" />
		Back to {instance.settings.name}
	</UiButton>
</Card>
