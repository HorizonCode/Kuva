<script lang="ts">
	import {
		Copy,
		Database,
		KeyRound,
		Pencil,
		Plus,
		Search,
		ShieldOff,
		Trash2,
		UserPlus,
		X,
	} from '@lucide/svelte';
	import type { AdminUserDTO, UserRole } from '@kuva/shared';
	import { DEFAULT_QUOTA_BYTES, formatBytes, relativeTime } from '@kuva/shared';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import { auth } from '#lib/auth.svelte.ts';
	import Button from '#lib/components/Button.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { admin } from '#lib/realtime/admin.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { cn, copyText } from '#lib/utils.ts';

	let query = $state('');
	let createOpen = $state(false);
	let creating = $state(false);
	let createForm = $state({
		username: '',
		password: '',
		role: 'user' as UserRole,
		quotaGb: '5',
	});

	let editOpen = $state(false);
	let editingId = $state<string | null>(null);
	let savingEdit = $state(false);
	let editForm = $state({
		username: '',
		password: '',
		role: 'user' as UserRole,
		quotaGb: '5',
		disabled: false,
	});

	let deleteTarget = $state<AdminUserDTO | null>(null);
	let deleting = $state(false);
	let creatingKeyFor = $state<string | null>(null);
	let resettingTwoFactorFor = $state<string | null>(null);
	let secretOpen = $state(false);
	let newSecret = $state<string | null>(null);
	let secretUsername = $state('');

	const filtered = $derived(
		admin.users
			.filter((user) => {
				const q = query.trim().toLowerCase();
				return !q || user.username.toLowerCase().includes(q) || user.role.includes(q);
			})
			.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
	);
	const editingUser = $derived(admin.users.find((user) => user.id === editingId) ?? null);

	function gbToBytes(gb: string): number {
		const value = Number(gb);
		if (!Number.isFinite(value) || value < 0) return 0;
		return Math.round(value * 1024 ** 3);
	}

	function bytesToGb(bytes: number): string {
		const value = bytes / 1024 ** 3;
		return Number.isInteger(value) ? `${value}` : value.toFixed(1);
	}

	function openCreate(): void {
		createForm = {
			username: '',
			password: '',
			role: 'user',
			quotaGb: bytesToGb(DEFAULT_QUOTA_BYTES),
		};
		createOpen = true;
	}

	function openEdit(user: AdminUserDTO): void {
		editingId = user.id;
		editForm = {
			username: user.username,
			password: '',
			role: user.role,
			quotaGb: bytesToGb(user.quotaBytes),
			disabled: user.disabled,
		};
		editOpen = true;
	}

	async function createUser(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		creating = true;
		try {
			const { data, error } = await getApi().api.admin.users.post({
				username: createForm.username.trim(),
				password: createForm.password,
				role: createForm.role,
				quotaBytes: gbToBytes(createForm.quotaGb),
			});
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not create this user.'));
			admin.upsert(data);
			createOpen = false;
			toasts.success('User created', `${createForm.username.trim()} can now sign in.`);
		} catch (error) {
			toasts.error('Could not create user', apiErrorMessage(error, 'Please try again.'));
		} finally {
			creating = false;
		}
	}

	async function saveUser(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (!editingId) return;
		savingEdit = true;
		try {
			const body: {
				username: string;
				role: UserRole;
				quotaBytes: number;
				disabled: boolean;
				password?: string;
			} = {
				username: editForm.username.trim(),
				role: editForm.role,
				quotaBytes: gbToBytes(editForm.quotaGb),
				disabled: editForm.disabled,
			};
			if (editForm.password.trim()) body.password = editForm.password;
			const { data, error } = await getApi().api.admin.users({ id: editingId }).patch(body);
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not save this user.'));
			admin.upsert(data);
			editOpen = false;
			toasts.success('User updated', `Changes to ${data.username} are saved.`);
		} catch (error) {
			toasts.error('Could not update user', apiErrorMessage(error, 'Please try again.'));
		} finally {
			savingEdit = false;
		}
	}

	async function deleteUser(): Promise<void> {
		if (!deleteTarget) return;
		deleting = true;
		try {
			const { error } = await getApi().api.admin.users({ id: deleteTarget.id }).delete();
			if (error) throw new Error(apiErrorMessage(error, 'Could not delete this user.'));
			admin.remove(deleteTarget.id);
			toasts.success('User deleted', `${deleteTarget.username} can no longer sign in.`);
			deleteTarget = null;
		} catch (error) {
			toasts.error('Could not delete user', apiErrorMessage(error, 'Please try again.'));
		} finally {
			deleting = false;
		}
	}

	async function generateKey(user: AdminUserDTO): Promise<void> {
		creatingKeyFor = user.id;
		try {
			const { data, error } = await getApi().api.admin.users({ id: user.id }).keys.post();
			if (error || !data) throw new Error(apiErrorMessage(error, 'Could not create an API key.'));
			newSecret = data.secret;
			secretUsername = user.username;
			secretOpen = true;
			toasts.success(
				'API key created',
				`Copy ${user.username}'s key now. It will not be shown again.`,
			);
		} catch (error) {
			toasts.error('Could not create API key', apiErrorMessage(error, 'Please try again.'));
		} finally {
			creatingKeyFor = null;
		}
	}

	async function resetTwoFactor(user: AdminUserDTO): Promise<void> {
		resettingTwoFactorFor = user.id;
		try {
			const { data, error } = await getApi().api.admin.users({ id: user.id })['2fa'].delete();
			if (error || !data)
				throw new Error(apiErrorMessage(error, 'Could not reset two-factor authentication.'));
			admin.upsert(data);
			toasts.success(
				'Two-factor reset',
				`Two-factor authentication is now disabled for ${user.username}.`,
			);
		} catch (error) {
			toasts.error(
				'Could not reset two-factor authentication',
				apiErrorMessage(error, 'Please try again.'),
			);
		} finally {
			resettingTwoFactorFor = null;
		}
	}

	async function copySecret(): Promise<void> {
		if (!newSecret) return;
		try {
			await copyText(newSecret);
			toasts.success('Secret copied', 'Store it somewhere safe before closing this dialog.');
		} catch {
			toasts.error('Could not copy secret', 'Select the secret and copy it manually.');
		}
	}
