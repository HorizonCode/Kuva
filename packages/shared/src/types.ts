import { Type, type Static } from '@sinclair/typebox';
import {
	INSTANCE_FONT_ID_PATTERN,
	INSTANCE_FONT_VERSION_PATTERN,
	INSTANCE_FONT_WEIGHT_PATTERN,
	INSTANCE_LOGO_MAX_DATA_URL_LENGTH,
	INSTANCE_BORDER_RADIUS_DEFAULT,
	INSTANCE_BORDER_RADIUS_MAX,
	INSTANCE_BORDER_RADIUS_MIN,
	INSTANCE_CORNER_SHAPES,
	API_KEY_SCOPES,
	AUDIT_ACTIONS,
	INVITATION_STATUSES,
	PUBLIC_URL_MAX_LENGTH,
	SHAREX_TYPES,
	UPLOAD_KINDS,
	UPLOAD_LIFECYCLE_EVENTS,
	UPLOAD_SOURCES,
	UPLOAD_STATUSES,
	USER_ROLES,
	VIRUS_SCAN_STATUSES,
} from './constants.ts';

/** TypeBox is the source of truth for payloads shared between API and web. */

export const UserRoleSchema = Type.Union(USER_ROLES.map((role) => Type.Literal(role)));
export const UploadStatusSchema = Type.Union(UPLOAD_STATUSES.map((status) => Type.Literal(status)));
export const VirusScanStatusSchema = Type.Union(
	VIRUS_SCAN_STATUSES.map((status) => Type.Literal(status)),
);
export const UploadSourceSchema = Type.Union(UPLOAD_SOURCES.map((source) => Type.Literal(source)));
export const ApiKeyScopeSchema = Type.Union(API_KEY_SCOPES.map((scope) => Type.Literal(scope)));
export const UploadKindSchema = Type.Union(UPLOAD_KINDS.map((kind) => Type.Literal(kind)));
export const UploadFailureCodeSchema = Type.String({ maxLength: 48 });
export const UploadLifecycleEventSchema = Type.Union(
	UPLOAD_LIFECYCLE_EVENTS.map((event) => Type.Literal(event)),
);
export const SharexTypeSchema = Type.Union(SHAREX_TYPES.map((type) => Type.Literal(type)));
export const AuditActionSchema = Type.Union(AUDIT_ACTIONS.map((action) => Type.Literal(action)));

export const UserDTOSchema = Type.Object({
	id: Type.String(),
	username: Type.String(),
	role: UserRoleSchema,
	quotaBytes: Type.Number(),
	storageUsedBytes: Type.Number(),
	disabled: Type.Boolean(),
	mustChangePassword: Type.Boolean(),
	twoFactorEnabled: Type.Boolean(),
	createdAt: Type.String(),
});
export type UserDTO = Static<typeof UserDTOSchema>;

export const AdminUserDTOSchema = Type.Composite([
	UserDTOSchema,
	Type.Object({
		uploadCount: Type.Number(),
		lastUploadAt: Type.Union([Type.String(), Type.Null()]),
	}),
]);
export type AdminUserDTO = Static<typeof AdminUserDTOSchema>;

export const AdminActivityDTOSchema = Type.Object({
	id: Type.String(),
	shortId: Type.String(),
	userId: Type.String(),
	username: Type.String(),
	kind: UploadKindSchema,
	name: Type.String(),
	originalName: Type.String(),
	mimeType: Type.String(),
	sizeBytes: Type.Number(),
	views: Type.Number(),
	downloads: Type.Number(),
	maxDownloads: Type.Union([Type.Number(), Type.Null()]),
	status: UploadStatusSchema,
	scanStatus: VirusScanStatusSchema,
	statusReason: Type.Union([Type.String(), Type.Null()]),
	failureCode: Type.Union([UploadFailureCodeSchema, Type.Null()]),
	retainedUntil: Type.Union([Type.String(), Type.Null()]),
	source: UploadSourceSchema,
	folderId: Type.Union([Type.String(), Type.Null()]),
	folderName: Type.Union([Type.String(), Type.Null()]),
	passwordProtected: Type.Boolean(),
	expiresAt: Type.Union([Type.String(), Type.Null()]),
	deletedAt: Type.Union([Type.String(), Type.Null()]),
	createdAt: Type.String(),
	updatedAt: Type.String(),
});
export type AdminActivityDTO = Static<typeof AdminActivityDTOSchema>;

