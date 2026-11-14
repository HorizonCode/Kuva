<script lang="ts">
	import { onMount } from 'svelte';
	import { Check, Copy, Download, ExternalLink, QrCode, Share2 } from '@lucide/svelte';
	import QRCode from 'qrcode';
	import { Button } from '#lib/components/ui/button/index.ts';
	import Sheet from '#lib/components/Sheet.svelte';
	import { shareCodes, type ShareCodeTarget } from '#lib/share-formats.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { copyText } from '#lib/utils.ts';

	let {
		open = false,
		target,
		onclose,
	}: {
		open?: boolean;
		target: ShareCodeTarget | null;
		onclose: () => void;
	} = $props();

	let qrDataUrl = $state('');
	let qrError = $state('');
	let copied = $state('');
	let canNativeShare = $state(false);
	const codes = $derived(target ? shareCodes(target) : null);
	const links = $derived(
		codes
			? [
					{ label: 'Share page', value: codes.page },
					...(codes.direct === codes.page
						? []
						: [{ label: codes.directLabel, value: codes.direct }]),
				]
			: [],
	);

	onMount(() => {
		canNativeShare = typeof navigator.share === 'function';
	});

	$effect(() => {
		if (!open || !target) return;
		let cancelled = false;
		qrDataUrl = '';
		qrError = '';
		void QRCode.toDataURL(target.pageUrl, {
			width: 360,
			margin: 2,
			errorCorrectionLevel: 'M',
			color: { dark: '#11111b', light: '#ffffff' },
		})
			.then((url: string) => {
				if (!cancelled) qrDataUrl = url;
			})
			.catch(() => {
				if (!cancelled) qrError = 'Could not generate a QR code for this link.';
			});
		return () => {
			cancelled = true;
		};
	});

	async function copy(value: string, label: string): Promise<void> {
		if (!value) return;
		try {
			await copyText(value);
			copied = label;
			window.setTimeout(() => (copied = ''), 1800);
			toasts.success(`${label} copied`, 'Ready to paste.');
		} catch {
			toasts.error('Could not copy to clipboard', 'Select the value and copy it manually.');
		}
	}

	async function shareNative(): Promise<void> {
		if (!target) return;
		try {
			await navigator.share({ title: target.name, url: target.pageUrl });
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return;
			toasts.error('Could not open the share sheet', 'Copy the link instead.');
		}
	}
</script>

<Sheet
	{open}
	title="Share this upload"
	description="Scan the code, copy a direct link, or paste ready-made Markdown, HTML or BBCode."
	{onclose}
>
	{#if target && codes}
		<div class="sheet-body space-y-5">
			<div class="flex flex-col items-center rounded-2xl border border-white/[0.07] bg-white p-4">
				{#if qrDataUrl}
					<img
						src={qrDataUrl}
						alt={`QR code for ${target.name}`}
						class="size-56 max-w-full"
						width="224"
						height="224"
					/>
				{:else if qrError}
					<p class="text-red px-4 py-16 text-center text-xs">{qrError}</p>
				{:else}
					<div class="skeleton size-56 rounded-xl"></div>
				{/if}
				<a
					class="text-mauve mt-2 inline-flex items-center gap-1.5 text-[10px] font-medium"
					href={qrDataUrl}
					download={`kuva-${target.name.replace(/[^a-z0-9._-]+/gi, '-').slice(0, 48) || 'upload'}.png`}
					aria-disabled={!qrDataUrl}
					onclick={(event) => {
						if (!qrDataUrl) event.preventDefault();
					}}
				>
					<Download class="size-3" aria-hidden="true" />
					Download QR code
				</a>
			</div>

			<div class="space-y-2">
				<div class="flex items-center gap-2">
					<QrCode class="text-mauve size-3.5" aria-hidden="true" />
					<p class="text-text text-[11px] font-semibold">Links</p>
				</div>
				{#each links as item (item.label)}
					<button
						type="button"
						class="border-surface1/45 bg-surface0/30 hover:border-mauve/35 flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors"
						onclick={() => void copy(item.value, item.label)}
					>
						<span class="text-overlay0 w-20 shrink-0 text-[9px] uppercase">{item.label}</span>
						<span class="text-subtext0 min-w-0 flex-1 truncate font-mono text-[10px]"
							>{item.value}</span
						>
						{#if copied === item.label}
							<Check class="text-green size-3.5 shrink-0" aria-hidden="true" />
						{:else}
							<Copy class="text-overlay0 size-3.5 shrink-0" aria-hidden="true" />
						{/if}
					</button>
				{/each}
			</div>

			<div class="space-y-2">
				<div class="flex items-center justify-between gap-2">
					<div class="flex items-center gap-2">
						<ExternalLink class="text-mauve size-3.5" aria-hidden="true" />
						<p class="text-text text-[11px] font-semibold">Embed codes</p>
					</div>
					<a
						class="text-overlay0 hover:text-text inline-flex items-center gap-1 text-[9px]"
						href={codes.page}
						target="_blank"
						rel="noreferrer"
					>
						Open share page
						<ExternalLink class="size-2.5" aria-hidden="true" />
					</a>
				</div>
				{#each [{ label: 'Markdown', value: codes.markdown }, { label: 'HTML', value: codes.html }, { label: 'BBCode', value: codes.bbcode }] as item (item.label)}
					<div class="border-surface1/45 overflow-hidden rounded-lg border">
						<div
							class="bg-surface0/45 flex items-center justify-between gap-2 border-b border-white/[0.055] px-3 py-1.5"
						>
							<span class="text-overlay0 font-mono text-[9px] uppercase">{item.label}</span>
							<button
								type="button"
								class="text-overlay0 hover:text-text inline-flex items-center gap-1 text-[9px]"
								onclick={() => void copy(item.value, item.label)}
							>
								{#if copied === item.label}
									<Check class="text-green size-3" aria-hidden="true" />
									Copied
								{:else}
									<Copy class="size-3" aria-hidden="true" />
									Copy
								{/if}
							</button>
						</div>
						<pre
							class="text-subtext0 bg-crust/35 overflow-x-auto p-3 font-mono text-[10px] leading-5 whitespace-pre-wrap">{item.value}</pre>
					</div>
				{/each}
			</div>
		</div>
		<div class="sheet-foot">
			{#if canNativeShare}
				<Button variant="secondary" onclick={() => void shareNative()}>
					<Share2 class="size-3.5" aria-hidden="true" />
					Share…
				</Button>
			{/if}
			<Button variant="secondary" onclick={() => void copy(codes.page, 'Share page')}>
				<Copy class="size-3.5" aria-hidden="true" />
				Copy share link
			</Button>
			<Button onclick={onclose}>Done</Button>
		</div>
	{:else}
		<div class="sheet-body text-overlay0 text-xs">No share selected.</div>
	{/if}
</Sheet>
