/** Shared constants used by the API and the SvelteKit client. */

export const APP_NAME = 'Kuva';
export const APP_TAGLINE = 'A quiet home for everything you share.';

export const SESSION_COOKIE_NAME = 'kuva_session';

export const USER_ROLES = ['admin', 'user'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const INVITATION_STATUSES = ['active', 'used', 'revoked'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const UPLOAD_STATUSES = ['processing', 'ready', 'failed', 'quarantined'] as const;
export type UploadStatus = (typeof UPLOAD_STATUSES)[number];

export const VIRUS_SCAN_STATUSES = ['unscanned', 'clean', 'infected'] as const;
export type VirusScanStatus = (typeof VIRUS_SCAN_STATUSES)[number];

export const UPLOAD_SOURCES = ['web', 'sharex', 'xerahs', 'api'] as const;
export type UploadSource = (typeof UPLOAD_SOURCES)[number];
export const UPLOAD_SOURCE_LABELS: Record<UploadSource, string> = {
	web: 'Web',
	sharex: 'ShareX',
	xerahs: 'XerahS',
	api: 'API',
};

/** Stable machine-readable reasons for processing failures. */
export const UPLOAD_FAILURE_CODES = [
	'processing_failed',
	'image_processing_failed',
	'file_processing_failed',
	'processing_timeout',
	'virus_detected',
] as const;
export type UploadFailureCode = (typeof UPLOAD_FAILURE_CODES)[number];
export const UPLOAD_FAILURE_CODE_LABELS: Record<UploadFailureCode, string> = {
	processing_failed: 'Processing failed',
	image_processing_failed: 'Image processing failed',
	file_processing_failed: 'File processing failed',
	processing_timeout: 'Processing timed out',
	virus_detected: 'Virus detected',
};

/** Lifecycle events recorded independently of the security audit log. */
export const UPLOAD_LIFECYCLE_EVENTS = [
	'created',
	'ready',
	'failed',
	'quarantined',
	'trashed',
	'restored',
	'rescanned',
	'retried',
	'released',
	'retention_expired',
	'reconciled',
] as const;
export type UploadLifecycleEvent = (typeof UPLOAD_LIFECYCLE_EVENTS)[number];
export const UPLOAD_LIFECYCLE_EVENT_LABELS: Record<UploadLifecycleEvent, string> = {
	created: 'Upload created',
	ready: 'Ready to share',
	failed: 'Processing failed',
	quarantined: 'Quarantined by scanner',
	trashed: 'Moved to trash',
	restored: 'Restored from trash',
	rescanned: 'Virus scan repeated',
	retried: 'Retained source reprocessed',
	released: 'Released after a clean scan',
	retention_expired: 'Retained source expired',
	reconciled: 'Reconciled by server',
};

/** Every upload destination Kuva can host. */
export const UPLOAD_KINDS = ['image', 'file', 'text', 'link'] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];

/** ShareX/XerahS custom uploader destination types, mapped to an upload kind. */
export const SHAREX_TYPES = ['image', 'file', 'text', 'url'] as const;
export type SharexType = (typeof SHAREX_TYPES)[number];

/** 5 GiB. */
export const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024;

/** 25 MiB. */
export const DEFAULT_MAX_FILE_SIZE = 25 * 1024 * 1024;

/** 1 MiB of text per paste. */
export const MAX_TEXT_BYTES = 1024 * 1024;

/** Chunk size for resumable browser uploads. */
export const RESUMABLE_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

/** Incomplete upload sessions are reclaimed after this window. */
export const RESUMABLE_UPLOAD_SESSION_TTL_MS = 24 * 60 * 60_000;

/** 2048 characters per shared URL. */
export const MAX_URL_LENGTH = 2048;

/** Lifetime download cap accepted for a single share. */
export const MAX_DOWNLOAD_LIMIT = 1_000_000;

/** Public instance origins fit well within this limit. */
export const PUBLIC_URL_MAX_LENGTH = 2048;

export const SHORT_ID_LENGTH = 7;
/** URL-safe, unambiguous alphabet (no 0/O, 1/I/l). */
export const SHORT_ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz';

export const ADMIN_CHANNEL = 'admin' as const;
export const USER_CHANNEL_PREFIX = 'user:' as const;

/** Font choices bundled with the app for instance branding. Only Unbounded and Space
 * Mono are shipped; the others rely on fonts already present on the reader's device. */
export const INSTANCE_FONTS = [
	{ id: 'unbounded', label: 'Unbounded', hint: 'Bundled display sans' },
	{ id: 'system', label: 'System Sans', hint: 'Native UI font' },
	{ id: 'mono', label: 'Space Mono', hint: 'Bundled monospace' },
	{ id: 'serif', label: 'Editorial Serif', hint: 'Classic reading serif' },
] as const;
/** `custom` uses a family imported from Fontsource and stored on this instance. */
export type InstanceFont = (typeof INSTANCE_FONTS)[number]['id'] | 'custom';

/** Independent choices for code, IDs and tabular details. */
export const INSTANCE_MONO_FONTS = [
	{ id: 'mono', label: 'Space Mono', hint: 'Bundled monospace' },
	{ id: 'systemMono', label: 'System Mono', hint: 'Native monospace' },
] as const;
/** `custom` uses a monospace family imported from Fontsource. */
export type InstanceMonoFont = (typeof INSTANCE_MONO_FONTS)[number]['id'] | 'custom';

/** Imported Fontsource fonts are downloaded once, then served from this instance. */
export const INSTANCE_FONT_MAX_BYTES = 1024 * 1024;
export const INSTANCE_FONT_ID_PATTERN = '^[a-z0-9][a-z0-9-]{0,63}$';
export const INSTANCE_FONT_WEIGHT_PATTERN = '^(?:[1-9]00)(?: [1-9]00)?$';
export const INSTANCE_FONT_VERSION_PATTERN = '^[a-f0-9]{16,64}$';

/** Uploaded instance logos are stored inline with the branding row. */
export const INSTANCE_LOGO_MAX_BYTES = 256 * 1024;
export const INSTANCE_LOGO_MAX_DATA_URL_LENGTH = 360_000;
export const INSTANCE_LOGO_TYPES = [
	'image/png',
	'image/jpeg',
	'image/webp',
	'image/gif',
	'image/avif',
	'image/svg+xml',
] as const;

/** Corner geometry for the instance's surfaces and controls. */
export const INSTANCE_CORNER_SHAPES = ['round', 'squircle'] as const;
export type InstanceCornerShape = (typeof INSTANCE_CORNER_SHAPES)[number];

/** Base corner radius in CSS pixels; the theme scales all radius tokens from it. */
export const INSTANCE_BORDER_RADIUS_MIN = 0;
export const INSTANCE_BORDER_RADIUS_MAX = 28;
export const INSTANCE_BORDER_RADIUS_DEFAULT = 14;

export const WS_PING_INTERVAL_MS = 30_000;
export const WS_PONG_TIMEOUT_MS = 75_000;
export const WS_MAX_MESSAGE_BYTES = 512;
export const WS_MAX_MESSAGES_PER_MINUTE = 30;

/** PostgreSQL NOTIFY payloads above ~8000 bytes are rejected by the backend. */
export const NOTIFY_PAYLOAD_LIMIT = 7_800;

export const THUMBNAIL_MAX_WIDTH = 640;
export const THUMBNAIL_MAX_HEIGHT = 480;

export const UPLOAD_PAGE_SIZE = 60;
export const MAX_UPLOAD_PAGE_SIZE = 200;
export const MAX_BULK_DELETE = 100;
export const MAX_API_KEYS_PER_USER = 25;
export const API_KEY_SCOPES = ['read', 'upload', 'delete'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
export const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, string> = {
	read: 'Read library',
	upload: 'Upload & rename',
	delete: 'Delete & empty trash',
};
export const TRASH_RETENTION_DAYS = 30;
/** Failed and quarantined source bytes are kept for this window so they can be retried safely. */
export const RETAINED_SOURCE_TTL_DAYS = 7;
export const MAX_TAGS_PER_UPLOAD = 12;
export const MAX_TAG_LENGTH = 24;
export const TWO_FACTOR_RECOVERY_CODE_COUNT = 8;
export const TWO_FACTOR_CHALLENGE_TTL_MS = 5 * 60_000;
export const TWO_FACTOR_MAX_ATTEMPTS = 5;
export const AUDIT_RETENTION_DAYS = 180;
export const MAX_AUDIT_PAGE_SIZE = 100;

export const AUDIT_ACTIONS = [
	'auth.login',
	'auth.login_failed',
	'auth.password_changed',
	'auth.2fa_enabled',
	'auth.2fa_disabled',
	'auth.2fa_reset',
	'auth.passkey_login',
	'auth.passkey_added',
	'auth.passkey_removed',
	'admin.user_created',
	'admin.user_updated',
	'admin.user_deleted',
	'admin.key_created',
	'api_key.created',
	'api_key.revoked',
	'invitation.created',
	'invitation.revoked',
	'instance.updated',
	'instance.storage_updated',
	'upload.quarantined',
	'upload.processing_failed',
	'admin.upload_rescanned',
	'admin.upload_retried',
	'admin.upload_trashed',
	'admin.upload_restored',
	'admin.upload_deleted',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
	'auth.login': 'Signed in',
	'auth.login_failed': 'Sign-in failed',
	'auth.password_changed': 'Password changed',
	'auth.2fa_enabled': 'Two-factor enabled',
	'auth.2fa_disabled': 'Two-factor disabled',
	'auth.2fa_reset': 'Two-factor reset by admin',
	'auth.passkey_login': 'Signed in with a passkey',
	'auth.passkey_added': 'Passkey added',
	'auth.passkey_removed': 'Passkey removed',
	'admin.user_created': 'User created',
	'admin.user_updated': 'User updated',
	'admin.user_deleted': 'User deleted',
	'admin.key_created': 'API key created for user',
	'api_key.created': 'API key created',
	'api_key.revoked': 'API key revoked',
	'invitation.created': 'Invitation created',
	'invitation.revoked': 'Invitation revoked',
	'instance.updated': 'Instance settings updated',
	'instance.storage_updated': 'Storage retention updated',
	'upload.quarantined': 'Upload quarantined by virus scan',
	'upload.processing_failed': 'Upload processing failed',
	'admin.upload_rescanned': 'Upload rescanned by admin',
	'admin.upload_retried': 'Retained upload reprocessed by admin',
	'admin.upload_trashed': 'Upload moved to trash by admin',
	'admin.upload_restored': 'Upload restored by admin',
	'admin.upload_deleted': 'Upload permanently deleted by admin',
};
