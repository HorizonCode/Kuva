<script lang="ts">
	import { AlertTriangle } from '@lucide/svelte';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.ts';
	import Button from './Button.svelte';

	let {
		open = false,
		title,
		description,
		confirmLabel = 'Delete',
		loading = false,
		onconfirm,
		onclose,
	}: {
		open?: boolean;
		title: string;
		description: string;
		confirmLabel?: string;
		loading?: boolean;
		onconfirm: () => void;
		onclose: () => void;
	} = $props();
</script>

<AlertDialog.Root {open} onOpenChange={(value) => !value && onclose()}>
	<AlertDialog.Content>
		<AlertDialog.Header class="items-center gap-3 text-center">
			<div
				class="bg-red/10 text-red border-red/15 mx-auto grid size-12 place-items-center rounded-full border"
				aria-hidden="true"
			>
				<AlertTriangle class="size-5" />
			</div>
			<AlertDialog.Title class="text-[17px] leading-6 font-semibold tracking-[-0.03em]">
				{title}
			</AlertDialog.Title>
			<AlertDialog.Description class="text-subtext0 text-[12px] leading-5">
				{description}
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer class="mt-1 gap-2">
			<Button variant="secondary" class="sm:min-w-24" onclick={onclose} disabled={loading}
				>Cancel</Button
			>
			<Button variant="danger" class="sm:min-w-24" onclick={onconfirm} {loading}
				>{confirmLabel}</Button
			>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
