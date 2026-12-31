import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DEFAULT_ACP_CAPABILITIES,
	DEFAULT_PI_CAPABILITIES,
	formatSessionRef,
	harnessDisplayName,
	harnessOfSession,
	isHarnessId,
	parseSessionRef,
} from "../src/shared/domain/harness";
import { DEFAULT_UI_SETTINGS } from "../src/shared/domain/settings";
import type { ExtensionUiRequest, HarnessCapabilities } from "../src/shared/protocol/types";

const mockPiState = vi.hoisted(() => ({
	pendingUi: [] as ExtensionUiRequest[],
	opening: null as { harnessId?: string; path?: string } | null,
	harnesses: [] as unknown[],
	activeHarness: "pi" as "pi" | "opencode" | "codex",
	activeCapabilities: null as HarnessCapabilities | null,
	configOptions: [] as unknown[],
	cwd: "/work",
	activeWorkspaceKey: "w1",
	workspaces: { w1: { label: "pixel-model", cwd: "/work" } } as Record<string, { label: string; cwd: string }>,
	workspaceOrder: ["w1"],
	gitStatus: null,
	gitUnavailable: true,
	refreshGit: async () => {},
	openWorkspace: async () => {},
	openWorkspaceDialog: () => {},
	status: "ready",
	stats: null,
	session: null as { isStreaming?: boolean; isCompacting?: boolean; messageCount?: number } | null,
	items: [] as unknown[],
	transcriptTotal: 0,
	newSession: async () => {},
	pushNotice: () => {},
	compact: async () => {},
	respondUi: () => {},
}));

const mockUiState = vi.hoisted(() => ({
	locale: "en" as "en" | "zh",
	theme: "light" as const,
	defaultHarness: "pi" as const,
	setLocale: async () => {},
	setTheme: async () => {},
	setDefaultHarness: async () => {},
}));

vi.mock("../src/renderer/src/app/store", () => ({
	usePiStore: (selector: (state: typeof mockPiState) => unknown) => selector(mockPiState),
}));

vi.mock("../src/renderer/src/app/settings-store", () => ({
	useUiStore: (selector: (state: typeof mockUiState) => unknown) => selector(mockUiState),
}));

import { ExtensionDialog } from "../src/renderer/src/features/dialogs/components/ExtensionDialog";
import { SessionRowText } from "../src/renderer/src/features/sessions/components/SessionRow";
import { withLiveSessions } from "../src/renderer/src/features/sessions/lib/state-helpers";
import { formatHarnessVersion } from "../src/renderer/src/features/settings/components/DefaultKernel";
import { SettingsMenu } from "../src/renderer/src/features/settings/components/SettingsMenu";
import { SessionHeaderActions } from "../src/renderer/src/features/sessions/components/SessionHeaderActions";
import { ProjectStrip } from "../src/renderer/src/features/workspace/components/ProjectStrip";
import { HarnessLogo } from "../src/renderer/src/shared/ui";

afterEach(() => {
	mockPiState.pendingUi = [];
	mockPiState.opening = null;
	mockPiState.session = null;
	mockPiState.items = [];
	mockPiState.transcriptTotal = 0;
	mockPiState.harnesses = [];
	mockPiState.activeHarness = "pi";
	mockPiState.activeCapabilities = DEFAULT_PI_CAPABILITIES;
	mockUiState.locale = "en";
});

