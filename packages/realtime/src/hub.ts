import {
	ADMIN_CHANNEL,
	WS_MAX_MESSAGES_PER_MINUTE,
	WS_PING_INTERVAL_MS,
	WS_PONG_TIMEOUT_MS,
	userChannel,
	type NotifyEnvelope,
	type RealtimeChannel,
	type RealtimeEvent,
} from '@kuva/shared';

export interface RealtimeSocket {
	send(data: string): unknown;
	close(code?: number, reason?: string): unknown;
}

export interface ConnectionInfo {
	socket: RealtimeSocket;
	userId: string;
	sessionId: string;
	isAdmin: boolean;
	lastPongAt: number;
	connectedAt: number;
	messageTimestamps: number[];
}

interface PublishServer {
	publish(topic: string, data: string): unknown;
}

interface NotifyPublisher {
	publish(envelope: NotifyEnvelope): Promise<void>;
}

/**
 * Owns local WebSocket subscriptions via Bun's native pub/sub and mirrors
 * published events through PostgreSQL LISTEN/NOTIFY for other API replicas.
 */
export class RealtimeHub {
	private server: PublishServer | null = null;
	private bridge: NotifyPublisher | null = null;
	private readonly connections = new Map<object, ConnectionInfo>();
	private heartbeat: ReturnType<typeof setInterval> | null = null;
	private onConnectionChange: (() => void) | null = null;
	readonly instanceId: string;

	constructor(instanceId: string) {
		this.instanceId = instanceId;
	}

	attachServer(server: PublishServer): void {
		this.server = server;
	}

	setBridge(bridge: NotifyPublisher): void {
		this.bridge = bridge;
	}

	startHeartbeat(): void {
		if (this.heartbeat) return;
		this.heartbeat = setInterval(() => this.sweepConnections(), WS_PING_INTERVAL_MS);
		this.heartbeat.unref?.();
	}

	onConnectionsChanged(handler: () => void): void {
		this.onConnectionChange = handler;
	}

	addConnection(
		connection: Omit<ConnectionInfo, 'lastPongAt' | 'connectedAt' | 'messageTimestamps'>,
	): void {
		const now = Date.now();
		this.connections.set(this.keyOf(connection.socket), {
			...connection,
			lastPongAt: now,
			connectedAt: now,
			messageTimestamps: [],
		});
		this.onConnectionChange?.();
	}

	removeConnection(socket: RealtimeSocket): void {
		if (this.connections.delete(this.keyOf(socket))) this.onConnectionChange?.();
	}

	touch(socket: RealtimeSocket, heartbeat = false): void {
		const connection = this.connections.get(this.keyOf(socket));
		if (!connection) return;
		if (heartbeat) connection.lastPongAt = Date.now();
	}

	/** Returns true when the message budget is exhausted. */
	registerMessage(socket: RealtimeSocket): boolean {
		const connection = this.connections.get(this.keyOf(socket));
		if (!connection) return false;
		const now = Date.now();
		connection.messageTimestamps = connection.messageTimestamps.filter(
			(timestamp) => now - timestamp < 60_000,
		);
		connection.messageTimestamps.push(now);
		return connection.messageTimestamps.length > WS_MAX_MESSAGES_PER_MINUTE;
	}

	activeConnections(): number {
		return this.connections.size;
	}

	adminConnections(): number {
		let count = 0;
		for (const connection of this.connections.values()) {
			if (connection.isAdmin) count += 1;
		}
		return count;
	}

	/** Returns false when either local delivery or cross-instance fanout failed. */
	async publishToUser(userId: string, event: RealtimeEvent): Promise<boolean> {
		return this.publish(event, [userChannel(userId)]);
	}

	/** Returns false when either local delivery or cross-instance fanout failed. */
	async publishToAdmins(event: RealtimeEvent): Promise<boolean> {
		return this.publish(event, [ADMIN_CHANNEL]);
	}

	async publish(event: RealtimeEvent, topics: RealtimeChannel[]): Promise<boolean> {
		if (topics.length === 0) return true;
		const local = this.deliverLocal(event, topics);
		if (!this.bridge) return local;
		try {
			await this.bridge.publish({ source: this.instanceId, topics, event });
			return local;
		} catch (error) {
			console.error('[kuva] realtime fanout failed', error);
			return false;
		}
	}

	/** Deliver to sockets on this instance only (used by the LISTEN bridge too). */
	deliverLocal(event: RealtimeEvent, topics: RealtimeChannel[]): boolean {
		if (!this.server) return true;
		const data = JSON.stringify(event);
		let delivered = true;
		for (const topic of topics) {
			try {
				this.server.publish(topic, data);
			} catch (error) {
				delivered = false;
				console.error('[kuva] failed to publish to local channel', topic, error);
			}
		}
		return delivered;
	}

	disconnectSession(sessionId: string): void {
		for (const connection of this.connections.values()) {
			if (connection.sessionId === sessionId) {
				this.safeClose(connection.socket, 4001, 'Session revoked');
			}
		}
	}

	disconnectUser(userId: string): void {
		for (const connection of this.connections.values()) {
			if (connection.userId === userId) {
				this.safeClose(connection.socket, 4001, 'Signed out');
			}
		}
	}

	/**
	 * Elysia's Bun adapter creates a fresh ElysiaWS wrapper for every event
	 * (open, message, close), so wrapper identity is not stable. Bun's raw
	 * socket, exposed as `raw`, stays the same for the lifetime of a connection.
	 */
	private keyOf(socket: RealtimeSocket): object {
		const raw = (socket as { raw?: unknown }).raw;
		return typeof raw === 'object' && raw !== null ? raw : socket;
	}

	private safeClose(socket: RealtimeSocket, code: number, reason: string): void {
		try {
			socket.close(code, reason);
		} catch {
			// Already closed.
		}
		this.removeConnection(socket);
	}

	private sweepConnections(): void {
		const now = Date.now();
		for (const connection of this.connections.values()) {
			if (now - connection.lastPongAt > WS_PONG_TIMEOUT_MS) {
				this.safeClose(connection.socket, 4002, 'Heartbeat timeout');
				continue;
			}
			try {
				connection.socket.send(JSON.stringify({ type: 'ping', at: now }));
			} catch {
				this.removeConnection(connection.socket);
			}
		}
	}

	stop(): void {
		if (this.heartbeat) clearInterval(this.heartbeat);
		this.heartbeat = null;
		for (const connection of this.connections.values()) {
			this.safeClose(connection.socket, 1001, 'Server shutting down');
		}
		this.connections.clear();
	}
}