</script>

<div>
	<div class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h2 class="text-[19px] font-semibold tracking-[-0.035em]">Users</h2>
			<p class="text-subtext0 mt-1 text-[12px] leading-5">
				Accounts, roles, storage quotas and API access.
			</p>
		</div>
		<Button onclick={openCreate}>
			<UserPlus class="size-4" aria-hidden="true" />
			Create user
		</Button>
	</div>

	<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
		<div class="relative w-full sm:max-w-xs">
			<Search
				class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
				aria-hidden="true"
			/>
			<Input
				class="h-10 pr-9 pl-9 text-[12px]"
				type="search"
				placeholder="Search users or roles…"
				aria-label="Search users"
				bind:value={query}
			/>
			{#if query}
				<UiButton
					variant="ghost"
					size="icon-sm"
					class="absolute top-1/2 right-1 -translate-y-1/2"
					aria-label="Clear user search"
					onclick={() => (query = '')}
				>
					<X class="size-3.5" />
				</UiButton>
			{/if}
		</div>
		<p class="text-overlay0 text-[10px]">
			{filtered.length} of {admin.users.length}
			{admin.users.length === 1 ? 'user' : 'users'}
		</p>
	</div>

	<div class="card mt-3 overflow-hidden">
		{#if admin.loading && !admin.loaded}
			<div class="space-y-px">
				{#each Array(5) as _, index (index)}
					<div class="flex items-center gap-4 p-4">
						<div class="skeleton size-8 rounded-full"></div>
						<div class="flex-1 space-y-2">
							<div class="skeleton h-3 w-32 rounded"></div>
							<div class="skeleton h-2.5 w-48 rounded"></div>
						</div>
					</div>
				{/each}
			</div>
		{:else if admin.error}
			<div class="p-8 text-center">
				<p class="text-subtext0 text-xs">{admin.error}</p>
				<Button variant="secondary" size="sm" class="mt-3" onclick={() => void admin.load(true)}>
					Try again
				</Button>
			</div>
		{:else if filtered.length === 0}
			<div class="text-overlay0 p-10 text-center text-xs">
				{query ? `No users match “${query}”.` : 'No users yet.'}
			</div>
		{:else}
			<div class="overflow-x-auto">
				<table class="w-full min-w-[760px] border-collapse text-left">
					<thead>
						<tr
							class="text-overlay0 border-b border-white/[0.06] text-[9px] tracking-[0.12em] uppercase"
						>
							<th class="px-4 py-3 font-semibold">User</th>
							<th class="px-4 py-3 font-semibold">Role</th>
							<th class="px-4 py-3 font-semibold">Storage</th>
							<th class="px-4 py-3 font-semibold">Uploads</th>
							<th class="px-4 py-3 font-semibold">Last upload</th>
							<th class="px-4 py-3 text-right font-semibold">Actions</th>
						</tr>
					</thead>
					<tbody class="divide-y divide-white/[0.045]">
						{#each filtered as user (user.id)}
							{@const usedPercent =
								user.quotaBytes > 0
									? Math.min(100, (user.storageUsedBytes / user.quotaBytes) * 100)
									: 0}
							<tr class="group/row text-[11.5px] transition-colors hover:bg-white/[0.028]">
								<td class="px-4 py-3">
									<div class="flex items-center gap-2.5">
										<div
											class={cn(
												'grid size-8 shrink-0 place-items-center rounded-full border text-[9px] font-bold',
												user.role === 'admin'
													? 'border-mauve/25 bg-mauve/10 text-mauve'
													: 'border-surface1/50 bg-surface0/60 text-subtext0',
											)}
											aria-hidden="true"
										>
											{user.username.slice(0, 2).toUpperCase()}
										</div>
										<div class="min-w-0">
											<p class="text-text flex items-center gap-1.5 font-medium">
												{user.username}
												{#if user.twoFactorEnabled}
													<span
														class="border-green/25 bg-green/8 text-green rounded border px-1 py-0.5 text-[7px] font-semibold uppercase"
														>2FA</span
													>
												{/if}
												{#if user.id === auth.user?.id}
													<span class="text-overlay0 text-[8px] font-normal">(you)</span>
												{/if}
											</p>
											<p class="text-overlay0 text-[9.5px]">
												<MorphText text={user.disabled ? 'Disabled' : 'Active'} scale={false} /> · joined
												{relativeTime(user.createdAt)}
											</p>
										</div>
									</div>
								</td>
								<td class="px-4 py-3">
									<span
										class={cn(
											'inline-flex items-center justify-center rounded-md border px-1.5 py-0.5 text-center text-[8px] font-semibold tracking-wide uppercase',
											user.role === 'admin'
												? 'border-mauve/25 bg-mauve/8 text-mauve'
												: 'border-surface1/50 bg-surface0/40 text-subtext0',
										)}
									>
										<MorphText text={user.role} scale={false} />
									</span>
								</td>
								<td class="px-4 py-3">
									<div class="w-28">
										<div class="text-overlay0 flex items-center justify-between text-[9px]">
											<span><MorphText text={formatBytes(user.storageUsedBytes)} /></span>
											<span><MorphText text={formatBytes(user.quotaBytes)} /></span>
										</div>
										<div class="bg-surface1/70 mt-1 h-1 overflow-hidden rounded-full">
											<div
												class="bg-mauve h-full rounded-full"
												style={`width:${usedPercent}%`}
											></div>
										</div>
									</div>
								</td>
								<td class="text-subtext0 px-4 py-3 tabular-nums">
									<MorphText text={String(user.uploadCount)} />
								</td>
								<td class="text-subtext0 px-4 py-3">
									{user.lastUploadAt ? relativeTime(user.lastUploadAt) : '—'}
								</td>
								<td class="px-4 py-3">
									<div
										class="flex justify-end gap-1 opacity-65 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100"
									>
										<UiButton
											variant="ghost"
											size="icon-sm"
											class="size-7"
											title="Create API key"
											aria-label={`Create API key for ${user.username}`}
											disabled={creatingKeyFor === user.id}
											onclick={() => generateKey(user)}
										>
											{#if creatingKeyFor === user.id}
												<span
													class="border-surface2 border-t-mauve size-3.5 animate-spin rounded-full border-2"
												></span>
											{:else}
												<KeyRound class="size-3.5" />
											{/if}
										</UiButton>
										{#if user.twoFactorEnabled}
											<UiButton
												variant="ghost"
												size="icon-sm"
												class="size-7"
												title="Reset two-factor authentication"
												aria-label={`Reset two-factor authentication for ${user.username}`}
												disabled={resettingTwoFactorFor === user.id}
												onclick={() => void resetTwoFactor(user)}
											>
												<ShieldOff class="size-3.5" />
											</UiButton>
										{/if}
										<UiButton
											variant="ghost"
											size="icon-sm"
											class="size-7"
											title="Edit user"
											aria-label={`Edit ${user.username}`}
											onclick={() => openEdit(user)}
										>
											<Pencil class="size-3.5" />
										</UiButton>
										<UiButton
											variant="ghost"
											size="icon-sm"
											class="text-red hover:bg-red/10 hover:text-red size-7"
											title="Delete user"
											aria-label={`Delete ${user.username}`}
											disabled={user.id === auth.user?.id}
											onclick={() => (deleteTarget = user)}
										>
											<Trash2 class="size-3.5" />
										</UiButton>
									</div>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</div>

	<div class="text-overlay0 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[10px]">
		<span class="flex items-center gap-1.5">
			<Database class="size-3" aria-hidden="true" />
			Accounts and quotas update live over WebSocket
		</span>
	</div>
</div>

<Sheet
	open={createOpen}
	title="Create a user"
	description="They'll sign in with a temporary password and choose their own before using the account."
	onclose={() => (createOpen = false)}
>
	<form class="flex min-h-0 flex-1 flex-col" onsubmit={createUser}>
		<div class="sheet-body space-y-5">
			<div
				class="flex items-start gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.025] p-3.5"
			>
				<span
					class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
				>
					<UserPlus class="size-4" aria-hidden="true" />
				</span>
				<div>
					<p class="text-[12px] font-medium">A private space from day one</p>
					<p class="text-overlay0 mt-1 text-[10.5px] leading-5">
						A personal gallery, quota and API access are created with the account.
					</p>
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="new-username">Username</Label>
				<Input
					id="new-username"
					bind:value={createForm.username}
					autocomplete="off"
					minlength={3}
					maxlength={32}
					required
					data-autofocus
				/>
			</div>

			<div class="space-y-2">
				<Label>Role</Label>
				<div class="segmented w-full">
					<button
						type="button"
						class="segment flex-1"
						data-active={createForm.role === 'user'}
						aria-pressed={createForm.role === 'user'}
						onclick={() => (createForm.role = 'user')}
					>
						User
					</button>
					<button
						type="button"
						class="segment flex-1"
						data-active={createForm.role === 'admin'}
						aria-pressed={createForm.role === 'admin'}
						onclick={() => (createForm.role = 'admin')}
					>
						Admin
					</button>
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="new-password">Temporary password</Label>
				<Input
					id="new-password"
					bind:value={createForm.password}
					type="password"
					autocomplete="new-password"
					minlength={8}
					required
				/>
				<p class="text-overlay0 mt-1 text-[9.5px] leading-4">
					At least 8 characters. They'll be prompted to replace it after signing in.
				</p>
			</div>

			<div class="space-y-1.5">
				<Label for="new-quota">Storage quota (GB)</Label>
				<Input
					id="new-quota"
					bind:value={createForm.quotaGb}
					type="number"
					min={0}
					step={0.5}
					required
				/>
			</div>
		</div>
		<div class="sheet-foot">
			<Button type="button" variant="ghost" onclick={() => (createOpen = false)} disabled={creating}
				>Cancel</Button
			>
			<Button
				type="submit"
				loading={creating}
				disabled={!createForm.username.trim() || !createForm.password}
			>
				<Plus class="size-3.5" aria-hidden="true" />
				Create user
			</Button>
		</div>
	</form>
</Sheet>

<Sheet
	open={editOpen}
	title="Edit user"
	description="Changes apply immediately. Disabling a user or resetting their password revokes all their sessions; a reset password must be changed after signing in."
	onclose={() => (editOpen = false)}
>
	<form class="flex min-h-0 flex-1 flex-col" onsubmit={saveUser}>
		<div class="sheet-body space-y-5">
			{#if editingUser}
				<div
					class="flex items-center gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.025] p-3.5"
				>
					<div
						class={cn(
							'grid size-10 shrink-0 place-items-center rounded-full border text-[10px] font-semibold',
							editingUser.role === 'admin'
								? 'border-mauve/20 bg-mauve/[0.08] text-mauve'
								: 'text-subtext0 border-white/[0.07] bg-white/[0.05]',
						)}
						aria-hidden="true"
					>
						{editingUser.username.slice(0, 2).toUpperCase()}
					</div>
					<div class="min-w-0 flex-1">
						<p class="truncate text-[12px] font-medium">{editingUser.username}</p>
						<p class="text-overlay0 mt-1 text-[10px]">
							{editingUser.role === 'admin' ? 'Administrator' : 'Member'} · joined {relativeTime(
								editingUser.createdAt,
							)}
						</p>
					</div>
					<div class="text-right">
						<p class="text-subtext0 text-[10px] tabular-nums">
							{formatBytes(editingUser.storageUsedBytes)}
						</p>
						<p class="text-overlay0 mt-0.5 text-[9px]">of {formatBytes(editingUser.quotaBytes)}</p>
					</div>
				</div>
			{/if}

			<div class="space-y-1.5">
				<Label for="edit-username">Username</Label>
				<Input
					id="edit-username"
					bind:value={editForm.username}
					minlength={3}
					maxlength={32}
					required
				/>
			</div>

			<div class="space-y-2">
				<Label>Role</Label>
				<div class="segmented w-full">
					<button
						type="button"
						class="segment flex-1"
						data-active={editForm.role === 'user'}
						aria-pressed={editForm.role === 'user'}
						onclick={() => (editForm.role = 'user')}
					>
						User
					</button>
					<button
						type="button"
						class="segment flex-1"
						data-active={editForm.role === 'admin'}
						aria-pressed={editForm.role === 'admin'}
						onclick={() => (editForm.role = 'admin')}
					>
						Admin
					</button>
				</div>
			</div>

			<div class="space-y-1.5">
				<Label for="edit-password">
					New password <span class="text-overlay0 font-normal">(optional)</span>
				</Label>
				<Input
					id="edit-password"
					bind:value={editForm.password}
					type="password"
					autocomplete="new-password"
					minlength={8}
					placeholder="Leave blank to keep the current password"
				/>
			</div>

			<div class="space-y-1.5">
				<Label for="edit-quota">Storage quota (GB)</Label>
				<Input
					id="edit-quota"
					bind:value={editForm.quotaGb}
					type="number"
					min={0}
					step={0.5}
					required
				/>
			</div>

			<div class="rounded-xl border border-white/[0.055] bg-white/[0.018] p-3.5">
				<label class="text-subtext0 flex cursor-pointer items-center gap-2.5 text-[11px]">
					<Checkbox bind:checked={editForm.disabled} />
					<span>Disable this account</span>
				</label>
				<p class="text-overlay0 mt-1.5 pl-6 text-[9.5px] leading-4">
					The user cannot sign in or upload until the account is re-enabled.
				</p>
			</div>
		</div>
		<div class="sheet-foot">
			<Button type="button" variant="ghost" onclick={() => (editOpen = false)} disabled={savingEdit}
				>Cancel</Button
			>
			<Button type="submit" loading={savingEdit}>Save changes</Button>
		</div>
	</form>
</Sheet>

<Sheet
	open={secretOpen}
	title="New API key"
	description={`Created for ${secretUsername}. Copy it now — it will not be shown again.`}
	onclose={() => (secretOpen = false)}
>
	<div class="flex min-h-0 flex-1 flex-col">
		<div class="sheet-body space-y-4">
			<div class="border-mauve/15 rounded-2xl border bg-[#0a0a0d] p-4">
				<div class="mb-3 flex items-center gap-2">
					<span class="bg-mauve/[0.08] text-mauve grid size-7 place-items-center rounded-lg">
						<KeyRound class="size-3.5" aria-hidden="true" />
					</span>
					<span class="text-overlay0 text-[9px] font-semibold tracking-[0.12em] uppercase">
						Secret key
					</span>
				</div>
				<code class="text-mauve block font-mono text-[11px] leading-6 break-all">{newSecret}</code>
			</div>
			<div
				class="border-yellow/15 bg-yellow/[0.045] text-subtext0 rounded-xl border p-3.5 text-[10px] leading-5"
			>
				The user can see the key's prefix in their settings, but never the secret. Share it
				securely.
			</div>
		</div>
		<div class="sheet-foot">
			<Button variant="secondary" onclick={copySecret}>
				<Copy class="size-3.5" aria-hidden="true" />
				Copy secret
			</Button>
			<Button onclick={() => (secretOpen = false)}>Done</Button>
		</div>
	</div>
</Sheet>

<ConfirmDialog
	open={deleteTarget !== null}
	title={`Delete ${deleteTarget?.username ?? 'this user'}?`}
	description="Their account, sessions, API keys, uploads and thumbnails will be permanently removed. Links to their images will stop working immediately."
	confirmLabel="Delete user"
	loading={deleting}
	onconfirm={deleteUser}
	onclose={() => (deleteTarget = null)}
/>
