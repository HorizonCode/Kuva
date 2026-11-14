<script lang="ts">
	import { onMount } from 'svelte';
	import { Activity, Download, HardDrive, RefreshCw, Search, ShieldCheck } from '@lucide/svelte';
	import {
		AUDIT_ACTIONS,
		AUDIT_ACTION_LABELS,
		type AuditAction,
		type AuditEventDTO,
		type StorageHealth,
		type StorageSettings,
	} from '@kuva/shared';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import Button from '#lib/components/Button.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { relativeTime } from '@kuva/shared';
	import { toasts } from '#lib/toasts.svelte.ts';

	let events = $state<AuditEventDTO[]>([]);
	let total = $state(0);
	let offset = $state(0);
	let search = $state('');
	let action = $state<AuditAction | ''>('');
	let loading = $state(true);
	let error = $state('');
	let storage = $state<StorageSettings | null>(null);
	let health = $state<StorageHealth | null>(null);
	let retention = $state('30');
	let saving = $state(false);
	let checking = $state(false);
	const limit = 50;

	async function loadAudit(reset = false): Promise<void> {
		if (reset) offset = 0;
		loading = true;
		error = '';
		try {
			const { data, error: requestError } = await getApi().api.admin.audit.get({
				query: {
					limit,
					offset,
					...(search.trim() ? { search: search.trim() } : {}),
					...(action ? { action } : {}),
				},
			});
			if (requestError || !data)
				throw new Error(apiErrorMessage(requestError, 'Could not load audit events.'));
			events = data.events;
			total = data.total;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not load audit events.';
		} finally {
			loading = false;
		}
	}

	function exportAudit(): void {
		const payload = JSON.stringify(
			{
				exportedAt: new Date().toISOString(),
				view: 'admin-audit',
				total,
				events,
			},
			null,
			2,
		);
		const blob = new Blob([payload], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = `kuva-audit-${new Date().toISOString().slice(0, 10)}.json`;
		link.click();
		URL.revokeObjectURL(url);
	}

	async function loadStorage(): Promise<void> {
		const { data } = await getApi().api.admin.storage.get();
		if (data) {
			storage = data;
			retention = String(data.trashRetentionDays);
		}
	}

	async function saveRetention(): Promise<void> {
		saving = true;
		try {
			const value = Number(retention);
			const { data, error: requestError } = await getApi().api.admin.storage.patch({
				trashRetentionDays: value,
			});
			if (requestError || !data)
				throw new Error(apiErrorMessage(requestError, 'Could not save retention.'));
			storage = data;
			toasts.success(
				'Trash retention updated',
				value === 0
					? 'Deleted uploads are kept indefinitely.'
					: `Deleted uploads are kept for ${value} days.`,
			);
		} catch (cause) {
			toasts.error('Could not save trash retention', apiErrorMessage(cause, 'Please try again.'));
		} finally {
			saving = false;
		}
	}

	async function checkHealth(): Promise<void> {
		checking = true;
		try {
			const { data, error: requestError } = await getApi().api.admin.storage.health.get();
			if (requestError || !data)
				throw new Error(apiErrorMessage(requestError, 'Could not inspect storage.'));
			health = data;
			toasts.success('Storage check complete', 'The latest storage details are now shown.');
		} catch (cause) {
			toasts.error('Could not check storage', apiErrorMessage(cause, 'Please try again.'));
		} finally {
			checking = false;
		}
	}

	onMount(() => {
		void Promise.all([loadAudit(true), loadStorage()]);
	});
</script>

<div>
	<div class="mb-5">
		<h2 class="text-[19px] font-semibold tracking-[-0.035em]">Security</h2>
		<p class="text-subtext0 mt-1 text-[12px] leading-5">
			Audit history, storage integrity and trash retention.
		</p>
	</div>

	<div class="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
		<section class="card overflow-hidden">
			<div class="flex flex-wrap items-end justify-between gap-3 border-b border-white/[0.06] p-4">
				<div>
					<h3 class="flex items-center gap-2 text-[13px] font-semibold">
						<ShieldCheck class="text-mauve size-4" aria-hidden="true" />
						Audit log
					</h3>
					<p class="text-overlay0 mt-1 text-[10px]">
						<MorphText text={`${total} durable events`} scale={false} />
					</p>
				</div>
				<div class="flex items-center gap-2">
					<Button variant="secondary" size="sm" onclick={exportAudit}>
						<Download class="size-3.5" aria-hidden="true" /> Export
					</Button>
					<Button variant="secondary" size="sm" {loading} onclick={() => void loadAudit(true)}>
						<RefreshCw class="size-3.5" aria-hidden="true" /> Refresh
					</Button>
				</div>
			</div>
			<div class="flex flex-col gap-2 border-b border-white/[0.05] p-3 sm:flex-row">
				<div class="relative flex-1">
					<Search
						class="text-overlay0 pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
					/>
					<Input
						class="h-9 pl-8 text-[11px]"
						bind:value={search}
						placeholder="Actor, action, target or IP…"
						onkeydown={(event) => event.key === 'Enter' && void loadAudit(true)}
					/>
				</div>
				<select
					class="border-surface1/50 bg-surface0/40 h-9 rounded-lg border px-2 text-[11px]"
					bind:value={action}
					onchange={() => void loadAudit(true)}
				>
					<option value="">All actions</option>
					{#each AUDIT_ACTIONS as item (item)}
						<option value={item}>{AUDIT_ACTION_LABELS[item]}</option>
					{/each}
				</select>
				<Button variant="secondary" size="sm" onclick={() => void loadAudit(true)}>Filter</Button>
			</div>
			{#if loading}
				<div class="space-y-2 p-4">
					<div class="skeleton h-8 rounded"></div>
					<div class="skeleton h-8 rounded"></div>
					<div class="skeleton h-8 rounded"></div>
				</div>
			{:else if error}
				<p class="text-red p-6 text-center text-[11px]" role="alert">{error}</p>
			{:else if events.length === 0}
				<p class="text-overlay0 p-10 text-center text-[11px]">No audit events match this view.</p>
			{:else}
				<ul class="divide-y divide-white/[0.045]">
					{#each events as event (event.id)}
						<li class="flex items-start gap-3 px-4 py-3">
							<span
								class="bg-surface0/50 text-overlay0 grid size-7 shrink-0 place-items-center rounded-lg"
								><Activity class="size-3.5" /></span
							>
							<div class="min-w-0 flex-1">
								<p class="text-[11.5px] font-medium">{AUDIT_ACTION_LABELS[event.action]}</p>
								<p class="text-overlay0 mt-0.5 truncate text-[10px]">
									{event.actorUsername ?? 'System'}{event.targetLabel
										? ` · ${event.targetLabel}`
										: ''}{event.ip ? ` · ${event.ip}` : ''}
								</p>
							</div>
							<span class="text-overlay0 shrink-0 text-[9.5px]"
								>{relativeTime(event.createdAt)}</span
							>
						</li>
					{/each}
				</ul>
			{/if}
			<div class="flex items-center justify-between border-t border-white/[0.06] p-3 text-[10px]">
				<span class="text-overlay0">
					<MorphText
						text={`${total === 0 ? 0 : offset + 1}–${Math.min(offset + limit, total)} of ${total}`}
						scale={false}
					/>
				</span>
				<div class="flex gap-1.5">
					<Button
						variant="ghost"
						size="sm"
						disabled={offset === 0}
						onclick={() => {
							offset = Math.max(0, offset - limit);
							void loadAudit();
						}}>Newer</Button
					>
					<Button
						variant="ghost"
						size="sm"
						disabled={offset + limit >= total}
						onclick={() => {
							offset += limit;
							void loadAudit();
						}}>Older</Button
					>
				</div>
			</div>
		</section>

		<div class="space-y-4">
			<section class="card p-4">
				<h3 class="flex items-center gap-2 text-[13px] font-semibold">
					<HardDrive class="text-lavender size-4" /> Trash retention
				</h3>
				<p class="text-overlay0 mt-1 text-[10px] leading-4">
					Trashed uploads are permanently removed after this many days. Use 0 to keep trash
					indefinitely.
				</p>
				<div class="mt-3 flex items-end gap-2">
					<div class="w-28 space-y-1.5">
						<Label for="retention">Days</Label><Input
							id="retention"
							type="number"
							min="0"
							max="365"
							bind:value={retention}
						/>
					</div>
					<Button
						size="sm"
						loading={saving}
						disabled={!storage || Number(retention) < 0 || Number(retention) > 365}
						onclick={() => void saveRetention()}>Save</Button
					>
				</div>
			</section>
			<section class="card p-4">
				<div class="flex items-center justify-between gap-2">
					<h3 class="flex items-center gap-2 text-[13px] font-semibold">
						<HardDrive class="text-peach size-4" /> Storage integrity
					</h3>
					<Button
						variant="secondary"
						size="sm"
						loading={checking}
						onclick={() => void checkHealth()}>Check</Button
					>
				</div>
				{#if health}
					<dl class="mt-3 grid grid-cols-2 gap-2 text-[10px]">
						<div class="bg-surface0/35 rounded-lg p-2">
							<dt class="text-overlay0">Uploads</dt>
							<dd class="mt-0.5 text-sm font-semibold tabular-nums">
								<MorphText text={String(health.totalUploads)} />
							</dd>
						</div>
						<div class="bg-surface0/35 rounded-lg p-2">
							<dt class="text-overlay0">Missing</dt>
							<dd class="text-red mt-0.5 text-sm font-semibold tabular-nums">
								<MorphText text={String(health.missingFiles)} />
							</dd>
						</div>
						<div class="bg-surface0/35 rounded-lg p-2">
							<dt class="text-overlay0">Orphaned</dt>
							<dd class="text-yellow mt-0.5 text-sm font-semibold tabular-nums">
								<MorphText text={String(health.orphanedFiles)} />
							</dd>
						</div>
						<div class="bg-surface0/35 rounded-lg p-2">
							<dt class="text-overlay0">Orphan bytes</dt>
							<dd class="mt-0.5 text-sm font-semibold tabular-nums">
								<MorphText text={health.orphanedBytes.toLocaleString()} />
							</dd>
						</div>
					</dl>
					<p class="text-overlay0 mt-2 text-[9px] leading-4">
						Read-only check. Orphaned files are reported, never deleted automatically.
					</p>
				{:else}
					<p class="text-overlay0 mt-3 text-[10px] leading-4">
						Compare recorded uploads with the files on disk. This does not modify anything.
					</p>
				{/if}
			</section>
		</div>
	</div>
</div>
