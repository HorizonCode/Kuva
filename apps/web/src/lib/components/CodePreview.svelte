<script lang="ts">
	import { cn } from '#lib/utils.ts';

	let {
		code,
		filename = '',
		class: className,
	}: { code: string; filename?: string; class?: string } = $props();

	let highlighted = $state<string | null>(null);

	$effect(() => {
		const source = code;
		const name = filename;
		let cancelled = false;
		highlighted = null;

		void import('#lib/highlight.ts').then(({ highlightCode, resolveLanguage }) => {
			const language = resolveLanguage(source, name);
			const html = highlightCode(source, language);
			if (!cancelled) highlighted = html;
		});

		return () => {
			cancelled = true;
		};
	});
</script>

{#if highlighted !== null}
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- highlight.js escapes its output -->
	<pre class={cn('code-preview', className)}><code>{@html highlighted}</code></pre>
{:else}
	<pre class={cn('code-preview', className)}><code>{code}</code></pre>
{/if}

<style>
	.code-preview :global(.hljs-comment),
	.code-preview :global(.hljs-quote) {
		color: var(--overlay0);
		font-style: italic;
	}

	.code-preview :global(.hljs-keyword),
	.code-preview :global(.hljs-selector-tag),
	.code-preview :global(.hljs-literal),
	.code-preview :global(.hljs-doctag) {
		color: var(--mauve);
	}

	.code-preview :global(.hljs-string),
	.code-preview :global(.hljs-regexp),
	.code-preview :global(.hljs-addition),
	.code-preview :global(.hljs-template-tag),
	.code-preview :global(.hljs-template-variable) {
		color: var(--green);
	}

	.code-preview :global(.hljs-number),
	.code-preview :global(.hljs-symbol),
	.code-preview :global(.hljs-bullet),
	.code-preview :global(.hljs-attr),
	.code-preview :global(.hljs-attribute),
	.code-preview :global(.hljs-variable) {
		color: var(--yellow);
	}

	.code-preview :global(.hljs-title),
	.code-preview :global(.hljs-section),
	.code-preview :global(.hljs-name),
	.code-preview :global(.hljs-built_in),
	.code-preview :global(.hljs-type) {
		color: var(--lavender);
	}

	.code-preview :global(.hljs-meta),
	.code-preview :global(.hljs-selector-pseudo) {
		color: var(--overlay0);
	}

	.code-preview :global(.hljs-deletion) {
		color: var(--red);
	}

	.code-preview :global(.hljs-emphasis) {
		font-style: italic;
	}

	.code-preview :global(.hljs-strong) {
		font-weight: 600;
	}
</style>
