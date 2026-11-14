<script lang="ts">
	import { Ban, Copy, Plus, Ticket } from '@lucide/svelte';
	import type { InvitationDTO } from '@kuva/shared';
	import { formatDate, relativeTime } from '@kuva/shared';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import Button from '#lib/components/Button.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { admin } from '#lib/realtime/admin.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { cn, copyText } from '#lib/utils.ts';
	import { instance } from '#lib/instance.svelte.ts';

	let inviteFormOpen = $state(false);
	let inviteHours = $state('24');
	let creatingInvite = $state(false);
	let createdInvite = $state<InvitationDTO | null>(null);
	let inviteCode = $state<string | null>(null);
	let inviteCodeOpen = $state(false);
	let revokingInvite = $state<string | null>(null);

	const counts = $derived({
		active: admin.invitations.filter((invitation) => invitation.status === 'active').length,
		used: admin.invitations.filter((invitation) => invitation.status === 'used').length,
		revoked: admin.invitations.filter((invitation) => invitation.status === 'revoked').length,
	});
	const statusCards = $derived([
		{ label: 'Active', value: counts.active, dot: 'bg-green', tone: 'text-green' },
		{ label: 'Used', value: counts.used, dot: 'bg-mauve', tone: 'text-mauve' },
		{ label: 'Revoked', value: counts.revoked, dot: 'bg-overlay0', tone: 'text-overlay0' },
	]);

	function openInviteForm(): void {
		inviteHours = '24';
		inviteFormOpen = true;
	}

	function closeInviteCode(): void {
		inviteCodeOpen = false;
		inviteCode = null;
		createdInvite = null;
	}

	async function createInvite(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		const hours = Number(inviteHours);
		if (!Number.isInteger(hours) || hours < 1 || hours > 720) {
			toasts.error(
				'Invalid invitation duration',
				'Choose a whole number of hours between 1 and 720.',
			);
			return;
		}
		creatingInvite = true;
		try {
			const { data, error } = await getApi().api.admin.invitations.post({
				expiresInHours: hours,
			});
			if (error || !data) {
				throw new Error(apiErrorMessage(error, 'Could not create an invitation code.'));
			}
			admin.upsertInvitation(data.invitation);
			createdInvite = data.invitation;
			inviteCode = data.code;
			inviteFormOpen = false;
			inviteCodeOpen = true;
			toasts.success(
				'Invitation created',
				`The code expires in ${hours} ${hours === 1 ? 'hour' : 'hours'}.`,
			);
		} catch (error) {
			toasts.error('Could not create invitation', apiErrorMessage(error, 'Please try again.'));
		} finally {
			creatingInvite = false;
		}
	}

	async function copyInvite(): Promise<void> {
		if (!inviteCode) return;
		try {
			await copyText(inviteCode);
			toasts.success('Invitation code copied', 'Share it with the person you want to invite.');
		} catch {
			toasts.error('Could not copy invitation code', 'Select the code and copy it manually.');
		}
	}

	async function revokeInvite(invitation: InvitationDTO): Promise<void> {
		revokingInvite = invitation.id;
		try {
			const { data, error } = await getApi().api.admin.invitations({ id: invitation.id }).delete();
			if (error || !data) {
				throw new Error(apiErrorMessage(error, 'Could not revoke this invitation.'));
			}
			admin.upsertInvitation(data);
			toasts.success(
				'Invitation revoked',
				'This invitation can no longer be used to create an account.',
			);
		} catch (error) {
			toasts.error('Could not revoke invitation', apiErrorMessage(error, 'Please try again.'));
		} finally {
			revokingInvite = null;
		}
	}
</script>

