import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const alias = { "@renderer": resolve("src/renderer/src"), "@shared": resolve("src/shared") };
const tools = resolve("dist/tauri/tools");

/** Keep the one-shot configuration helper out of the WebView. */
export default defineConfig(({ mode }) => {
	if (mode === "service") {
		return {
			resolve: { alias },
			build: {
				ssr: resolve("src/main/tauri.ts"),
				target: "node22",
				minify: "esbuild",
				outDir: tools,
				emptyOutDir: true,
				rollupOptions: { output: { format: "cjs", entryFileNames: "config.cjs" } },
			},
		};
	}
	return {
		root: resolve("src/renderer"),
		base: "./",
		resolve: { alias },
		plugins: [
			react(),
			{
				name: "tauri-ipc-csp",
				transformIndexHtml(html) {
					// Preserve the index policy's defaults and allow Tauri IPC.
					return html.replace(
						"default-src 'self';",
						"default-src 'self'; connect-src 'self' ipc: http://ipc.localhost;",
					);
				},
			},
		],
		build: { outDir: resolve("dist/tauri/renderer"), emptyOutDir: true, target: "safari16" },
	};
});
