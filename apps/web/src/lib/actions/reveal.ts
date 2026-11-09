import { motionDuration } from '../utils';

export function reveal(node: HTMLElement, options: { delay?: number; y?: number } = {}) {
	const delay = options.delay ?? 0;
	const y = options.y ?? 18;
	node.style.opacity = '0';
	node.style.transform = `translateY(${y}px)`;
	node.style.transition = `opacity ${motionDuration(500)}ms var(--ease-out-soft) ${delay}ms, transform ${motionDuration(500)}ms var(--ease-out-soft) ${delay}ms`;

	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				node.style.opacity = '1';
				node.style.transform = 'translateY(0)';
				observer.disconnect();
			}
		},
		{ threshold: 0.15, rootMargin: '0px 0px -40px 0px' },
	);
	observer.observe(node);

	return {
		destroy() {
			observer.disconnect();
		},
	};
}
