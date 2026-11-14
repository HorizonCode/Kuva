<script lang="ts">
	import { Archive } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	let {
		icon: Icon,
		iconTone = 'bg-mauve/10 text-mauve ring-mauve/20',
		eyebrow,
		name,
		meta = [],
		children,
	}: {
		icon: typeof Archive;
		iconTone?: string;
		eyebrow: string;
		name: string;
		meta?: string[];
		children?: Snippet;
	} = $props();
</script>

<div class="glass flex flex-col gap-5 rounded-2xl p-5 sm:p-6">
	<div class="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
		<div class="flex min-w-0 items-center gap-4">
			<div class={`grid size-14 shrink-0 place-items-center rounded-2xl ring-1 ${iconTone}`}>
				<Icon class="size-6" aria-hidden="true" />
			</div>
			<div class="min-w-0">
				<p class="eyebrow">{eyebrow}</p>
				<h1
					class="text-text mt-1 truncate text-[clamp(1.35rem,3vw,1.9rem)] leading-tight font-semibold tracking-[-0.04em]"
					title={name}
				>
					{name}
				</h1>
				{#if meta.length > 0}
					<p
						class="text-overlay0 mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9px] tracking-[0.1em] uppercase"
					>
						{#each meta as item, index (index)}
							<span class="inline-flex min-w-0 items-center gap-2">
								{#if index > 0}
									<span aria-hidden="true">·</span>
								{/if}
								<span class="min-w-0 break-all">{item}</span>
							</span>
						{/each}
					</p>
				{/if}
			</div>
		</div>
		{#if children}
			<div class="flex shrink-0 flex-wrap items-center gap-2">
				{@render children()}
			</div>
		{/if}
	</div>
</div>
