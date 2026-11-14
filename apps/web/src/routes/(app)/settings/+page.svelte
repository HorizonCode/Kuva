<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { onMount } from 'svelte';
	import {
		AlertTriangle,
		Check,
		ChevronDown,
		ChevronRight,
		Copy,
		Download,
		Folder,
		KeyRound,
		Laptop,
		LogOut,
		Monitor,
		Plus,
		ShieldCheck,
		Smartphone,
		Trash2,
		UserRound,
		Zap,
	} from '@lucide/svelte';
	import {
		API_KEY_SCOPES,
		API_KEY_SCOPE_LABELS,
		formatBytes,
		formatDate,
		relativeTime,
		type ApiKeyCreateResponse,
		type ApiKeyDTO,
		type ApiKeyScope,
		type FolderDTO,
		type SessionDTO,
		type SharexConfig,
		type SharexType,
	} from '@kuva/shared';
	import { apiErrorMessage, getApi, getApiBaseUrl } from '#lib/api.ts';
	import { auth } from '#lib/auth.svelte.ts';
	import Button from '#lib/components/Button.svelte';
	import MorphText from '#lib/components/MorphText.svelte';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import PasskeyPanel from '#lib/components/PasskeyPanel.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import TwoFactorPanel from '#lib/components/TwoFactorPanel.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import QuotaBar from '#lib/components/QuotaBar.svelte';
	import { gallery } from '#lib/realtime/gallery.svelte.ts';
	import { realtime } from '#lib/realtime/client.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { cn, copyText, downloadTextFile } from '#lib/utils.ts';
	import { instance } from '#lib/instance.svelte.ts';

	type TabId = 'overview' | 'security' | 'keys' | 'sessions' | 'sharex';
	type KeyExpiry = 'never' | '30' | '90' | '365';
	type UploaderClient = 'sharex' | 'xerahs';

	const tabs = [
		{ id: 'overview' as const, label: 'Overview', icon: UserRound },
		{ id: 'security' as const, label: 'Security', icon: ShieldCheck },
		{ id: 'keys' as const, label: 'API keys', icon: KeyRound },
		{ id: 'sessions' as const, label: 'Sessions', icon: Monitor },
		{ id: 'sharex' as const, label: 'Uploaders', icon: Zap },
	];

	let activeTab = $state<TabId>('overview');
	let tabButtons: HTMLButtonElement[] = [];

	let apiKeys = $state<ApiKeyDTO[]>([]);
	let keysLoading = $state(true);
	let keysError = $state<string | null>(null);
	let sessions = $state<SessionDTO[]>([]);
	let sessionsLoading = $state(true);
	let sessionsError = $state<string | null>(null);

	let createKeyOpen = $state(false);
	let keyName = $state('Personal key');
	let keyScopes = $state<ApiKeyScope[]>([...API_KEY_SCOPES]);
	let keyExpiry = $state<KeyExpiry>('never');
	let creatingKey = $state(false);
	let createdSecret = $state<string | null>(null);
	let createdSecretOpen = $state(false);
	let createdSecretLabel = $state('');
	let revokeKeyTarget = $state<ApiKeyDTO | null>(null);
	let revokingKey = $state(false);

	let revokeSessionTarget = $state<SessionDTO | null>(null);
	let revokingSession = $state(false);
	let currentPassword = $state('');
	let newPassword = $state('');
	let confirmPassword = $state('');
	let changingPassword = $state(false);
	let passwordError = $state<string | null>(null);
	let signOutAllOpen = $state(false);
	let signingOutAll = $state(false);

	interface SharexEntry {
		config: SharexConfig;
		prefix: string;
	}

	const uploaderClients: Array<{ id: UploaderClient; label: string; hint: string }> = [
		{ id: 'sharex', label: 'ShareX', hint: 'Windows' },
		{ id: 'xerahs', label: 'XerahS', hint: 'Windows · macOS · Linux' },
	];

	const sharexTypeOptions: Array<{ id: SharexType; label: string; hint: string }> = [
		{ id: 'image', label: 'Images', hint: 'Screenshots' },
		{ id: 'file', label: 'Files', hint: 'Any file' },
		{ id: 'text', label: 'Text', hint: 'Paste text' },
		{ id: 'url', label: 'Links', hint: 'Share links' },
	];

	let activeUploaderClient = $state<UploaderClient>('sharex');
	let activeSharexType = $state<SharexType>('image');
	let sharexConfigs = $state<Record<UploaderClient, Partial<Record<SharexType, SharexEntry>>>>({
		sharex: {},
		xerahs: {},
	});
	let uploaderFolders = $state<FolderDTO[]>([]);
	let uploaderFoldersLoading = $state(true);
	let uploaderFoldersError = $state<string | null>(null);
	let sharexFolderValue = $state('root');
	let sharexFolderOpen = $state(false);
	let sharexFolderBrowse = $state('root');
	let generatingSharex = $state(false);

	const currentSessions = $derived(sessions.filter((session) => !session.current));
	const activeApiKeys = $derived(
		apiKeys.filter((key) => !key.expiresAt || new Date(key.expiresAt).getTime() > Date.now()),
	);
	const currentSharexConfigs = $derived(sharexConfigs[activeUploaderClient]);
	const sharexEntry = $derived(currentSharexConfigs[activeSharexType] ?? null);
	const sharexConfig = $derived(sharexEntry?.config ?? null);
	const sharexPrefix = $derived(sharexEntry?.prefix ?? '');
	const uploaderLabel = $derived(
		uploaderClients.find((client) => client.id === activeUploaderClient)?.label ?? 'ShareX',
	);
	const prettySharex = $derived(sharexConfig ? JSON.stringify(sharexConfig, null, 2) : '');
	const maskedSharex = $derived(
		prettySharex.replace(/("X-API-Key"\s*:\s*")[^"]+"/, '$1kuva_••••••••••••"'),
	);
	const sharexFolderOptions = $derived.by(() => {
		const byId = new Map(uploaderFolders.map((folder) => [folder.id, folder]));
		return uploaderFolders
			.map((folder) => {
				const names: string[] = [];
				const seen: string[] = [];
				let current: FolderDTO | undefined = folder;
				while (current && !seen.includes(current.id)) {
					seen.push(current.id);
					names.unshift(current.name);
					current = current.parentId ? byId.get(current.parentId) : undefined;
				}
				return { value: folder.id, label: names.join(' / ') };
			})
			.sort((a, b) => a.label.localeCompare(b.label));
	});
	const sharexFolderLabel = $derived(
		sharexFolderValue === 'root'
			? 'All files'
			: (sharexFolderOptions.find((option) => option.value === sharexFolderValue)?.label ??
					'All files'),
	);
	const uploaderFoldersById = $derived(
		new Map(uploaderFolders.map((folder) => [folder.id, folder])),
	);
	const sharexBrowsePath = $derived.by(() => {
		const path: FolderDTO[] = [];
		const seen: string[] = [];
		let current =
			sharexFolderBrowse === 'root' ? undefined : uploaderFoldersById.get(sharexFolderBrowse);
		while (current && !seen.includes(current.id)) {
			seen.push(current.id);
			path.unshift(current);
			current = current.parentId ? uploaderFoldersById.get(current.parentId) : undefined;
		}
		return path;
	});
	const sharexBrowseBreadcrumbs = $derived([
		{ id: 'root', name: 'All files' },
		...sharexBrowsePath.map((folder) => ({ id: folder.id, name: folder.name })),
	]);
	const sharexBrowseLabel = $derived(sharexBrowsePath.at(-1)?.name ?? 'All files');
	const sharexBrowseChildren = $derived.by(() => {
		const parentId = sharexFolderBrowse === 'root' ? null : sharexFolderBrowse;
		return uploaderFolders
			.filter((folder) => folder.parentId === parentId)
			.sort((a, b) => a.name.localeCompare(b.name));
	});

	onMount(() => {
		syncTabFromHash();
		void loadKeys();
		void loadSessions();
		void loadUploaderFolders();
		const off = realtime.onAny((event) => {
			if (event.type === 'apikey.created') {
				apiKeys = [
					event.payload.apiKey,
					...apiKeys.filter((key) => key.id !== event.payload.apiKey.id),
				];
			} else if (event.type === 'apikey.revoked') {
				apiKeys = apiKeys.filter((key) => key.id !== event.payload.id);
			} else if (event.type === 'session.revoked') {
				sessions = sessions.filter((session) => session.id !== event.payload.sessionId);
			}
		});
		return off;
	});

	afterNavigate(({ shallow, type }) => {
		if (shallow && type === 'goto') return;

		syncTabFromHash();
	});

	function syncTabFromHash(): void {
		const hash = window.location.hash.replace('#', '');
		if (tabs.some((tab) => tab.id === hash)) activeTab = hash as TabId;
	}

	function selectTab(tab: TabId): void {
		activeTab = tab;
		history.replaceState(null, '', `#${tab}`);
	}

	function onTabKeydown(event: KeyboardEvent, index: number): void {
		let next: number;
		if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
		else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = tabs.length - 1;
		else return;
		event.preventDefault();
		const target = tabs[next];
		if (!target) return;
		selectTab(target.id);
		tabButtons[next]?.focus();
	}

	async function loadKeys(): Promise<void> {
		keysLoading = true;
		keysError = null;
		try {
			const { data, error } = await getApi().api.keys.get();
			if (error || !data) {
				keysError = apiErrorMessage(error, 'Could not load API keys.');
				return;
			}
			apiKeys = data.apiKeys;
		} catch (error) {
			keysError = apiErrorMessage(error, 'Could not load API keys.');
		} finally {
			keysLoading = false;
		}
	}

	async function loadUploaderFolders(): Promise<void> {
		uploaderFoldersLoading = true;
		uploaderFoldersError = null;
		try {
			const { data, error } = await getApi().api.folders.get();
			if (error || !data) {
				uploaderFoldersError = apiErrorMessage(error, 'Could not load your folders.');
				return;
			}
			uploaderFolders = data.folders;
			if (
				sharexFolderValue !== 'root' &&
				!data.folders.some((folder) => folder.id === sharexFolderValue)
			) {
				sharexFolderValue = 'root';
			}
			if (
				sharexFolderBrowse !== 'root' &&
				!data.folders.some((folder) => folder.id === sharexFolderBrowse)
			) {
				sharexFolderBrowse = 'root';
			}
		} catch (error) {
			uploaderFoldersError = apiErrorMessage(error, 'Could not load your folders.');
		} finally {
			uploaderFoldersLoading = false;
		}
	}

	function openSharexFolderChooser(): void {
		sharexFolderBrowse = uploaderFoldersById.has(sharexFolderValue) ? sharexFolderValue : 'root';
		sharexFolderOpen = true;
	}

	function chooseSharexFolder(): void {
		sharexFolderValue = sharexFolderBrowse;
		sharexFolderOpen = false;
	}

	async function loadSessions(): Promise<void> {
		sessionsLoading = true;
		sessionsError = null;
		try {
			const { data, error } = await getApi().api.auth.sessions.get();
			if (error || !data) {
				sessionsError = apiErrorMessage(error, 'Could not load sessions.');
				return;
			}
			sessions = [...data.sessions].sort(
				(a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.localeCompare(a.lastSeenAt),
			);
		} catch (error) {
			sessionsError = apiErrorMessage(error, 'Could not load sessions.');
		} finally {
			sessionsLoading = false;
		}
	}

	async function createKey(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		creatingKey = true;
		try {
			if (keyScopes.length === 0) throw new Error('Choose at least one scope.');
			const response = await fetch(`${getApiBaseUrl()}/api/keys`, {
				method: 'POST',
				credentials: 'include',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					name: keyName.trim() || 'API key',
					scopes: keyScopes,
					expiresInDays: keyExpiry === 'never' ? undefined : Number(keyExpiry),
				}),
			});

			const data = (await response.json().catch(() => null)) as
				ApiKeyCreateResponse | { message?: string } | null;

			if (!response.ok || !data || !('apiKey' in data)) {
				throw new Error(data && 'message' in data ? data.message : 'Could not create an API key.');
			}
			apiKeys = [data.apiKey, ...apiKeys.filter((key) => key.id !== data.apiKey.id)];
			createdSecret = data.secret;
			createdSecretLabel = data.apiKey.name;
			createKeyOpen = false;
			createdSecretOpen = true;
			keyName = 'Personal key';
			keyScopes = [...API_KEY_SCOPES];
			keyExpiry = 'never';
			toasts.success('API key created', 'Copy the secret now. It will not be shown again.');
		} catch (error) {
			toasts.error('Could not create API key', apiErrorMessage(error, 'Please try again.'));
		} finally {
			creatingKey = false;
		}
	}

	function toggleKeyScope(scope: ApiKeyScope, checked: boolean): void {
		keyScopes = checked
			? [...new Set([...keyScopes, scope])]
			: keyScopes.filter((value) => value !== scope);
	}

	async function changePassword(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		passwordError = null;
		if (newPassword !== confirmPassword) {
			passwordError = 'The new passwords do not match.';
			return;
		}
		changingPassword = true;
		try {
			const { data, error } = await getApi().api.auth.password.post({
				currentPassword,
				newPassword,
			});
			if (error || !data)
				throw new Error(apiErrorMessage(error, 'Could not change your password.'));
			currentPassword = '';
			newPassword = '';
			confirmPassword = '';
			await loadSessions();
			toasts.success(
				'Password changed',
				data.revoked > 0
					? `${data.revoked} other ${data.revoked === 1 ? 'session was' : 'sessions were'} signed out.`
					: 'You are still signed in on this device.',
			);
		} catch (error) {
			passwordError = apiErrorMessage(error, 'Could not change your password.');
		} finally {
			changingPassword = false;
		}
	}

	async function revokeKey(): Promise<void> {
		const target = revokeKeyTarget;
		if (!target) return;
		revokingKey = true;
		try {
			const { error } = await getApi().api.keys({ id: target.id }).delete();
			if (error) throw new Error(apiErrorMessage(error, 'Could not revoke this key.'));
			apiKeys = apiKeys.filter((key) => key.id !== target.id);
			toasts.success('API key revoked', `${target.name} can no longer access your account.`);
			revokeKeyTarget = null;
		} catch (error) {
			toasts.error('Could not revoke API key', apiErrorMessage(error, 'Please try again.'));
		} finally {
			revokingKey = false;
		}
	}

	async function revokeSession(): Promise<void> {
		if (!revokeSessionTarget) return;
		if (revokeSessionTarget.current) {
			revokeSessionTarget = null;
			await auth.logout();
			return;
		}
		revokingSession = true;
		try {
			const { error } = await getApi().api.auth.sessions({ id: revokeSessionTarget.id }).delete();
			if (error) throw new Error(apiErrorMessage(error, 'Could not revoke this session.'));
			sessions = sessions.filter((session) => session.id !== revokeSessionTarget?.id);
			toasts.success('Session signed out', 'That session can no longer access your account.');
			revokeSessionTarget = null;
		} catch (error) {
			toasts.error('Could not revoke session', apiErrorMessage(error, 'Please try again.'));
		} finally {
			revokingSession = false;
		}
	}

	async function signOutOthers(): Promise<void> {
		signingOutAll = true;
		try {
			const { data, error } = await getApi().api.auth.sessions.delete();
			if (error || !data)
				throw new Error(apiErrorMessage(error, 'Could not sign out other sessions.'));
			sessions = sessions.filter((session) => session.current);
			signOutAllOpen = false;
			toasts.success(
				data.revoked > 0 ? 'Other sessions signed out' : 'No other sessions',
				data.revoked > 0
					? `${data.revoked} other ${data.revoked === 1 ? 'session' : 'sessions'} no longer ${data.revoked === 1 ? 'has' : 'have'} access.`
					: 'You are the only active session.',
			);
		} catch (error) {
			toasts.error(
				'Could not sign out other sessions',
				apiErrorMessage(error, 'Please try again.'),
			);
		} finally {
			signingOutAll = false;
		}
	}

	function sharexTypeLabel(type: SharexType): string {
		return sharexTypeOptions.find((option) => option.id === type)?.label ?? type;
	}

	async function generateSharex(): Promise<void> {
		const type = activeSharexType;
		const client = activeUploaderClient;
		const folderId = sharexFolderValue === 'root' ? undefined : sharexFolderValue;
		const label = uploaderLabel;
		generatingSharex = true;
		try {
			const { data, error } =
				client === 'xerahs'
					? await getApi().api.xerahs.post({ type, folderId })
					: await getApi().api.sharex.post({ type, folderId });
			if (error || !data)
				throw new Error(apiErrorMessage(error, 'Could not generate an uploader config.'));
			sharexConfigs = {
				...sharexConfigs,
				[client]: {
					...sharexConfigs[client],
					[data.type]: { config: data.config, prefix: data.apiKeyPrefix },
				},
			};
			await loadKeys();
			toasts.success(
				'Uploader config ready',
				`Your ${label} ${sharexTypeLabel(data.type)} configuration is ready. Download it and import it into ${label}.`,
			);
		} catch (error) {
			toasts.error(
				'Could not generate uploader config',
				apiErrorMessage(error, 'Please try again.'),
			);
		} finally {
			generatingSharex = false;
		}
	}

	async function copySecret(): Promise<void> {
		if (!createdSecret) return;
		try {
			await copyText(createdSecret);
			toasts.success('Secret copied', 'Store it somewhere safe before closing this dialog.');
		} catch {
			toasts.error('Could not copy secret', 'Select the secret and copy it manually.');
		}
	}

	async function copySharex(): Promise<void> {
		if (!sharexConfig) return;
		try {
			await copyText(prettySharex);
			toasts.success(
				'Uploader config copied',
				`${uploaderLabel} configuration is on your clipboard.`,
			);
		} catch {
			toasts.error(
				'Could not copy uploader config',
				'Select the configuration and copy it manually.',
			);
		}
	}

	function downloadSharex(): void {
		if (!sharexConfig) return;
		const filename = `kuva-${activeUploaderClient}-${activeSharexType}.sxcu`;
		downloadTextFile(filename, prettySharex, 'application/json');
		toasts.success('Download started', filename);
	}

	function deviceFor(userAgent: string | null) {
		const ua = (userAgent ?? '').toLowerCase();
		const icon = /iphone|android|mobile|ipad/.test(ua) ? Smartphone : Laptop;
		if (/firefox/.test(ua)) return { icon, label: 'Firefox' };
		if (/edg\//.test(ua)) return { icon, label: 'Edge' };
		if (/chrome|crios/.test(ua)) return { icon, label: 'Chrome' };
		if (/safari/.test(ua)) return { icon, label: 'Safari' };
		return { icon: Monitor, label: 'Unknown browser' };
	}

	function platformFor(userAgent: string | null): string {
		const ua = (userAgent ?? '').toLowerCase();
		if (/iphone|ipad|ipod/.test(ua)) return 'iOS';
		if (/android/.test(ua)) return 'Android';
		if (/mac os x|macintosh/.test(ua)) return 'macOS';
		if (/windows/.test(ua)) return 'Windows';
		if (/linux/.test(ua)) return 'Linux';
		return 'Unknown platform';
	}
</script>

<svelte:head>
	<title>Settings · {instance.settings.name}</title>
	<meta
		name="description"
		content={`Manage your ${instance.settings.name} account, API keys, sessions, and ShareX/XerahS uploaders.`}
	/>
</svelte:head>

<div>
	<PageHeader
		eyebrow="Account"
		title="Settings"
		description="Your account, access keys, active sessions and desktop uploaders."
	/>

	<div
		class="segmented hide-scrollbar mb-6 flex max-w-full overflow-x-auto"
		role="tablist"
		aria-label="Settings sections"
	>
		{#each tabs as tab, index (tab.id)}
			{@const Icon = tab.icon}
			<button
				bind:this={tabButtons[index]}
				type="button"
				role="tab"
				id={`settings-tab-${tab.id}`}
				aria-selected={activeTab === tab.id}
				aria-controls={`settings-panel-${tab.id}`}
				tabindex={activeTab === tab.id ? 0 : -1}
				class="segment min-w-max flex-1"
				data-active={activeTab === tab.id}
				onclick={() => selectTab(tab.id)}
				onkeydown={(event) => onTabKeydown(event, index)}
			>
				<Icon class="size-3.5" aria-hidden="true" />
				{tab.label}
			</button>
		{/each}
	</div>

	{#if activeTab === 'overview'}
		<div
			id="settings-panel-overview"
			role="tabpanel"
			aria-labelledby="settings-tab-overview"
			tabindex="0"
			class="page-enter space-y-4"
		>
			<div class="card p-5">
				<div class="flex flex-col gap-4 sm:flex-row sm:items-center">
					<div
						class="border-mauve/25 bg-mauve/10 text-mauve grid size-14 shrink-0 place-items-center rounded-2xl border text-lg font-bold"
						aria-hidden="true"
					>
						{auth.user?.username.slice(0, 2).toUpperCase()}
					</div>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-2">
							<h2 class="text-lg font-semibold tracking-[-0.025em]">{auth.user?.username}</h2>
							<span
								class="border-mauve/20 bg-mauve/8 text-mauve inline-flex items-center justify-center rounded-full border px-2 py-0.5 text-center text-[9px] font-semibold tracking-wide uppercase"
							>
								<MorphText
									text={auth.user?.role === 'admin' ? 'Administrator' : 'Member'}
									scale={false}
								/>
							</span>
						</div>
						<p class="text-overlay0 mt-1 text-[11px]">
							Member since {auth.user ? formatDate(auth.user.createdAt) : '—'}
						</p>
					</div>
					<Button variant="secondary" size="sm" onclick={() => selectTab('sessions')}>
						<ShieldCheck class="size-3.5" aria-hidden="true" />
						Manage sessions
					</Button>
				</div>
			</div>

			<div class="grid gap-4 md:grid-cols-2">
				<div class="card p-5">
					<div class="mb-4 flex items-center justify-between">
						<h2 class="text-sm font-semibold">Storage</h2>
						<span class="text-overlay0 text-[10px]">
							<MorphText
								text={gallery.quota ? `${formatBytes(gallery.quota.quotaBytes)} plan` : '—'}
								scale={false}
							/>
						</span>
					</div>
					<QuotaBar quota={gallery.quota} />
					<div class="mt-4 grid grid-cols-2 gap-2">
						<div class="border-surface1/35 bg-surface0/30 rounded-lg border p-2.5">
							<p class="text-overlay0 text-[9px] tracking-wide uppercase">Used</p>
							<p class="mt-1 text-sm font-semibold tabular-nums">
								<MorphText text={gallery.quota ? formatBytes(gallery.quota.usedBytes) : '—'} />
							</p>
						</div>
						<div class="border-surface1/35 bg-surface0/30 rounded-lg border p-2.5">
							<p class="text-overlay0 text-[9px] tracking-wide uppercase">Remaining</p>
							<p class="mt-1 text-sm font-semibold tabular-nums">
								<MorphText
									text={gallery.quota
										? formatBytes(Math.max(0, gallery.quota.quotaBytes - gallery.quota.usedBytes))
										: '—'}
								/>
							</p>
						</div>
					</div>
				</div>

				<div class="card p-5">
					<h2 class="text-sm font-semibold">Access</h2>
					<div class="mt-4 space-y-1">
						<button
							type="button"
							class="hover:bg-surface0/40 flex w-full items-center justify-between rounded-lg px-2 py-2.5 text-left transition-colors"
							onclick={() => selectTab('keys')}
						>
							<span class="text-subtext0 flex items-center gap-2 text-xs">
								<KeyRound class="text-mauve size-3.5" aria-hidden="true" />
								API keys
							</span>
							<span class="text-overlay0 text-[10px]">
								<MorphText text={`${activeApiKeys.length} active`} scale={false} />
							</span>
						</button>
						<button
							type="button"
							class="hover:bg-surface0/40 flex w-full items-center justify-between rounded-lg px-2 py-2.5 text-left transition-colors"
							onclick={() => selectTab('security')}
						>
							<span class="text-subtext0 flex items-center gap-2 text-xs">
								<ShieldCheck class="text-mauve size-3.5" aria-hidden="true" />
								Password
							</span>
							<span class="text-overlay0 text-[10px]">Manage</span>
						</button>
						<button
							type="button"
							class="hover:bg-surface0/40 flex w-full items-center justify-between rounded-lg px-2 py-2.5 text-left transition-colors"
							onclick={() => selectTab('sessions')}
						>
							<span class="text-subtext0 flex items-center gap-2 text-xs">
								<Monitor class="text-mauve size-3.5" aria-hidden="true" />
								Sessions
							</span>
							<span class="text-overlay0 text-[10px]"
								><MorphText text={`${sessions.length} active`} scale={false} /></span
							>
						</button>
						<button
							type="button"
							class="hover:bg-surface0/40 flex w-full items-center justify-between rounded-lg px-2 py-2.5 text-left transition-colors"
							onclick={() => selectTab('sharex')}
						>
							<span class="text-subtext0 flex items-center gap-2 text-xs">
								<Zap class="text-mauve size-3.5" aria-hidden="true" />
								Desktop uploaders
							</span>
							<span class="text-overlay0 text-[10px]"
								><MorphText
									text={sharexConfig ? 'Generated' : 'Not generated'}
									scale={false}
								/></span
							>
						</button>
					</div>
					<div class="border-surface1/35 mt-4 border-t pt-3">
						<Button variant="ghost" size="sm" onclick={() => void auth.logout()}>
							<LogOut class="size-3.5" aria-hidden="true" />
							Sign out of {instance.settings.name}
						</Button>
					</div>
				</div>
			</div>

			<div class="border-surface1/35 bg-mantle/50 rounded-xl border p-4">
				<div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
					<div>
						<p class="text-xs font-semibold">Server connection</p>
						<p class="text-overlay0 mt-1 font-mono text-[10px]">{getApiBaseUrl()}</p>
					</div>
					<UiButton
						variant="secondary"
						size="sm"
						class="self-start sm:self-auto"
						href={`${getApiBaseUrl()}/api/docs`}
						target="_blank"
						rel="noreferrer"
					>
						Open API docs
					</UiButton>
				</div>
			</div>
		</div>
	{:else if activeTab === 'security'}
		<div
			id="settings-panel-security"
			role="tabpanel"
			aria-labelledby="settings-tab-security"
			tabindex="0"
			class="page-enter"
		>
			<div class="card overflow-hidden">
				<div class="grid lg:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.2fr)]">
					<div class="border-b border-white/[0.055] p-5 sm:p-6 lg:border-r lg:border-b-0">
						<div class="flex items-start gap-3">
							<span
								class="border-mauve/20 bg-mauve/8 text-mauve grid size-10 shrink-0 place-items-center rounded-xl border"
							>
								<ShieldCheck class="size-4" aria-hidden="true" />
							</span>
							<div>
								<h2 class="text-sm font-semibold">Change password</h2>
								<p class="text-subtext0 mt-1 text-[11px] leading-5">
									Other browsers will be signed out. This session stays active so you can keep
									working.
								</p>
							</div>
						</div>
						<div class="border-surface1/35 bg-surface0/25 mt-5 rounded-xl border p-3.5">
							<p class="text-overlay0 text-[10px] leading-5">
								Use at least 8 characters. API keys and uploader configs keep working, so revoke any
								unrecognized keys from the API keys tab.
							</p>
						</div>
					</div>
					<form class="min-w-0 space-y-5 p-5 sm:p-6" onsubmit={changePassword}>
						<div class="space-y-1.5">
							<Label for="current-password">Current password</Label>
							<Input
								id="current-password"
								type="password"
								bind:value={currentPassword}
								autocomplete="current-password"
								required
								maxlength={200}
							/>
						</div>
						<div class="grid gap-4 sm:grid-cols-2">
							<div class="space-y-1.5">
								<Label for="new-password">New password</Label>
								<Input
									id="new-password"
									type="password"
									bind:value={newPassword}
									autocomplete="new-password"
									required
									minlength={8}
									maxlength={200}
								/>
							</div>
							<div class="space-y-1.5">
								<Label for="confirm-password">Confirm new password</Label>
								<Input
									id="confirm-password"
									type="password"
									bind:value={confirmPassword}
									autocomplete="new-password"
									required
									minlength={8}
									maxlength={200}
								/>
							</div>
						</div>
						{#if passwordError}
							<p class="text-red text-[11px]" role="alert">{passwordError}</p>
						{/if}
						<div class="flex justify-end">
							<Button
								type="submit"
								loading={changingPassword}
								disabled={!currentPassword || newPassword.length < 8 || !confirmPassword}
							>
								Update password
							</Button>
						</div>
					</form>
				</div>
			</div>
		</div>
		<div class="mt-4">
			<PasskeyPanel />
		</div>
		<div class="mt-4">
			<TwoFactorPanel />
		</div>
	{:else if activeTab === 'keys'}
		<div
			id="settings-panel-keys"
			role="tabpanel"
			aria-labelledby="settings-tab-keys"
			tabindex="0"
			class="page-enter"
		>
			<div class="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
				<div>
					<h2 class="text-sm font-semibold">API keys</h2>
					<p class="text-subtext0 mt-1 max-w-lg text-[11px] leading-5">
						Use a key with the <code class="bg-surface0 rounded px-1 font-mono text-[10px]"
							>X-API-Key</code
						>
						header for ShareX, XerahS, scripts and integrations. Keys are shown only once.
					</p>
				</div>
				<Button size="sm" onclick={() => (createKeyOpen = true)}>
					<Plus class="size-3.5" aria-hidden="true" />
					New API key
				</Button>
			</div>

			<div class="card overflow-hidden">
				{#if keysLoading}
					<div class="divide-surface1/30 divide-y">
						{#each Array(3) as _, index (index)}
							<div class="flex items-center gap-4 p-4">
								<div class="skeleton size-9 rounded-lg"></div>
								<div class="flex-1 space-y-2">
									<div class="skeleton h-3 w-32 rounded"></div>
									<div class="skeleton h-2.5 w-48 rounded"></div>
								</div>
							</div>
						{/each}
					</div>
				{:else if keysError}
					<div class="p-6 text-center">
						<p class="text-subtext0 text-xs">{keysError}</p>
						<Button variant="secondary" size="sm" class="mt-3" onclick={() => void loadKeys()}>
							Try again
						</Button>
					</div>
				{:else if apiKeys.length === 0}
					<div class="flex flex-col items-center px-6 py-14 text-center">
						<div
							class="border-surface1/50 bg-surface0/50 text-mauve mb-4 grid size-11 place-items-center rounded-xl border"
						>
							<KeyRound class="size-5" aria-hidden="true" />
						</div>
						<p class="text-sm font-semibold">No API keys yet</p>
						<p class="text-subtext0 mt-1 max-w-xs text-[11px] leading-5">
							Create one for ShareX or XerahS, or generate a prefilled uploader config in one click.
						</p>
						<Button variant="secondary" size="sm" class="mt-4" onclick={() => selectTab('sharex')}>
							Set up uploaders instead
						</Button>
					</div>
				{:else}
					<ul class="divide-surface1/30 divide-y">
						{#each apiKeys as key (key.id)}
							<li class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
								<div
									class="border-surface1/45 bg-surface0/45 text-mauve grid size-9 shrink-0 place-items-center rounded-lg border"
								>
									<KeyRound class="size-4" aria-hidden="true" />
								</div>
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-2">
										<p class="text-text text-xs font-semibold">{key.name}</p>
										{#if key.name === 'ShareX'}
											<span
												class="border-mauve/20 bg-mauve/8 text-mauve rounded border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide uppercase"
											>
												ShareX
											</span>
										{/if}
									</div>
									<div
										class="text-overlay0 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]"
									>
										<code class="text-subtext0 font-mono text-[10px]">{key.prefix}••••••••</code>
										<span>Created {relativeTime(key.createdAt)}</span>
										<span
											>{key.lastUsedAt
												? `Last used ${relativeTime(key.lastUsedAt)}`
												: 'Never used'}</span
										>
										<span
											>{key.expiresAt
												? new Date(key.expiresAt).getTime() <= Date.now()
													? 'Expired'
													: `Expires ${formatDate(key.expiresAt)}`
												: 'Never expires'}</span
										>
									</div>
									<p class="text-overlay0 mt-1 text-[9.5px]">
										{key.scopes.map((scope) => API_KEY_SCOPE_LABELS[scope]).join(' · ')}
									</p>
								</div>
								<Button
									variant="danger"
									size="sm"
									class="self-start sm:self-auto"
									onclick={() => (revokeKeyTarget = key)}
								>
									<Trash2 class="size-3.5" aria-hidden="true" />
									Revoke
								</Button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
			<p class="text-overlay0 mt-3 text-[10px]">
				You can have up to 25 active keys. Revoking is immediate and cannot be undone.
			</p>
		</div>
	{:else if activeTab === 'sessions'}
		<div
			id="settings-panel-sessions"
			role="tabpanel"
			aria-labelledby="settings-tab-sessions"
			tabindex="0"
			class="page-enter"
		>
			<div class="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
				<div>
					<div class="flex flex-wrap items-center gap-2">
						<h2 class="text-sm font-semibold">Active sessions</h2>
						{#if !sessionsLoading && !sessionsError}
							<span
								class="border-surface1/50 bg-surface0/40 text-overlay0 rounded-full border px-2 py-0.5 text-[8.5px] font-semibold tracking-wide uppercase"
							>
								<MorphText text={`${sessions.length} active`} scale={false} />
							</span>
						{/if}
					</div>
					<p class="text-subtext0 mt-1 text-[11px] leading-5">
						Every browser signed into your account. Revoke anything you do not recognize.
					</p>
				</div>
				{#if currentSessions.length > 0}
					<Button variant="secondary" size="sm" onclick={() => (signOutAllOpen = true)}>
						<LogOut class="size-3.5" aria-hidden="true" />
						Sign out others
					</Button>
				{/if}
			</div>

			<div class="card overflow-hidden" aria-busy={sessionsLoading}>
				<div class="overflow-x-auto">
					<table
						class="w-full min-w-[760px] border-collapse text-left"
						aria-label="Active sessions"
					>
						<thead>
							<tr
								class="text-overlay0 border-b border-white/[0.06] text-[9px] tracking-[0.12em] uppercase"
							>
								<th scope="col" class="px-4 py-3 font-semibold sm:px-5">Device</th>
								<th scope="col" class="px-4 py-3 font-semibold">IP address</th>
								<th scope="col" class="px-4 py-3 font-semibold">Last active</th>
								<th scope="col" class="px-4 py-3 font-semibold">Expires</th>
								<th scope="col" class="px-4 py-3 text-right font-semibold sm:px-5">Action</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-white/[0.045]">
							{#if sessionsLoading}
								{#each Array(3) as _, index (index)}
									<tr>
										<td class="px-4 py-3.5 sm:px-5">
											<div class="flex items-center gap-3">
												<div class="skeleton size-9 rounded-lg"></div>
												<div class="space-y-2">
													<div class="skeleton h-3 w-28 rounded"></div>
													<div class="skeleton h-2.5 w-20 rounded"></div>
												</div>
											</div>
										</td>
										<td class="px-4 py-3.5"><div class="skeleton h-3 w-24 rounded"></div></td>
										<td class="px-4 py-3.5"><div class="skeleton h-3 w-20 rounded"></div></td>
										<td class="px-4 py-3.5"><div class="skeleton h-3 w-28 rounded"></div></td>
										<td class="px-4 py-3.5 text-right sm:px-5">
											<div class="skeleton ml-auto h-8 w-20 rounded-lg"></div>
										</td>
									</tr>
								{/each}
							{:else if sessionsError}
								<tr>
									<td colspan="5" class="p-6 text-center">
										<p class="text-subtext0 text-xs">{sessionsError}</p>
										<Button
											variant="secondary"
											size="sm"
											class="mt-3"
											onclick={() => void loadSessions()}
										>
											Try again
										</Button>
									</td>
								</tr>
							{:else if sessions.length === 0}
								<tr>
									<td colspan="5" class="text-overlay0 p-8 text-center text-xs">
										No active sessions found.
									</td>
								</tr>
							{:else}
								{#each sessions as session (session.id)}
									{@const device = deviceFor(session.userAgent)}
									{@const DeviceIcon = device.icon}
									<tr
										class={cn(
											'transition-colors hover:bg-white/[0.028]',
											session.current && 'bg-mauve/[0.025]',
										)}
									>
										<td class="px-4 py-3.5 sm:px-5">
											<div class="flex items-center gap-3">
												<span
													class={cn(
														'grid size-9 shrink-0 place-items-center rounded-lg border',
														session.current
															? 'border-mauve/20 bg-mauve/8 text-mauve'
															: 'border-surface1/45 bg-surface0/45 text-subtext0',
													)}
												>
													<DeviceIcon class="size-4" aria-hidden="true" />
												</span>
												<div class="min-w-0">
													<div class="flex flex-wrap items-center gap-2">
														<p class="text-text text-xs font-semibold">
															{device.label}
														</p>
														{#if session.current}
															<span
																class="border-green/20 bg-green/8 text-green inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[8px] font-semibold tracking-wide uppercase"
															>
																<span class="bg-green size-1 rounded-full"></span>
																This device
															</span>
														{/if}
													</div>
													<p class="text-overlay0 mt-0.5 text-[9.5px]">
														{platformFor(session.userAgent)}
													</p>
												</div>
											</div>
										</td>
										<td class="px-4 py-3.5">
											<span class="text-subtext0 font-mono text-[10.5px]">
												{session.ip ?? 'Unknown'}
											</span>
										</td>
										<td class="px-4 py-3.5">
											<p class="text-subtext0 text-[11px]">
												{relativeTime(session.lastSeenAt)}
											</p>
										</td>
										<td class="px-4 py-3.5">
											<p class="text-subtext0 text-[11px]">
												{formatDate(session.expiresAt)}
											</p>
										</td>
										<td class="px-4 py-3.5 text-right sm:px-5">
											<Button
												variant={session.current ? 'secondary' : 'danger'}
												size="sm"
												class="min-w-[72px]"
												onclick={() => (revokeSessionTarget = session)}
												>{session.current ? 'Sign out' : 'Revoke'}</Button
											>
										</td>
									</tr>
								{/each}
							{/if}
						</tbody>
					</table>
				</div>
			</div>
			<p class="text-overlay0 mt-3 text-[10px]">
				Changing your password signs out every other session. Disabling an account signs out every
				session immediately.
			</p>
		</div>
	{:else}
		<div
			id="settings-panel-sharex"
			role="tabpanel"
			aria-labelledby="settings-tab-sharex"
			tabindex="0"
			class="page-enter space-y-4"
		>
			<div class="hero-panel relative p-5 sm:p-6">
				<div
					class="bg-mauve/10 pointer-events-none absolute -top-20 -right-10 size-56 rounded-full blur-3xl"
				></div>
				<div class="relative">
					<div class="flex items-center gap-2">
						<span
							class="border-mauve/20 bg-mauve/10 text-mauve grid size-9 place-items-center rounded-xl border"
						>
							<Zap class="size-4" aria-hidden="true" />
						</span>
						<div>
							<h2 class="text-base font-semibold tracking-[-0.02em]">ShareX & XerahS</h2>
							<p class="text-overlay0 text-[10px]">
								One-click uploads to {instance.settings.name}
							</p>
						</div>
					</div>
					<p class="text-subtext0 mt-4 max-w-xl text-[12px] leading-6">
						Each destination gets its own ready-to-import .sxcu with your server URL and a dedicated
						API key already filled in. ShareX runs on Windows; XerahS runs on Windows, macOS and
						Linux. Pick an app, a type and a destination folder, generate the file, then import it.
					</p>

					<div
						class="mt-4 grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.055] bg-white/[0.018] p-1"
						role="group"
						aria-label="Uploader app"
					>
						{#each uploaderClients as client (client.id)}
							<Button
								variant={activeUploaderClient === client.id ? 'secondary' : 'ghost'}
								size="sm"
								class="h-auto flex-col items-start gap-0.5 px-2.5 py-2 text-left"
								onclick={() => (activeUploaderClient = client.id)}
							>
								<span class="text-[11px] font-medium">{client.label}</span>
								<span class="text-overlay0 text-[8.5px] font-normal">{client.hint}</span>
							</Button>
						{/each}
					</div>

					<div
						class="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-5"
						role="group"
						aria-label="Uploader destination types"
					>
						{#each sharexTypeOptions as option (option.id)}
							<Button
								variant={activeSharexType === option.id ? 'secondary' : 'ghost'}
								size="sm"
								class="h-auto flex-col items-start gap-0.5 px-2.5 py-2 text-left"
								onclick={() => (activeSharexType = option.id)}
							>
								<span class="flex items-center gap-1 text-[11px] font-medium">
									{option.label}
									{#if currentSharexConfigs[option.id]}
										<Check class="text-green size-2.5" aria-hidden="true" />
									{/if}
								</span>
								<span class="text-overlay0 text-[8.5px] font-normal">{option.hint}</span>
							</Button>
						{/each}
					</div>

					<div class="mt-4 max-w-md">
						<div class="flex items-center justify-between gap-2">
							<Label for="sharex-folder" class="text-[11px]">Save uploads in</Label>
							{#if uploaderFoldersLoading}
								<span class="text-overlay0 text-[9.5px]">Loading folders…</span>
							{/if}
						</div>
						<button
							id="sharex-folder"
							type="button"
							class="text-subtext0 mt-1.5 flex h-9 w-full items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 text-left text-[12px] transition-colors hover:bg-white/[0.06] disabled:pointer-events-none disabled:opacity-50"
							aria-haspopup="dialog"
							aria-expanded={sharexFolderOpen}
							aria-label="Folder for uploader uploads"
							disabled={uploaderFoldersLoading}
							onclick={openSharexFolderChooser}
						>
							<Folder class="text-mauve size-3.5 shrink-0" aria-hidden="true" />
							<span class="min-w-0 flex-1 truncate" title={sharexFolderLabel}
								>{sharexFolderLabel}</span
							>
							<ChevronDown class="text-overlay0 size-3.5 shrink-0" aria-hidden="true" />
						</button>
						<p class="text-overlay0 mt-1.5 text-[9.5px] leading-5">
							Adds <code class="font-mono">X-Kuva-Folder-Id</code> to the config so uploads from this
							app land in the selected folder. Used when you generate or regenerate a config.
						</p>
						{#if uploaderFoldersError}
							<p class="text-red mt-1 text-[9.5px]" role="alert">{uploaderFoldersError}</p>
						{:else if !uploaderFoldersLoading && sharexFolderOptions.length === 0}
							<p class="text-overlay0 mt-1 text-[9.5px]">
								No folders yet. Create one in Files first.
							</p>
						{/if}
					</div>

					<div class="mt-4 flex flex-wrap gap-2">
						<Button onclick={generateSharex} loading={generatingSharex}>
							<KeyRound class="size-4" aria-hidden="true" />
							{sharexConfig
								? `Regenerate ${sharexTypeLabel(activeSharexType)}`
								: `Generate ${sharexTypeLabel(activeSharexType)} config`}
						</Button>
						{#if sharexConfig}
							<Button variant="secondary" onclick={copySharex}>
								<Copy class="size-4" aria-hidden="true" />
								Copy config
							</Button>
							<Button variant="secondary" onclick={downloadSharex}>
								<Download class="size-4" aria-hidden="true" />
								Download .sxcu
							</Button>
						{/if}
					</div>
					<p class="text-overlay0 mt-3 text-[9.5px] leading-5">
						Each config creates a separate API key. Regenerating a type rotates that key; revoke old
						keys from the API keys tab.
					</p>
				</div>
			</div>

			{#if sharexConfig}
				<div class="border-yellow/20 bg-yellow/[0.045] rounded-xl border p-3.5" role="status">
					<div class="flex gap-2.5">
						<AlertTriangle class="text-yellow mt-0.5 size-4 shrink-0" aria-hidden="true" />
						<div>
							<p class="text-yellow text-[11px] font-semibold">
								This config contains a secret API key
							</p>
							<p class="text-subtext0 mt-0.5 text-[10px] leading-5">
								Treat the downloaded file like a password. Anyone with it can upload to your
								account. It creates a key with prefix <code class="text-yellow/90 font-mono"
									>{sharexPrefix}</code
								>. Revoke it from API keys if it leaks.
							</p>
						</div>
					</div>
				</div>

				<div class="card overflow-hidden">
					<div class="border-surface1/35 flex items-center justify-between border-b px-4 py-2.5">
						<span class="text-overlay0 font-mono text-[10px]"
							>kuva-{activeUploaderClient}-{activeSharexType}.sxcu</span
						>

						<span class="text-green flex items-center gap-1 text-[9px]">
							<Check class="size-3" aria-hidden="true" />
							Ready to import
						</span>
					</div>
					<pre
						class="text-subtext0 overflow-x-auto p-4 font-mono text-[10.5px] leading-6">{maskedSharex}</pre>
					<div class="border-surface1/35 border-t px-4 py-2.5">
						<p class="text-overlay0 text-[9px]">
							The key is masked here but included when you copy or download.
						</p>
					</div>
				</div>
			{:else}
				<div class="card p-5">
					<h3 class="text-xs font-semibold">How it works</h3>
					<ol class="mt-4 space-y-4">
						{#each [{ title: 'Generate a config', text: 'Kuva creates a dedicated API key and embeds it in the uploader.' }, { title: 'Download the .sxcu', text: 'The file is a ShareX custom uploader, supported by ShareX and XerahS, with URL and deletion URL templates — plus thumbnails for images.' }, { title: 'Double-click to import', text: 'Open the file with ShareX or XerahS. Take a screenshot as usual — the link is already on your clipboard.' }] as step, index (step.title)}
							<li class="flex gap-3">
								<span
									class="border-mauve/25 bg-mauve/10 text-mauve grid size-6 shrink-0 place-items-center rounded-full border text-[10px] font-bold"
								>
									{index + 1}
								</span>
								<div>
									<p class="text-text text-[12px] font-medium">{step.title}</p>
									<p class="text-subtext0 mt-0.5 text-[10.5px] leading-5">{step.text}</p>
								</div>
							</li>
						{/each}
					</ol>
				</div>
			{/if}

			<div class="border-surface1/35 bg-mantle/50 rounded-xl border p-4">
				<div class="flex items-start gap-2.5">
					<ShieldCheck class="text-mauve mt-0.5 size-4 shrink-0" aria-hidden="true" />
					<p class="text-overlay0 text-[10px] leading-5">
						ShareX and XerahS uploads are tagged separately from browser and API uploads, so you can
						tell where a capture came from. Every file still counts toward your storage quota and is
						deleted through the same endpoints.
					</p>
				</div>
			</div>
		</div>
	{/if}
</div>

<Dialog.Root bind:open={sharexFolderOpen}>
	<Dialog.Content class="w-[calc(100%-1.5rem)] max-w-md p-0 sm:max-w-md">
		<div class="border-b border-white/[0.055] p-5 pr-14">
			<div class="flex items-start gap-3">
				<span
					class="border-mauve/15 bg-mauve/[0.06] text-mauve grid size-9 shrink-0 place-items-center rounded-xl border"
				>
					<Folder class="size-4" aria-hidden="true" />
				</span>
				<div class="min-w-0">
					<Dialog.Title class="text-[15px] font-semibold tracking-[-0.02em]">
						Choose upload folder
					</Dialog.Title>
					<Dialog.Description class="text-overlay0 mt-1 text-[10.5px] leading-5">
						ShareX and XerahS uploads will be saved in the folder you choose.
					</Dialog.Description>
				</div>
			</div>
		</div>

		<nav
			class="flex items-center gap-0.5 overflow-x-auto border-b border-white/[0.045] px-4 py-2.5"
			aria-label="Folder path"
		>
			{#each sharexBrowseBreadcrumbs as crumb, index (crumb.id)}
				{#if index > 0}
					<ChevronRight class="text-overlay0 size-3 shrink-0" aria-hidden="true" />
				{/if}
				<button
					type="button"
					class={cn(
						'hover:text-text shrink-0 rounded px-1.5 py-0.5 text-[10px] transition-colors hover:bg-white/[0.055]',
						index === sharexBrowseBreadcrumbs.length - 1
							? 'text-text font-medium'
							: 'text-overlay0',
					)}
					aria-current={index === sharexBrowseBreadcrumbs.length - 1 ? 'location' : undefined}
					onclick={() => (sharexFolderBrowse = crumb.id)}
				>
					{crumb.name}
				</button>
			{/each}
		</nav>

		<div class="max-h-64 min-h-32 overflow-y-auto p-2">
			{#each sharexBrowseChildren as folder (folder.id)}
				<button
					type="button"
					class="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/[0.045]"
					onclick={() => (sharexFolderBrowse = folder.id)}
				>
					<span
						class="border-surface1/60 bg-surface0/60 text-subtext0 group-hover:text-mauve grid size-7 shrink-0 place-items-center rounded-lg border"
					>
						<Folder class="size-3.5" aria-hidden="true" />
					</span>
					<span class="text-text min-w-0 flex-1 truncate text-[11.5px]">{folder.name}</span>
					<ChevronRight
						class="text-overlay0 group-hover:text-subtext0 size-3.5 shrink-0 transition-colors"
						aria-hidden="true"
					/>
				</button>
			{:else}
				<div class="px-3 py-8 text-center">
					<Folder class="text-overlay0 mx-auto size-5" aria-hidden="true" />
					<p class="text-subtext0 mt-2 text-[11px] font-medium">
						{sharexFolderBrowse === 'root' ? 'No folders yet' : 'No subfolders'}
					</p>
					<p class="text-overlay0 mt-1 text-[9.5px] leading-4">
						{sharexFolderBrowse === 'root'
							? 'Choose All files, or create a folder from Files first.'
							: 'Choose this folder or go back.'}
					</p>
				</div>
			{/each}
		</div>

		<Dialog.Footer
			class="flex flex-row items-center justify-between gap-3 border-t border-white/[0.045] px-4 py-3 sm:justify-between"
		>
			<div class="min-w-0">
				<span class="text-overlay0 block text-[9px] font-semibold tracking-[0.12em] uppercase">
					Uploads land in
				</span>
				<span class="text-text mt-0.5 block truncate text-[11px] font-medium"
					>{sharexBrowseLabel}</span
				>
			</div>
			<div class="flex shrink-0 gap-2">
				<Button
					variant="secondary"
					size="sm"
					class="h-8 px-3 text-[10px]"
					onclick={() => (sharexFolderOpen = false)}>Cancel</Button
				>
				<Button size="sm" class="h-8 px-3 text-[10px]" onclick={chooseSharexFolder}
					>Use this folder</Button
				>
			</div>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Sheet
	open={createKeyOpen}
	title="Create an API key"
	description="Give it a name so you can recognize it later."
	onclose={() => (createKeyOpen = false)}
>
	<form class="flex min-h-0 flex-1 flex-col" onsubmit={createKey}>
		<div class="sheet-body space-y-4">
			<div class="space-y-1.5">
				<Label for="key-name">Key name</Label>
				<Input
					id="key-name"
					bind:value={keyName}
					maxlength={64}
					placeholder="e.g. CI deploy"
					data-autofocus
				/>
			</div>
			<div class="space-y-2">
				<Label>Permissions</Label>
				{#each API_KEY_SCOPES as scope (scope)}
					<label
						class="flex cursor-pointer items-start gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.018] p-2.5"
					>
						<Checkbox
							checked={keyScopes.includes(scope)}
							onCheckedChange={(checked) => toggleKeyScope(scope, checked === true)}
							class="mt-0.5"
						/>
						<span>
							<span class="text-text block text-[11px] font-medium">
								{API_KEY_SCOPE_LABELS[scope]}
							</span>
							<span class="text-overlay0 mt-0.5 block text-[9.5px] leading-4">
								{scope === 'read'
									? 'List and inspect uploads.'
									: scope === 'upload'
										? 'Create uploads and rename existing ones.'
										: 'Move uploads to trash, restore, and permanently delete.'}
							</span>
						</span>
					</label>
				{/each}
			</div>
			<div class="space-y-1.5">
				<Label for="key-expiry">Expires</Label>
				<select
					id="key-expiry"
					bind:value={keyExpiry}
					class="border-surface1/60 bg-surface0/60 text-text focus-visible:border-mauve h-9 w-full rounded-lg border px-3 text-[12px] outline-none"
				>
					<option value="never">Never</option>
					<option value="30">After 30 days</option>
					<option value="90">After 90 days</option>
					<option value="365">After 1 year</option>
				</select>
			</div>
			<div class="rounded-xl border border-white/[0.055] bg-white/[0.018] p-3.5">
				<p class="text-subtext0 text-[10.5px] leading-5">
					Use the secret with the <code class="text-mauve font-mono">X-API-Key</code> header. The key
					can only perform the permissions you selected.
				</p>
			</div>
		</div>
		<div class="sheet-foot">
			<Button
				type="button"
				variant="ghost"
				onclick={() => (createKeyOpen = false)}
				disabled={creatingKey}>Cancel</Button
			>

			<Button type="submit" loading={creatingKey} disabled={keyScopes.length === 0}
				>Create key</Button
			>
		</div>
	</form>
</Sheet>

<Sheet
	open={createdSecretOpen}
	title="Copy your API key"
	description={`${createdSecretLabel} was created. This is the only time the secret is shown.`}
	onclose={() => (createdSecretOpen = false)}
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
				<code class="text-mauve block font-mono text-[11px] leading-6 break-all"
					>{createdSecret}</code
				>
			</div>
			<div
				class="border-yellow/15 bg-yellow/[0.045] text-subtext0 rounded-xl border p-3.5 text-[10px] leading-5"
			>
				Store this in a password manager. If you lose it, revoke the key and create another.
			</div>
		</div>
		<div class="sheet-foot">
			<Button variant="secondary" onclick={copySecret}>
				<Copy class="size-3.5" aria-hidden="true" />
				Copy secret
			</Button>
			<Button onclick={() => (createdSecretOpen = false)}>Done</Button>
		</div>
	</div>
</Sheet>

<ConfirmDialog
	open={revokeKeyTarget !== null}
	title="Revoke this API key?"
	description={revokeKeyTarget
		? `${revokeKeyTarget.name} (${revokeKeyTarget.prefix}…) will stop working immediately. Any ShareX, XerahS or script using it will fail.`
		: ''}
	confirmLabel="Revoke key"
	loading={revokingKey}
	onconfirm={revokeKey}
	onclose={() => (revokeKeyTarget = null)}
/>

<ConfirmDialog
	open={revokeSessionTarget !== null}
	title={revokeSessionTarget?.current ? 'Sign out of this device?' : 'Revoke this session?'}
	description={revokeSessionTarget?.current
		? 'You will be returned to the sign-in page. Other sessions stay active.'
		: 'That browser will be signed out immediately. You can sign in again with your password.'}
	confirmLabel={revokeSessionTarget?.current ? 'Sign out' : 'Revoke session'}
	loading={revokingSession}
	onconfirm={revokeSession}
	onclose={() => (revokeSessionTarget = null)}
/>

<ConfirmDialog
	open={signOutAllOpen}
	title="Sign out every other session?"
	description="Every browser except this one will be signed out immediately. They will need your password to get back in."
	confirmLabel="Sign out others"
	loading={signingOutAll}
	onconfirm={signOutOthers}
	onclose={() => (signOutAllOpen = false)}
/>
