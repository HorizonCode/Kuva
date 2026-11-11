import { SESSION_COOKIE_NAME } from '@kuva/shared';
import { Elysia } from 'elysia';
import { config } from '@kuva/lib';
import {
	assertPasswordChangeComplete,
	authenticateSession,
	assertAdmin,
	readSessionTokenFromRequest,
} from '../lib/auth';
import { ApiError, unauthorized } from '../lib/errors';

const PASSWORD_CHANGE_PATHS = new Set(['/api/auth/me', '/api/auth/password', '/api/auth/logout']);

function assertOriginAllowed(request: Request): void {
	const origin = request.headers.get('origin');
	if (origin && !config.apiOrigins.includes(origin)) {
		throw new ApiError(403, 'Origin not allowed.', 'forbidden');
	}
}

function assertPasswordReady(user: { mustChangePassword: boolean }, request: Request): void {
	if (PASSWORD_CHANGE_PATHS.has(new URL(request.url).pathname)) return;
	assertPasswordChangeComplete(user);
}

/** Shared session auth for HTTP and WebSocket upgrades. */
export const authPlugin = new Elysia({ name: 'kuva-auth' }).macro({
	kuvaAuth: {
		async resolve({ request }) {
			assertOriginAllowed(request);
			const auth = await authenticateSession(readSessionTokenFromRequest(request));
			if (!auth) throw unauthorized();
			assertPasswordReady(auth.user, request);
			return { user: auth.user, session: auth.session };
		},
	},
	kuvaAdmin: {
		async resolve({ request }) {
			assertOriginAllowed(request);
			const auth = await authenticateSession(readSessionTokenFromRequest(request));
			if (!auth) throw unauthorized();
			assertAdmin(auth.user);
			assertPasswordReady(auth.user, request);
			return { user: auth.user, session: auth.session };
		},
	},
});

export { SESSION_COOKIE_NAME };
