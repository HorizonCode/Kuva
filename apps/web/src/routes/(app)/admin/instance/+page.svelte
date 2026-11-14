<script lang="ts">
	import { onMount } from 'svelte';
	import { Loader2 } from '@lucide/svelte';
	import {
		DEFAULT_INSTANCE_SETTINGS,
		normalizeHttpOrigin,
		type InstanceSettingsDTO,
	} from '@kuva/shared';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import { Badge } from '#lib/components/ui/badge/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import {
		Card,
		CardContent,
		CardDescription,
		CardFooter,
		CardHeader,
		CardTitle,
	} from '#lib/components/ui/card/index.ts';
	import { Separator } from '#lib/components/ui/separator/index.ts';
	import { Skeleton } from '#lib/components/ui/skeleton/index.ts';
	import { Switch } from '#lib/components/ui/switch/index.ts';
	import { Tabs, TabsContent, TabsList, TabsTrigger } from '#lib/components/ui/tabs/index.ts';
	import InstanceAppearanceFields from '#lib/components/InstanceAppearanceFields.svelte';
	import InstanceCopyFields from '#lib/components/InstanceCopyFields.svelte';
	import InstanceIdentityFields from '#lib/components/InstanceIdentityFields.svelte';
	import InstanceNetworkFields from '#lib/components/InstanceNetworkFields.svelte';
	import InstancePreview from '#lib/components/InstancePreview.svelte';
	import InstanceShapeFields from '#lib/components/InstanceShapeFields.svelte';
	import { instance } from '#lib/instance.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';

	const tabs = [
		{
			id: 'identity',
			label: 'Identity',
			hint: 'Logo, name and the copy visitors read first.',
		},
		{
			id: 'appearance',
			label: 'Appearance',
			hint: 'Palette and typeface used across the instance.',
		},
		{
			id: 'shape',
			label: 'Shape',
			hint: 'Corner geometry and the global border radius.',
		},
		{
			id: 'network',
			label: 'Network',
			hint: 'The public origin used in links, Open Graph tags, CORS and WebSockets.',
		},
		{
			id: 'privacy',
			label: 'Privacy',
			hint: 'Choose whether share owners can see delivery analytics.',
		},
	];

	let settings = $state<InstanceSettingsDTO>({ ...DEFAULT_INSTANCE_SETTINGS });
	let loading = $state(true);
	let saving = $state(false);
	let tab = $state('identity');
	let error = $state<string | null>(null);

	const activeTab = $derived(tabs.find((item) => item.id === tab) ?? tabs[0]);
	const validPublicUrl = $derived(
		!settings.publicUrl?.trim() || normalizeHttpOrigin(settings.publicUrl) !== null,
	);
	const canSave = $derived(settings.name.trim().length >= 2 && validPublicUrl);

	onMount(() => {
		void load();
	});

	async function load(): Promise<void> {
		loading = true;
		error = null;
		try {
			const { data, error: requestError } = await getApi().api.admin.instance.get();
			if (requestError || !data) {
				error = apiErrorMessage(requestError, 'Could not load instance settings.');
				return;
			}
			settings = { ...data };
			instance.apply(data);
		} catch (cause) {
			error = apiErrorMessage(cause, 'Could not load instance settings.');
		} finally {
			loading = false;
		}
	}

	async function save(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (settings.name.trim().length < 2) {
			toasts.error('Instance name is too short', 'Use at least 2 characters.');
			return;
		}
		if (!validPublicUrl) {
			toasts.error(
				'Public URL is invalid',
				'Use an absolute http:// or https:// origin without a path.',
			);
			return;
		}
		saving = true;
		error = null;
		try {
			const { data, error: requestError } = await getApi().api.admin.instance.patch(settings);
			if (requestError || !data) {
				throw new Error(apiErrorMessage(requestError, 'Could not save instance settings.'));
			}
			settings = { ...data };
			instance.apply(data);
			toasts.success(
				'Instance updated',
				'Your branding, content and public address changes are live.',
			);
		} catch (cause) {
			toasts.error('Could not save instance settings', apiErrorMessage(cause, 'Please try again.'));
		} finally {
			saving = false;
		}
	}
</script>

