<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		ArrowLeft,
		ArrowRightLeft,
		ArrowUpDown,
		Check,
		ChevronRight,
		Copy,
		Download,
		ExternalLink,
		File as FileIcon,
		FileText,
		Folder,
		FolderOpen,
		FolderPlus,
		FolderUp,
		Hash,
		Image as ImageIcon,
		Link2,
		ListFilter,
		Loader2,
		Lock,
		MoreHorizontal,
		Pencil,
		Search,
		Settings2,
		Share2,
		Star,
		Trash2,
		Unlock,
		Upload,
		X,
	} from '@lucide/svelte';
	import { formatBytes, relativeTime, type FolderDTO, type UploadDTO } from '@kuva/shared';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { apiErrorMessage, getApi } from '#lib/api.ts';
	import Button from '#lib/components/Button.svelte';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import ManageShareDialog from '#lib/components/ManageShareDialog.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import TrashView from '#lib/components/TrashView.svelte';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import {
		Select,
		SelectContent,
		SelectItem,
		SelectTrigger,
	} from '#lib/components/ui/select/index.ts';
	import {
		DropdownMenu,
		DropdownMenuContent,
		DropdownMenuItem,
		DropdownMenuTrigger,
	} from '#lib/components/ui/dropdown-menu/index.ts';
	import { Button as UiButton } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { Tooltip, TooltipContent, TooltipTrigger } from '#lib/components/ui/tooltip/index.ts';
	import { gallery } from '#lib/realtime/gallery.svelte.ts';
	import { toasts } from '#lib/toasts.svelte.ts';
	import { instance } from '#lib/instance.svelte.ts';
	import { viewerPath } from '#lib/upload-links.ts';
	import { cn } from '#lib/utils.ts';

	type RenameTarget = { type: 'folder' | 'upload'; id: string; name: string };
	type ActionTarget = { type: 'folder' | 'upload' | 'batch'; id: string; name: string };
	type MenuAction = { label: string; icon: typeof Copy; run: () => void; destructive?: boolean };
	type TypeFilter = 'all' | 'folders' | 'image' | 'file' | 'text' | 'link';
	type SortOption = 'name-asc' | 'name-desc' | 'newest' | 'oldest' | 'largest' | 'smallest';

	const TYPE_FILTERS: Array<{ value: TypeFilter; label: string }> = [
		{ value: 'all', label: 'All types' },
		{ value: 'folders', label: 'Folders' },
		{ value: 'image', label: 'Images' },
		{ value: 'file', label: 'Other files' },
		{ value: 'text', label: 'Text' },
		{ value: 'link', label: 'Links' },
	];
	const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
		{ value: 'name-asc', label: 'Name A–Z' },
		{ value: 'name-desc', label: 'Name Z–A' },
		{ value: 'newest', label: 'Newest first' },
		{ value: 'oldest', label: 'Oldest first' },
		{ value: 'largest', label: 'Largest first' },
		{ value: 'smallest', label: 'Smallest first' },
	];

	let allFolders = $state<FolderDTO[]>([]);
	let folders = $state<FolderDTO[]>([]);
	let files = $state<UploadDTO[]>([]);
	let breadcrumbs = $state<Array<{ id: string | null; name: string }>>([
		{ id: null, name: 'All files' },
	]);
	let currentFolderId = $state<string | null>(page.url.searchParams.get('folder'));
	let currentFolder = $state<FolderDTO | null>(null);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let search = $state('');
	let typeFilter = $state<TypeFilter>('all');
	let sortBy = $state<SortOption>('name-asc');
	let selectedFolders = $state<string[]>([]);
	let selectedUploads = $state<string[]>([]);
	let contextMenu = $state<{ x: number; y: number; actions: MenuAction[] } | null>(null);

	let createOpen = $state(false);
	let createName = $state('');
	let creating = $state(false);
	let createError = $state<string | null>(null);

	let renameTarget = $state<RenameTarget | null>(null);
	let renameName = $state('');
	let renaming = $state(false);

	let moveTarget = $state<ActionTarget | null>(null);
	let moveFolderId = $state<string | null>(null);
	let moving = $state(false);

	let deleteTarget = $state<ActionTarget | null>(null);
	let deleting = $state(false);

	let shareTarget = $state<FolderDTO | null>(null);
	let manageTarget = $state<UploadDTO | null>(null);
	let shareEnabled = $state(true);
	let sharePassword = $state('');
	let currentSharePassword = $state('');
	let removeSharePassword = $state(false);
	let shareExpiry = $state('');
	let sharing = $state(false);
	let shareError = $state<string | null>(null);

	let fileInput: HTMLInputElement | null = null;
	let folderInput: HTMLInputElement | null = null;
	let uploading = $state(false);

	const currentName = $derived(currentFolder?.name ?? breadcrumbs.at(-1)?.name ?? 'All files');
	const typeFilterLabel = $derived(
		TYPE_FILTERS.find((option) => option.value === typeFilter)?.label ?? 'All types',
	);
	const sortLabel = $derived(
		SORT_OPTIONS.find((option) => option.value === sortBy)?.label ?? 'Name A–Z',
	);
	const filterActive = $derived(typeFilter !== 'all');
	const visibleFolders = $derived.by(() => {
		if (typeFilter !== 'all' && typeFilter !== 'folders') return [];
		const query = search.trim().toLowerCase();
		return sortFolders(
			folders.filter((folder) => !query || folder.name.toLowerCase().includes(query)),
		);
	});
	const visibleFiles = $derived.by(() => {
		if (typeFilter === 'folders') return [];
		const query = search.trim().toLowerCase();
		return sortFiles(
			files.filter(
				(file) =>
					(!query || file.name.toLowerCase().includes(query)) &&
					(typeFilter === 'all' || file.kind === typeFilter),
			),
		);
	});
	const isRoot = $derived(currentFolderId === null);
	const trashView = $derived(page.url.pathname === '/files/trash');
	const favoritesView = $derived(page.url.pathname === '/files/favorites');
	const parentFolderId = $derived(
		!favoritesView && !isRoot ? (breadcrumbs.at(-2)?.id ?? null) : null,
	);
	const viewTitle = $derived(trashView ? 'Trash' : favoritesView ? 'Favorites' : 'Files');
	const uploadProgress = $derived(Math.round(gallery.uploadProgress));
	const selectedCount = $derived(selectedFolders.length + selectedUploads.length);
	const allVisibleSelected = $derived(
		visibleFolders.length + visibleFiles.length > 0 &&
			visibleFolders.every((folder) => selectedFolders.includes(folder.id)) &&
			visibleFiles.every((file) => selectedUploads.includes(file.id)),
	);
	const someVisibleSelected = $derived(
		visibleFolders.some((folder) => selectedFolders.includes(folder.id)) ||
			visibleFiles.some((file) => selectedUploads.includes(file.id)),
	);

	const nameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

	function compareNames(a: string, b: string): number {
		return nameCollator.compare(a, b);
	}

	function folderSort(a: FolderDTO, b: FolderDTO): number {
		return compareNames(a.name, b.name);
	}

	function sortFolders(items: FolderDTO[]): FolderDTO[] {
		const sorted = [...items];
		switch (sortBy) {
			case 'name-desc':
				sorted.sort((a, b) => compareNames(b.name, a.name));
				break;
			case 'newest':
				sorted.sort(
					(a, b) =>
						new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() ||
						compareNames(a.name, b.name),
				);
				break;
			case 'oldest':
				sorted.sort(
					(a, b) =>
						new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime() ||
						compareNames(a.name, b.name),
				);
				break;
			default:
				sorted.sort(folderSort);
		}
		return sorted;
	}

	function sortFiles(items: UploadDTO[]): UploadDTO[] {
		const sorted = [...items];
		switch (sortBy) {
			case 'name-desc':
				sorted.sort((a, b) => compareNames(b.name, a.name));
				break;
			case 'newest':
				sorted.sort(
					(a, b) =>
						new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
						compareNames(a.name, b.name),
				);
				break;
			case 'oldest':
				sorted.sort(
					(a, b) =>
						new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
						compareNames(a.name, b.name),
				);
				break;
			case 'largest':
				sorted.sort((a, b) => b.sizeBytes - a.sizeBytes || compareNames(a.name, b.name));
				break;
			case 'smallest':
				sorted.sort((a, b) => a.sizeBytes - b.sizeBytes || compareNames(a.name, b.name));
				break;
			default:
				sorted.sort((a, b) => compareNames(a.name, b.name));
		}
		return sorted;
	}

	function descendantIds(folderId: string): Set<string> {
		const ids = new SvelteSet<string>([folderId]);
		let changed = true;
		while (changed) {
			changed = false;
			for (const folder of allFolders) {
				if (!ids.has(folder.id) && folder.parentId && ids.has(folder.parentId)) {
					ids.add(folder.id);
					changed = true;
				}
			}
		}
		return ids;
	}

	async function load(): Promise<void> {
		loading = true;
		error = null;
		try {
			if (favoritesView) {
				const [treeResponse, favoritesResponse] = await Promise.all([
					getApi().api.folders.get(),
					getApi().api.favorites.get(),
				]);
				if (treeResponse.error || !treeResponse.data) {
					error = apiErrorMessage(treeResponse.error, 'Could not load your folders.');
					return;
				}
				if (favoritesResponse.error || !favoritesResponse.data) {
					error = apiErrorMessage(favoritesResponse.error, 'Could not load your favorites.');
					return;
				}
				allFolders = [...treeResponse.data.folders].sort(folderSort);
				currentFolder = null;
				breadcrumbs = [
					{ id: null, name: 'All files' },
					{ id: 'favorites', name: 'Favorites' },
				];
				folders = [...favoritesResponse.data.folders].sort(folderSort);
				files = favoritesResponse.data.uploads;
				return;
			}
			const [treeResponse, contentsResponse] = await Promise.all([
				getApi().api.folders.get(),
				getApi().api.folders.contents.get({
					query: (currentFolderId ? { folderId: currentFolderId } : {}) as never,
				}),
			]);
			if (treeResponse.error || !treeResponse.data) {
				error = apiErrorMessage(treeResponse.error, 'Could not load your folders.');
				return;
			}
			if (contentsResponse.error || !contentsResponse.data) {
				error = apiErrorMessage(contentsResponse.error, 'Could not load this folder.');
				return;
			}
			allFolders = [...treeResponse.data.folders].sort(folderSort);
			currentFolder = contentsResponse.data.folder;
			breadcrumbs = contentsResponse.data.breadcrumbs;
			folders = [...contentsResponse.data.folders].sort(folderSort);
			files = contentsResponse.data.uploads;
		} catch (cause) {
			error = apiErrorMessage(
				cause,
				favoritesView ? 'Could not load your favorites.' : 'Could not load this folder.',
			);
		} finally {
			loading = false;
		}
	}

	function openFolder(folderId: string | null): void {
		clearSelection();
		if (favoritesView) {
			void goto(folderId ? `/files?folder=${encodeURIComponent(folderId)}` : '/files');
			return;
		}
		currentFolderId = folderId;
		const url = new URL(window.location.href);
		if (folderId) url.searchParams.set('folder', folderId);
		else url.searchParams.delete('folder');
		window.history.replaceState(window.history.state, '', url);
		void load();
	}

	function openCreate(): void {
		createName = '';
		createError = null;
		createOpen = true;
	}

	async function createFolder(): Promise<void> {
		const name = createName.trim();
		if (!name) return;
		creating = true;
		createError = null;
		try {
			const { error: apiError } = await getApi().api.folders.post({
				name,
				parentId: currentFolderId,
			});
			if (apiError) {
				createError = apiErrorMessage(apiError, 'Could not create the folder.');
				return;
			}
			createOpen = false;
			toasts.success('Folder created', `${name} is ready for uploads.`);
			await load();
		} catch (cause) {
			createError = apiErrorMessage(cause, 'Could not create the folder.');
		} finally {
			creating = false;
		}
	}

	function openRename(target: RenameTarget): void {
		renameTarget = target;
		renameName = target.name;
	}

	async function saveRename(): Promise<void> {
		if (!renameTarget) return;
		const name = renameName.trim();
		if (!name) return;
		renaming = true;
		try {
			const request =
				renameTarget.type === 'folder'
					? getApi().api.folders({ id: renameTarget.id }).patch({ name })
					: getApi().api.uploads({ id: renameTarget.id }).patch({ name });
			const { error: apiError } = await request;
			if (apiError) {
				toasts.error(
					'Could not rename item',
					apiErrorMessage(apiError, 'The previous name is still in use.'),
				);
				return;
			}
			renameTarget = null;
			toasts.success('Item renamed', `Now called ${name}.`);
			await load();
		} finally {
			renaming = false;
		}
	}

	function openMove(target: ActionTarget): void {
		moveTarget = target;
		moveFolderId =
			target.type === 'folder'
				? (allFolders.find((f) => f.id === target.id)?.parentId ?? null)
				: currentFolderId;
	}

	function clearSelection(): void {
		selectedFolders = [];
		selectedUploads = [];
	}

	function toggleFolderSelection(id: string): void {
		selectedFolders = selectedFolders.includes(id)
			? selectedFolders.filter((value) => value !== id)
			: [...selectedFolders, id];
	}

	function toggleUploadSelection(id: string): void {
		selectedUploads = selectedUploads.includes(id)
			? selectedUploads.filter((value) => value !== id)
			: [...selectedUploads, id];
	}

	function toggleVisibleSelection(): void {
		if (allVisibleSelected) {
			const folderIds = new Set(visibleFolders.map((folder) => folder.id));
			const fileIds = new Set(visibleFiles.map((file) => file.id));
			selectedFolders = selectedFolders.filter((id) => !folderIds.has(id));
			selectedUploads = selectedUploads.filter((id) => !fileIds.has(id));
			return;
		}
		selectedFolders = [
			...new Set([...selectedFolders, ...visibleFolders.map((folder) => folder.id)]),
		];
		selectedUploads = [...new Set([...selectedUploads, ...visibleFiles.map((file) => file.id)])];
	}

	function topLevelSelectedFolderIds(): string[] {
		const selected = new Set(selectedFolders);
		return selectedFolders.filter((id) => {
			let parent = allFolders.find((folder) => folder.id === id)?.parentId ?? null;
			while (parent) {
				if (selected.has(parent)) return false;
				parent = allFolders.find((folder) => folder.id === parent)?.parentId ?? null;
			}
			return true;
		});
	}

	async function moveSelectedTo(folderId: string | null): Promise<void> {
		for (const id of topLevelSelectedFolderIds()) {
			const { error: apiError } = await getApi().api.folders({ id }).patch({ parentId: folderId });
			if (apiError) throw new Error(apiErrorMessage(apiError, 'Could not move a folder.'));
		}
		if (selectedUploads.length > 0) {
			const { error: apiError } = await getApi().api.uploads['bulk-move'].post({
				ids: selectedUploads,
				folderId,
			});
			if (apiError) throw new Error(apiErrorMessage(apiError, 'Could not move the files.'));
		}
	}

	async function deleteSelectedItems(): Promise<void> {
		for (const id of topLevelSelectedFolderIds()) {
			const { error: apiError } = await getApi().api.folders({ id }).delete();
			if (apiError) throw new Error(apiErrorMessage(apiError, 'Could not delete a folder.'));
		}
		if (selectedUploads.length > 0) {
			const { error: apiError } = await getApi().api.uploads['bulk-delete'].post({
				ids: selectedUploads,
			});
			if (apiError) throw new Error(apiErrorMessage(apiError, 'Could not delete the files.'));
		}
	}

	function openBatchMove(): void {
		moveTarget = { type: 'batch', id: '', name: `${selectedCount} items` };
		moveFolderId = currentFolderId;
	}

	function openBatchDelete(): void {
		deleteTarget = { type: 'batch', id: '', name: `${selectedCount} items` };
	}

	async function saveMove(): Promise<void> {
		if (!moveTarget) return;
		moving = true;
		try {
			if (moveTarget.type === 'batch') {
				await moveSelectedTo(moveFolderId);
				toasts.success(
					`Moved ${selectedCount} ${selectedCount === 1 ? 'item' : 'items'}`,
					selectedCount === 1
						? 'It is now in the selected location.'
						: 'They are now in the selected location.',
				);
			} else {
				const { error: apiError } =
					moveTarget.type === 'folder'
						? await getApi().api.folders({ id: moveTarget.id }).patch({ parentId: moveFolderId })
						: await getApi().api.uploads['bulk-move'].post({
								ids: [moveTarget.id],
								folderId: moveFolderId,
							});
				if (apiError) {
					toasts.error(
						'Could not move to that location',
						apiErrorMessage(apiError, 'Choose another destination and try again.'),
					);
					return;
				}
				toasts.success('Moved', 'The item is now in the selected location.');
			}
			moveTarget = null;
			clearSelection();
			await load();
		} catch (cause) {
			toasts.error(
				'Could not move to that location',
				apiErrorMessage(cause, 'Choose another destination and try again.'),
			);
		} finally {
			moving = false;
		}
	}

	async function confirmDelete(): Promise<void> {
		if (!deleteTarget) return;
		deleting = true;
		try {
			if (deleteTarget.type === 'batch') {
				await deleteSelectedItems();
				toasts.success(
					`Moved ${selectedCount} ${selectedCount === 1 ? 'item' : 'items'} to trash`,
					selectedCount === 1
						? 'You can restore it from Trash.'
						: 'You can restore them from Trash.',
				);
			} else {
				const { error: apiError } =
					deleteTarget.type === 'folder'
						? await getApi().api.folders({ id: deleteTarget.id }).delete()
						: await getApi().api.uploads({ id: deleteTarget.id }).delete();
				if (apiError) {
					toasts.error(
						'Could not move to trash',
						apiErrorMessage(apiError, 'Nothing was removed from your library.'),
					);
					return;
				}
				toasts.success('Moved to trash', 'You can restore it from Trash.');
			}
			deleteTarget = null;
			clearSelection();
			await load();
		} catch (cause) {
			toasts.error(
				'Could not move to trash',
				apiErrorMessage(cause, 'Nothing was removed from your library.'),
			);
		} finally {
			deleting = false;
		}
	}

	function openShare(folder: FolderDTO): void {
		shareTarget = folder;
		shareEnabled = folder.share.enabled;
		sharePassword = '';
		currentSharePassword = '';
		removeSharePassword = false;
		shareExpiry = folder.share.expiresAt ? folder.share.expiresAt.slice(0, 16) : '';
		shareError = null;
	}

	async function saveShare(): Promise<void> {
		if (!shareTarget) return;
		sharing = true;
		shareError = null;
		try {
			const body: {
				enabled?: boolean;
				password?: string | null;
				currentSharePassword?: string;
				expiresAt?: string | null;
			} = { enabled: shareEnabled };
			if (sharePassword.trim()) body.password = sharePassword.trim();
			else if (removeSharePassword) body.password = null;
			if (currentSharePassword) body.currentSharePassword = currentSharePassword;
			if (shareExpiry) body.expiresAt = new Date(shareExpiry).toISOString();
			else body.expiresAt = null;

			const { data, error: apiError } = await getApi()
				.api.folders({ id: shareTarget.id })
				.share.patch(body);
			if (apiError || !data) {
				shareError = apiErrorMessage(apiError, 'Could not update this share link.');
				return;
			}
			shareTarget = data;
			sharePassword = '';
			currentSharePassword = '';
			removeSharePassword = false;
			shareEnabled = data.share.enabled;
			shareExpiry = data.share.expiresAt ? data.share.expiresAt.slice(0, 16) : '';
			toasts.success('Folder share updated', 'The new share settings are live.');
			await load();
		} finally {
			sharing = false;
		}
	}

	async function copy(value: string, message: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(value);
			toasts.success(message, 'Ready to paste.');
		} catch {
			toasts.error('Could not copy to clipboard', 'Copy the value manually instead.');
		}
	}

	async function copySelectedLinks(): Promise<void> {
		const links = [
			...folders
				.filter((folder) => selectedFolders.includes(folder.id))
				.map((folder) => folder.share.url),
			...files.filter((file) => selectedUploads.includes(file.id)).map((file) => file.url),
		];
		if (links.length === 0) return;
		await copy(links.join('\n'), `${links.length} ${links.length === 1 ? 'link' : 'links'} copied`);
	}

	async function handleFileInput(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		if (files.length === 0) return;
		uploading = true;
		try {
			await gallery.uploadFiles(files, undefined, currentFolderId);
			await load();
		} finally {
			uploading = false;
		}
	}

	async function ensureFolder(parentId: string | null, name: string): Promise<string> {
		const existing = allFolders.find(
			(folder) => folder.parentId === parentId && folder.name.toLowerCase() === name.toLowerCase(),
		);
		if (existing) return existing.id;
		const { data, error: apiError } = await getApi().api.folders.post({ name, parentId });
		if (apiError || !data) {
			throw new Error(apiErrorMessage(apiError, `Could not create the folder “${name}”.`));
		}
		allFolders = [...allFolders, data];
		return data.id;
	}

	async function handleFolderInput(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		const picked = Array.from(input.files ?? []);
		input.value = '';
		if (picked.length === 0) return;
		uploading = true;
		try {
			const directoryIds = new SvelteMap<string, string>();
			const groups = new SvelteMap<string, File[]>();
			for (const file of picked) {
				const relative = file.webkitRelativePath || file.name;
				const parts = relative.split('/');
				parts.pop();
				let parentId = currentFolderId;
				let path = '';
				for (const part of parts) {
					path = path ? `${path}/${part}` : part;
					let folderId = directoryIds.get(path);
					if (!folderId) {
						folderId = await ensureFolder(parentId, part);
						directoryIds.set(path, folderId);
					}
					parentId = folderId;
				}
				if (!parentId) continue;
				const group = groups.get(parentId) ?? [];
				group.push(file);
				groups.set(parentId, group);
			}
			for (const [folderId, group] of groups) {
				await gallery.uploadFiles(group, undefined, folderId);
			}
			toasts.success('Folder upload complete', 'Your files have been added to the folder.');
			await load();
		} catch (cause) {
			toasts.error('Could not upload folder', apiErrorMessage(cause, 'Please try again.'));
		} finally {
			uploading = false;
		}
	}

	function fileIcon(file: UploadDTO) {
		if (file.kind === 'image') return ImageIcon;
		if (file.kind === 'text') return FileText;
		if (file.kind === 'link') return Link2;
		return FileIcon;
	}

	function folderActions(folder: FolderDTO): MenuAction[] {
		return [
			{ label: 'Open folder', icon: FolderOpen, run: () => openFolder(folder.id) },
			{
				label: folder.favorite ? 'Unfavorite' : 'Favorite',
				icon: Star,
				run: () => void toggleFolderFavorite(folder),
			},
			{
				label: folder.share.enabled ? 'Make share private' : 'Make share public',
				icon: folder.share.enabled ? Lock : Unlock,
				run: () => void setFolderSharePrivate(folder, folder.share.enabled),
			},
			{ label: 'Share folder', icon: Share2, run: () => openShare(folder) },
			{
				label: 'Copy link',
				icon: Copy,
				run: () => void copy(folder.share.url, 'Folder link copied'),
			},
			{
				label: 'Copy folder ID',
				icon: Hash,
				run: () => void copy(folder.id, 'Folder ID copied'),
			},
			{
				label: 'Rename',
				icon: Pencil,
				run: () => openRename({ type: 'folder', id: folder.id, name: folder.name }),
			},
			{
				label: 'Move',
				icon: ArrowRightLeft,
				run: () => openMove({ type: 'folder', id: folder.id, name: folder.name }),
			},
			{
				label: 'Move to trash',
				icon: Trash2,
				destructive: true,
				run: () => (deleteTarget = { type: 'folder', id: folder.id, name: folder.name }),
			},
		];
	}

	function fileActions(file: UploadDTO): MenuAction[] {
		return [
			{
				label: file.kind === 'link' ? 'Open link' : 'Open',
				icon: ExternalLink,
				run: () => window.open(viewerPath(file), '_blank', 'noopener,noreferrer'),
			},
			{
				label: file.favorite ? 'Unfavorite' : 'Favorite',
				icon: Star,
				run: () => void toggleUploadFavorite(file),
			},
			{
				label: file.shareDisabled ? 'Make share public' : 'Make share private',
				icon: file.shareDisabled ? Unlock : Lock,
				run: () => void setUploadSharePrivate(file, !file.shareDisabled),
			},
			{ label: 'Copy link', icon: Copy, run: () => void copy(file.url, 'Link copied') },
			...(file.kind === 'link'
				? []
				: [
						{
							label: 'Download',
							icon: Download,
							run: () => window.open(file.rawUrl, '_blank', 'noopener,noreferrer'),
						},
					]),
			{ label: 'Share settings', icon: Settings2, run: () => (manageTarget = file) },
			{
				label: 'Rename',
				icon: Pencil,
				run: () => openRename({ type: 'upload', id: file.id, name: file.name }),
			},
			{
				label: 'Move',
				icon: ArrowRightLeft,
				run: () => openMove({ type: 'upload', id: file.id, name: file.name }),
			},
			{
				label: 'Move to trash',
				icon: Trash2,
				destructive: true,
				run: () => (deleteTarget = { type: 'upload', id: file.id, name: file.name }),
			},
		];
	}

	function applyFolderUpdate(updated: FolderDTO): void {
		allFolders = allFolders.map((folder) => (folder.id === updated.id ? updated : folder));
		folders = folders.map((folder) => (folder.id === updated.id ? updated : folder));
		if (currentFolder?.id === updated.id) currentFolder = updated;
	}

	function applyUploadUpdate(updated: UploadDTO): void {
		files = files.map((file) => (file.id === updated.id ? updated : file));
		gallery.upsert(updated);
	}

	async function toggleFolderFavorite(folder: FolderDTO): Promise<void> {
		const favorite = !folder.favorite;
		try {
			const { data, error: apiError } = await getApi()
				.api.folders({ id: folder.id })
				.patch({ favorite });
			if (apiError || !data) {
				toasts.error('Could not update favorite', apiErrorMessage(apiError, 'Please try again.'));
				return;
			}
			applyFolderUpdate(data);
			if (favoritesView && !favorite) {
				folders = folders.filter((item) => item.id !== folder.id);
				selectedFolders = selectedFolders.filter((id) => id !== folder.id);
			}
			toasts.success(
				favorite ? 'Added to favorites' : 'Removed from favorites',
				favorite
					? `${folder.name} is now in your favorites.`
					: `${folder.name} was removed from your favorites.`,
			);
		} catch (cause) {
			toasts.error('Could not update favorite', apiErrorMessage(cause, 'Please try again.'));
		}
	}

	async function toggleUploadFavorite(file: UploadDTO): Promise<void> {
		const favorite = !file.favorite;
		try {
			const { data, error: apiError } = await getApi()
				.api.uploads({ id: file.id })
				.patch({ favorite });
			if (apiError || !data) {
				toasts.error('Could not update favorite', apiErrorMessage(apiError, 'Please try again.'));
				return;
			}
			applyUploadUpdate(data);
			if (favoritesView && !favorite) {
				files = files.filter((item) => item.id !== file.id);
				selectedUploads = selectedUploads.filter((id) => id !== file.id);
			}
			toasts.success(
				favorite ? 'Added to favorites' : 'Removed from favorites',
				favorite
					? `${file.name} is now in your favorites.`
					: `${file.name} was removed from your favorites.`,
			);
		} catch (cause) {
			toasts.error('Could not update favorite', apiErrorMessage(cause, 'Please try again.'));
		}
	}

	function notifyShareUpdated(name: string, makePrivate: boolean): void {
		toasts.success(
			makePrivate ? 'Share link disabled' : 'Share link enabled',
			makePrivate
				? `${name} can now only be opened by you.`
				: `${name} can now be opened using its share link again.`,
		);
	}

	function notifyShareUpdateFailure(makePrivate: boolean, error: unknown): void {
		toasts.error(
			makePrivate ? 'Could not disable the share link' : 'Could not enable the share link',
			apiErrorMessage(error, 'Please try again.'),
		);
	}

	async function setFolderSharePrivate(folder: FolderDTO, makePrivate: boolean): Promise<void> {
		try {
			const { data, error: apiError } = await getApi()
				.api.folders({ id: folder.id })
				.share.patch({ enabled: !makePrivate });
			if (apiError || !data) {
				notifyShareUpdateFailure(makePrivate, apiError);
				return;
			}
			applyFolderUpdate(data);
			notifyShareUpdated(folder.name, makePrivate);
		} catch (cause) {
			notifyShareUpdateFailure(makePrivate, cause);
		}
	}

	async function setUploadSharePrivate(file: UploadDTO, makePrivate: boolean): Promise<void> {
		try {
			const { data, error: apiError } = await getApi()
				.api.uploads({ id: file.id })
				.patch({ shareDisabled: makePrivate });
			if (apiError || !data) {
				notifyShareUpdateFailure(makePrivate, apiError);
				return;
			}
			applyUploadUpdate(data);
			notifyShareUpdated(file.name, makePrivate);
		} catch (cause) {
			notifyShareUpdateFailure(makePrivate, cause);
		}
	}

	async function setSelectedSharePrivate(makePrivate: boolean): Promise<void> {
		const folderIds = [...selectedFolders];
		const uploadIds = [...selectedUploads];
		const count = folderIds.length + uploadIds.length;
		if (count === 0) return;

		const tasks: Promise<void>[] = folderIds.map(async (id) => {
			const { data, error: apiError } = await getApi()
				.api.folders({ id })
				.share.patch({ enabled: !makePrivate });
			if (apiError || !data) {
				throw new Error(apiErrorMessage(apiError, 'Could not update a folder share.'));
			}
			applyFolderUpdate(data);
		});

		if (uploadIds.length > 0) {
			tasks.push(
				(async () => {
					const { data, error: apiError } = await getApi().api.uploads['bulk-share'].post({
						ids: uploadIds,
						shareDisabled: makePrivate,
					});
					if (apiError || !data) {
						throw new Error(apiErrorMessage(apiError, 'Could not update the file shares.'));
					}
					for (const upload of data.uploads) applyUploadUpdate(upload);
				})(),
			);
		}

		const results = await Promise.allSettled(tasks);
		const failed = results.filter((result) => result.status === 'rejected').length;
		if (failed > 0) {
			toasts.error(
				'Some share links were not updated',
				'The list has been refreshed to show the latest status.',
			);
			await load();
			return;
		}

		clearSelection();
		const itemLabel = `${count} ${count === 1 ? 'item' : 'items'}`;
		toasts.success(
			makePrivate ? 'Share links disabled' : 'Share links enabled',
			makePrivate
				? `${itemLabel} can now only be opened by you.`
				: `${itemLabel} can now be opened using ${count === 1 ? 'its share link' : 'their share links'} again.`,
		);
	}

	function batchActions(): MenuAction[] {
		return [
			{
				label: `Copy ${selectedCount} links`,
				icon: Copy,
				run: () => void copySelectedLinks(),
			},
			{
				label: `Move ${selectedCount} selected`,
				icon: ArrowRightLeft,
				run: openBatchMove,
			},
			{
				label: 'Make selected private',
				icon: Lock,
				run: () => void setSelectedSharePrivate(true),
			},
			{
				label: 'Make selected public',
				icon: Unlock,
				run: () => void setSelectedSharePrivate(false),
			},
			{
				label: `Move ${selectedCount} selected to trash`,
				icon: Trash2,
				destructive: true,
				run: openBatchDelete,
			},
		];
	}

	function openRowContextMenu(event: MouseEvent, actions: MenuAction[]): void {
		openContextMenu(event, selectedCount > 1 ? batchActions() : actions);
	}

	function openContextMenu(event: MouseEvent, actions: MenuAction[]): void {
		event.preventDefault();
		event.stopPropagation();
		const width = 208;
		const height = Math.min(actions.length * 34 + 10, 320);
		contextMenu = {
			x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
			y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
			actions,
		};
	}

	$effect(() => {
		if (!contextMenu) return;
		const close = () => (contextMenu = null);
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') close();
		};
		window.addEventListener('pointerdown', close);
		window.addEventListener('scroll', close, true);
		window.addEventListener('resize', close);
		window.addEventListener('keydown', onKey);
		return () => {
			window.removeEventListener('pointerdown', close);
			window.removeEventListener('scroll', close, true);
			window.removeEventListener('resize', close);
			window.removeEventListener('keydown', onKey);
		};
	});

	const moveChoices = $derived(
		moveTarget?.type === 'folder'
			? allFolders.filter((folder) => !descendantIds(moveTarget!.id).has(folder.id))
			: moveTarget?.type === 'batch'
				? allFolders.filter(
						(folder) => !selectedFolders.some((id) => descendantIds(id).has(folder.id)),
					)
				: allFolders,
	);

	onMount(() => {
		void load();
		void gallery.loadTrash();
	});
