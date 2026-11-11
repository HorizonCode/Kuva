import type { RealtimeEvent } from '@kuva/shared';
import { isRealtimeEvent, isServerHeartbeat, isServerPong } from '@kuva/shared';
import { SvelteSet } from 'svelte/reactivity';
import { getApi } from '../api';
import { normalizeRealtimeMessage } from './normalize';

export type ConnectionStatus = 'connected' | 'reconnecting' | 'offline';

type RealtimeListener = (event: RealtimeEvent) => void;
type ReconnectListener = () => void;

function openSocket() {
	return getApi().api.ws.subscribe();
}

type Socket = ReturnType<typeof openSocket>;

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 15_000;
const CLIENT_PING_MS = 25_000;

export class RealtimeClient {
	status = $state<ConnectionStatus>('offline');
	lastEventAt = $state(0);

	private socket: Socket | null = null;
	private started = false;
	private hadConnection = false;
	private attempt = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private pingTimer: ReturnType<typeof setInterval> | null = null;
	private generation = 0;
	private listeners = new SvelteSet<RealtimeListener>();
	private reconnectListeners = new SvelteSet<ReconnectListener>();
	private onlineHandler = (): void => {
		if (this.started && typeof navigator !== 'undefined' && navigator.onLine) {
			this.attempt = 0;
			this.connect();
		}
	};
	private offlineHandler = (): void => {
		this.status = 'offline';
		this.clearSocket();
	};

	connect(): void {
		if (typeof window === 'undefined') return;
		if (!this.started) {
			this.started = true;
			window.addEventListener('online', this.onlineHandler);
			window.addEventListener('offline', this.offlineHandler);
		}
		if (typeof navigator !== 'undefined' && !navigator.onLine) {
			this.status = 'offline';
			return;
		}
		if (this.socket) return;

		this.status = this.hadConnection ? 'reconnecting' : 'reconnecting';
		const generation = ++this.generation;
		let socket: Socket;
		try {
			socket = openSocket();
		} catch {
			this.scheduleReconnect();
			return;
		}
		this.socket = socket;

		socket.on('open', () => {
			if (generation !== this.generation) return;
			this.attempt = 0;
			this.status = 'connected';
			this.startPing();
			if (this.hadConnection) {
				for (const listener of this.reconnectListeners) listener();
			}
			this.hadConnection = true;
		});

		socket.on('message', (event) => {
			if (generation !== this.generation) return;
			this.handleMessage(event.data);
		});

		socket.on('close', () => {
			if (generation !== this.generation) return;
			this.socket = null;
			this.stopPing();
			if (!this.started) return;
			this.status = navigator.onLine ? 'reconnecting' : 'offline';
			this.scheduleReconnect();
		});

		socket.on('error', () => {
			if (generation !== this.generation) return;
			this.status = navigator.onLine ? 'reconnecting' : 'offline';
		});
	}

	disconnect(): void {
		this.started = false;
		this.clearSocket();
		this.attempt = 0;
		this.hadConnection = false;
		this.status = 'offline';
		if (typeof window !== 'undefined') {
			window.removeEventListener('online', this.onlineHandler);
			window.removeEventListener('offline', this.offlineHandler);
		}
	}

	onAny(listener: RealtimeListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	onReconnect(listener: ReconnectListener): () => void {
		this.reconnectListeners.add(listener);
		return () => this.reconnectListeners.delete(listener);
	}

	private handleMessage(raw: unknown): void {
		let message: unknown = raw;
		if (typeof raw === 'string') {
			try {
				message = JSON.parse(raw);
			} catch {
				return;
			}
		}
		message = normalizeRealtimeMessage(message);
		if (typeof message !== 'object' || message === null) return;

		if (isServerHeartbeat(message)) {
			this.socket?.send({ type: 'pong' });
			return;
		}
		if (isServerPong(message)) return;
		if (!isRealtimeEvent(message)) return;

		this.lastEventAt = Date.now();
		for (const listener of this.listeners) listener(message);
	}

	private startPing(): void {
		this.stopPing();
		this.pingTimer = setInterval(() => {
			try {
				this.socket?.send({ type: 'ping' });
			} catch {
				// The close handler reconnects.
			}
		}, CLIENT_PING_MS);
	}

	private stopPing(): void {
		if (this.pingTimer) clearInterval(this.pingTimer);
		this.pingTimer = null;
	}

	private scheduleReconnect(): void {
		if (!this.started || this.reconnectTimer) return;
		const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** this.attempt);
		const jittered = delay * (0.75 + Math.random() * 0.5);
		this.attempt = Math.min(this.attempt + 1, 10);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, jittered);
	}

	private clearSocket(): void {
		this.generation += 1;
		if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
		this.reconnectTimer = null;
		this.stopPing();
		const socket = this.socket;
		this.socket = null;
		try {
			socket?.close();
		} catch {
			// Already closed.
		}
	}
}

export const realtime = new RealtimeClient();
