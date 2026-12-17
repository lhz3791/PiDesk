/** Static markup and source contract assertions for missing-pi onboarding UI. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PiSetupGuideView } from "../src/renderer/src/features/chat/components/PiSetupGuide";
import { SessionPreviewHeader } from "../src/renderer/src/features/sessions/components/SessionPreviewView";
import { PI_AUTH_COMMAND, PI_INSTALL_COMMAND } from "../src/shared/domain/runtime";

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
	it("renders guided setup steps, copyable commands, and inline retry feedback", () => {
		const initial = renderToStaticMarkup(
			createElement(PiSetupGuideView, {
				checking: false,
				checkFailed: false,
				onRetry: () => undefined,
				onOpenProviders: () => undefined,
			}),
		);
		expect(initial).toContain("请先安装 pi");
		expect(initial).toContain("打开终端");
		expect(initial).toContain(PI_INSTALL_COMMAND);
		expect(initial).toContain(PI_AUTH_COMMAND);
		expect(initial).toContain("配置自定义模型");
		expect(initial).toContain("重新检测");
		expect(initial).not.toContain("仍未检测到 pi");

		const failed = renderToStaticMarkup(
			createElement(PiSetupGuideView, {
				checking: false,
				checkFailed: true,
				onRetry: () => undefined,
				onOpenProviders: () => undefined,
			}),
		);
		expect(failed).toContain("仍未检测到 pi");

		const checking = renderToStaticMarkup(
			createElement(PiSetupGuideView, {
				checking: true,
				checkFailed: false,
				onRetry: () => undefined,
				onOpenProviders: () => undefined,
			}),
		);
		expect(checking).toContain('disabled=""');
		expect(checking).toContain("检测中");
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
