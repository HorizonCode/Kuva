<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		eyebrow,
		title,
		description,
		badge,
		actions,
	}: {
		eyebrow?: string;
		title: string;
		description?: string;
		badge?: Snippet;
		actions?: Snippet;
	} = $props();
</script>

<header class="page-header">
	<div class="min-w-0">
		{#if eyebrow}
			<p class="eyebrow">{eyebrow}</p>
		{/if}
		<div class="page-title-row">
			<h1 class="page-title">{title}</h1>
			{#if badge}
				{@render badge()}
			{/if}
		</div>
		{#if description}
			<p class="page-description">{description}</p>
		{/if}
	</div>
	{#if actions}
		<div class="page-actions">
			{@render actions()}
		</div>
	{/if}
</header>
