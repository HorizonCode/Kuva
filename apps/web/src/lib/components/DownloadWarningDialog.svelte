<script lang="ts">
	import type { VirusScanStatus } from '@kuva/shared';
	import { Download, FileText, ShieldAlert, ShieldCheck, ShieldX } from '@lucide/svelte';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.ts';
	import Button from './Button.svelte';

	let {
		open = false,
		filename,
		scanStatus,
		onconfirm,
		onclose,
	}: {
		open?: boolean;
		filename: string;
		scanStatus: VirusScanStatus;
		onconfirm: () => void;
		onclose: () => void;
	} = $props();

	const state = $derived.by(() => {
		if (scanStatus === 'clean') {
			return {
				title: 'Download this file?',
				label: 'Scan passed',
				warning:
					'No malicious content was detected. No scan is perfect, so this file may still contain harmful content. Only download it if you trust the sender.',
				icon: ShieldCheck,
				shell: 'border-green/20 bg-green/[0.06] text-green',
				blocked: false,
				confirmLabel: 'Download file',
				danger: false,
			};
		}

		if (scanStatus === 'infected') {
			return {
				title: 'Download blocked',
				label: 'Threat detected',
				warning: 'This file was flagged as malicious and cannot be downloaded.',
				icon: ShieldX,
				shell: 'border-red/25 bg-red/[0.07] text-red',
				blocked: true,
				confirmLabel: '',
				danger: true,
			};
		}

		return {
			title: 'Download with caution?',
			label: 'Not scanned',
			warning:
				'This file could not be checked for malicious content. It may contain harmful content. Download it only if you trust the sender.',
			icon: ShieldAlert,
			shell: 'border-yellow/20 bg-yellow/[0.06] text-yellow',
			blocked: false,
			confirmLabel: 'Download anyway',
			danger: true,
		};
	});

	const Icon = $derived(state.icon);
</script>

<AlertDialog.Root {open} onOpenChange={(value) => !value && onclose()}>
	<AlertDialog.Content>
		<AlertDialog.Header class="items-center gap-3 text-center">
			<div
				class={`grid size-12 place-items-center rounded-full border ${state.shell}`}
				aria-hidden="true"
			>
				<Icon class="size-5" />
			</div>
			<AlertDialog.Title class="text-[17px] leading-6 font-semibold tracking-[-0.03em]">
				{state.title}
			</AlertDialog.Title>
			<AlertDialog.Description class="text-subtext0 text-[12px] leading-5">
				Review the scan result before saving this file to your device.
			</AlertDialog.Description>
		</AlertDialog.Header>

		<div class={`rounded-xl border px-3.5 py-3 text-left ${state.shell}`}>
			<div class="flex items-start gap-2.5">
				<Icon class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
				<div class="min-w-0">
					<p class="text-[11px] font-semibold tracking-[0.02em]">{state.label}</p>
					<p class="mt-1 text-[11px] leading-5 opacity-80">{state.warning}</p>
				</div>
			</div>
		</div>

		<div
			class="bg-crust/35 flex items-center gap-2 rounded-xl border border-white/[0.055] px-3 py-2.5 text-left"
		>
			<FileText class="text-overlay0 size-3.5 shrink-0" aria-hidden="true" />
			<span class="text-subtext0 truncate font-mono text-[11px]" title={filename}>{filename}</span>
		</div>

		<AlertDialog.Footer class="mt-1 gap-2">
			<Button variant="secondary" class="sm:min-w-24" onclick={onclose}>
				{state.blocked ? 'Close' : 'Cancel'}
			</Button>
			{#if !state.blocked}
				<Button
					variant={state.danger ? 'danger' : 'primary'}
					class="sm:min-w-24"
					onclick={onconfirm}
				>
					<Download class="size-4" aria-hidden="true" />
					{state.confirmLabel}
				</Button>
			{/if}
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