<div>
	<div class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h2 class="text-[19px] font-semibold tracking-[-0.035em]">Invitations</h2>
			<p class="text-subtext0 mt-1 text-[12px] leading-5">
				Single-use codes for inviting new members. Changes sync live across admins.
			</p>
		</div>
		<Button onclick={openInviteForm}>
			<Plus class="size-4" aria-hidden="true" />
			Create invite
		</Button>
	</div>

	<div class="stagger-grid grid grid-cols-3 gap-3">
		{#each statusCards as card (card.label)}
			<div class="kpi-card p-4">
				<div class="flex items-center justify-between gap-2">
					<p class="stat-label">{card.label}</p>
					<span class={cn('size-1.5 rounded-full', card.dot)} aria-hidden="true"></span>
				</div>
				<p
					class={cn(
						'mt-3 text-[24px] leading-none font-semibold tracking-[-0.045em] tabular-nums',
						card.tone,
					)}
				>
					<MorphText text={admin.invitationsLoaded ? String(card.value) : '—'} />
				</p>
			</div>
		{/each}
	</div>

	<section class="card mt-6 overflow-hidden" aria-labelledby="invitation-list-title">
		<div
			class="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.055] p-4 sm:p-5"
		>
			<div class="flex items-start gap-3">
				<span
					class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
				>
					<Ticket class="size-4" aria-hidden="true" />
				</span>
				<div>
					<h3 id="invitation-list-title" class="text-[13px] font-semibold tracking-[-0.02em]">
						All invitation codes
					</h3>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
						The newest codes appear first. Active codes can be revoked at any time.
					</p>
				</div>
			</div>
			<span class="text-overlay0 text-[10px] tabular-nums">
				<MorphText
					text={admin.invitationsLoaded ? `${admin.invitations.length} total` : 'Loading…'}
					scale={false}
				/>
			</span>
		</div>

		{#if admin.invitationsLoading && !admin.invitationsLoaded}
			<div class="space-y-px">
				{#each Array(3) as _, index (index)}
					<div class="flex items-center gap-3 p-4">
						<div class="skeleton h-8 flex-1 rounded"></div>
					</div>
				{/each}
			</div>
		{:else if admin.invitationsError}
			<div class="p-8 text-center">
				<p class="text-subtext0 text-xs">{admin.invitationsError}</p>
				<Button
					variant="secondary"
					size="sm"
					class="mt-3"
					onclick={() => void admin.loadInvitations(true)}
				>
					Try again
				</Button>
			</div>
		{:else if admin.invitations.length === 0}
			<div class="flex flex-col items-center px-6 py-12 text-center">
				<span
					class="border-mauve/15 bg-mauve/[0.055] text-mauve grid size-12 place-items-center rounded-2xl border"
				>
					<Ticket class="size-5" aria-hidden="true" />
				</span>
				<p class="mt-4 text-[13px] font-semibold">No invitation codes yet</p>
				<p class="text-overlay0 mt-1.5 max-w-sm text-[10.5px] leading-5">
					Create a single-use code when you are ready to invite someone to this
					{instance.settings.name} instance.
				</p>
				<Button variant="secondary" size="sm" class="mt-5" onclick={openInviteForm}>
					<Plus class="size-3.5" aria-hidden="true" />
					Create the first invite
				</Button>
			</div>
		{:else}
			<ul class="divide-y divide-white/[0.045]">
				{#each admin.invitations as invitation (invitation.id)}
					<li class="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
						<span
							class={cn(
								'rounded-md border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide uppercase',
								invitation.status === 'active'
									? 'border-green/25 bg-green/8 text-green'
									: invitation.status === 'used'
										? 'border-mauve/20 bg-mauve/8 text-mauve'
										: 'border-surface1/50 bg-surface0/40 text-overlay0',
							)}
						>
							<MorphText text={invitation.status} scale={false} />
						</span>
						<div class="min-w-0 flex-1">
							<p class="text-text font-mono text-[11px]">{invitation.codeHint}</p>
							<p class="text-overlay0 mt-0.5 text-[9.5px]">
								{#if invitation.status === 'used'}
									Used by {invitation.usedByUsername ?? 'a member'}
									{relativeTime(invitation.usedAt ?? invitation.createdAt)}
								{:else if invitation.status === 'revoked'}
									Revoked
									{relativeTime(invitation.revokedAt ?? invitation.createdAt)}
								{:else}
									Created by {invitation.createdByUsername}
									{relativeTime(invitation.createdAt)} · expires
									{formatDate(invitation.expiresAt)}
								{/if}
							</p>
						</div>
						{#if invitation.status === 'active'}
							<UiButton
								variant="ghost"
								size="icon-sm"
								class="text-red hover:bg-red/10 hover:text-red"
								title="Revoke invitation"
								aria-label={`Revoke invitation ${invitation.codeHint}`}
								disabled={revokingInvite === invitation.id}
								onclick={() => revokeInvite(invitation)}
							>
								<Ban class="size-3.5" />
							</UiButton>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	<div class="text-overlay0 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[10px]">
		<span class="flex items-center gap-1.5">
			<Ticket class="size-3" aria-hidden="true" />
			Invitation changes sync live across admins
		</span>
	</div>
</div>

<Sheet
	open={inviteFormOpen}
	title="Create an invitation"
	description="Choose how long the single-use code stays valid. The code is shown only once."
	onclose={() => (inviteFormOpen = false)}
>
	<form class="flex min-h-0 flex-1 flex-col" onsubmit={createInvite}>
		<div class="sheet-body space-y-5">
			<div
				class="flex items-start gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.025] p-3.5"
			>
				<span
					class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
				>
					<Ticket class="size-4" aria-hidden="true" />
				</span>
				<div>
					<p class="text-[12px] font-medium">One code, one account</p>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
						The recipient redeems it at <code>/register</code>. It stops working after the selected
						window or after the first successful registration.
					</p>
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="invite-hours">Valid for (hours)</Label>
				<Input
					id="invite-hours"
					bind:value={inviteHours}
					type="number"
					min={1}
					max={720}
					step={1}
					required
					data-autofocus
				/>
				<p class="text-overlay0 mt-1 text-[9.5px] leading-4">
					Between 1 hour and 30 days. Dragonfly removes the code automatically when it expires.
				</p>
			</div>

			<div class="flex flex-wrap gap-2">
				{#each [{ label: '1 hour', hours: 1 }, { label: '24 hours', hours: 24 }, { label: '7 days', hours: 168 }, { label: '30 days', hours: 720 }] as preset (preset.label)}
					<button
						type="button"
						class={cn(
							'rounded-full border px-2.5 py-1 text-[10px] font-medium transition-colors',
							inviteHours === String(preset.hours)
								? 'border-mauve/30 bg-mauve/10 text-mauve'
								: 'border-surface1/50 text-subtext0 hover:text-text',
						)}
						onclick={() => (inviteHours = String(preset.hours))}
					>
						{preset.label}
					</button>
				{/each}
			</div>
		</div>
		<div class="sheet-foot">
			<Button
				type="button"
				variant="ghost"
				onclick={() => (inviteFormOpen = false)}
				disabled={creatingInvite}
			>
				Cancel
			</Button>
			<Button type="submit" loading={creatingInvite}>
				<Plus class="size-3.5" aria-hidden="true" />
				Create code
			</Button>
		</div>
	</form>
</Sheet>

<Sheet
	open={inviteCodeOpen}
	title="Invitation ready"
	description={`Valid until ${createdInvite ? formatDate(createdInvite.expiresAt) : 'the selected time'}. Copy it now — it will not be shown again.`}
	onclose={closeInviteCode}
>
	<div class="flex min-h-0 flex-1 flex-col">
		<div class="sheet-body space-y-4">
			<div class="border-mauve/15 rounded-2xl border bg-[#0a0a0d] p-4">
				<div class="mb-3 flex items-center gap-2">
					<span class="bg-mauve/[0.08] text-mauve grid size-7 place-items-center rounded-lg">
						<Ticket class="size-3.5" aria-hidden="true" />
					</span>
					<span class="text-overlay0 text-[9px] font-semibold tracking-[0.12em] uppercase">
						Single-use code
					</span>
				</div>
				<code class="text-mauve block font-mono text-[11px] leading-6 break-all">{inviteCode}</code>
			</div>
			<div
				class="border-yellow/15 bg-yellow/[0.045] text-subtext0 rounded-xl border p-3.5 text-[10px] leading-5"
			>
				Send this code to the person you are inviting. They can redeem it at
				<code class="text-text">/register</code> — it creates one account and then stops working. Closing
				this panel does not invalidate it.
			</div>
		</div>
		<div class="sheet-foot">
			<Button variant="secondary" onclick={copyInvite}>
				<Copy class="size-3.5" aria-hidden="true" />
				Copy code
			</Button>
			<Button onclick={closeInviteCode}>Done</Button>
		</div>
	</div>
</Sheet>
