import { auth } from '../auth.svelte';
import { toasts } from '../toasts.svelte';
import { admin } from './admin.svelte';
import { realtime } from './client.svelte';
import { gallery } from './gallery.svelte';

let listenersBound = false;

export function startRealtime(): void {
	if (!listenersBound) {
		listenersBound = true;
		gallery.bind(realtime);
		admin.bind(realtime);

		realtime.onAny((event) => {
			if (event.type === 'user.updated' && event.payload.user.id === auth.user?.id) {
				auth.setUser(event.payload.user);
			}
			if (event.type === 'session.revoked' && event.payload.sessionId === auth.sessionId) {
				auth.clear();
				realtime.disconnect();
				toasts.info('Signed out', 'This session was revoked from another device.');
			}
		});

		realtime.onReconnect(() => {
			void gallery.resync();
			void gallery.loadRecent(true);
			if (auth.isAdmin) void admin.resync();
			void auth.refresh();
		});
	}

	if (auth.signedIn) realtime.connect();
}

export function stopRealtime(): void {
	realtime.disconnect();
}