<div class="mx-auto w-full max-w-[1180px]">
	<div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
		<div>
			<h2 class="text-[19px] font-semibold tracking-[-0.035em]">Instance</h2>
			<p class="text-subtext0 mt-1 text-[12px] leading-5">
				Logo, public copy, colors, type, corners and public address. Changes apply immediately after
				saving.
			</p>
		</div>
		<Button
			type="submit"
			form="instance-settings-form"
			class="w-full sm:w-auto"
			disabled={saving || loading || !canSave}
			aria-busy={saving}
		>
			{#if saving}
				<Loader2 class="size-4 animate-spin" aria-hidden="true" />
			{/if}
			Save changes
		</Button>
	</div>

	{#if loading}
		<Card size="sm" aria-busy="true" aria-label="Loading instance settings">
			<CardHeader>
				<Skeleton class="h-4 w-28 rounded-md" />
				<Skeleton class="h-3 w-56 rounded-md" />
			</CardHeader>
			<CardContent class="space-y-4">
				<Skeleton class="h-14 w-full rounded-xl" />
				<div class="grid gap-3 sm:grid-cols-2">
					<Skeleton class="h-10 w-full rounded-xl" />
					<Skeleton class="h-10 w-full rounded-xl" />
				</div>
				<Skeleton class="h-20 w-full rounded-xl" />
			</CardContent>
		</Card>
	{:else}
		<form id="instance-settings-form" onsubmit={save} novalidate>
			<Tabs bind:value={tab} class="flex-col gap-4">
				<TabsList
					class="h-auto w-full items-center gap-[2px] rounded-[var(--radius)] border border-white/[0.06] bg-white/[0.035] p-[3px] shadow-[inset_0_1px_0_rgba(255,255,255,0.025)] sm:w-fit"
				>
					{#each tabs as item (item.id)}
						<TabsTrigger
							value={item.id}
							class="text-subtext0 hover:text-text data-[state=active]:text-text! h-8 flex-1 rounded-[var(--radius-control)] border-0 px-3 text-[11.5px] font-medium transition-all duration-200 ease-[var(--ease-out-soft)] hover:bg-white/[0.045] active:scale-[0.97] data-[state=active]:bg-white/[0.095] data-[state=active]:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_6px_18px_-12px_rgba(0,0,0,0.9)] sm:flex-none"
						>
							{item.label}
						</TabsTrigger>
					{/each}
				</TabsList>

				<div class="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_21rem]">
					<div class="min-w-0 space-y-4">
						{#if error}
							<div
								class="border-red/25 bg-red/8 text-red rounded-xl border px-3.5 py-3 text-[12px] leading-5"
								role="alert"
							>
								{error}
							</div>
						{/if}

						<Card size="sm" class="gap-0 py-0">
							<CardHeader class="border-b border-white/[0.055] pt-4 pb-4">
								<CardTitle class="text-[12.5px] tracking-[-0.015em]">{activeTab.label}</CardTitle>
								<CardDescription class="text-[10px] leading-4">{activeTab.hint}</CardDescription>
							</CardHeader>

							<CardContent class="pt-4">
								<TabsContent value="identity">
									<InstanceIdentityFields {settings} />
									<Separator class="my-4 bg-white/[0.055]" />
									<InstanceCopyFields {settings} />
								</TabsContent>

								<TabsContent value="appearance">
									<InstanceAppearanceFields {settings} />
								</TabsContent>

								<TabsContent value="shape">
									<InstanceShapeFields {settings} />
								</TabsContent>

								<TabsContent value="network">
									<InstanceNetworkFields {settings} />
								</TabsContent>

								<TabsContent value="privacy">
									<div class="flex items-start justify-between gap-5">
										<div class="min-w-0">
											<p class="text-[12px] font-medium">Share analytics</p>
											<p class="text-overlay1 mt-1 text-[10.5px] leading-5">
												Show owners views, downloads, unique visitors, last access and referrer
												hostnames on each share. Visitor identities are salted hashes; raw IP
												addresses are never stored. Turning this off deletes collected visitor
												analytics.
											</p>
										</div>
										<Switch
											bind:checked={settings.analyticsEnabled}
											aria-label="Enable share analytics"
										/>
									</div>
								</TabsContent>
							</CardContent>

							<CardFooter
								class="flex-col-reverse items-stretch gap-3 border-t border-white/[0.055] pt-4 pb-4 sm:flex-row sm:items-center sm:justify-between"
							>
								<p class="text-overlay0 text-[10px] leading-4">
									The logo and instance name also appear in the app header, page titles and public
									share links.
								</p>
								<Button
									type="submit"
									class="w-full sm:w-auto"
									disabled={saving || !canSave}
									aria-busy={saving}
								>
									{#if saving}
										<Loader2 class="size-4 animate-spin" aria-hidden="true" />
									{/if}
									Save changes
								</Button>
							</CardFooter>
						</Card>
					</div>

					<Card size="sm" class="gap-0 py-0 xl:sticky xl:top-5">
						<CardHeader
							class="flex flex-row items-center justify-between gap-3 border-b border-white/[0.055] py-3"
						>
							<CardTitle class="text-overlay0 text-[10px] tracking-[0.12em] uppercase">
								Live preview
							</CardTitle>
							<Badge variant="secondary">Public home</Badge>
						</CardHeader>
						<CardContent class="p-0">
							<InstancePreview {settings} />
						</CardContent>
					</Card>
				</div>
			</Tabs>
		</form>
	{/if}
</div>