export const AdminKindBreakdownSchema = Type.Object({
	kind: UploadKindSchema,
	count: Type.Number(),
	bytes: Type.Number(),
});
export type AdminKindBreakdown = Static<typeof AdminKindBreakdownSchema>;

export const AdminStatusBreakdownSchema = Type.Object({
	status: UploadStatusSchema,
	count: Type.Number(),
});
export type AdminStatusBreakdown = Static<typeof AdminStatusBreakdownSchema>;

export const AdminActivityResponseSchema = Type.Object({
	uploads: Type.Array(AdminActivityDTOSchema),
	total: Type.Number(),
	/** All active uploads, ignoring every activity filter. */
	activeTotal: Type.Number(),
	nextCursor: Type.Union([Type.String(), Type.Null()]),
	statusCounts: Type.Array(AdminStatusBreakdownSchema),
	attentionCount: Type.Number(),
});
export type AdminActivityResponse = Static<typeof AdminActivityResponseSchema>;

export const AdminActivityCountsResponseSchema = Type.Object({
	total: Type.Number(),
	activeTotal: Type.Number(),
	statusCounts: Type.Array(AdminStatusBreakdownSchema),
	attentionCount: Type.Number(),
});
export type AdminActivityCountsResponse = Static<typeof AdminActivityCountsResponseSchema>;

export const AdminUploadEventSchema = Type.Object({
	id: Type.String(),
	uploadId: Type.String(),
	event: UploadLifecycleEventSchema,
	status: UploadStatusSchema,
	scanStatus: VirusScanStatusSchema,
	failureCode: Type.Union([Type.String(), Type.Null()]),
	reason: Type.Union([Type.String(), Type.Null()]),
	actorUsername: Type.Union([Type.String(), Type.Null()]),
	createdAt: Type.String(),
});
export type AdminUploadEvent = Static<typeof AdminUploadEventSchema>;

export const AdminUploadEventsResponseSchema = Type.Object({
	events: Type.Array(AdminUploadEventSchema),
});
export type AdminUploadEventsResponse = Static<typeof AdminUploadEventsResponseSchema>;

export const AdminSourceBreakdownSchema = Type.Object({
	source: UploadSourceSchema,
	count: Type.Number(),
});
export type AdminSourceBreakdown = Static<typeof AdminSourceBreakdownSchema>;

/** Capacity and writability of the filesystem that stores uploaded content. */
export const StorageDiskHealthSchema = Type.Object({
	path: Type.String(),
	writable: Type.Boolean(),
	totalBytes: Type.Number(),
	usedBytes: Type.Number(),
	availableBytes: Type.Number(),
	usedPercent: Type.Number(),
});
export type StorageDiskHealth = Static<typeof StorageDiskHealthSchema>;

/** Best-effort SMART health report for the uploads block device. */
export const StorageSmartHealthSchema = Type.Object({
	status: Type.Union([
		Type.Literal('passed'),
		Type.Literal('failing'),
		Type.Literal('unavailable'),
		Type.Literal('unsupported'),
	]),
	device: Type.Union([Type.String(), Type.Null()]),
	model: Type.Union([Type.String(), Type.Null()]),
	serial: Type.Union([Type.String(), Type.Null()]),
	temperatureCelsius: Type.Union([Type.Number(), Type.Null()]),
	powerOnHours: Type.Union([Type.Number(), Type.Null()]),
	message: Type.Union([Type.String(), Type.Null()]),
	checkedAt: Type.String(),
});
export type StorageSmartHealth = Static<typeof StorageSmartHealthSchema>;

