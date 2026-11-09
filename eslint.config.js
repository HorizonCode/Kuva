import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';

export default ts.config(
	{
		ignores: [
			'**/node_modules/**',
			'**/.svelte-kit/**',
			'**/build/**',
			'**/drizzle/meta/**',
			'**/data/**',
			'**/.test-storage/**',
			'bun.lock',
		],
	},
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs['flat/recommended'],
	{
		// Runes modules are plain TypeScript, not Svelte components.
		files: ['**/*.svelte.ts'],
		languageOptions: {
			parser: ts.parser,
		},
		rules: {
			// Route strings are the app-wide convention, shared with .svelte files.
			'svelte/no-navigation-without-resolve': 'off',
		},
	},
	prettier,
	{
		languageOptions: {
			globals: {
				...globals.browser,
				...globals.node,
			},
		},
		rules: {
			'@typescript-eslint/no-explicit-any': 'error',
			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
			],
		},
	},
	{
		files: ['**/*.svelte'],
		languageOptions: {
			parserOptions: {
				parser: ts.parser,
			},
		},
		rules: {
			'svelte/no-navigation-without-resolve': 'off',
		},
	},
	{
		files: ['scripts/**/*.ts', 'apps/api/**/*.ts'],
		languageOptions: {
			globals: {
				...globals.node,
			},
		},
	},
);
