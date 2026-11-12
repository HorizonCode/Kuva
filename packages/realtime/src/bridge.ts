import {
	NOTIFY_PAYLOAD_LIMIT,
	isRealtimeEvent,
	type NotifyEnvelope,
	type RealtimeChannel,
	type RealtimeEvent,
} from '@kuva/shared';
import postgres from 'postgres';

type Listener = (topics: RealtimeChannel[], event: RealtimeEvent) => void;

export interface NotifyBridgeOptions {
	databaseUrl: string;
	channel: string;
}

function isTopic(value: unknown): value is RealtimeChannel {
	return typeof value === 'string' && (value === 'admin' || value.startsWith('user:'));
}

function parseEnvelope(raw: string): NotifyEnvelope | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null) return null;
	if (!('source' in parsed) || typeof parsed.source !== 'string') return null;
	if (!('topics' in parsed) || !Array.isArray(parsed.topics)) return null;
	if (!('event' in parsed) || !isRealtimeEvent(parsed.event)) return null;
	const topics = parsed.topics.filter(isTopic);
	if (topics.length === 0) return null;
	return { source: parsed.source, topics, event: parsed.event };
}

/**
 * A dedicated, long-lived connection performs LISTEN. A second single
 * connection issues NOTIFY so listener backpressure can never block API writes.
 */
export class NotifyBridge {
	private listener: ReturnType<typeof postgres> | null = null;
	private notifier: ReturnType<typeof postgres> | null = null;
	private started = false;
	private stopped = false;

	constructor(
		private readonly onRemoteEvent: Listener,
		private readonly instanceId: string,
		private readonly options: NotifyBridgeOptions,
	) {}

	async start(): Promise<void> {
		if (this.started || this.stopped) return;
		this.started = true;
		this.listener = postgres(this.options.databaseUrl, {
			max: 1,
			idle_timeout: 0,
			connect_timeout: 10,
			onnotice: () => undefined,
		});
		await this.listener.listen(this.options.channel, (payload) => {
			const envelope = parseEnvelope(payload);
			if (!envelope || envelope.source === this.instanceId) return;
			this.onRemoteEvent(envelope.topics, envelope.event);
		});
		console.log(`[kuva] listening for realtime events on "${this.options.channel}"`);
	}

	async publish(envelope: NotifyEnvelope): Promise<void> {
		if (this.stopped) return;
		const payload = JSON.stringify(envelope);
		const size = Buffer.byteLength(payload, 'utf8');
		if (size > NOTIFY_PAYLOAD_LIMIT) {
			console.error(
				`[kuva] realtime payload for ${envelope.event.type} is ${size} bytes; refusing to NOTIFY (limit ${NOTIFY_PAYLOAD_LIMIT}).`,
			);
			return;
		}

		this.notifier ??= postgres(this.options.databaseUrl, {
			max: 1,
			idle_timeout: 30,
			connect_timeout: 10,
			onnotice: () => undefined,
		});

		await this.notifier`select pg_notify(${this.options.channel}, ${payload})`;
	}

	async stop(): Promise<void> {
		this.stopped = true;
		const closers = [this.listener, this.notifier]
			.filter((client): client is ReturnType<typeof postgres> => client !== null)
			.map((client) => client.end({ timeout: 5 }).catch(() => undefined));
		await Promise.all(closers);
		this.listener = null;
		this.notifier = null;
	}
}
