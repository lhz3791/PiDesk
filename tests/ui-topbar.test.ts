/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SessionInsightsControl } from "../src/renderer/src/features/sessions/components/SessionInsightsControl";
import { contextArcPath } from "../src/renderer/src/features/status/lib/context";
import { translate } from "../src/renderer/src/i18n/messages";
import { css, rule } from "./helpers/layout";

describe("topbar actions", () => {
	const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
	const actionsSource = readFileSync(
		fileURLToPath(
			new URL("../src/renderer/src/features/sessions/components/SessionHeaderActions.tsx", import.meta.url),
		),
		"utf8",
	);
	const ring = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/status/components/ContextRing.tsx", import.meta.url)),
		"utf8",
	);
	const history = readFileSync(
		fileURLToPath(
			new URL("../src/renderer/src/features/sessions/components/SessionHistoryControl.tsx", import.meta.url),
		),
		"utf8",
	);
	const control = readFileSync(
		fileURLToPath(
			new URL("../src/renderer/src/features/sessions/components/SessionInsightsControl.tsx", import.meta.url),
		),
		"utf8",
	);
	/** The trigger is the first button; the tabs and the compact action follow it. */
	const trigger = control.slice(control.indexOf("<button"), control.indexOf("</button>"));

	it("does not offer a Restart button", () => {
		// Restarting the process is already covered by choosing a folder; the button
		// only ever duplicated that behaviour and cluttered the header.
		expect(app).not.toContain("Restart");
		expect(app).not.toContain("state.start");
	});

	it("keeps the header to session actions", () => {
		// Language and theme change the interface, not the session: they moved to the
		// sidebar's footer, so the header band is the session's own action row.
		expect(actionsSource).toContain("compact()");
		expect(actionsSource).not.toContain("setLocale");
		expect(actionsSource).not.toContain("toggleTheme");
		expect(actionsSource).not.toContain("ThemeIcon");
	});

	it("draws the session actions as bare glyphs", () => {
		// A label made the header band read like a toolbar; the context ring says the
		// same, with the tooltip carrying the words and the token counts.
		expect(trigger).toContain("<ContextRing ");
		expect(trigger).not.toMatch(/>\s*\{t\(/);
		expect(trigger).toContain('aria-label={t("insights.title")}');
	});

	it("opens the details card instead of compacting", () => {
		// The ring was the action: reaching for the numbers compacted the session.
		// The trigger now only opens the card, and compaction is one named button
		// inside it on the far side of the figures and the hint.
		expect(control).toContain("onClick={() => void toggle()}");
		expect(control).toContain('aria-haspopup="dialog"');
		expect(control).toContain("useDismissPopover(open, ref, close)");
		expect(trigger).not.toContain("onCompact");
		expect(control).toContain('className="insights-compact"');
		const compactButton = control.slice(
			control.indexOf('className="insights-compact"'),
			control.lastIndexOf("</button>"),
		);
		expect(compactButton).toContain('t("context.compact")');
		expect(compactButton).not.toMatch(/<Icon|<svg/);
		expect(translate("zh", "context.compact")).toBe("压缩");
		expect(control).toContain('t("context.compactHint")');
		expect(control).toContain('aria-label={compacting ? t("status.compacting") : t("context.compactLabel")}');
		expect(control).toContain("disabled={!enabled || compacting || !canCompact}");
	});

	it("keeps one button per reading when they differ", () => {
		// Context and usage are one reading of what the session consumed, so they
		// share a card; the outline is a reading of what it contains and hangs off its
		// own button beside the ring. Two glyphs, two cards, no fold and no tab strip.
		expect(actionsSource).toContain("<SessionInsightsControl");
		expect(actionsSource).toContain("<SessionHistoryControl");
		expect(actionsSource).not.toContain("UsageControl");
		expect(actionsSource).not.toContain("onHistory={");
		expect(control).not.toContain('role="tablist"');
		expect(control).toContain("<UsagePanel />");
		// The outline left the consumption card: neither its panel nor a fold inside
		// it survives here.
		expect(control).not.toContain("HistoryPanel");
		expect(control).not.toContain("historyExpanded");
		expect(history).toContain("<HistoryPanel onClose={close} />");
		expect(history).toContain('aria-label={t("insights.history")}');
		expect(history).toContain("useDismissPopover(open, ref, close)");
	});

	it("keeps the window fill and the bill in one card", () => {
		// The window fill and the bill are the same consumption read twice: the head
		// carries the compaction the fill calls for, a meter reads the fill, the report
		// below carries the cost. Two headings — one for the gauge, one for the bill —
		// read as two subjects, and a second card would read as a second session.
		const body = control.slice(control.indexOf('className="header-card-body"'));
		expect(control.match(/className="header-card"/g)).toHaveLength(1);
		expect(body).toContain('className="insights-context-usage"');
		expect(body).toContain('t("insights.contextLabel")');
		expect(body).toContain("<strong>{params.percent}</strong>");
		expect(body).toContain('t("insights.contextUsed", params)');
		expect(body).toContain('t("insights.contextLimit", params)');
		expect(body.indexOf("insights.contextLimit")).toBeLessThan(body.indexOf('className="insights-meter"'));
		expect(body).toContain('className="insights-meter"');
		expect(control).toContain('t("insights.contextUsage"');
		// The compaction sits in the window row beside its figures, not in a heading
		// above them; the card needs no "Usage" title to say what the bill is.
		expect(body.indexOf('className="insights-context"')).toBeLessThan(body.indexOf('className="insights-compact"'));
		expect(control).not.toContain("insights-section-head");
		expect(body).toContain('className="insights-compact"');
		// The compaction hint rides on the action as a tooltip, not a visible line.
		expect(body).toContain('title={t("context.compactHint")}');
		expect(body).toContain("<UsagePanel />");
	});

	it("reports compaction once, through the header pill", () => {
		// The click used to add a toast saying the same thing as the pill, which read
		// as two compactions running. The outcome now names the reason (see
		// `reportCompaction`), and neither the raw text pi refused with nor a raw
		// exception may come back as a toast title.
		const store = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/store.ts", import.meta.url)), "utf8");
		const body = store.slice(store.indexOf("async compact()"), store.indexOf("handleStatus(payload) {"));
		expect(body).toContain("window.pi.compact()");
		expect(body).toContain("reportCompaction(");
		expect(body).not.toContain('pushNotice("info"');
	});

	it("draws context usage as a ring on the session button", () => {
		// The arc is real geometry from `contextArcPath`, not a dashed circle: on the
		// app's Chromium a dash pattern painted off the track at this size.
		const render = (compacting: boolean, contextPercent: number | null) =>
			renderToStaticMarkup(
				createElement(SessionInsightsControl, {
					compacting,
					contextPercent,
					contextTokens: null,
					contextWindow: null,
					enabled: true,
					onCompact: () => {},
				}),
			);
		for (const percent of [null, 0, 100]) {
			const busy = render(true, percent);
			expect(busy).toContain('aria-busy="true"');
			expect(busy).toContain(`d="${contextArcPath(82)}"`);
			const idle = render(false, percent);
			expect(idle).toContain('aria-busy="false"');
			expect(idle).toContain(`d="${contextArcPath(percent)}"`);
		}
		expect(ring).toContain("d={contextArcPath(percent)}");
		expect(ring).not.toContain("strokeDashoffset");
	});

	it("marks the ring as unmeasured after a compaction", () => {
		// pi reports no context size until an assistant replies after the compaction;
		// the dashed track keeps the empty ring from reading as 0% used.
		expect(ring).toContain('data-state={percent === null ? "unknown" : undefined}');
		expect(css).toContain('.compact-ring[data-state="unknown"] .compact-ring-track');
	});

	it("keeps the exact token counts in the card and the tooltip", () => {
		// The ring shows pressure, not the numbers that used to sit in the status bar;
		// both the tooltip and the card spell them out.
		expect(control).toContain('t("insights.contextUsage"');
		expect(control).toContain("formatContextTokens(contextTokens)");
		expect(control).toContain("formatContextTokens(contextWindow)");
		expect(control).toContain("contextTone(contextPercent)");
	});

	it("colours the arc only once the window is worth acting on", () => {
		expect(rule(".compact-ring-fill")).toMatch(/stroke:\s*var\(--accent\)/);
		expect(rule('.insights-button[data-tone="warn"] .compact-ring-fill')).toMatch(/stroke:\s*var\(--warning\)/);
		expect(rule('.insights-button[data-tone="danger"] .compact-ring-fill')).toMatch(/stroke:\s*var\(--danger\)/);
	});
});
