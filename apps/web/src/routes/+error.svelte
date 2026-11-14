<script lang="ts">
	import { page } from '$app/state';
	import { ArrowLeft } from '@lucide/svelte';
	import Logo from '#lib/components/Logo.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { instance } from '#lib/instance.svelte.ts';

	const message = $derived(
		page.status === 404 ? 'That page drifted out of frame.' : 'Something went wrong on our side.',
	);
</script>

<svelte:head>
	<title>{page.status} · {instance.settings.name}</title>
</svelte:head>

<div class="relative flex min-h-screen flex-col items-center justify-center px-5 text-center">
	<div
		class="pointer-events-none absolute inset-0"
		style="background:radial-gradient(45% 40% at 50% 0%, rgba(201,184,255,.09), transparent 75%)"
	></div>
	<div class="relative z-10">
		<Logo size={32} showWordmark={false} />
		<p class="text-mauve mt-6 font-mono text-xs tracking-widest">{page.status}</p>
		<h1 class="heading text-text mt-2 text-3xl">{message}</h1>
		<p class="text-subtext0 mx-auto mt-3 max-w-sm text-[13px] leading-6">
			{page.status === 404
				? 'The link may be incorrect, or the page may have moved.'
				: 'Try reloading the page. If it keeps happening, check the API logs.'}
		</p>
		<Button href="/files" class="mt-6">
			<ArrowLeft class="size-4" aria-hidden="true" />
			Back to files
		</Button>
	</div>
</div>
