import type {
	AdminActivityDTO,
	AdminUserDTO,
	ApiKeyDTO,
	PasskeyDTO,
	SessionDTO,
	SystemStats,
	UploadDTO,
	UserDTO,
} from '@kuva/shared';
import type { ApiKeyRow, PasskeyRow, SessionRow, UploadRow, UserRow } from '@kuva/lib';

function iso(value: Date | string): string {
	return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null): string | null {
	return value === null ? null : iso(value);
}

export function toUserDTO(row: UserRow): UserDTO {
	return {
		id: row.id,
		username: row.username,
		role: row.role,
		quotaBytes: Number(row.quotaBytes),
		storageUsedBytes: Number(row.storageUsedBytes),
		disabled: row.disabled,
		mustChangePassword: row.mustChangePassword,
		twoFactorEnabled: row.twoFactorEnabledAt !== null,
		createdAt: iso(row.createdAt),
	};
}

export function toAdminUserDTO(
	row: UserRow,
	uploadCount = 0,
	lastUploadAt: Date | string | null = null,
): AdminUserDTO {
	return {
		...toUserDTO(row),
		uploadCount: Number(uploadCount),
		lastUploadAt: isoOrNull(lastUploadAt),
	};
}

type AdminActivityRow = Pick<
	UploadRow,
	| 'id'
	| 'shortId'
	| 'userId'
	| 'kind'
	| 'name'
	| 'originalName'
	| 'mimeType'
	| 'sizeBytes'
	| 'views'
	| 'status'
	| 'source'
	| 'createdAt'
> & { username: string };

export function toAdminActivityDTO(row: AdminActivityRow): AdminActivityDTO {
	return {
		id: row.id,
		shortId: row.shortId,
		userId: row.userId,
		username: row.username,
		kind: row.kind,
		name: row.name,
		originalName: row.originalName,
		mimeType: row.mimeType,
		sizeBytes: Number(row.sizeBytes),
		views: Number(row.views),
		status: row.status,
		source: row.source,
		createdAt: iso(row.createdAt),
	};
}

export function toUploadDTO(row: UploadRow, baseUrl: string): UploadDTO {
	const prefix =
		row.kind === 'image' ? 'i' : row.kind === 'file' ? 'f' : row.kind === 'text' ? 'p' : 'l';
	const publicUrl = `${baseUrl}/${prefix}/${row.shortId}`;
	const passwordProtected = row.passwordHash !== null;
	const rawUrl =
		row.kind === 'link'
			? passwordProtected
				? publicUrl
				: (row.targetUrl ?? '')
			: `${baseUrl}/${prefix}/${row.shortId}/raw`;

	return {
		id: row.id,
		shortId: row.shortId,
		kind: row.kind,
		name: row.name,
		originalName: row.originalName,
		mimeType: row.mimeType,
		extension: row.extension,
		sizeBytes: Number(row.sizeBytes),
		width: row.width,
		height: row.height,
		thumbWidth: row.thumbWidth,
		thumbHeight: row.thumbHeight,
		textPreview: passwordProtected ? null : row.textContent ? row.textContent.slice(0, 280) : null,
		targetUrl: passwordProtected ? null : row.targetUrl,
		views: Number(row.views),
		downloads: Number(row.downloads),
		maxDownloads: row.maxDownloads,
		tags: row.tags ?? [],
		status: row.status,
		scanStatus: row.scanStatus,
		source: row.source,
		passwordProtected,
		deleteOnRead: row.deleteOnRead,
		previewDisabled: row.previewDisabled,
		shareDisabled: row.shareDisabled,
		expiresAt: isoOrNull(row.expiresAt),
		deletedAt: isoOrNull(row.deletedAt),
		url: publicUrl,
		rawUrl,
		pageUrl: publicUrl,
		downloadUrl: row.kind === 'link' ? null : `${baseUrl}/${prefix}/${row.shortId}/raw`,
		thumbnailUrl:
			row.kind === 'image' && !passwordProtected && !row.deleteOnRead
				? `${baseUrl}/t/${row.shortId}`
				: null,
		createdAt: iso(row.createdAt),
		updatedAt: iso(row.updatedAt),
	};
}

export function toApiKeyDTO(row: ApiKeyRow): ApiKeyDTO {
	return {
		id: row.id,
		name: row.name,
		prefix: row.prefix,
		scopes: row.scopes,
		expiresAt: isoOrNull(row.expiresAt),
		createdAt: iso(row.createdAt),
		lastUsedAt: isoOrNull(row.lastUsedAt),
	};
}

export function toPasskeyDTO(row: PasskeyRow): PasskeyDTO {
	return {
		id: row.id,
		name: row.name,
		deviceType: row.deviceType,
		backedUp: row.backedUp,
		createdAt: iso(row.createdAt),
		lastUsedAt: isoOrNull(row.lastUsedAt),
	};
}

export function toSessionDTO(row: SessionRow, currentSessionId: string): SessionDTO {
	return {
		id: row.id,
		createdAt: iso(row.createdAt),
		lastSeenAt: iso(row.lastSeenAt),
		expiresAt: iso(row.expiresAt),
		userAgent: row.userAgent,
		ip: row.ip,
		current: row.id === currentSessionId,
	};
}

export function toSystemStats(
	totalUploads: number,
	totalStorageBytes: number,
	totalUsers: number,
	activeConnections: number,
): SystemStats {
	return {
		totalUploads,
		totalStorageBytes,
		totalUsers,
		activeConnections,
		generatedAt: new Date().toISOString(),
	};
}