describe("multi-harness domain contracts", () => {
	it("round-trips Pi paths and ACP URIs and rejects invalid harness refs", () => {
		expect(isHarnessId("pi")).toBe(true);
		expect(isHarnessId("opencode")).toBe(true);
		expect(isHarnessId("grok")).toBe(true);
		expect(isHarnessId("custom-exec")).toBe(false);

		expect(formatSessionRef("pi", "/tmp/a.jsonl")).toBe("/tmp/a.jsonl");
		expect(parseSessionRef("/tmp/a.jsonl")).toEqual({ harnessId: "pi", nativeId: "/tmp/a.jsonl" });

		expect(formatSessionRef("opencode", "ses_123")).toBe("acp://opencode/ses_123");
		expect(parseSessionRef("acp://opencode/ses_123")).toEqual({ harnessId: "opencode", nativeId: "ses_123" });
		expect(formatSessionRef("grok", "g_123")).toBe("acp://grok/g_123");
		expect(parseSessionRef("acp://grok/g_123")).toEqual({ harnessId: "grok", nativeId: "g_123" });

		expect(() => parseSessionRef("acp://unknown/ses_1")).toThrow();
		expect(() => parseSessionRef("acp://pi/a.jsonl")).toThrow();
		expect(() => parseSessionRef("acp://opencode/")).toThrow();

		expect(harnessOfSession({ path: "/tmp/a.jsonl" })).toBe("pi");
		expect(harnessOfSession({ path: "acp://gemini/g1" })).toBe("gemini");
		expect(harnessOfSession({ path: "/tmp/a.jsonl", harnessId: "codex" })).toBe("codex");
	});

	it("defaults UI settings to pi and distinguishes Pi vs ACP capabilities", () => {
		expect(DEFAULT_UI_SETTINGS.defaultHarness).toBe("pi");
		expect(DEFAULT_PI_CAPABILITIES.steeringQueue).toBe(true);
		expect(DEFAULT_PI_CAPABILITIES.revert).toBe("chat-only");
		expect(DEFAULT_ACP_CAPABILITIES.steeringQueue).toBe(false);
		expect(DEFAULT_ACP_CAPABILITIES.providerSettings).toBe(true);
		expect(DEFAULT_ACP_CAPABILITIES.mcpSettings).toBe(true);
		expect(DEFAULT_ACP_CAPABILITIES.configOptions).toBe(true);
		expect(DEFAULT_ACP_CAPABILITIES.usageStats).toBe(true);
		expect(DEFAULT_ACP_CAPABILITIES.sessionTree).toBe(true);
	});
});