export const AdminProcessingHealthSchema = Type.Object({
	processing: Type.Number(),
	staleProcessing: Type.Number(),
	failedLast24h: Type.Number(),
	quarantinedLast24h: Type.Number(),
	oldestProcessingAt: Type.Union([Type.String(), Type.Null()]),
});
export type AdminProcessingHealth = Static<typeof AdminProcessingHealthSchema>;

export const AdminSystemSchema = Type.Object({
	generatedAt: Type.String(),
	uploadsByKind: Type.Array(AdminKindBreakdownSchema),
	uploadsByStatus: Type.Array(AdminStatusBreakdownSchema),
	uploadsBySource: Type.Array(AdminSourceBreakdownSchema),
	activeUploads: Type.Number(),
	trashedUploads: Type.Number(),
	attentionCount: Type.Number(),
	processingHealth: AdminProcessingHealthSchema,
	totalViews: Type.Number(),
	protectedUploads: Type.Number(),
	expiringUploads: Type.Number(),
	disk: Type.Union([StorageDiskHealthSchema, Type.Null()]),
	lowSpaceThresholdPercent: Type.Number(),
	smart: StorageSmartHealthSchema,
	invitationStore: Type.Boolean(),
	databaseLatencyMs: Type.Number(),
	activeConnections: Type.Number(),
	uptimeSeconds: Type.Number(),
});
export type AdminSystemDTO = Static<typeof AdminSystemSchema>;

export const UploadDTOSchema = Type.Object({
	id: Type.String(),
	shortId: Type.String(),
	userId: Type.String(),
	folderId: Type.Union([Type.String(), Type.Null()]),
	favorite: Type.Boolean(),
	kind: UploadKindSchema,
	name: Type.String(),
	originalName: Type.String(),
	mimeType: Type.String(),
	extension: Type.String(),
	sizeBytes: Type.Number(),
	width: Type.Union([Type.Number(), Type.Null()]),
	height: Type.Union([Type.Number(), Type.Null()]),
	thumbWidth: Type.Union([Type.Number(), Type.Null()]),
	thumbHeight: Type.Union([Type.Number(), Type.Null()]),
	textPreview: Type.Union([Type.String(), Type.Null()]),
	targetUrl: Type.Union([Type.String(), Type.Null()]),
	views: Type.Number(),
	downloads: Type.Number(),
	maxDownloads: Type.Union([Type.Number(), Type.Null()]),
	tags: Type.Array(Type.String()),
	status: UploadStatusSchema,
	scanStatus: VirusScanStatusSchema,
	statusReason: Type.Union([Type.String(), Type.Null()]),
	failureCode: Type.Union([UploadFailureCodeSchema, Type.Null()]),
	retainedUntil: Type.Union([Type.String(), Type.Null()]),
	passwordProtected: Type.Boolean(),
	deleteOnRead: Type.Boolean(),
	previewDisabled: Type.Boolean(),
	shareDisabled: Type.Boolean(),
	expiresAt: Type.Union([Type.String(), Type.Null()]),
	source: UploadSourceSchema,
	url: Type.String(),
	rawUrl: Type.String(),
	pageUrl: Type.String(),
	downloadUrl: Type.Union([Type.String(), Type.Null()]),
	thumbnailUrl: Type.Union([Type.String(), Type.Null()]),
	deletedAt: Type.Union([Type.String(), Type.Null()]),
	createdAt: Type.String(),
	updatedAt: Type.String(),
});
export type UploadDTO = Static<typeof UploadDTOSchema>;

export const FolderShareSchema = Type.Object({
	enabled: Type.Boolean(),
	shortId: Type.String(),
	url: Type.String(),
	passwordProtected: Type.Boolean(),
	expiresAt: Type.Union([Type.String(), Type.Null()]),
});
export type FolderShareDTO = Static<typeof FolderShareSchema>;

export const FolderDTOSchema = Type.Object({
	id: Type.String(),
	name: Type.String(),
	parentId: Type.Union([Type.String(), Type.Null()]),
	favorite: Type.Boolean(),
	share: FolderShareSchema,
	createdAt: Type.String(),
	updatedAt: Type.String(),
});
export type FolderDTO = Static<typeof FolderDTOSchema>;

