import type { CaptchaProof } from '@kuva/captcha';
import type { AuthResponse, InstanceSettingsDTO, UserDTO } from '@kuva/shared';
import { goto } from '$app/navigation';
import { apiErrorMessage, getApi } from './api';

class AuthStore {
	user = $state<UserDTO | null>(null);
	sessionId = $state<string | null>(null);
	loading = $state(true);
	initialized = $state(false);

	get isAdmin(): boolean {
		return this.user?.role === 'admin';
	}

	get signedIn(): boolean {
		return this.user !== null;
	}

	apply(response: AuthResponse): void {
		this.user = response.user;
		this.sessionId = response.sessionId;
		this.loading = false;
		this.initialized = true;
	}

	clear(): void {
		this.user = null;
		this.sessionId = null;
		this.loading = false;
		this.initialized = true;
	}

	async init(force = false): Promise<UserDTO | null> {
		if (this.initialized && !force) return this.user;
		this.loading = true;
		try {
			const { data, error } = await getApi().api.auth.me.get();
			if (error || !data) {
				this.clear();
				return null;
			}
			this.apply(data);
			return data.user;
		} catch {
			this.clear();
			return null;
		} finally {
			this.loading = false;
			this.initialized = true;
		}
	}

	async login(username: string, password: string, captcha: CaptchaProof): Promise<void> {
		const { data, error } = await getApi().api.auth.login.post({
			username,
			password,
			...captcha,
		});
		if (error || !data) throw new Error(apiErrorMessage(error, 'Sign in failed.'));
		this.apply(data);
	}

	async changePassword(currentPassword: string, newPassword: string): Promise<number> {
		const { data, error } = await getApi().api.auth.password.post({
			currentPassword,
			newPassword,
		});
		if (error || !data) throw new Error(apiErrorMessage(error, 'Could not change your password.'));
		if (this.user) this.user = { ...this.user, mustChangePassword: false };
		return data.revoked;
	}

	async setup(username: string, password: string, instance: InstanceSettingsDTO): Promise<void> {
		const { data, error } = await getApi().api.setup.post({ username, password, instance });
		if (error || !data) throw new Error(apiErrorMessage(error, 'Setup failed.'));
		this.apply(data);
	}

	async verifyInvitation(invitationCode: string, captcha: CaptchaProof): Promise<void> {
		const { data, error } = await getApi().api.auth.invitation.post({
			invitationCode,
			...captcha,
		});
		if (error || !data) {
			throw new Error(
				apiErrorMessage(error, 'That invitation code is invalid, expired, or already used.'),
			);
		}
	}

	async register(
		username: string,
		password: string,
		invitationCode: string,
		captcha: CaptchaProof,
	): Promise<void> {
		const { data, error } = await getApi().api.auth.register.post({
			username,
			password,
			invitationCode,
			...captcha,
		});
		if (error || !data) throw new Error(apiErrorMessage(error, 'Registration failed.'));
		this.apply(data);
	}

	async logout(): Promise<void> {
		try {
			await getApi().api.auth.logout.post();
		} finally {
			this.clear();
			await goto('/login');
		}
	}

	async refresh(): Promise<void> {
		if (!this.user) return;
		const { data } = await getApi().api.auth.me.get();
		if (data) this.apply(data);
	}

	async needsSetup(): Promise<boolean> {
		try {
			const { data } = await getApi().api.setup.status.get();
			return data?.needsSetup ?? false;
		} catch {
			return false;
		}
	}

	setUser(user: UserDTO): void {
		this.user = user;
	}
}

export const auth = new AuthStore();