</script>

<svelte:head>
	<title>{viewTitle} · {instance.settings.name}</title>
</svelte:head>

<PageHeader
	eyebrow="Your library"
	title={viewTitle}
	description={trashView
		? 'Deleted uploads stay here for 30 days. Restore them or remove them permanently.'
		: favoritesView
			? 'Every file and folder you star, together in one place.'
			: 'Organise uploads into folders and share a whole folder with one link.'}
>
	{#snippet actions()}
		{#if trashView || favoritesView}
			<UiButton variant="secondary" href="/files">
				<ArrowLeft class="size-4" aria-hidden="true" />
				Back to files
			</UiButton>
		{:else}
			<UiButton variant="secondary" class="lg:hidden" href="/files/favorites">
				<Star class="size-4" aria-hidden="true" />
				Favorites
			</UiButton>
			<UiButton variant="secondary" class="lg:hidden" href="/files/trash">
				<Trash2 class="size-4" aria-hidden="true" />
				Trash
			</UiButton>
			<Button variant="secondary" onclick={() => folderInput?.click()} disabled={uploading}>
				<Upload class="size-4" aria-hidden="true" />
				Upload folder
			</Button>
			<Button onclick={() => fileInput?.click()} loading={uploading}>
				<Upload class="size-4" aria-hidden="true" />
				Upload files
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<input
	bind:this={fileInput}
	type="file"
	multiple
	class="hidden"
	aria-hidden="true"
	onchange={handleFileInput}
/>
<input
	bind:this={folderInput}
	type="file"
	multiple
	webkitdirectory
	class="hidden"
	aria-hidden="true"
	onchange={handleFolderInput}
/>

{#snippet privateShareLock()}
	<Tooltip>
		<TooltipTrigger
			class="text-mauve hover:bg-surface1/60 hover:text-text grid size-6 shrink-0 place-items-center rounded-md transition-colors"
			aria-label="Share is private"
		>
			<Lock class="size-3.5" aria-hidden="true" />
		</TooltipTrigger>
		<TooltipContent>Share is private</TooltipContent>
	</Tooltip>
{/snippet}

{#snippet parentFolderRow()}
	<button
		type="button"
		class="group hover:bg-surface0/35 flex w-full items-center gap-3 border-b border-white/[0.045] px-3 py-3 text-left transition-colors sm:px-4"
		onclick={() => openFolder(parentFolderId)}
		aria-label="Go to parent folder"
		title="Go to parent folder"
	>
		<span class="size-4 shrink-0" aria-hidden="true"></span>
		<span class="flex min-w-0 flex-1 items-center gap-3">
			<span class="bg-surface0/50 text-subtext0 grid size-9 shrink-0 place-items-center rounded-lg">
				<FolderUp class="size-4.5" aria-hidden="true" />
			</span>
			<span class="min-w-0">
				<span class="text-text block truncate text-[12.5px] font-medium">..</span>
				<span class="text-overlay0 mt-0.5 block text-[10px]">Parent folder</span>
			</span>
		</span>
		<span class="text-overlay0 hidden w-[110px] shrink-0 text-[10px] sm:block">—</span>
		<span class="hidden w-[150px] shrink-0 sm:block"></span>
		<span class="hidden w-[72px] shrink-0 sm:block"></span>
	</button>
{/snippet}

{#if uploading || gallery.isUploading}
	<div class="bg-surface0/50 mt-4 h-1.5 overflow-hidden rounded-full">
		<div
			class="bg-mauve h-full rounded-full transition-[width] duration-300"
			style={`width:${Math.max(4, uploadProgress)}%`}
		></div>
	</div>
{/if}

<div
	class={cn(
		'mt-5 grid gap-4 transition-[padding] duration-300 lg:grid-cols-[220px_minmax(0,1fr)]',
		selectedCount > 0 && 'pb-48 lg:pb-24',
	)}
>
	<aside class="hidden lg:block">
		<div class="border-surface1/45 bg-mantle/45 sticky top-4 rounded-xl border p-2">
			<a
				href="/files"
				aria-current={!trashView && !favoritesView && isRoot ? 'page' : undefined}
				class={cn(
					'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] font-medium transition-colors',
					!trashView && !favoritesView && isRoot
						? 'bg-mauve/15 text-mauve'
						: 'text-subtext0 hover:bg-surface0/60 hover:text-text',
				)}
			>
				<FolderOpen class="size-4 shrink-0" aria-hidden="true" />
				All files
			</a>
			<a
				href="/files/favorites"
				aria-current={favoritesView ? 'page' : undefined}
				class={cn(
					'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors',
					favoritesView
						? 'bg-mauve/15 text-mauve'
						: 'text-subtext0 hover:bg-surface0/60 hover:text-text',
				)}
			>
				<Star class="size-4 shrink-0" aria-hidden="true" />
				<span class="truncate">Favorites</span>
			</a>
			<div class="bg-surface1/40 my-1 h-px"></div>
			<a
				href="/files/trash"
				aria-current={trashView ? 'page' : undefined}
				class={cn(
					'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors',
					trashView
						? 'bg-mauve/15 text-mauve'
						: 'text-subtext0 hover:bg-surface0/60 hover:text-text',
				)}
			>
				<Trash2 class="size-4 shrink-0" aria-hidden="true" />
				<span class="truncate">Trash</span>
				{#if gallery.trashCount > 0}
					<span
						class="bg-mauve/15 text-mauve ml-auto rounded-full px-1.5 py-0.5 text-[9px] tabular-nums"
					>
						{gallery.trashCount}
					</span>
				{/if}
			</a>
		</div>
	</aside>

	<section class="min-w-0">
		{#if trashView}
			<TrashView onAllFiles={() => void goto('/files')} />
		{:else}
			<div class="flex flex-col gap-3 sm:flex-row sm:items-center">
				<nav
					class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-[12px]"
					aria-label="Breadcrumb"
				>
					{#each breadcrumbs as crumb, index (crumb.id ?? 'root')}
						{#if index > 0}
							<ChevronRight class="text-overlay0 size-3.5 shrink-0" aria-hidden="true" />
						{/if}
						{#if index === breadcrumbs.length - 1}
							<span class="text-text truncate font-semibold">{crumb.name}</span>
						{:else}
							<button
								type="button"
								class="text-subtext0 hover:text-mauve truncate transition-colors"
								onclick={() => openFolder(crumb.id)}
							>
								{crumb.name}
							</button>
						{/if}
					{/each}
				</nav>
				{#if !favoritesView}
					<Button variant="secondary" size="sm" onclick={openCreate} class="shrink-0 self-start">
						<FolderPlus class="size-4" aria-hidden="true" />
						New folder
					</Button>
				{/if}
			</div>

			<div class="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
				<div class="relative min-w-0 flex-1">
					<Search
						class="text-overlay0 pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2"
						aria-hidden="true"
					/>
					<Input
						bind:value={search}
						class="h-9 pr-9 pl-9 text-[12px]"
						placeholder={favoritesView ? 'Search favorites…' : 'Search this folder…'}
					/>
					{#if search}
						<UiButton
							variant="ghost"
							size="icon-sm"
							class="absolute top-1/2 right-1 -translate-y-1/2"
							aria-label="Clear search"
							onclick={() => (search = '')}
						>
							<X class="size-3.5" />
						</UiButton>
					{/if}
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<Select type="single" bind:value={typeFilter}>
						<SelectTrigger
							size="sm"
							class="text-subtext0 h-9 gap-1.5 rounded-lg border-white/[0.08] bg-white/[0.03] px-2.5 text-[11px] hover:bg-white/[0.06]"
							aria-label="Filter by type"
						>
							<ListFilter class="size-3.5" aria-hidden="true" />
							<span class="max-w-24 truncate">{typeFilterLabel}</span>
						</SelectTrigger>
						<SelectContent class="w-44">
							{#each TYPE_FILTERS as option (option.value)}
								<SelectItem value={option.value} label={option.label}>
									{option.label}
								</SelectItem>
							{/each}
						</SelectContent>
					</Select>
					<Select type="single" bind:value={sortBy}>
						<SelectTrigger
							size="sm"
							class="text-subtext0 h-9 gap-1.5 rounded-lg border-white/[0.08] bg-white/[0.03] px-2.5 text-[11px] hover:bg-white/[0.06]"
							aria-label="Sort files"
						>
							<ArrowUpDown class="size-3.5" aria-hidden="true" />
							<span class="max-w-28 truncate">{sortLabel}</span>
						</SelectTrigger>
						<SelectContent class="w-44">
							{#each SORT_OPTIONS as option (option.value)}
								<SelectItem value={option.value} label={option.label}>
									{option.label}
								</SelectItem>
							{/each}
						</SelectContent>
					</Select>
				</div>
			</div>

			{#if selectedCount > 0}
				<div
					class="selection-bar glass border-mauve/25 bg-mauve/[0.06] flex flex-wrap items-center gap-2 rounded-[var(--radius-xl)] border p-2.5 shadow-[0_24px_70px_-28px_rgba(0,0,0,0.9)]"
					role="region"
					aria-label="Batch actions"
				>
					<span class="text-text flex items-center gap-1.5 px-1 text-[11px] font-medium">
						<Check class="text-mauve size-3.5" aria-hidden="true" />
						{selectedCount} selected
					</span>
					<Button variant="ghost" size="sm" onclick={() => void copySelectedLinks()}>
						<Copy class="size-3.5" aria-hidden="true" />
						Copy links
					</Button>
					<Button variant="ghost" size="sm" onclick={openBatchMove}>
						<ArrowRightLeft class="size-3.5" aria-hidden="true" />
						Move
					</Button>
					<Button variant="danger" size="sm" onclick={openBatchDelete}>
						<Trash2 class="size-3.5" aria-hidden="true" />
						Move to trash
					</Button>
					<UiButton
						variant="ghost"
						size="icon-sm"
						class="text-overlay0 hover:text-text ml-auto"
						aria-label="Clear selection"
						onclick={clearSelection}
					>
						<X class="size-3.5" />
					</UiButton>
				</div>
			{/if}

			{#if loading && folders.length === 0 && files.length === 0}
				<div class="text-subtext0 mt-10 flex items-center justify-center gap-2 text-sm">
					<Loader2 class="size-4 animate-spin" aria-hidden="true" />
					{favoritesView ? 'Loading favorites…' : 'Loading folder…'}
				</div>
			{:else if error}
				<div class="mt-3">
					<EmptyState
						title={favoritesView ? 'Could not load your favorites' : 'Could not load this folder'}
						description={error}
					>
						<Button onclick={() => void load()}>Try again</Button>
					</EmptyState>
				</div>
			{:else if visibleFolders.length === 0 && visibleFiles.length === 0}
				<div class="mt-3 space-y-3">
					{#if !favoritesView && !isRoot}
						<div class="border-surface1/45 bg-mantle/35 overflow-hidden rounded-xl border">
							{@render parentFolderRow()}
						</div>
					{/if}
					<EmptyState
						title={search || filterActive
							? 'Nothing matches'
							: favoritesView
								? 'No favorites yet'
								: isRoot
									? 'Your library is empty'
									: 'This folder is empty'}
						description={search
							? `Nothing matches “${search}”.`
							: filterActive
								? favoritesView
									? 'No favorites match the selected type.'
									: 'No items in this folder match the selected type.'
								: favoritesView
									? 'Star files and folders from your library to find them here.'
									: 'Upload files, upload a folder from your desktop, or create a folder here.'}
					>
						{#if favoritesView}
							<UiButton
								variant={search || filterActive ? 'secondary' : 'default'}
								href={search || filterActive ? undefined : '/files'}
								onclick={search || filterActive
									? () => {
											search = '';
											typeFilter = 'all';
										}
									: undefined}
							>
								{#if search || filterActive}
									<X class="size-4" aria-hidden="true" />
									Clear filters
								{:else}
									<FolderOpen class="size-4" aria-hidden="true" />
									Browse files
								{/if}
							</UiButton>
						{:else if !search && !filterActive}
							<UiButton onclick={() => fileInput?.click()}>
								<Upload class="size-4" aria-hidden="true" />
								Upload files
							</UiButton>
							<UiButton variant="secondary" onclick={openCreate}>New folder</UiButton>
						{:else}
							<UiButton
								variant="secondary"
								onclick={() => {
									search = '';
									typeFilter = 'all';
								}}
							>
								<X class="size-4" aria-hidden="true" />
								Clear filters
							</UiButton>
						{/if}
					</EmptyState>
				</div>
			{:else}
				<div class="border-surface1/45 bg-mantle/35 mt-3 overflow-hidden rounded-xl border">
					<div
						class="text-overlay0 hidden grid-cols-[16px_minmax(0,1fr)_110px_150px_72px] items-center gap-3 border-b border-white/[0.06] px-4 py-2.5 text-[10px] font-semibold tracking-[0.12em] uppercase sm:grid"
					>
						<Checkbox
							checked={allVisibleSelected}
							indeterminate={!allVisibleSelected && someVisibleSelected}
							onCheckedChange={toggleVisibleSelection}
							aria-label="Select all visible items"
							class="size-4"
						/>
						<span>Name</span>
						<span>Size</span>
						<span>Modified</span>
						<span class="text-right">Actions</span>
					</div>

					{#if !favoritesView && !isRoot}
						{@render parentFolderRow()}
					{/if}

					{#each visibleFolders as folder (folder.id)}
						<div
							class="group hover:bg-surface0/35 flex items-center gap-3 border-b border-white/[0.045] px-3 py-3 transition-colors last:border-0 sm:px-4"
							role="row"
							tabindex="-1"
							oncontextmenu={(event) => openRowContextMenu(event, folderActions(folder))}
						>
							<Checkbox
								checked={selectedFolders.includes(folder.id)}
								onCheckedChange={() => toggleFolderSelection(folder.id)}
								aria-label={`Select ${folder.name}`}
								class="size-4 shrink-0"
							/>
							<div class="flex min-w-0 flex-1 items-center gap-2">
								<button
									type="button"
									class="flex min-w-0 items-center gap-3 text-left"
									onclick={() => openFolder(folder.id)}
								>
									<span
										class="bg-mauve/10 text-mauve grid size-9 shrink-0 place-items-center rounded-lg"
									>
										<Folder class="size-4.5" aria-hidden="true" />
									</span>
									<span class="min-w-0">
										<span class="flex items-center gap-2">
											<span class="text-text truncate text-[12.5px] font-medium">{folder.name}</span
											>
											{#if folder.favorite}
												<Star
													class="fill-yellow text-yellow size-3 shrink-0"
													aria-label="Favorite"
												/>
											{/if}
										</span>
										<span class="text-overlay0 mt-0.5 block text-[10px]">Folder</span>
									</span>
								</button>
								{#if !folder.share.enabled}
									{@render privateShareLock()}
								{/if}
							</div>
							<span class="text-overlay0 hidden w-[110px] shrink-0 text-[10px] sm:block">—</span>
							<span class="text-overlay0 hidden w-[150px] shrink-0 text-[10px] sm:block">
								{relativeTime(folder.updatedAt)}
							</span>
							<span class="flex w-auto shrink-0 items-center justify-end sm:w-[72px]">
								<DropdownMenu>
									<DropdownMenuTrigger
										class="text-subtext0 hover:bg-surface1/60 hover:text-text grid size-8 place-items-center rounded-lg transition-colors"
										aria-label={`Actions for ${folder.name}`}
									>
										<MoreHorizontal class="size-4" aria-hidden="true" />
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" class="w-52">
										{#each folderActions(folder) as action (action.label)}
											{@const Icon = action.icon}
											<DropdownMenuItem
												variant={action.destructive ? 'destructive' : 'default'}
												onSelect={() => action.run()}
											>
												<Icon class="size-3.5" aria-hidden="true" />
												{action.label}
											</DropdownMenuItem>
										{/each}
									</DropdownMenuContent>
								</DropdownMenu>
							</span>
						</div>
					{/each}

					{#each visibleFiles as file (file.id)}
						<div
							class="group hover:bg-surface0/35 flex items-center gap-3 border-b border-white/[0.045] px-3 py-3 transition-colors last:border-0 sm:px-4"
							role="row"
							tabindex="-1"
							oncontextmenu={(event) => openRowContextMenu(event, fileActions(file))}
						>
							<Checkbox
								checked={selectedUploads.includes(file.id)}
								onCheckedChange={() => toggleUploadSelection(file.id)}
								aria-label={`Select ${file.name}`}
								class="size-4 shrink-0"
							/>
							<div class="flex min-w-0 flex-1 items-center gap-2">
								<a href={viewerPath(file)} class="flex min-w-0 items-center gap-3">
									<span
										class="bg-surface0/50 text-subtext0 grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg"
									>
										{#if file.kind === 'image' && file.thumbnailUrl}
											<img
												src={file.thumbnailUrl}
												alt=""
												class="size-full object-cover"
												loading="lazy"
											/>
										{:else}
											{@const Icon = fileIcon(file)}
											<Icon class="size-4.5" aria-hidden="true" />
										{/if}
									</span>
									<span class="min-w-0">
										<span class="flex items-center gap-1.5">
											<span class="text-text truncate text-[12.5px] font-medium">{file.name}</span>
											{#if file.favorite}
												<Star
													class="fill-yellow text-yellow size-3 shrink-0"
													aria-label="Favorite"
												/>
											{/if}
										</span>
										<span class="text-overlay0 mt-0.5 block truncate text-[10px]">
											{file.kind === 'link'
												? 'Link'
												: file.kind === 'image'
													? `${file.width ?? '?'}×${file.height ?? '?'}`
													: file.mimeType || 'File'}
										</span>
									</span>
								</a>
								{#if file.shareDisabled}
									{@render privateShareLock()}
								{/if}
							</div>
							<span
								class="text-overlay0 hidden w-[110px] shrink-0 text-[10px] tabular-nums sm:block"
							>
								{file.kind === 'link' ? '—' : formatBytes(file.sizeBytes)}
							</span>
							<span class="text-overlay0 hidden w-[150px] shrink-0 text-[10px] sm:block">
								{relativeTime(file.createdAt)}
							</span>
							<span class="flex w-auto shrink-0 items-center justify-end sm:w-[72px]">
								<DropdownMenu>
									<DropdownMenuTrigger
										class="text-subtext0 hover:bg-surface1/60 hover:text-text grid size-8 place-items-center rounded-lg transition-colors"
										aria-label={`Actions for ${file.name}`}
									>
										<MoreHorizontal class="size-4" aria-hidden="true" />
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" class="w-52">
										{#each fileActions(file) as action (action.label)}
											{@const Icon = action.icon}
											<DropdownMenuItem
												variant={action.destructive ? 'destructive' : 'default'}
												onSelect={() => action.run()}
											>
												<Icon class="size-3.5" aria-hidden="true" />
												{action.label}
											</DropdownMenuItem>
										{/each}
									</DropdownMenuContent>
								</DropdownMenu>
							</span>
						</div>
					{/each}
				</div>
			{/if}
		{/if}
	</section>
</div>

{#if contextMenu}
	<div
		class="border-surface1/60 bg-mantle fixed z-[100] w-52 overflow-hidden rounded-lg border p-1 shadow-[0_20px_60px_-20px_rgba(0,0,0,0.95)]"
		style={`left:${contextMenu.x}px; top:${contextMenu.y}px`}
		role="menu"
		tabindex="-1"
		aria-label="Item actions"
		onpointerdown={(event) => event.stopPropagation()}
	>
		{#each contextMenu.actions as action (action.label)}
			{@const Icon = action.icon}
			<button
				type="button"
				role="menuitem"
				class={cn(
					'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px] transition-colors',
					action.destructive
						? 'text-red hover:bg-red/10'
						: 'text-subtext0 hover:bg-surface0/70 hover:text-text',
				)}
				onclick={() => {
					const run = action.run;
					contextMenu = null;
					run();
				}}
			>
				<Icon class="size-3.5 shrink-0" aria-hidden="true" />
				{action.label}
			</button>
		{/each}
	</div>
{/if}

{#if createOpen}
	<div class="fixed inset-0 z-50 grid place-items-center p-4">
		<button
			type="button"
			class="bg-crust/75 absolute inset-0 backdrop-blur-sm"
			aria-label="Close"
			onclick={() => (createOpen = false)}
		></button>
		<form
			class="border-surface1/50 bg-mantle relative w-full max-w-sm rounded-2xl border p-5 shadow-[0_28px_80px_-30px_rgba(0,0,0,0.9)]"
			onsubmit={(event) => {
				event.preventDefault();
				void createFolder();
			}}
		>
			<h2 class="text-base font-semibold">New folder</h2>
			<p class="text-subtext0 mt-1 text-xs">Create a folder inside {currentName}.</p>
			<div class="mt-4 flex flex-col gap-1.5">
				<Label for="new-folder-name">Folder name</Label>
				<Input
					id="new-folder-name"
					bind:value={createName}
					autofocus
					maxlength={180}
					placeholder="Projects"
				/>
			</div>
			{#if createError}<p class="text-red mt-2 text-xs">{createError}</p>{/if}
			<div class="mt-5 flex justify-end gap-2">
				<Button type="button" variant="ghost" onclick={() => (createOpen = false)}>Cancel</Button>
				<Button type="submit" loading={creating} disabled={!createName.trim()}>Create folder</Button
				>
			</div>
		</form>
	</div>
{/if}

{#if renameTarget}
	<div class="fixed inset-0 z-50 grid place-items-center p-4">
		<button
			type="button"
			class="bg-crust/75 absolute inset-0 backdrop-blur-sm"
			aria-label="Close"
			onclick={() => (renameTarget = null)}
		></button>
		<form
			class="border-surface1/50 bg-mantle relative w-full max-w-sm rounded-2xl border p-5 shadow-[0_28px_80px_-30px_rgba(0,0,0,0.9)]"
			onsubmit={(event) => {
				event.preventDefault();
				void saveRename();
			}}
		>
			<h2 class="text-base font-semibold">
				Rename {renameTarget.type === 'folder' ? 'folder' : 'file'}
			</h2>
			<div class="mt-4 flex flex-col gap-1.5">
				<Label for="rename-name">Name</Label>
				<Input id="rename-name" bind:value={renameName} autofocus maxlength={180} />
			</div>
			<div class="mt-5 flex justify-end gap-2">
				<Button type="button" variant="ghost" onclick={() => (renameTarget = null)}>Cancel</Button>
				<Button type="submit" loading={renaming} disabled={!renameName.trim()}>Save name</Button>
			</div>
		</form>
	</div>
{/if}

{#if moveTarget}
	<div class="fixed inset-0 z-50 grid place-items-center p-4">
		<button
			type="button"
			class="bg-crust/75 absolute inset-0 backdrop-blur-sm"
			aria-label="Close"
			onclick={() => (moveTarget = null)}
		></button>
		<div
			class="border-surface1/50 bg-mantle relative w-full max-w-md rounded-2xl border p-5 shadow-[0_28px_80px_-30px_rgba(0,0,0,0.9)]"
		>
			<h2 class="text-base font-semibold">
				{moveTarget.type === 'batch'
					? `Move ${selectedCount} selected ${selectedCount === 1 ? 'item' : 'items'}`
					: `Move “${moveTarget.name}”`}
			</h2>
			<p class="text-subtext0 mt-1 text-xs">Choose a destination folder.</p>
			<div class="border-surface1/45 mt-4 max-h-72 overflow-y-auto rounded-lg border p-1">
				<button
					type="button"
					class={cn(
						'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px]',
						moveFolderId === null ? 'bg-mauve/15 text-mauve' : 'text-subtext0 hover:bg-surface0/60',
					)}
					onclick={() => (moveFolderId = null)}
				>
					<FolderOpen class="size-4" aria-hidden="true" />
					All files
				</button>
				{#each moveChoices as folder (folder.id)}
					<button
						type="button"
						class={cn(
							'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12px]',
							moveFolderId === folder.id
								? 'bg-mauve/15 text-mauve'
								: 'text-subtext0 hover:bg-surface0/60',
						)}
						onclick={() => (moveFolderId = folder.id)}
					>
						<Folder class="size-4" aria-hidden="true" />
						<span class="truncate">{folder.name}</span>
					</button>
				{/each}
			</div>
			<div class="mt-5 flex justify-end gap-2">
				<Button type="button" variant="ghost" onclick={() => (moveTarget = null)}>Cancel</Button>
				<Button loading={moving} onclick={() => void saveMove()}>Move here</Button>
			</div>
		</div>
	</div>
{/if}

{#if shareTarget}
	<div class="fixed inset-0 z-50 grid place-items-center p-4">
		<button
			type="button"
			class="bg-crust/75 absolute inset-0 backdrop-blur-sm"
			aria-label="Close"
			onclick={() => (shareTarget = null)}
		></button>
		<div
			class="border-surface1/50 bg-mantle relative w-full max-w-md rounded-2xl border p-5 shadow-[0_28px_80px_-30px_rgba(0,0,0,0.9)]"
		>
			<div class="flex items-start justify-between gap-3">
				<div>
					<h2 class="text-base font-semibold">Share “{shareTarget.name}”</h2>
					<p class="text-subtext0 mt-1 text-xs">
						Anyone with the link can browse and download this folder.
					</p>
				</div>
				<UiButton
					variant="ghost"
					size="icon-sm"
					aria-label="Close"
					onclick={() => (shareTarget = null)}
				>
					<X class="size-4" />
				</UiButton>
			</div>

			<div class="mt-4 flex items-center gap-2">
				<Input readonly value={shareTarget.share.url} class="h-9 text-[11px]" />
				<UiButton
					variant="secondary"
					size="icon"
					aria-label="Copy folder link"
					onclick={() => void copy(shareTarget!.share.url, 'Folder link copied')}
				>
					<Copy class="size-4" />
				</UiButton>
				<UiButton
					variant="secondary"
					size="icon"
					href={shareTarget.share.url}
					target="_blank"
					aria-label="Open folder link"
				>
					<ExternalLink class="size-4" />
				</UiButton>
			</div>

			<label
				class="border-surface1/45 mt-4 flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
			>
				<span class="text-text text-xs font-medium">Public link enabled</span>
				<input type="checkbox" bind:checked={shareEnabled} class="accent-mauve size-4" />
			</label>

			<div class="mt-3 grid gap-3 sm:grid-cols-2">
				<div class="flex flex-col gap-1.5">
					<Label for="share-password" class="text-[11px]"
						>{shareTarget.share.passwordProtected ? 'New password' : 'Password (optional)'}</Label
					>
					<Input
						id="share-password"
						bind:value={sharePassword}
						type="password"
						minlength={8}
						placeholder="At least 8 characters"
						disabled={removeSharePassword}
					/>
					{#if shareTarget.share.passwordProtected}
						<label class="text-subtext0 flex items-center gap-1.5 text-[10px]">
							<input type="checkbox" bind:checked={removeSharePassword} class="accent-red size-3" />
							Remove password
						</label>
					{/if}
				</div>
				<div class="flex flex-col gap-1.5">
					<Label for="share-expiry" class="text-[11px]">Expires</Label>
					<Input id="share-expiry" bind:value={shareExpiry} type="datetime-local" />
				</div>
			</div>

			{#if shareTarget.share.passwordProtected && sharePassword}
				<div class="mt-3 flex flex-col gap-1.5">
					<Label for="current-share-password" class="text-[11px]">Current password</Label>
					<Input
						id="current-share-password"
						bind:value={currentSharePassword}
						type="password"
						placeholder="Required to change the password"
					/>
				</div>
			{/if}
			{#if sharePassword && sharePassword.length < 8}
				<p class="text-red mt-2 text-[11px]" role="alert">
					The password must be at least 8 characters.
				</p>
			{/if}
			{#if shareError}<p class="text-red mt-2 text-xs" role="alert">{shareError}</p>{/if}

			<div class="mt-5 flex items-center justify-between gap-2">
				<span class="text-overlay0 text-[10px]">
					{shareTarget.share.passwordProtected ? 'Password protected' : 'No password'}
					{#if shareTarget.share.expiresAt}
						· expires {relativeTime(shareTarget.share.expiresAt)}{/if}
				</span>
				<Button loading={sharing} onclick={() => void saveShare()}>Save link</Button>
			</div>
		</div>
	</div>
{/if}

<ConfirmDialog
	open={deleteTarget !== null}
	title={deleteTarget?.type === 'batch'
		? `Move ${selectedCount} ${selectedCount === 1 ? 'item' : 'items'} to trash?`
		: `Delete “${deleteTarget?.name ?? ''}”?`}
	description={deleteTarget?.type === 'batch'
		? 'The selected files move to Trash. Selected folders and everything inside them are removed, and their files move to Trash too. You can restore them for 30 days.'
		: deleteTarget?.type === 'folder'
			? 'The folder and every folder inside it are removed. Their files move to Trash and can be restored for 30 days.'
			: 'The file moves to Trash. Its links stop working immediately; you can restore it for 30 days.'}
	confirmLabel="Move to trash"
	loading={deleting}
	onconfirm={confirmDelete}
	onclose={() => (deleteTarget = null)}
/>

<ManageShareDialog
	open={manageTarget !== null}
	target={manageTarget}
	onclose={() => {
		manageTarget = null;
		void load();
	}}
/>
