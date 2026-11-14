import {
	DEFAULT_INSTANCE_SETTINGS,
	DEFAULT_QUOTA_BYTES,
	TRASH_RETENTION_DAYS,
	uuidv7,
	type ApiKeyScope,
	type InstanceSettingsDTO,
} from '@kuva/shared';
import { relations, sql } from 'drizzle-orm';
import {
	bigint,
	boolean,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

export const userRole = pgEnum('user_role', ['admin', 'user']);
export const uploadStatus = pgEnum('upload_status', [
	'processing',
	'ready',
	'failed',
	'quarantined',
]);
export const virusScanStatus = pgEnum('virus_scan_status', ['unscanned', 'clean', 'infected']);
export const uploadSource = pgEnum('upload_source', ['web', 'sharex', 'xerahs', 'api']);
export const uploadKind = pgEnum('upload_kind', ['image', 'file', 'text', 'link']);

const id = () =>
	uuid('id')
		.primaryKey()
		.$defaultFn(() => uuidv7());

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable(
	'users',
	{
		id: id(),
		username: varchar('username', { length: 32 }).notNull().unique(),
		passwordHash: text('password_hash').notNull(),
		role: userRole('role').notNull().default('user'),
		quotaBytes: bigint('quota_bytes', { mode: 'number' }).notNull().default(DEFAULT_QUOTA_BYTES),
		storageUsedBytes: bigint('storage_used_bytes', { mode: 'number' }).notNull().default(0),
		disabled: boolean('disabled').notNull().default(false),
		mustChangePassword: boolean('must_change_password').notNull().default(false),
		twoFactorSecret: text('two_factor_secret'),
		twoFactorEnabledAt: timestamp('two_factor_enabled_at', { withTimezone: true }),
		twoFactorLastUsedCounter: integer('two_factor_last_used_counter'),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(table) => [index('users_created_at_idx').on(table.createdAt)],
);

export const twoFactorRecoveryCodes = pgTable(
	'two_factor_recovery_codes',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		codeHash: text('code_hash').notNull(),
		usedAt: timestamp('used_at', { withTimezone: true }),
		createdAt: createdAt(),
	},
	(table) => [
		uniqueIndex('two_factor_recovery_codes_hash_idx').on(table.codeHash),
		index('two_factor_recovery_codes_user_idx').on(table.userId),
	],
);

export const passkeys = pgTable(
	'passkeys',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		credentialId: text('credential_id').notNull(),
		publicKey: text('public_key').notNull(),
		counter: bigint('counter', { mode: 'number' }).notNull().default(0),
		transports: text('transports')
			.array()
			.notNull()
			.default(sql`'{}'::text[]`),
		deviceType: varchar('device_type', { length: 32 }).notNull().default('singleDevice'),
		backedUp: boolean('backed_up').notNull().default(false),
		name: varchar('name', { length: 64 }).notNull().default('Passkey'),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		createdAt: createdAt(),
	},
	(table) => [
		uniqueIndex('passkeys_credential_id_idx').on(table.credentialId),
		index('passkeys_user_id_idx').on(table.userId),
	],
);

export const passkeyChallenges = pgTable(
	'passkey_challenges',
	{
		id: id(),
		userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
		flowHash: text('flow_hash').notNull(),
		challenge: text('challenge').notNull(),
		kind: varchar('kind', { length: 16 }).notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		consumedAt: timestamp('consumed_at', { withTimezone: true }),
		createdAt: createdAt(),
	},
	(table) => [
		uniqueIndex('passkey_challenges_flow_idx').on(table.flowHash),
		index('passkey_challenges_expiry_idx').on(table.expiresAt),
		index('passkey_challenges_user_idx').on(table.userId),
	],
);

export const twoFactorChallenges = pgTable(
	'two_factor_challenges',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		attempts: integer('attempts').notNull().default(0),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		consumedAt: timestamp('consumed_at', { withTimezone: true }),
		createdAt: createdAt(),
	},
	(table) => [
		uniqueIndex('two_factor_challenges_token_idx').on(table.tokenHash),
		index('two_factor_challenges_expiry_idx').on(table.expiresAt),
		index('two_factor_challenges_user_idx').on(table.userId),
	],
);

export const auditEvents = pgTable(
	'audit_events',
	{
		id: id(),
		actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
		actorUsername: varchar('actor_username', { length: 64 }),
		action: varchar('action', { length: 64 }).notNull(),
		targetType: varchar('target_type', { length: 32 }),
		targetId: varchar('target_id', { length: 128 }),
		targetLabel: varchar('target_label', { length: 180 }),
		ip: text('ip'),
		metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),
		createdAt: createdAt(),
	},
	(table) => [
		index('audit_events_created_at_idx').on(table.createdAt),
		index('audit_events_action_idx').on(table.action),
		index('audit_events_actor_idx').on(table.actorUserId),
		index('audit_events_target_idx').on(table.targetId),
	],
);

