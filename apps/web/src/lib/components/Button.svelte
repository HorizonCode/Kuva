<script lang="ts">
	import { Loader2 } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { Button as ShadButton } from '#lib/components/ui/button/index.ts';

	let {
		variant = 'primary',
		size = 'md',
		type = 'button',
		disabled = false,
		loading = false,
		class: className = '',
		children,
		onclick,
		ariaLabel,
		title,
	}: {
		variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
		size?: 'md' | 'sm';
		type?: 'button' | 'submit' | 'reset';
		disabled?: boolean;
		loading?: boolean;
		class?: string;
		children: Snippet;
		onclick?: (event: MouseEvent) => void;
		ariaLabel?: string;
		title?: string;
	} = $props();

	const variantMap = {
		primary: 'default',
		secondary: 'secondary',
		ghost: 'ghost',
		danger: 'destructive',
	} as const;

	const sizeMap = {
		md: 'default',
		sm: 'sm',
	} as const;
</script>

<ShadButton
	variant={variantMap[variant]}
	size={sizeMap[size]}
	{type}
	{title}
	{disabled}
	class={className}
	aria-label={ariaLabel}
	aria-busy={loading}
	{onclick}
>
	{#if loading}
		<Loader2 class="size-4 animate-spin" aria-hidden="true" />
	{/if}
	<span class="contents" class:hide-icons={loading}>
		{@render children()}
	</span>
</ShadButton>

<style>
	.hide-icons :global(svg) {
		display: none;
	}
</style>
