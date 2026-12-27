import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
	{
		ignores: [
			"release/**",
			"dist/**",
			"src-tauri/**",
			"relay/**",
			"mobile/**",
			"build/**",
			"node_modules/**",
			"*.tsbuildinfo",
		],
	},
	js.configs.recommended,
	...tseslint.configs.recommended,
	{
		rules: {
			// `catch {}` is used deliberately where a failure is not actionable.
			"no-empty": ["error", { allowEmptyCatch: true }],
			"@typescript-eslint/no-unused-vars": [
				"error",
				{ argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
			],
		},
	},
	{
		files: ["src/renderer/**/*.{ts,tsx}"],
		languageOptions: { globals: globals.browser },
		plugins: { "react-hooks": reactHooks },
		rules: reactHooks.configs.flat.recommended.rules,
	},
	{
		files: ["src/main/**/*.ts", "tests/**/*.ts", "*.config.ts", "scripts/**/*.mjs"],
		languageOptions: { globals: globals.node },
	},
);
