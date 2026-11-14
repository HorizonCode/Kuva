<script lang="ts">
	import type { Snippet } from 'svelte';
	import { X } from '@lucide/svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { cn } from '#lib/utils.ts';

	let {
		open = false,
		title,
		description,
		children,
		onclose,
	}: {
		open?: boolean;
		title: string;
		description?: string;
		children: Snippet;
		onclose: () => void;
	} = $props();
</script>

<Dialog.Root {open} onOpenChange={(value) => !value && onclose()}>
	<Dialog.Content
		showCloseButton={false}
		class={cn(
			'sheet-panel bg-popover/95 flex h-dvh max-h-dvh w-full max-w-none flex-col gap-0 overflow-hidden rounded-none border-y-0 border-r-0 border-white/[0.08] p-0 shadow-[-40px_0_120px_-40px_rgba(0,0,0,0.9),0_1px_0_rgba(255,255,255,0.05)_inset] backdrop-blur-2xl sm:max-w-[460px]',
			'top-0 right-0 bottom-0 left-auto translate-x-0 translate-y-0',
		)}
	>
		<div class="sheet-head">
			<div class="min-w-0">
				<Dialog.Title class="text-[20px] leading-6 font-semibold tracking-[-0.035em]">
					{title}
				</Dialog.Title>
				{#if description}
					<Dialog.Description class="text-subtext0 mt-1.5 text-[12px] leading-5">
						{description}
					</Dialog.Description>
				{/if}
			</div>
			<Dialog.Close class="sheet-close" aria-label="Close panel">
				<X class="size-4" />
			</Dialog.Close>
		</div>
		<div class="flex min-h-0 flex-1 flex-col">
			{@render children()}
		</div>
	</Dialog.Content>
</Dialog.Root>