export const FolderBreadcrumbSchema = Type.Object({
	id: Type.Union([Type.String(), Type.Null()]),
	name: Type.String(),
});
export type FolderBreadcrumb = Static<typeof FolderBreadcrumbSchema>;

export const FolderListResponseSchema = Type.Object({
	folders: Type.Array(FolderDTOSchema),
});
export type FolderListResponse = Static<typeof FolderListResponseSchema>;

export const FolderContentsResponseSchema = Type.Object({
	folder: Type.Union([FolderDTOSchema, Type.Null()]),
	breadcrumbs: Type.Array(FolderBreadcrumbSchema),
	folders: Type.Array(FolderDTOSchema),
	uploads: Type.Array(UploadDTOSchema),
});
export type FolderContentsResponse = Static<typeof FolderContentsResponseSchema>;

export const FavoritesResponseSchema = Type.Object({
	folders: Type.Array(FolderDTOSchema),
	uploads: Type.Array(UploadDTOSchema),
});
export type FavoritesResponse = Static<typeof FavoritesResponseSchema>;

export const PublicFolderEntrySchema = Type.Object({
	id: Type.String(),
	name: Type.String(),
});
export type PublicFolderEntry = Static<typeof PublicFolderEntrySchema>;

export const PublicFolderFileSchema = Type.Object({
	id: Type.String(),
	kind: UploadKindSchema,
	name: Type.String(),
	originalName: Type.String(),
	mimeType: Type.String(),
	extension: Type.String(),
	sizeBytes: Type.Number(),
	width: Type.Union([Type.Number(), Type.Null()]),
	height: Type.Union([Type.Number(), Type.Null()]),
	scanStatus: VirusScanStatusSchema,
	createdAt: Type.String(),
	rawUrl: Type.String(),
	thumbnailUrl: Type.Union([Type.String(), Type.Null()]),
	targetUrl: Type.Union([Type.String(), Type.Null()]),
});
export type PublicFolderFileDTO = Static<typeof PublicFolderFileSchema>;

export const PublicFolderDTOSchema = Type.Object({
	shortId: Type.String(),
	name: Type.String(),
	currentFolderId: Type.Union([Type.String(), Type.Null()]),
	breadcrumbs: Type.Array(FolderBreadcrumbSchema),
	folders: Type.Array(PublicFolderEntrySchema),
	files: Type.Array(PublicFolderFileSchema),
	locked: Type.Boolean(),
	unlockExpired: Type.Boolean(),
	passwordProtected: Type.Boolean(),
	private: Type.Boolean(),
	expiresAt: Type.Union([Type.String(), Type.Null()]),
});
export type PublicFolderDTO = Static<typeof PublicFolderDTOSchema>;

/** Owner-facing delivery metrics for one share. Visitor identity is never exposed. */
export const UploadAnalyticsSchema = Type.Object({
	id: Type.String(),
	views: Type.Number(),
	downloads: Type.Number(),
	uniqueVisitors: Type.Number(),
	lastAccessedAt: Type.Union([Type.String(), Type.Null()]),
	lastReferrer: Type.Union([Type.String(), Type.Null()]),
	expiresAt: Type.Union([Type.String(), Type.Null()]),
	expired: Type.Boolean(),
	trackingEnabled: Type.Boolean(),
});
export type UploadAnalyticsDTO = Static<typeof UploadAnalyticsSchema>;

export const ArchiveFormatSchema = Type.Union([
	Type.Literal('zip'),
	Type.Literal('rar'),
	Type.Literal('7z'),
	Type.Literal('tar'),
	Type.Literal('tar.gz'),
]);
export type ArchiveFormat = Static<typeof ArchiveFormatSchema>;

export const ArchiveEntryPreviewKindSchema = Type.Union([
	Type.Literal('text'),
	Type.Literal('image'),
]);
export type ArchiveEntryPreviewKind = Static<typeof ArchiveEntryPreviewKindSchema>;

