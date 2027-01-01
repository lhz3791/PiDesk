/** Static markup and source contract assertions for missing-pi onboarding UI. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({}) as { kernelAuth?: { id: string; sessionKey?: string }; activeSessionKey?: string });
const harnesses = vi.hoisted(() => [] as unknown[]);
vi.mock("../src/renderer/src/app/store", () => ({
	usePiStore: (select: (state: { harnesses: unknown[] }) => unknown) => select({ harnesses, ...state }),
}));

import { KernelAuthDialog, PiSetupGuide, SetupModel } from "../src/renderer/src/features/chat/components/PiSetupGuide";
import { SessionPreviewHeader } from "../src/renderer/src/features/sessions/components/SessionPreviewView";

const savedSession = {
	path: "/w-a/s1.jsonl",
	id: "s1",
	cwd: "/w-a",
	name: "Saved chat",
	created: "2026-01-01T00:00:00Z",
	modified: "2026-01-02T00:00:00Z",
	messageCount: 2,
	firstMessage: "hello",
};

describe("missing pi onboarding UI", () => {
	it("offers four in-app CLI installs without a terminal step", () => {
		const initial = renderToStaticMarkup(createElement(PiSetupGuide));
		for (const name of ["Pi", "OpenCode", "Codex CLI", "Grok Build"])
			expect(initial).toContain('aria-label="安装 ' + name + '"');
		expect(initial).toContain("重新检测");
		expect(initial).not.toContain("终端");
	});
	it("does not offer a reinstall or provider setup for incompatible Pi", () => {
		harnesses.push({ id: "pi", available: false, version: "1.2.3", missingReason: "node-too-old" });
		try {
			const html = renderToStaticMarkup(createElement(PiSetupGuide));
			expect(html).toContain("1.2.3");
			expect(html).toContain("Node.js LTS");
			expect(html).not.toContain('aria-label="安装 Pi"');
			expect(html).not.toContain('aria-label="使用 Pi"');
			for (const name of ["OpenCode", "Codex CLI", "Grok Build"])
				expect(html).toContain('aria-label="安装 ' + name + '"');
		} finally {
			harnesses.length = 0;
		}
	});
	it.each(["pi", "opencode", "codex", "grok"] as const)("can set up a model or reuse settings for %s", (id) => {
		const form = renderToStaticMarkup(createElement(SetupModel, { id, onBack: () => undefined }));
		const login = { pi: "/login", codex: "codex login", opencode: "opencode auth login", grok: "grok login" };
		expect(form).toContain(login[id]);
		expect(form).toContain("复制命令");
		expect(form).toContain('type="password"');
		expect(form).toContain('type="url"');
		expect(form).toContain("沿用已有配置并开始");
		expect(form).toContain("保存为默认模型并开始");
		expect(form).toContain("openai-responses");
		expect(form.includes("openai-completions")).toBe(id !== "codex");
		expect(form.includes("google-generative-ai")).toBe(id !== "codex" && id !== "grok");
	});

	it.each([
		["grok", "Grok Build"],
		["codex", "Codex CLI"],
	])(
		"shows %s sign-in and model choices inline on first run and in a dismissible dialog over a session",
		(id, name) => {
			state.kernelAuth = { id };
			try {
				const inline = renderToStaticMarkup(createElement(PiSetupGuide));
				expect(inline).toContain(name + " 已安装");
				expect(inline).toContain(id + " login");
				expect(inline).toContain("换一个内核");
				expect(inline).toContain("已登录，重试");
				expect(inline).toContain("配置自定义模型");
				expect(inline).not.toContain("Authentication required");
				expect(renderToStaticMarkup(createElement(KernelAuthDialog))).toBe("");
				state.activeSessionKey = "live";
				const dialog = renderToStaticMarkup(createElement(KernelAuthDialog));
				expect(dialog).toContain('role="dialog"');
				expect(dialog).toContain("关闭");
				expect(dialog).toContain(id + " login");
			} finally {
				delete state.kernelAuth;
				delete state.activeSessionKey;
			}
		},
	);

	it("only offers sign-in for an existing OpenAI thread in Codex", () => {
		state.activeSessionKey = "reader";
		state.kernelAuth = { id: "codex", sessionKey: "reader" };
		try {
			const dialog = renderToStaticMarkup(createElement(KernelAuthDialog));
			expect(dialog).toContain("codex login");
			expect(dialog).toContain("草稿会保留");
			expect(dialog).not.toContain("配置自定义模型");
		} finally {
			delete state.kernelAuth;
			delete state.activeSessionKey;
		}
	});

	it("marks offline live-session previews as read-only without a restore action", () => {
		const readOnlyHeader = renderToStaticMarkup(
			createElement(SessionPreviewHeader, {
				preview: { summary: savedSession, readOnly: true, loading: false, items: [], tools: {} },
			}),
		);
		expect(readOnlyHeader).toContain("只读");
		expect(readOnlyHeader).not.toContain("恢复");

		const archivedHeader = renderToStaticMarkup(
			createElement(SessionPreviewHeader, {
				preview: { summary: savedSession, loading: false, items: [], tools: {} },
			}),
		);
		expect(archivedHeader).toContain("已归档");
		expect(archivedHeader).toContain("恢复");
	});

	it("wires clickable warning status pill and composer guidance for missing pi", () => {
		const pill = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/status/components/StatusPill.tsx", import.meta.url)),
			"utf8",
		);
		expect(pill).toContain('data-tone="warning"');
		expect(pill).toContain("status.missingPi");
		expect(pill).toContain("retryRuntime");

		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
			"utf8",
		);
		expect(composer).toContain('t("composer.missingPi")');
		expect(composer).toContain('t("composer.missingPiHint")');
	});
});