export const sessions = pgTable(
	'sessions',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		userAgent: text('user_agent'),
		ip: text('ip'),
		createdAt: createdAt(),
		lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
	},
	(table) => [
		uniqueIndex('sessions_token_hash_idx').on(table.tokenHash),
		index('sessions_user_id_idx').on(table.userId),
		index('sessions_expires_at_idx').on(table.expiresAt),
	],
);

export const apiKeys = pgTable(
	'api_keys',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		name: varchar('name', { length: 64 }).notNull().default('API key'),
		keyHash: text('key_hash').notNull(),
		prefix: varchar('prefix', { length: 16 }).notNull(),
		scopes: jsonb('scopes').$type<ApiKeyScope[]>().notNull().default(['read', 'upload', 'delete']),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		createdAt: createdAt(),
	},
	(table) => [
		uniqueIndex('api_keys_key_hash_idx').on(table.keyHash),
		index('api_keys_user_id_idx').on(table.userId),
	],
);

/** One public folder link; folders form a user-owned tree via parentId. */
export const folders = pgTable(
	'folders',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		parentId: uuid('parent_id').references((): AnyPgColumn => folders.id, {
			onDelete: 'cascade',
		}),
		name: varchar('name', { length: 180 }).notNull(),
		shortId: varchar('short_id', { length: 12 }).notNull(),
		favorite: boolean('favorite').notNull().default(false),
		shareEnabled: boolean('share_enabled').notNull().default(true),
		passwordHash: text('password_hash'),
		passwordSalt: text('password_salt'),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(table) => [
		uniqueIndex('folders_short_id_idx').on(table.shortId),
		index('folders_user_parent_idx').on(table.userId, table.parentId),
		index('folders_user_name_idx').on(table.userId, table.name),
	],
);