export const ArchiveEntryDTOSchema = Type.Object({
	path: Type.String(),
	directory: Type.Boolean(),
	size: Type.Number(),
	previewKind: Type.Optional(ArchiveEntryPreviewKindSchema),
});
export type ArchiveEntryDTO = Static<typeof ArchiveEntryDTOSchema>;

export const ArchivePreviewDTOSchema = Type.Object({
	format: ArchiveFormatSchema,
	entries: Type.Array(ArchiveEntryDTOSchema),
	truncated: Type.Boolean(),
});
export type ArchivePreviewDTO = Static<typeof ArchivePreviewDTOSchema>;

export const ArchiveEntryPreviewDTOSchema = Type.Object({
	path: Type.String(),
	kind: Type.Literal('text'),
	mimeType: Type.String(),
	size: Type.Number(),
	text: Type.String(),
});
export type ArchiveEntryPreviewDTO = Static<typeof ArchiveEntryPreviewDTOSchema>;

export const PublicShareDTOSchema = Type.Object({
	shortId: Type.String(),
	kind: UploadKindSchema,
	name: Type.String(),
	originalName: Type.String(),
	mimeType: Type.String(),
	extension: Type.String(),
	sizeBytes: Type.Number(),
	width: Type.Union([Type.Number(), Type.Null()]),
	height: Type.Union([Type.Number(), Type.Null()]),
	views: Type.Number(),
	status: UploadStatusSchema,
	scanStatus: VirusScanStatusSchema,
	createdAt: Type.String(),
	passwordProtected: Type.Boolean(),
	deleteOnRead: Type.Boolean(),
	previewDisabled: Type.Boolean(),
	locked: Type.Boolean(),
	oneTimePreview: Type.Boolean(),
	unlockExpired: Type.Boolean(),
	private: Type.Boolean(),
	text: Type.Optional(Type.String()),
	archive: Type.Optional(ArchivePreviewDTOSchema),
	targetUrl: Type.Optional(Type.String()),
});
export type PublicShareDTO = Static<typeof PublicShareDTOSchema>;

export const ApiKeyDTOSchema = Type.Object({
	id: Type.String(),
	name: Type.String(),
	prefix: Type.String(),
	scopes: Type.Array(ApiKeyScopeSchema),
	expiresAt: Type.Union([Type.String(), Type.Null()]),
	createdAt: Type.String(),
	lastUsedAt: Type.Union([Type.String(), Type.Null()]),
});
export type ApiKeyDTO = Static<typeof ApiKeyDTOSchema>;

export const SessionDTOSchema = Type.Object({
	id: Type.String(),
	createdAt: Type.String(),
	lastSeenAt: Type.String(),
	expiresAt: Type.String(),
	userAgent: Type.Union([Type.String(), Type.Null()]),
	ip: Type.Union([Type.String(), Type.Null()]),
	current: Type.Boolean(),
});
export type SessionDTO = Static<typeof SessionDTOSchema>;

export const PasskeyDTOSchema = Type.Object({
	id: Type.String(),
	name: Type.String(),
	deviceType: Type.String(),
	backedUp: Type.Boolean(),
	createdAt: Type.String(),
	lastUsedAt: Type.Union([Type.String(), Type.Null()]),
});
export type PasskeyDTO = Static<typeof PasskeyDTOSchema>;

export const PasskeyListResponseSchema = Type.Object({
	passkeys: Type.Array(PasskeyDTOSchema),
});
export type PasskeyListResponse = Static<typeof PasskeyListResponseSchema>;

export const InvitationDTOSchema = Type.Object({
	id: Type.String(),
	codeHint: Type.String(),
	status: Type.Union(INVITATION_STATUSES.map((status) => Type.Literal(status))),
	createdAt: Type.String(),
	expiresAt: Type.String(),
	createdByUsername: Type.String(),
	usedAt: Type.Union([Type.String(), Type.Null()]),
	usedByUsername: Type.Union([Type.String(), Type.Null()]),
	revokedAt: Type.Union([Type.String(), Type.Null()]),
});
export type InvitationDTO = Static<typeof InvitationDTOSchema>;

