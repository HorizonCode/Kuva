<script lang="ts">
	import type { InstanceSettingsDTO } from '@kuva/shared';
	import { Badge } from '#lib/components/ui/badge/index.ts';
	import { Separator } from '#lib/components/ui/separator/index.ts';
	import InstanceAppearanceFields from '#lib/components/InstanceAppearanceFields.svelte';
	import InstanceCopyFields from '#lib/components/InstanceCopyFields.svelte';
	import InstanceIdentityFields from '#lib/components/InstanceIdentityFields.svelte';
	import InstanceNetworkFields from '#lib/components/InstanceNetworkFields.svelte';
	import InstancePreview from '#lib/components/InstancePreview.svelte';
	import InstanceShapeFields from '#lib/components/InstanceShapeFields.svelte';

	let { settings }: { settings: InstanceSettingsDTO } = $props();
</script>

<div class="space-y-6">
	<section class="space-y-4" aria-labelledby="setup-identity-heading">
		<div>
			<p class="eyebrow">Identity</p>
			<h3 id="setup-identity-heading" class="mt-1 text-[13px] font-semibold tracking-[-0.02em]">
				Logo and name
			</h3>
		</div>
		<InstanceIdentityFields {settings} />
	</section>

	<Separator class="bg-white/[0.06]" />

	<section class="space-y-4" aria-labelledby="setup-copy-heading">
		<div>
			<p class="eyebrow">Public copy</p>
			<h3 id="setup-copy-heading" class="mt-1 text-[13px] font-semibold tracking-[-0.02em]">
				What visitors read first
			</h3>
		</div>
		<InstanceCopyFields {settings} />
	</section>

	<Separator class="bg-white/[0.06]" />

	<section class="space-y-4" aria-labelledby="setup-network-heading">
		<div>
			<p class="eyebrow">Network</p>
			<h3 id="setup-network-heading" class="mt-1 text-[13px] font-semibold tracking-[-0.02em]">
				Public address
			</h3>
		</div>
		<InstanceNetworkFields {settings} />
	</section>

	<Separator class="bg-white/[0.06]" />

	<section class="space-y-4" aria-labelledby="setup-appearance-heading">
		<div>
			<p class="eyebrow">Appearance</p>
			<h3 id="setup-appearance-heading" class="mt-1 text-[13px] font-semibold tracking-[-0.02em]">
				Colors and type
			</h3>
		</div>
		<InstanceAppearanceFields {settings} />
	</section>

	<Separator class="bg-white/[0.06]" />

	<section class="space-y-4" aria-labelledby="setup-shape-heading">
		<div>
			<p class="eyebrow">Shape</p>
			<h3 id="setup-shape-heading" class="mt-1 text-[13px] font-semibold tracking-[-0.02em]">
				Corners and radius
			</h3>
		</div>
		<InstanceShapeFields {settings} />
	</section>

	<Separator class="bg-white/[0.06]" />

	<section class="space-y-3" aria-labelledby="setup-preview-heading">
		<div class="flex items-center justify-between gap-3">
			<h3 id="setup-preview-heading" class="text-[11px] font-semibold">Live preview</h3>
			<Badge variant="secondary">Public home</Badge>
		</div>
		<InstancePreview {settings} />
	</section>
</div>
