import { defineConfig } from 'drizzle-kit';

export default defineConfig({
	dialect: 'postgresql',
	schema: '../../packages/lib/src/db/schema.ts',
	out: './drizzle',
	dbCredentials: {
		url: process.env.DATABASE_URL ?? 'postgres://kuva:kuva@localhost:5432/kuva',
	},
	verbose: true,
	strict: true,
});