export const InvitationListResponseSchema = Type.Object({
	invitations: Type.Array(InvitationDTOSchema),
});
export type InvitationListResponse = Static<typeof InvitationListResponseSchema>;

export const InvitationCreateResponseSchema = Type.Object({
	invitation: InvitationDTOSchema,
	code: Type.String(),
});
export type InvitationCreateResponse = Static<typeof InvitationCreateResponseSchema>;

export const QuotaDTOSchema = Type.Object({
	usedBytes: Type.Number(),
	quotaBytes: Type.Number(),
});
export type QuotaDTO = Static<typeof QuotaDTOSchema>;

export const SystemStatsSchema = Type.Object({
	totalUploads: Type.Number(),
	totalStorageBytes: Type.Number(),
	totalUsers: Type.Number(),
	activeConnections: Type.Number(),
	/** Unreplayed, unexpired delete markers waiting for realtime replay. */
	pendingDeletionTombstones: Type.Number(),
	oldestPendingDeletionAt: Type.Union([Type.String(), Type.Null()]),
	/** Durable filesystem deletions waiting for the cleanup worker. */
	pendingFileDeletions: Type.Number(),
	failedFileDeletions: Type.Number(),
	generatedAt: Type.String(),
});
export type SystemStats = Static<typeof SystemStatsSchema>;

export const UploadKindCountsSchema = Type.Object({
	all: Type.Number(),
	image: Type.Number(),
	files: Type.Number(),
	link: Type.Number(),
});
export type UploadKindCounts = Static<typeof UploadKindCountsSchema>;

export const UploadListResponseSchema = Type.Object({
	uploads: Type.Array(UploadDTOSchema),
	total: Type.Number(),
	counts: UploadKindCountsSchema,
});
export type UploadListResponse = Static<typeof UploadListResponseSchema>;

export const UploadResponseSchema = Type.Object({
	upload: UploadDTOSchema,
	deletionUrl: Type.String(),
	deleteToken: Type.String(),
	// Flat aliases used by ShareX/XerahS `.sxcu` `{json:url}` mappings.
	url: Type.String(),
	thumbnailUrl: Type.Union([Type.String(), Type.Null()]),
});
export type UploadResponse = Static<typeof UploadResponseSchema>;

export const ResumableUploadSessionSchema = Type.Object({
	id: Type.String(),
	offsetBytes: Type.Number(),
	sizeBytes: Type.Number(),
	chunkSize: Type.Number(),
	expiresAt: Type.String(),
});
export type ResumableUploadSession = Static<typeof ResumableUploadSessionSchema>;

export const ResumableUploadChunkResponseSchema = Type.Object({
	offsetBytes: Type.Number(),
});
export type ResumableUploadChunkResponse = Static<typeof ResumableUploadChunkResponseSchema>;

export const AuthResponseSchema = Type.Object({
	user: UserDTOSchema,
	sessionId: Type.String(),
});
export type AuthResponse = Static<typeof AuthResponseSchema>;

export const TwoFactorChallengeSchema = Type.Object({
	twoFactorRequired: Type.Literal(true),
	challengeToken: Type.String(),
	expiresAt: Type.String(),
});
export type TwoFactorChallenge = Static<typeof TwoFactorChallengeSchema>;

export const LoginResponseSchema = Type.Union([AuthResponseSchema, TwoFactorChallengeSchema]);
export type LoginResponse = Static<typeof LoginResponseSchema>;

export const TwoFactorSetupResponseSchema = Type.Object({
	secret: Type.String(),
	uri: Type.String(),
});
export type TwoFactorSetupResponse = Static<typeof TwoFactorSetupResponseSchema>;

export const TwoFactorEnableResponseSchema = Type.Object({
	recoveryCodes: Type.Array(Type.String()),
	user: UserDTOSchema,
});
export type TwoFactorEnableResponse = Static<typeof TwoFactorEnableResponseSchema>;

