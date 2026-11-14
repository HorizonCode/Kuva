<script lang="ts">
	import type { InstanceSettingsDTO } from '@kuva/shared';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';

	let { settings }: { settings: InstanceSettingsDTO } = $props();
</script>

<div class="grid gap-3.5 sm:grid-cols-2">
	<div class="space-y-1.5">
		<Label for="brand-headline">Headline</Label>
		<Input
			id="brand-headline"
			class="h-10"
			bind:value={settings.headline}
			maxlength={80}
			placeholder="Upload anything."
		/>
	</div>
	<div class="space-y-1.5">
		<Label for="brand-accent">Accent line</Label>
		<Input
			id="brand-accent"
			class="h-10"
			bind:value={settings.headlineAccent}
			maxlength={80}
			placeholder="Share one link."
		/>
	</div>

	<div class="space-y-1.5 sm:col-span-2">
		<Label for="brand-description">Description</Label>
		<Textarea
			id="brand-description"
			class="min-h-20"
			bind:value={settings.description}
			maxlength={400}
			placeholder="What should visitors know about this instance?"
		/>
	</div>

	<div class="space-y-1.5 sm:col-span-2">
		<Label for="brand-footer">Footer note</Label>
		<Input
			id="brand-footer"
			class="h-10"
			bind:value={settings.footerText}
			maxlength={160}
			placeholder="Self-hosted · No third-party services · No trackers"
		/>
		<p class="text-overlay0 text-[9.5px] leading-4">
			The small line at the bottom of the public home page.
		</p>
	</div>
</div>
