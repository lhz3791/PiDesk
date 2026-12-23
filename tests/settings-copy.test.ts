import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { McpServerForm } from "../src/renderer/src/features/settings/components/McpServerForm";
import { ProviderForm } from "../src/renderer/src/features/settings/components/ProviderForm";
import { ProviderRow } from "../src/renderer/src/features/settings/components/ProviderRow";
import { translate } from "../src/renderer/src/i18n/messages";

describe("shared CLI settings", () => {
	it.each(["pi", "opencode", "codex"] as const)("keeps permanent notes out of %s forms", (harness) => {
		const props = { harness, onCancel: vi.fn(), onSaved: vi.fn() };
		for (const form of [createElement(ProviderForm, props), createElement(McpServerForm, props)]) {
			const html = renderToStaticMarkup(form);
			expect(html).not.toMatch(/mcp-note|mcp-hint|pi auth|auth\.json/);
			if (harness !== "pi") expect(html).not.toContain("!command");
		}
	});

	it("only labels verified authentication methods", () => {
		const row = (auth?: "oauth" | "api_key") =>
			renderToStaticMarkup(
				createElement(ProviderRow, {
					provider: { id: "openai", api: "responses", baseUrl: "", models: [], auth },
					expanded: false,
					busy: false,
					pendingDelete: false,
					onToggle: vi.fn(),
					onChoose: vi.fn(),
				}),
			);
		expect(row()).not.toContain("data-has-key");
		expect(row()).not.toContain("responses ·");
		expect(row("oauth")).toContain("OAuth");
		expect(row("api_key")).toContain(translate("zh", "provider.authApiKey"));
	});

	it.each(["en", "zh"] as const)("uses the current CLI in %s standby text and neutral shared notices", (locale) => {
		expect(translate(locale, "empty.standby", { name: "Codex CLI" })).toContain("Codex CLI");
		for (const key of [
			"provider.builtinEmpty",
			"provider.defaultUnavailable",
			"store.reconnecting",
			"usage.hint",
		] as const) {
			expect(translate(locale, key)).not.toMatch(/\bpi\b/i);
		}
		expect(translate("en", "provider.oneModel")).toBe("1 model");
	});
});
