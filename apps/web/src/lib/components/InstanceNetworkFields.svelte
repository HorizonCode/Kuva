<script lang="ts">
	import {
		PUBLIC_URL_MAX_LENGTH,
		normalizeHttpOrigin,
		type InstanceSettingsDTO,
	} from '@kuva/shared';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';

	let { settings }: { settings: InstanceSettingsDTO } = $props();

	const value = $derived(settings.publicUrl ?? '');
	const valid = $derived(!value.trim() || normalizeHttpOrigin(value) !== null);

	function update(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		settings.publicUrl = input.value.trim() ? input.value : null;
	}
</script>

<div class="space-y-1.5">
	<Label for="brand-public-url">Public HTTP(S) origin</Label>
	<Input
		id="brand-public-url"
		class="h-10"
		type="url"
		inputmode="url"
		autocomplete="url"
		spellcheck="false"
		{value}
		oninput={update}
		maxlength={PUBLIC_URL_MAX_LENGTH}
		placeholder="https://kuva.example.com"
		aria-describedby="brand-public-url-help"
		aria-invalid={!valid}
	/>
	{#if valid}
		<p id="brand-public-url-help" class="text-overlay0 text-[9.5px] leading-4">
			Used in copied links, Open Graph cards, ShareX/XerahS configs, CORS and WebSocket origin
			checks. Leave blank to use the <code>BASE_URL</code> environment value. Enter only the origin, without
			a path.
		</p>
	{:else}
		<p id="brand-public-url-help" class="text-red text-[9.5px] leading-4" role="alert">
			Enter a full http:// or https:// origin, without a path, query or fragment.
		</p>
	{/if}
</div>