export const AuditEventDTOSchema = Type.Object({
	id: Type.String(),
	actorId: Type.Union([Type.String(), Type.Null()]),
	actorUsername: Type.Union([Type.String(), Type.Null()]),
	action: AuditActionSchema,
	targetType: Type.Union([Type.String(), Type.Null()]),
	targetId: Type.Union([Type.String(), Type.Null()]),
	targetLabel: Type.Union([Type.String(), Type.Null()]),
	ip: Type.Union([Type.String(), Type.Null()]),
	createdAt: Type.String(),
});
export type AuditEventDTO = Static<typeof AuditEventDTOSchema>;

export const AuditEventListResponseSchema = Type.Object({
	events: Type.Array(AuditEventDTOSchema),
	total: Type.Number(),
});
export type AuditEventListResponse = Static<typeof AuditEventListResponseSchema>;

export const StorageHealthSchema = Type.Object({
	generatedAt: Type.String(),
	totalUploads: Type.Number(),
	originalFiles: Type.Number(),
	thumbnailFiles: Type.Number(),
	missingFiles: Type.Number(),
	orphanedFiles: Type.Number(),
	orphanedBytes: Type.Number(),
	missingSamples: Type.Array(Type.String()),
	orphanedSamples: Type.Array(Type.String()),
});
export type StorageHealth = Static<typeof StorageHealthSchema>;

export const StorageSettingsSchema = Type.Object({
	trashRetentionDays: Type.Number(),
});
export type StorageSettings = Static<typeof StorageSettingsSchema>;

export const InstanceFontSchema = Type.Union([
	Type.Literal('unbounded'),
	Type.Literal('system'),
	Type.Literal('mono'),
	Type.Literal('serif'),
	Type.Literal('custom'),
]);

export const InstanceMonoFontSchema = Type.Union([
	Type.Literal('mono'),
	Type.Literal('systemMono'),
	Type.Literal('custom'),
]);

export const InstanceCornerShapeSchema = Type.Union([
	Type.Literal(INSTANCE_CORNER_SHAPES[0]),
	Type.Literal(INSTANCE_CORNER_SHAPES[1]),
]);

/** A Fontsource family downloaded once and served by this instance. */
export const InstanceCustomFontSchema = Type.Object({
	family: Type.String({ minLength: 1, maxLength: 80 }),
	id: Type.String({ pattern: INSTANCE_FONT_ID_PATTERN }),
	weight: Type.String({ pattern: INSTANCE_FONT_WEIGHT_PATTERN }),
	variable: Type.Boolean(),
	version: Type.String({ pattern: INSTANCE_FONT_VERSION_PATTERN }),
});
export type InstanceCustomFont = Static<typeof InstanceCustomFontSchema>;

const hexColor = () => Type.String({ pattern: '^#[0-9a-fA-F]{6}$' });

/** Public branding and copy for a self-hosted instance. */
export const InstanceSettingsSchema = Type.Object({
	name: Type.String({ minLength: 1, maxLength: 64 }),
	logo: Type.Union([Type.String({ maxLength: INSTANCE_LOGO_MAX_DATA_URL_LENGTH }), Type.Null()]),
	publicUrl: Type.Union([Type.String({ maxLength: PUBLIC_URL_MAX_LENGTH }), Type.Null()]),
	headline: Type.String({ maxLength: 80 }),
	headlineAccent: Type.String({ maxLength: 80 }),
	description: Type.String({ maxLength: 400 }),
	footerText: Type.String({ maxLength: 160 }),
	accentColor: hexColor(),
	backgroundColor: hexColor(),
	surfaceColor: hexColor(),
	textColor: hexColor(),
	cornerShape: InstanceCornerShapeSchema,
	borderRadius: Type.Number({
		minimum: INSTANCE_BORDER_RADIUS_MIN,
		maximum: INSTANCE_BORDER_RADIUS_MAX,
	}),
	font: InstanceFontSchema,
	customFont: Type.Union([InstanceCustomFontSchema, Type.Null()]),
	monoFont: InstanceMonoFontSchema,
	customMonoFont: Type.Union([InstanceCustomFontSchema, Type.Null()]),
	/** Store hashed unique-visitor counts, last access and referrer hosts on shares. */
	analyticsEnabled: Type.Boolean(),
});
export type InstanceSettingsDTO = Static<typeof InstanceSettingsSchema>;