describe("multi-harness UI affordances", () => {
	it("shows a borderless harness logo on every session row including pi", () => {
		const base = {
			id: "s1",
			cwd: "/work",
			created: "2026-01-01T00:00:00Z",
			modified: "2026-01-01T00:00:00Z",
			messageCount: 1,
			firstMessage: "hi",
		};
		const piHtml = renderToStaticMarkup(
			createElement(SessionRowText, {
				entry: { ...base, path: "/work/a.jsonl", harnessId: "pi" },
				locale: "en",
				title: "Pi chat",
			}),
		);
		expect(piHtml).toContain('class="session-harness-badge"');
		expect(piHtml).toContain('data-harness="pi"');
		expect(piHtml).toContain("harness-logo");
		expect(piHtml.indexOf("session-harness-badge")).toBeLessThan(piHtml.indexOf("session-item-title"));

		mockPiState.harnesses = [{ id: "opencode", name: "OpenCode Test" }];
		const ocHtml = renderToStaticMarkup(
			createElement(SessionRowText, {
				entry: { ...base, path: "acp://opencode/ses_1", harnessId: "opencode" },
				locale: "en",
				title: "OC chat",
			}),
		);
		expect(ocHtml).toContain('class="session-harness-badge"');
		expect(ocHtml).toContain('data-harness="opencode"');
		expect(ocHtml).toContain("harness-logo");
		expect(ocHtml).toContain('title="OpenCode Test"');
		expect(ocHtml.indexOf("session-harness-badge")).toBeLessThan(ocHtml.indexOf("session-item-title"));

		const runningHtml = renderToStaticMarkup(
			createElement(SessionRowText, {
				entry: { ...base, path: "acp://codex/thr_1", harnessId: "codex" },
				locale: "en",
				title: "CX chat",
				mark: { state: "running", tone: "good", label: "Running" },
			}),
		);
		expect(runningHtml).toContain('data-run="running"');
		expect(runningHtml).toContain('class="session-mark"');
		expect(runningHtml.indexOf("session-harness-badge")).toBeLessThan(runningHtml.indexOf("session-mark"));
		expect(runningHtml.indexOf("session-mark")).toBeLessThan(runningHtml.indexOf("session-item-title"));
	});

	it("renders ACP permission approval requests inside ExtensionDialog", () => {
		mockUiState.locale = "en";
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "perm-1",
				method: "permission",
				toolName: "bash",
				toolPreview: "rm -rf dist",
				permissionOptions: [
					{ optionId: "allow", name: "Allow once", kind: "allow_once" },
					{ optionId: "deny", name: "Reject", kind: "reject_once" },
				],
			},
		];
		const html = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(html).toContain("Permission required");
		expect(html).toContain("dialog-tool-name");
		expect(html).toContain("rm -rf dist");
		expect(html).toContain("Allow once");
		expect(html).toContain("Reject");
	});

	it("localizes Codex permission controls without changing the reason or command", () => {
		mockUiState.locale = "zh";
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "codex-perm-2",
				method: "permission",
				title: "可以运行验证吗？",
				toolName: "bash",
				toolPreview: "/bin/bash -lc 'npm run verify'",
				permissionOptions: [
					{ optionId: "accept", name: "Allow once", kind: "allow_once" },
					{ optionId: "acceptForSession", name: "Allow for session", kind: "allow_always" },
					{ optionId: "decline", name: "Deny", kind: "reject_once" },
					{ optionId: "cancel", name: "Deny & stop", kind: "reject_always" },
				],
			},
		];
		const html = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(html).toContain('role="dialog"');
		expect(html).toContain('aria-label="取消"');
		expect(html).toContain("权限确认");
		expect(html).toContain('data-layout="inline"');
		expect(html).toContain("可以运行验证吗？");
		expect(html).toContain("/bin/bash -lc &#x27;npm run verify&#x27;");
		expect(html).toMatch(/>拒绝<.*>拒绝并停止<.*>本次会话允许<.*>仅允许一次</s);
		expect(html).not.toMatch(/Allow once|Allow for session|Deny|720px/);

		mockUiState.locale = "en";
		const englishHtml = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(englishHtml).toContain('data-layout="inline"');
		expect(englishHtml).toMatch(/>Deny<.*>Deny &amp; stop<.*>Allow for session<.*>Allow once</s);
	});

	it("distinguishes permanent ACP choices from session grants and preserves custom scopes", () => {
		mockUiState.locale = "zh";
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "acp-perm-1",
				method: "permission",
				title: "Allow file changes",
				permissionOptions: [
					{ optionId: "all", name: "Always allow", kind: "allow_always" },
					{ optionId: "dir", name: "Allow under /tmp/example", kind: "allow_always" },
					{ optionId: "none", name: "Always reject", kind: "reject_always" },
				],
			},
		];
		const html = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(html).toContain('data-layout="stacked"');
		expect(html).toContain("允许修改文件？");
		expect(html).toContain("始终允许");
		expect(html).toContain("始终拒绝");
		expect(html).toContain("Allow under /tmp/example");
		expect(html).not.toMatch(/本次会话允许|拒绝并停止|Allow file changes/);
	});

	it("stacks long Grok ACP permission choices with allow_once first", () => {
		mockUiState.locale = "zh";
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "grok-perm-1",
				method: "permission",
				toolName: "execute",
				toolPreview: '{"command":"git log --oneline -20"}',
				permissionOptions: [
					{ optionId: "reject_once", name: "No, and tell Grok what to do differently", kind: "reject_once" },
					{ optionId: "reject_always", name: "No, and don't ask again for this command", kind: "reject_always" },
					{ optionId: "allow_always", name: "Yes, and don't ask again for bash commands", kind: "allow_always" },
					{ optionId: "allow_once", name: "Yes, proceed", kind: "allow_once" },
				],
			},
		];
		const zhHtml = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(zhHtml).toContain('data-layout="stacked"');
		expect(zhHtml).toMatch(
			/>允许，继续执行<.*>允许，且不再询问 Bash 命令<.*>拒绝，并告诉 Grok 换一种做法<.*>拒绝，且不再询问此命令</s,
		);

		mockUiState.locale = "en";
		const enHtml = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(enHtml).toContain('data-layout="stacked"');
		expect(enHtml).toMatch(
			/>Yes, proceed<.*>Yes, and don&#x27;t ask again for bash commands<.*>No, and tell Grok what to do differently<.*>No, and don&#x27;t ask again for this command</s,
		);
	});

	it("localizes Grok fixed and parameterized permission templates while preserving unknown scopes", () => {
		mockUiState.locale = "zh";
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "grok-templates-1",
				method: "permission",
				permissionOptions: [
					{ optionId: "p1", name: "Always allow: git status", kind: "allow_always" },
					{ optionId: "p2", name: "Never allow: rm -rf", kind: "reject_always" },
					{ optionId: "p3", name: "Yes, allow edits in src/", kind: "allow_always" },
					{
						optionId: "p4",
						name: "Yes, and don't ask again for anything (always-approve mode)",
						kind: "allow_always",
					},
					{
						optionId: "p5",
						name: "Yes, allow edits in this folder and memory for this session",
						kind: "allow_always",
					},
					{ optionId: "p6", name: "Yes, and don't ask again for MCP tools", kind: "allow_always" },
					{ optionId: "p7", name: "No, and don't ask again for this domain", kind: "reject_always" },
					{ optionId: "p8", name: "Yes, run this subagent", kind: "allow_once" },
					{ optionId: "p9", name: "No, reject (type to add feedback)", kind: "reject_once" },
					{ optionId: "p10", name: "Allow under /tmp/example", kind: "allow_always" },
				],
			},
		];
		const html = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(html).toContain('data-layout="stacked"');
		expect(html).toContain("始终允许：git status");
		expect(html).toContain("始终拒绝：rm -rf");
		expect(html).toContain("允许编辑 src/");
		expect(html).toContain("允许，且不再询问任何操作（全部自动批准）");
		expect(html).toContain("允许，本次会话内免确认编辑此目录与记忆");
		expect(html).toContain("允许，且不再询问 MCP tools");
		expect(html).toContain("拒绝，且不再询问 this domain");
		expect(html).toContain("允许运行此子代理");
		expect(html).toContain("拒绝（可补充反馈说明）");
		expect(html).toContain("Allow under /tmp/example");
	});

	it("handles permission option edge cases cleanly", () => {
		mockUiState.locale = "zh";

		// Single long option still switches to full-width stacked layout.
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "edge-single-long",
				method: "permission",
				permissionOptions: [
					{ optionId: "allow", name: "Allow this operation for this repository only", kind: "allow_once" },
				],
			},
		];
		expect(renderToStaticMarkup(createElement(ExtensionDialog))).toContain('data-layout="stacked"');

		// Missing options render a right-aligned cancel fallback inside permission-allow.
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "edge-empty",
				method: "permission",
				permissionOptions: [],
			},
		];
		const emptyHtml = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(emptyHtml).toContain('data-layout="inline"');
		expect(emptyHtml).toMatch(/permission-group permission-allow.*>取消<\/button>/s);

		// Five short options stack even though each individual label is short.
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "edge-five",
				method: "permission",
				permissionOptions: [
					{ optionId: "a1", name: "Allow once", kind: "allow_once" },
					{ optionId: "a2", name: "Scope A", kind: "allow_always" },
					{ optionId: "a3", name: "Scope B", kind: "allow_always" },
					{ optionId: "d1", name: "Deny", kind: "reject_once" },
					{ optionId: "d2", name: "Always deny", kind: "reject_always" },
				],
			},
		];
		expect(renderToStaticMarkup(createElement(ExtensionDialog))).toContain('data-layout="stacked"');

		// Reversed deny order still places reject_once before reject_always.
		mockPiState.pendingUi = [
			{
				type: "extension_ui_request",
				id: "edge-deny-order",
				method: "permission",
				permissionOptions: [
					{ optionId: "d2", name: "Always deny", kind: "reject_always" },
					{ optionId: "d1", name: "Deny", kind: "reject_once" },
					{ optionId: "a1", name: "Allow once", kind: "allow_once" },
				],
			},
		];
		const reversedHtml = renderToStaticMarkup(createElement(ExtensionDialog));
		expect(reversedHtml).toMatch(/>拒绝<.*>始终拒绝<.*>仅允许一次</s);
	});

	it("keeps both header controls visible for non-pi capabilities", () => {
		mockPiState.activeCapabilities = DEFAULT_ACP_CAPABILITIES;
		const html = renderToStaticMarkup(createElement(SessionHeaderActions, { showStatus: false }));
		expect(html).toContain("insights-button");
		expect(html).toContain("History");

		const closedMenu = renderToStaticMarkup(createElement(SettingsMenu));
		expect(closedMenu).toContain("footer-settings");
	});

	it("preserves harnessId when synthesizing live session rows", () => {
		const rows = withLiveSessions(
			[],
			[
				{
					sessionFile: "acp://opencode/ses_live",
					sessionId: "ses_live",
					cwd: "/work",
					messageCount: 2,
					harnessId: "opencode",
				},
			],
			"/work",
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.harnessId).toBe("opencode");
	});

	it("extracts version tokens cleanly from CLI version strings", () => {
		expect(formatHarnessVersion("opencode v2.6.6")).toBe("v2.6.6");
		expect(formatHarnessVersion("1.11.0")).toBe("1.11.0");
		expect(formatHarnessVersion("  ")).toBeUndefined();
		expect(formatHarnessVersion(undefined)).toBeUndefined();
	});

	it("resolves harness display names and renders the quick switcher before the project chip", () => {
		expect(harnessDisplayName("pi")).toBe("Pi");
		expect(harnessDisplayName("opencode")).toBe("OpenCode");
		expect(harnessDisplayName("codex")).toBe("Codex CLI");
		expect(harnessDisplayName("grok")).toBe("Grok Build");

		mockPiState.activeHarness = "codex";
		mockPiState.harnesses = [
			{ id: "pi", name: "Pi", available: true },
			{ id: "opencode", name: "OpenCode", available: true },
			{ id: "codex", name: "Codex CLI", available: true },
		];
		const html = renderToStaticMarkup(createElement(ProjectStrip));
		expect(html).toContain('aria-label="Switch kernel for this session"');
		expect(html).toContain('aria-label="New session with Codex CLI"');
		expect(html).toContain("Codex CLI");
		expect(html).toContain("pixel-model");
		expect(html.indexOf("Codex CLI")).toBeLessThan(html.indexOf("pixel-model"));
	});

	it.each([{ harnessId: "opencode" }, { path: "acp://opencode/ses_saved" }])(
		"shows the pending kernel immediately for %o",
		(opening) => {
			mockPiState.activeHarness = "codex";
			mockPiState.harnesses = [
				{ id: "codex", name: "Codex CLI" },
				{ id: "opencode", name: "OpenCode" },
			];
			mockPiState.opening = opening;
			const html = renderToStaticMarkup(createElement(ProjectStrip));
			expect(html).toMatch(/<span class="strip-label" title="Starting OpenCode…" aria-busy="true"/);
			expect(html).toContain('class="strip-name">Starting OpenCode…');
		},
	);

	it.each(["pi", "opencode", "codex", "grok"] as const)(
		"shows a read-only %s kernel once a conversation starts",
		(id) => {
			mockPiState.activeHarness = id as typeof mockPiState.activeHarness;
			mockPiState.harnesses = [{ id: "pi" }, { id: "opencode" }, { id: "codex" }, { id: "grok" }];
			const name = harnessDisplayName(id);
			for (const state of [
				{ session: { isStreaming: true } },
				{ session: { isCompacting: true } },
				{ session: { messageCount: 1 } },
				{ items: [{ role: "user" }] },
				{ transcriptTotal: 1 },
			]) {
				Object.assign(mockPiState, { session: null, items: [], transcriptTotal: 0 }, state);
				const html = renderToStaticMarkup(createElement(ProjectStrip));
				const chip = html.slice(0, html.indexOf("</div>"));
				expect(chip).toContain('class="strip-label"');
				expect(chip).toContain("harness-logo");
				expect(chip).toContain('class="strip-name">' + name);
				expect(chip).not.toMatch(/<button|aria-haspopup|<\/span><svg/);
				expect(html).toContain('aria-label="New session with ' + name + '"');
			}
		},
	);

	it("renders distinct geometric SVG logos for pi, opencode, codex, and grok", () => {
		const pi = renderToStaticMarkup(createElement(HarnessLogo, { harness: "pi", size: 13 }));
		const oc = renderToStaticMarkup(createElement(HarnessLogo, { harness: "opencode", size: 13 }));
		const cx = renderToStaticMarkup(createElement(HarnessLogo, { harness: "codex", size: 13 }));
		const gk = renderToStaticMarkup(createElement(HarnessLogo, { harness: "grok", size: 13 }));
		expect(pi).toContain("harness-logo");
		expect(oc).toContain("harness-logo");
		expect(cx).toContain("harness-logo");
		expect(gk).toContain("harness-logo");
		expect(new Set([pi, oc, cx, gk]).size).toBe(4);
	});
});
