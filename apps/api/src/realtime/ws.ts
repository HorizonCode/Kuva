import {
	ADMIN_CHANNEL,
	ClientSocketMessageSchema,
	WS_MAX_MESSAGE_BYTES,
	userChannel,
} from '@kuva/shared';
import { Elysia } from 'elysia';
import { authPlugin } from './auth';
import type { RealtimeHub } from '@kuva/realtime';
import type { SystemStatsBroadcaster } from '../services/stats';

export interface RealtimeRouteDeps {
	hub: RealtimeHub;
	stats: SystemStatsBroadcaster;
}

export function createRealtimeRoutes(deps: RealtimeRouteDeps) {
	return new Elysia({ name: 'kuva-realtime' }).use(authPlugin).ws('/api/ws', {
		kuvaAuth: true,
		body: ClientSocketMessageSchema,
		maxPayloadLength: WS_MAX_MESSAGE_BYTES,
		open(ws) {
			const { user, session } = ws.data;
			ws.subscribe(userChannel(user.id));
			if (user.role === 'admin') ws.subscribe(ADMIN_CHANNEL);
			deps.hub.addConnection({
				socket: ws,
				userId: user.id,
				sessionId: session.id,
				isAdmin: user.role === 'admin',
			});
			deps.stats.publishSoon();
		},
		message(ws, message) {
			if (typeof message !== 'object' || message === null) {
				ws.close(1008, 'Unsupported message');
				return;
			}
			if (deps.hub.registerMessage(ws)) {
				ws.close(1008, 'Message rate limit exceeded');
				return;
			}
			if (message.type === 'pong') {
				deps.hub.touch(ws, true);
				return;
			}
			if (message.type === 'ping') {
				ws.send(JSON.stringify({ type: 'pong', at: Date.now() }));
			}
		},
		close(ws) {
			deps.hub.removeConnection(ws);
			deps.stats.publishSoon();
		},
	});
}