export const InstanceSettingsPatchSchema = Type.Partial(InstanceSettingsSchema);
export type InstanceSettingsPatch = Static<typeof InstanceSettingsPatchSchema>;

export const DEFAULT_INSTANCE_SETTINGS: InstanceSettingsDTO = {
	name: 'Kuva',
	logo: null,
	publicUrl: null,
	headline: 'Upload anything.',
	headlineAccent: 'Share one link.',
	description:
		'Images, files, text and share links, hosted on this instance — no third-party services in the loop. Upload from the browser, ShareX, or XerahS and share the link anywhere.',
	footerText: 'Self-hosted · No third-party services · No trackers',
	accentColor: '#c9b8ff',
	backgroundColor: '#0f0f11',
	surfaceColor: '#1c1c21',
	textColor: '#f5f5f7',
	cornerShape: 'squircle',
	borderRadius: INSTANCE_BORDER_RADIUS_DEFAULT,
	font: 'unbounded',
	customFont: null,
	monoFont: 'mono',
	customMonoFont: null,
	analyticsEnabled: true,
};

export const SyncResponseSchema = Type.Object({
	user: UserDTOSchema,
	quota: QuotaDTOSchema,
	uploads: Type.Array(UploadDTOSchema),
	serverTime: Type.String(),
	adminStats: Type.Union([SystemStatsSchema, Type.Null()]),
});
export type SyncResponse = Static<typeof SyncResponseSchema>;

export const ApiErrorSchema = Type.Object({
	error: Type.String(),
	message: Type.String(),
});
export type ApiError = Static<typeof ApiErrorSchema>;

/**
 * ShareX/XerahS .sxcu documents use PascalCase keys. Optional fields are omitted
 * for destinations that do not use them (text and URL uploaders have no thumbnail).
 */
export const SharexConfigSchema = Type.Object({
	Version: Type.String(),
	Name: Type.String(),
	DestinationType: Type.String(),
	RequestMethod: Type.String(),
	RequestURL: Type.String(),
	Headers: Type.Record(Type.String(), Type.String()),
	Body: Type.String(),
	ResponseType: Type.Optional(Type.String()),
	FileFormName: Type.Optional(Type.String()),
	Arguments: Type.Optional(Type.Record(Type.String(), Type.String())),
	Data: Type.Optional(Type.String()),
	URL: Type.String(),
	ThumbnailURL: Type.Optional(Type.String()),
	DeletionURL: Type.Optional(Type.String()),
	ErrorMessage: Type.String(),
});
export type SharexConfig = Static<typeof SharexConfigSchema>;

export const SharexResponseSchema = Type.Object({
	type: SharexTypeSchema,
	config: SharexConfigSchema,
	apiKeyPrefix: Type.String(),
});
export type SharexResponse = Static<typeof SharexResponseSchema>;

export const SharexRequestSchema = Type.Object({
	type: Type.Optional(SharexTypeSchema),
	folderId: Type.Optional(Type.String({ maxLength: 64 })),
});
export type SharexRequest = Static<typeof SharexRequestSchema>;

export const ApiKeyCreateResponseSchema = Type.Object({
	apiKey: ApiKeyDTOSchema,
	secret: Type.String(),
});
export type ApiKeyCreateResponse = Static<typeof ApiKeyCreateResponseSchema>;

export const SetupStatusSchema = Type.Object({
	needsSetup: Type.Boolean(),
});
export type SetupStatus = Static<typeof SetupStatusSchema>;

export const HealthResponseSchema = Type.Object({
	ok: Type.Boolean(),
	database: Type.Boolean(),
	uptimeSeconds: Type.Number(),
});
export type HealthResponse = Static<typeof HealthResponseSchema>;
