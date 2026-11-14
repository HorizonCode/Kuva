<script lang="ts">
	import { EyeOff } from '@lucide/svelte';

	let {
		message = "This file type can't be previewed here. Download it to open it on your device.",
	}: {
		message?: string;
	} = $props();
</script>

<div
	class="glass flex min-h-[18rem] flex-col items-center justify-center rounded-2xl p-6 text-center sm:p-10"
>
	<div class="bg-yellow/10 text-yellow grid size-11 place-items-center rounded-2xl">
		<EyeOff class="size-5" aria-hidden="true" />
	</div>
	<p class="text-text mt-4 text-sm font-medium">Preview unavailable</p>
	<p class="text-overlay0 mt-1 max-w-md text-xs leading-5">{message}</p>
</div>
