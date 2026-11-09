import { toast } from 'svelte-sonner';

export type ToastTone = 'default' | 'success' | 'error' | 'info';

interface ToastInput {
	title: string;
	description?: string;
	tone?: ToastTone;
	duration?: number;
}

class ToastStore {
	push(input: ToastInput): string {
		const options = { description: input.description, duration: input.duration };
		const id =
			input.tone === 'success'
				? toast.success(input.title, options)
				: input.tone === 'error'
					? toast.error(input.title, options)
					: input.tone === 'info'
						? toast.info(input.title, options)
						: toast(input.title, options);
		return String(id);
	}

	success(title: string, description?: string): string {
		return String(toast.success(title, { description }));
	}

	error(title: string, description?: string): string {
		return String(toast.error(title, { description, duration: 7000 }));
	}

	info(title: string, description?: string): string {
		return String(toast.info(title, { description }));
	}

	dismiss(id: string): void {
		toast.dismiss(id);
	}
}

export const toasts = new ToastStore();