export const uploads = pgTable(
	'uploads',
	{
		id: id(),
		shortId: varchar('short_id', { length: 12 }).notNull(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		folderId: uuid('folder_id').references(() => folders.id, { onDelete: 'set null' }),
		kind: uploadKind('kind').notNull().default('image'),
		favorite: boolean('favorite').notNull().default(false),
		name: varchar('name', { length: 180 }).notNull(),
		originalName: varchar('original_name', { length: 255 }).notNull(),
		mimeType: varchar('mime_type', { length: 80 }).notNull(),
		extension: varchar('extension', { length: 16 }).notNull(),
		sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
		width: integer('width'),
		height: integer('height'),
		thumbWidth: integer('thumb_width'),
		thumbHeight: integer('thumb_height'),
		textContent: text('text_content'),
		targetUrl: text('target_url'),
		views: bigint('views', { mode: 'number' }).notNull().default(0),
		downloads: bigint('downloads', { mode: 'number' }).notNull().default(0),
		lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true }),
		lastReferrer: varchar('last_referrer', { length: 255 }),
		maxDownloads: integer('max_downloads'),
		tags: text('tags')
			.array()
			.notNull()
			.default(sql`'{}'::text[]`),
		previewDisabled: boolean('preview_disabled').notNull().default(false),
		shareDisabled: boolean('share_disabled').notNull().default(false),
		status: uploadStatus('status').notNull().default('processing'),
		scanStatus: virusScanStatus('scan_status').notNull().default('unscanned'),
		statusReason: text('status_reason'),
		failureCode: varchar('failure_code', { length: 48 }),
		/** Set only while failed/quarantined source bytes are recoverable by an admin. */
		retainedUntil: timestamp('retained_until', { withTimezone: true }),
		source: uploadSource('source').notNull().default('api'),
		deleteTokenHash: text('delete_token_hash').notNull(),
		passwordHash: text('password_hash'),
		passwordSalt: text('password_salt'),
		protectedPayload: text('protected_payload'),
		deleteOnRead: boolean('delete_on_read').notNull().default(false),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		deletedAt: timestamp('deleted_at', { withTimezone: true }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(table) => [
		uniqueIndex('uploads_short_id_idx').on(table.shortId),
		index('uploads_user_id_idx').on(table.userId),
		index('uploads_user_folder_idx').on(table.userId, table.folderId),
		index('uploads_user_created_idx').on(table.userId, table.createdAt),
		index('uploads_created_at_idx').on(table.createdAt),
		index('uploads_status_idx').on(table.status),
		index('uploads_status_updated_idx').on(table.status, table.updatedAt),
		index('uploads_status_created_idx').on(table.status, table.createdAt),
		index('uploads_retained_until_idx').on(table.retainedUntil),
		index('uploads_kind_idx').on(table.kind),
		index('uploads_expires_at_idx').on(table.expiresAt),
		index('uploads_user_deleted_idx').on(table.userId, table.deletedAt),
		index('uploads_tags_idx').using('gin', table.tags),
	],
);

/**
 * Short-lived delete markers for uploads whose rows are gone. They deliberately
 * have no foreign keys: a tombstone must outlive the upload row and, for account
 * deletion, the owner so the reconciler can replay a missed delete event. Rows
 * are bounded by `expires_at` and the configured cleanup row cap.
 */
export const uploadDeletionTombstones = pgTable(
	'upload_deletion_tombstones',
	{
		uploadId: uuid('upload_id').primaryKey(),
		shortId: varchar('short_id', { length: 12 }).notNull(),
		/** Routing hint only; intentionally not a foreign key to users. */
		ownerUserId: uuid('owner_user_id'),
		createdAt: createdAt(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		replayedAt: timestamp('replayed_at', { withTimezone: true }),
		/** Short lease claimed by one reconciler so replicas do not replay the same batch. */
		claimedUntil: timestamp('claimed_until', { withTimezone: true }),
		claimId: varchar('claim_id', { length: 128 }),
	},
	(table) => [
		index('upload_deletion_tombstones_expires_at_idx').on(table.expiresAt),
		index('upload_deletion_tombstones_pending_idx').on(
			table.replayedAt,
			table.claimedUntil,
			table.createdAt,
		),
	],
);

/**
 * Durable retry queue for the filesystem side of permanent upload deletion.
 * The upload row and tombstone are removed in one transaction, but unlink is a
 * separate effect; this queue survives a crash or transient storage failure.
 */
export const uploadFileDeletions = pgTable(
	'upload_file_deletions',
	{
		uploadId: uuid('upload_id').primaryKey(),
		shortId: varchar('short_id', { length: 12 }).notNull(),
		extension: varchar('extension', { length: 16 }).notNull(),
		createdAt: createdAt(),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
		lastError: text('last_error'),
	},
	(table) => [index('upload_file_deletions_next_attempt_idx').on(table.nextAttemptAt)],
);

/** Append-only lifecycle history for an upload, independent of the admin audit log. */
export const uploadEvents = pgTable(
	'upload_events',
	{
		id: id(),
		uploadId: uuid('upload_id')
			.notNull()
			.references(() => uploads.id, { onDelete: 'cascade' }),
		event: varchar('event', { length: 32 }).notNull(),
		status: uploadStatus('status').notNull(),
		scanStatus: virusScanStatus('scan_status').notNull(),
		failureCode: varchar('failure_code', { length: 48 }),
		reason: text('reason'),
		actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
		createdAt: createdAt(),
	},
	(table) => [index('upload_events_upload_created_idx').on(table.uploadId, table.createdAt)],
);

/** Resumable browser uploads write chunks here before becoming an upload row. */
export const uploadSessions = pgTable(
	'upload_sessions',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		folderId: uuid('folder_id').references(() => folders.id, { onDelete: 'set null' }),
		kind: varchar('kind', { length: 8 }).notNull(),
		originalName: varchar('original_name', { length: 255 }).notNull(),
		mimeType: varchar('mime_type', { length: 80 }).notNull(),
		extension: varchar('extension', { length: 16 }).notNull(),
		sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
		offsetBytes: bigint('offset_bytes', { mode: 'number' }).notNull().default(0),
		source: uploadSource('source').notNull().default('web'),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		completedAt: timestamp('completed_at', { withTimezone: true }),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(table) => [
		index('upload_sessions_user_idx').on(table.userId),
		index('upload_sessions_expiry_idx').on(table.expiresAt),
	],
);

/** A single row (id = 1) holds the owner's instance branding and public address. */
export const instanceSettings = pgTable('instance_settings', {
	id: integer('id').primaryKey().default(1),
	name: varchar('name', { length: 64 }).notNull().default(DEFAULT_INSTANCE_SETTINGS.name),
	headline: varchar('headline', { length: 80 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.headline),
	headlineAccent: varchar('headline_accent', { length: 80 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.headlineAccent),
	description: text('description').notNull().default(DEFAULT_INSTANCE_SETTINGS.description),
	footerText: varchar('footer_text', { length: 160 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.footerText),
	accentColor: varchar('accent_color', { length: 7 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.accentColor),
	backgroundColor: varchar('background_color', { length: 7 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.backgroundColor),
	surfaceColor: varchar('surface_color', { length: 7 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.surfaceColor),
	textColor: varchar('text_color', { length: 7 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.textColor),
	cornerShape: varchar('corner_shape', { length: 16 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.cornerShape),
	borderRadius: integer('border_radius').notNull().default(DEFAULT_INSTANCE_SETTINGS.borderRadius),
	font: varchar('font', { length: 24 }).notNull().default(DEFAULT_INSTANCE_SETTINGS.font),
	customFont: jsonb('custom_font').$type<InstanceSettingsDTO['customFont']>(),
	monoFont: varchar('mono_font', { length: 24 })
		.notNull()
		.default(DEFAULT_INSTANCE_SETTINGS.monoFont),
	customMonoFont: jsonb('custom_mono_font').$type<InstanceSettingsDTO['customMonoFont']>(),
	analyticsEnabled: boolean('analytics_enabled').notNull().default(true),
	logo: text('logo'),
	trashRetentionDays: integer('trash_retention_days').notNull().default(TRASH_RETENTION_DAYS),
	// Null falls back to BASE_URL so existing deployments keep working.
	publicUrl: text('public_url'),
	updatedAt: updatedAt(),
});

/** One hashed visitor per share and network fingerprint; raw addresses are never stored. */
export const uploadVisitors = pgTable(
	'upload_visitors',
	{
		id: id(),
		uploadId: uuid('upload_id')
			.notNull()
			.references(() => uploads.id, { onDelete: 'cascade' }),
		visitorHash: varchar('visitor_hash', { length: 64 }).notNull(),
		firstSeenAt: createdAt(),
		lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(table) => [
		uniqueIndex('upload_visitors_upload_visitor_idx').on(table.uploadId, table.visitorHash),
		index('upload_visitors_upload_idx').on(table.uploadId),
	],
);

/** A single-row table for the owner-authored public home page. */
export const instancePages = pgTable('instance_pages', {
	id: varchar('id', { length: 32 }).primaryKey().default('home'),
	source: text('source').notNull(),
	html: text('html').notNull(),
	updatedAt: updatedAt(),
});

export const usersRelations = relations(users, ({ many }) => ({
	sessions: many(sessions),
	apiKeys: many(apiKeys),
	passkeys: many(passkeys),
	uploads: many(uploads),
	uploadSessions: many(uploadSessions),
	folders: many(folders),
}));

export const foldersRelations = relations(folders, ({ one, many }) => ({
	user: one(users, { fields: [folders.userId], references: [users.id] }),
	parent: one(folders, {
		fields: [folders.parentId],
		references: [folders.id],
		relationName: 'folder_parent',
	}),
	children: many(folders, { relationName: 'folder_parent' }),
	uploads: many(uploads),
}));

export const passkeysRelations = relations(passkeys, ({ one }) => ({
	user: one(users, { fields: [passkeys.userId], references: [users.id] }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
	user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
	user: one(users, { fields: [apiKeys.userId], references: [users.id] }),
}));

export const uploadsRelations = relations(uploads, ({ one, many }) => ({
	user: one(users, { fields: [uploads.userId], references: [users.id] }),
	folder: one(folders, { fields: [uploads.folderId], references: [folders.id] }),
	visitors: many(uploadVisitors),
	events: many(uploadEvents),
}));

export const uploadEventsRelations = relations(uploadEvents, ({ one }) => ({
	upload: one(uploads, { fields: [uploadEvents.uploadId], references: [uploads.id] }),
	actor: one(users, { fields: [uploadEvents.actorUserId], references: [users.id] }),
}));

export const uploadVisitorsRelations = relations(uploadVisitors, ({ one }) => ({
	upload: one(uploads, { fields: [uploadVisitors.uploadId], references: [uploads.id] }),
}));

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
export type TwoFactorRecoveryCodeRow = typeof twoFactorRecoveryCodes.$inferSelect;
export type TwoFactorChallengeRow = typeof twoFactorChallenges.$inferSelect;
export type PasskeyRow = typeof passkeys.$inferSelect;
export type AuditEventRow = typeof auditEvents.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type ApiKeyRow = typeof apiKeys.$inferSelect;
export type UploadRow = typeof uploads.$inferSelect;
export type NewUploadRow = typeof uploads.$inferInsert;
export type UploadEventRow = typeof uploadEvents.$inferSelect;
export type NewUploadEventRow = typeof uploadEvents.$inferInsert;
export type UploadDeletionTombstoneRow = typeof uploadDeletionTombstones.$inferSelect;
export type NewUploadDeletionTombstoneRow = typeof uploadDeletionTombstones.$inferInsert;
export type UploadFileDeletionRow = typeof uploadFileDeletions.$inferSelect;
export type NewUploadFileDeletionRow = typeof uploadFileDeletions.$inferInsert;
export type FolderRow = typeof folders.$inferSelect;
export type NewFolderRow = typeof folders.$inferInsert;
export type UploadSessionRow = typeof uploadSessions.$inferSelect;
export type UploadVisitorRow = typeof uploadVisitors.$inferSelect;
export type InstanceSettingsRow = typeof instanceSettings.$inferSelect;
export type NewInstanceSettingsRow = typeof instanceSettings.$inferInsert;
export type InstancePageRow = typeof instancePages.$inferSelect;
export type NewInstancePageRow = typeof instancePages.$inferInsert;
