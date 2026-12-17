import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = resolve(root, "src");

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = resolve(dir, entry.name);
		return entry.isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
	});
}

function imports(file: string): string[] {
	const source = readFileSync(file, "utf8");
	const staticSpecs = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]!);
	const dynamicSpecs = [...source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]!);
	return [...staticSpecs, ...dynamicSpecs];
}

function featureOwner(file: string, layer: "main" | "renderer"): string | undefined {
	const marker = layer === "main" ? "/src/main/features/" : "/src/renderer/src/features/";
	const index = file.replaceAll("\\", "/").indexOf(marker);
	if (index < 0) return undefined;
	return file
		.replaceAll("\\", "/")
		.slice(index + marker.length)
		.split("/")[0];
}

function resolveImport(file: string, spec: string): string | undefined {
	let target: string;
	if (spec.startsWith(".")) {
		target = resolve(dirname(file), spec);
	} else if (spec.startsWith("@renderer/")) {
		target = resolve(src, "renderer/src", spec.slice("@renderer/".length));
	} else if (spec.startsWith("@shared/")) {
		target = resolve(src, "shared", spec.slice("@shared/".length));
	} else {
		return undefined;
	}
	return existsSync(target) && statSync(target).isDirectory() ? `${target}/index` : target;
}

function lineOf(file: string, spec: string): string {
	return `${relative(root, file)} -> ${spec}`;
}

describe("architecture boundaries", () => {
	const files = walk(src);

	it("keeps renderer features behind their public surface", () => {
		for (const file of files) {
			const owner = featureOwner(file, "renderer");
			if (!owner) continue;
			for (const spec of imports(file)) {
				const resolved = resolveImport(file, spec);
				if (!resolved) continue;
				const target = resolved.replaceAll("\\", "/");
				const other = target.includes("/src/renderer/src/features/")
					? target.split("/src/renderer/src/features/")[1]?.split("/")[0]
					: undefined;
				if (!other || other === owner) continue;
				expect(
					target.endsWith(`/${other}/index`) || target.endsWith(`/${other}/model`),
					`${lineOf(file, spec)} must import ${other}'s index.ts or model.ts`,
				).toBe(true);
			}
		}
	});

	it("keeps main features behind their public surface", () => {
		for (const file of files) {
			const owner = featureOwner(file, "main");
			if (!owner) continue;
			for (const spec of imports(file)) {
				const resolved = resolveImport(file, spec);
				if (!resolved) continue;
				const target = resolved.replaceAll("\\", "/");
				const other = target.includes("/src/main/features/")
					? target.split("/src/main/features/")[1]?.split("/")[0]
					: undefined;
				if (!other || other === owner) continue;
				expect(target.endsWith(`/${other}/index`), `${lineOf(file, spec)} must import ${other}'s index.ts`).toBe(true);
			}
		}
	});

	it("keeps renderer free of main-process imports", () => {
		for (const file of walk(resolve(src, "renderer/src"))) {
			for (const spec of imports(file)) {
				const resolved = resolveImport(file, spec);
				if (!resolved) continue;
				expect(resolved.replaceAll("\\", "/").includes("/src/main/"), lineOf(file, spec)).toBe(false);
			}
		}
	});

	it("keeps shared free of process and UI dependencies", () => {
		for (const file of walk(resolve(src, "shared"))) {
			for (const spec of imports(file)) {
				const resolved = resolveImport(file, spec)?.replaceAll("\\", "/") ?? "";
				expect(
					spec.startsWith("@renderer") || resolved.includes("/src/main/") || resolved.includes("/src/renderer/"),
					lineOf(file, spec),
				).toBe(false);
			}
		}
	});
});
