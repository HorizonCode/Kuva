<script lang="ts">
	import type { VirusScanStatus } from '@kuva/shared';
	import { ShieldAlert, ShieldCheck } from '@lucide/svelte';

	let { status }: { status: VirusScanStatus } = $props();

	const state = $derived.by(() => {
		if (status === 'clean') {
			return {
				label: 'Scan passed',
				detail: 'No threats found',
				description: 'No malicious content was detected in this file.',
				icon: ShieldCheck,
				shell: 'border-green/20 bg-green/[0.06] text-green',
				detailTone: 'text-green/65',
			};
		}

		if (status === 'infected') {
			return {
				label: 'Threat detected',
				detail: 'Blocked',
				description: 'This file was flagged as malicious and cannot be downloaded.',
				icon: ShieldAlert,
				shell: 'border-red/25 bg-red/[0.07] text-red',
				detailTone: 'text-red/65',
			};
		}

		return {
			label: 'Not scanned',
			detail: 'Unchecked',
			description: 'This file could not be checked for malicious content.',
			icon: ShieldAlert,
			shell: 'border-yellow/20 bg-yellow/[0.06] text-yellow',
			detailTone: 'text-yellow/65',
		};
	});

	const Icon = $derived(state.icon);
</script>

<span
	class="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 {state.shell}"
	title={state.description}
	aria-label={`${state.label}. ${state.description}`}
>
	<Icon class="size-3.5 shrink-0" aria-hidden="true" />
	<span class="text-[10.5px] font-semibold">{state.label}</span>
	<span
		class="hidden font-mono text-[8.5px] tracking-[0.1em] uppercase opacity-70 sm:inline {state.detailTone}"
	>
		{state.detail}
	</span>
</span>
