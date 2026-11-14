import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { ADMIN_CHANNEL, USER_CHANNEL_PREFIX } from './constants.ts';
import {
	AdminUserDTOSchema,
	ApiKeyDTOSchema,
	InvitationDTOSchema,
	QuotaDTOSchema,
	StorageSmartHealthSchema,
	SystemStatsSchema,
	UploadDTOSchema,
} from './types.ts';

/**
 * Every realtime event is a discriminated union member with a typed payload.
 * Both the API and the web client import these definitions, so adding an event
 * without handling it on the client is a compile error where it matters.
 */

const envelope = <TType extends string, TPayload extends ReturnType<typeof Type.Object>>(
	type: TType,
	payload: TPayload,
) =>
	Type.Object({
		type: Type.Literal(type),
		payload,
		at: Type.Number(),
	});

const uploadPayload = Type.Object({ upload: UploadDTOSchema });
const quotaPayload = Type.Object({ quota: QuotaDTOSchema });
const adminUserPayload = Type.Object({ user: AdminUserDTOSchema });
const invitationPayload = Type.Object({ invitation: InvitationDTOSchema });

export const REALTIME_EVENT_SCHEMAS = {
	'upload.created': envelope('upload.created', uploadPayload),
	'upload.updated': envelope('upload.updated', uploadPayload),
	'upload.deleted': envelope(
		'upload.deleted',
		Type.Object({ id: Type.String(), shortId: Type.String() }),
	),
	'upload.trashed': envelope('upload.trashed', uploadPayload),
	'upload.restored': envelope('upload.restored', uploadPayload),
	'upload.processing': envelope('upload.processing', uploadPayload),
	'upload.processed': envelope('upload.processed', uploadPayload),
	'upload.views': envelope(
		'upload.views',
		Type.Object({ id: Type.String(), views: Type.Number() }),
	),
	'upload.quarantined': envelope(
		'upload.quarantined',
		Type.Object({ upload: UploadDTOSchema, reason: Type.String(), username: Type.String() }),
	),
	'upload.failed': envelope(
		'upload.failed',
		Type.Object({
			id: Type.String(),
			statusReason: Type.String(),
			updatedAt: Type.String(),
			status: Type.Literal('failed'),
			failureCode: Type.Union([Type.String(), Type.Null()]),
			upload: Type.Optional(UploadDTOSchema),
		}),
	),
	'quota.updated': envelope('quota.updated', quotaPayload),
	'apikey.created': envelope('apikey.created', Type.Object({ apiKey: ApiKeyDTOSchema })),
	'apikey.revoked': envelope('apikey.revoked', Type.Object({ id: Type.String() })),
	'session.revoked': envelope('session.revoked', Type.Object({ sessionId: Type.String() })),
	'user.created': envelope('user.created', adminUserPayload),
	'user.updated': envelope('user.updated', adminUserPayload),
	'user.deleted': envelope(
		'user.deleted',
		Type.Object({ id: Type.String(), username: Type.String() }),
	),
	'invitation.created': envelope('invitation.created', invitationPayload),
	'invitation.revoked': envelope('invitation.revoked', invitationPayload),
	'system.stats': envelope('system.stats', Type.Object({ stats: SystemStatsSchema })),
	'system.smart': envelope('system.smart', Type.Object({ smart: StorageSmartHealthSchema })),
} as const;

export const RealtimeEventSchema = Type.Union([
	REALTIME_EVENT_SCHEMAS['upload.created'],
	REALTIME_EVENT_SCHEMAS['upload.updated'],
	REALTIME_EVENT_SCHEMAS['upload.deleted'],
	REALTIME_EVENT_SCHEMAS['upload.trashed'],
	REALTIME_EVENT_SCHEMAS['upload.restored'],
	REALTIME_EVENT_SCHEMAS['upload.processing'],
	REALTIME_EVENT_SCHEMAS['upload.processed'],
	REALTIME_EVENT_SCHEMAS['upload.views'],
	REALTIME_EVENT_SCHEMAS['upload.quarantined'],
	REALTIME_EVENT_SCHEMAS['upload.failed'],
	REALTIME_EVENT_SCHEMAS['quota.updated'],
	REALTIME_EVENT_SCHEMAS['apikey.created'],
	REALTIME_EVENT_SCHEMAS['apikey.revoked'],
	REALTIME_EVENT_SCHEMAS['session.revoked'],
	REALTIME_EVENT_SCHEMAS['user.created'],
	REALTIME_EVENT_SCHEMAS['user.updated'],
	REALTIME_EVENT_SCHEMAS['user.deleted'],
	REALTIME_EVENT_SCHEMAS['invitation.created'],
	REALTIME_EVENT_SCHEMAS['invitation.revoked'],
	REALTIME_EVENT_SCHEMAS['system.stats'],
	REALTIME_EVENT_SCHEMAS['system.smart'],
]);

export type RealtimeEvent = Static<typeof RealtimeEventSchema>;
export type RealtimeEventType = keyof typeof REALTIME_EVENT_SCHEMAS;
export type RealtimeEventOf<T extends RealtimeEventType> = Extract<RealtimeEvent, { type: T }>;
export type RealtimeEventPayload<T extends RealtimeEventType> = RealtimeEventOf<T>['payload'];

export const REALTIME_EVENT_TYPES = Object.keys(REALTIME_EVENT_SCHEMAS) as RealtimeEventType[];

/** Create a correctly typed event with a fresh timestamp. */
export function createEvent<T extends RealtimeEventType>(
	type: T,
	payload: RealtimeEventPayload<T>,
): RealtimeEventOf<T> {
	return { type, payload, at: Date.now() } as RealtimeEventOf<T>;
}

/** Runtime guard used at the client and server boundary. */
export function isRealtimeEvent(value: unknown): value is RealtimeEvent {
	return Value.Check(RealtimeEventSchema, value);
}

/** Messages a browser may send. The socket is server-to-client; only heartbeat replies are allowed. */
export const ClientSocketMessageSchema = Type.Union([
	Type.Object({ type: Type.Literal('pong') }),
	Type.Object({ type: Type.Literal('ping') }),
]);
export type ClientSocketMessage = Static<typeof ClientSocketMessageSchema>;

export const ServerHeartbeatSchema = Type.Object({
	type: Type.Literal('ping'),
	at: Type.Number(),
});
export type ServerHeartbeat = Static<typeof ServerHeartbeatSchema>;

export const ServerPongSchema = Type.Object({
	type: Type.Literal('pong'),
	at: Type.Number(),
});
export type ServerPong = Static<typeof ServerPongSchema>;

export type ServerSocketMessage = RealtimeEvent | ServerHeartbeat | ServerPong;

export function isServerHeartbeat(value: unknown): value is ServerHeartbeat {
	return (
		typeof value === 'object' &&
		value !== null &&
		'type' in value &&
		value.type === 'ping' &&
		'at' in value &&
		typeof value.at === 'number'
	);
}

export function isServerPong(value: unknown): value is ServerPong {
	return (
		typeof value === 'object' &&
		value !== null &&
		'type' in value &&
		value.type === 'pong' &&
		'at' in value &&
		typeof value.at === 'number'
	);
}

export type RealtimeChannel = `user:${string}` | typeof ADMIN_CHANNEL;

export function userChannel(userId: string): RealtimeChannel {
	return `${USER_CHANNEL_PREFIX}${userId}`;
}

export function isAdminChannel(channel: string): channel is typeof ADMIN_CHANNEL {
	return channel === ADMIN_CHANNEL;
}

export interface NotifyEnvelope {
	source: string;
	topics: RealtimeChannel[];
	event: RealtimeEvent;
}
