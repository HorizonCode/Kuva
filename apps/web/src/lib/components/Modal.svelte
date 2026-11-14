<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';

	let {
		open = false,
		title,
		description,
		children,
		footer,
		onclose,
		width = 'max-w-lg',
	}: {
		open?: boolean;
		title: string;
		description?: string;
		children: Snippet;
		footer?: Snippet;
		onclose: () => void;
		width?: string;
	} = $props();
</script>

<Dialog.Root {open} onOpenChange={(value) => !value && onclose()}>
	<Dialog.Content class={width}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			{#if description}
				<Dialog.Description>{description}</Dialog.Description>
			{/if}
		</Dialog.Header>
		{@render children()}
		{#if footer}
			<Dialog.Footer>{@render footer()}</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
