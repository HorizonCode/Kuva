import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	PUBLIC_API_URL: { public: true, schema: (input) => input ?? '' },
	INTERNAL_API_URL: { schema: (input) => input ?? '' },
});
