<script lang="ts">
	import {
		INSTANCE_LOGO_MAX_BYTES,
		INSTANCE_LOGO_TYPES,
		type InstanceSettingsDTO,
	} from '@kuva/shared';
	import { Upload } from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';

	let { settings }: { settings: InstanceSettingsDTO } = $props();

	const logoSizeKb = INSTANCE_LOGO_MAX_BYTES / 1024;

	let logoInput = $state<HTMLInputElement | null>(null);
	let logoError = $state<string | null>(null);

	function chooseLogo(): void {
		logoError = null;
		logoInput?.click();
	}

	function removeLogo(): void {
		settings.logo = null;
		logoError = null;
		if (logoInput instanceof HTMLInputElement) logoInput.value = '';
	}

	function readLogo(file: File): Promise<string> {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => {
				if (typeof reader.result === 'string') resolve(reader.result);
				else reject(new Error('Could not read that image.'));
			};
			reader.onerror = () => reject(reader.error ?? new Error('Could not read that image.'));
			reader.readAsDataURL(file);
		});
	}

	async function handleLogo(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		logoError = null;
		if (!(INSTANCE_LOGO_TYPES as readonly string[]).includes(file.type)) {
			logoError = 'Choose a PNG, JPEG, WebP, GIF, AVIF or SVG image.';
			return;
		}
		if (file.size > INSTANCE_LOGO_MAX_BYTES) {
			logoError = `Logo must be ${logoSizeKb} KB or smaller.`;
			return;
		}
		try {
			settings.logo = await readLogo(file);
		} catch {
			logoError = 'Could not read that image. Try another file.';
		}
	}
</script>

<div class="space-y-4">
	<div class="flex flex-wrap items-center gap-3">
		<div
			class="bg-crust/30 grid size-14 shrink-0 place-items-center rounded-xl border border-white/[0.075] p-2"
		>
			<img
				src={settings.logo ?? '/kuva-logo.svg'}
				alt="Instance logo preview"
				class="h-full w-full object-contain"
			/>
		</div>
		<div class="min-w-0 flex-1 space-y-1">
			<Label for="brand-logo">Logo</Label>
			<p class="text-overlay0 text-[9.5px] leading-4">
				PNG, JPEG, WebP, GIF, AVIF or SVG · up to {logoSizeKb} KB. Transparent images work best.
			</p>
		</div>
		<div class="flex shrink-0 items-center gap-2">
			<Button type="button" variant="secondary" size="sm" onclick={chooseLogo}>
				<Upload class="size-3.5" aria-hidden="true" />
				{settings.logo ? 'Replace' : 'Upload'}
			</Button>
			{#if settings.logo}
				<Button type="button" variant="ghost" size="sm" onclick={removeLogo}>Remove</Button>
			{/if}
		</div>
	</div>

	{#if logoError}
		<p class="text-red text-[10px]" role="alert">{logoError}</p>
	{/if}

	<input
		bind:this={logoInput}
		id="brand-logo"
		class="sr-only"
		type="file"
		tabindex="-1"
		accept={INSTANCE_LOGO_TYPES.join(',')}
		onchange={handleLogo}
	/>

	<div class="space-y-1.5">
		<Label for="brand-name">Instance name</Label>
		<Input
			id="brand-name"
			class="h-10"
			bind:value={settings.name}
			maxlength={64}
			placeholder="Kuva"
			required
		/>
		<p class="text-overlay0 text-[9.5px] leading-4">
			Shown in the app header, page titles and public share pages.
		</p>
	</div>
</div>
