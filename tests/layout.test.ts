/**
 * Layout regression guards.
 *
 * The renderer relies on a fixed-height flex column: the transcript scrolls on its
 * own, and the composer stays pinned to the bottom of the window.
 * That only works while every link in the chain opts out of flexbox's default
 * `min-height: auto`; a single omission lets tall content stretch the column and
 * push the composer outside the viewport. These assertions catch that class of
 * regression without needing a full browser.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { SCROLLBAR_HIT_PX } from "../src/renderer/src/shared/lib/stick-to-bottom";
import { css, mediaBlock, rule } from "./helpers/layout";

describe("app layout", () => {
	it("keeps the wrench neutral without a card, status highlight or file counts", () => {
		const header = rule(".tool-chip-header");
		expect(header).toContain("width: fit-content");
		expect(header).toContain("max-width: 100%");
		expect(header).toContain("background: transparent");
		expect(header).toContain("border: none");
		expect(header).toContain("font-size: var(--font-ui)");
		expect(header).toContain("color: var(--text-muted)");
		expect(header).toContain("min-height: 24px");
		expect(rule(".tool-count")).toContain("font-variant-numeric: tabular-nums");
		expect(rule(".tool-count")).toContain("color: var(--text-muted)");
		expect(rule(".tool-count")).toContain("transform: translateY(-1px)");
		expect(header).not.toContain("transform:");
		expect(rule(".tool-chip")).not.toMatch(/background|border/);
		expect(rule(".tool-chip-header > .ui-icon")).toContain("flex: none");
		expect(rule(".tool-chip-header > .ui-icon")).toContain("color: var(--text-muted)");
		expect(css).not.toMatch(/\.tool-types|\.tool-file-count/);
		expect(css).not.toContain(".tool-diffstat");
	});

	it("fades the running tool header as one row when motion is enabled", () => {
		const motion = mediaBlock("(prefers-reduced-motion: no-preference)");
		const active = motion.match(/\.tool-chip-header:has\(> \.tool-count\[data-running="true"\]\)\s*\{([^}]*)\}/)?.[1];
		expect(active).toContain("animation: tool-breathe 1s ease-in-out infinite alternate");
		expect(active).not.toMatch(/color:|transform/);
		expect(css.match(/animation: tool-breathe/g)).toHaveLength(1);
		expect(css).toMatch(/@keyframes tool-breathe\s*\{\s*to\s*\{\s*opacity: 0\.58;\s*\}\s*\}/);
	});

	it("keeps a folded tool group on one line and contains long commands after expansion", () => {
		expect(rule(".tool-summary")).toContain("min-width: 0");
		expect(rule(".tool-summary")).toContain("text-overflow: ellipsis");
		expect(rule(".tool-summary")).toContain("white-space: nowrap");
		expect(rule(".tool-group-items")).toContain("grid-template-columns: minmax(0, 1fr)");
	});

	it("aligns tool and thinking disclosures inside the expanded activity", () => {
		expect(rule(".tool-group-items .thinking")).toContain("padding: 4px 8px");
		expect(rule(".tool-group-items .tool-chip-header")).toContain("padding-inline: 8px");
		expect(rule(".tool-group-items .tool-chip-header > .ui-icon")).toContain("order: -1");
		expect(rule(".tool-group-items > .thinking-body")).toContain("font-size: var(--font-ui)");
	});

	it("pins expanded top-level tool headers flush across the column without pill chrome", () => {
		expect(rule(".transcript")).toContain("--transcript-pad-top: 22px");
		expect(mediaBlock("(max-width: 860px)")).toMatch(/\.transcript\s*\{[^}]*--transcript-pad-top:\s*14px/);
		const sticky = rule('.tool-chip-header[data-sticky="true"]');
		expect(sticky).toContain("position: sticky");
		expect(sticky).toContain("top: calc(-1 * var(--transcript-pad-top, 22px))");
		expect(sticky).toContain("z-index: 3");
		expect(sticky).toContain("width: 100%");
		expect(sticky).toContain("border-radius: 0");
		expect(sticky).toContain("border-bottom: 1px solid transparent");
		expect(sticky).toContain("background: var(--bg)");
		const stuck = rule('.tool-chip > .tool-chip-header[data-stuck="true"]');
		expect(stuck).toContain("border-bottom-color: var(--border)");
		expect(stuck).toContain("animation: none");
		expect(stuck).not.toContain("box-shadow");
		expect(stuck).not.toContain("999px");
		expect(css).not.toContain(".tool-collapse-hint");
		const motion = mediaBlock("(prefers-reduced-motion: no-preference)");
		expect(motion).toMatch(/\.tool-chip-header\[data-sticky="true"\]\s*\{[^}]*transition:\s*border-bottom-color/);
	});

	it("keeps long CLI paths readable and kernel update controls reachable", () => {
		expect(rule(".kernel-path")).toContain("overflow-wrap: anywhere");
		expect(rule(".kernel-path")).toContain("user-select: text");
		expect(rule(".kernel-title .kernel-icon")).toContain("color: var(--accent)");
		expect(rule(".kernel-name")).toContain("flex-wrap: wrap");
		expect(rule(".kernel-action")).toContain("margin-left: auto");
		expect(rule(".kernel-config:focus-visible")).toContain("background: var(--accent-soft)");
		expect(rule(".kernel-dialog .dialog-body")).toContain("overflow-y: auto");
		expect(rule(".kernel-dialog .dialog-footer")).toContain("flex-wrap: wrap");
		expect(rule(".kernel-heading")).toContain("flex-wrap: wrap");
		expect(rule(".kernel-dialog .dialog-footer > :first-child")).toContain("display: inline-flex");
	});

	it("keeps update release notes scrollable and legible inside the update dialog", () => {
		expect(rule(".update-dialog")).toContain("width: min(460px, 92vw)");
		expect(rule(".update-dialog-head")).toContain("flex-wrap: wrap");
		expect(rule(".update-dialog-version")).toContain("color: var(--accent)");
		expect(rule(".update-dialog-version")).toContain("background: var(--accent-soft)");
		const notes = rule(".update-notes");
		expect(notes).toContain("overflow-y: auto");
		expect(notes).toContain("background: var(--bg-sunken)");
		expect(notes).toContain("user-select: text");
	});
	it("animates the incoming viewport independently of history and respects reduced motion", () => {
		const motion = mediaBlock("(prefers-reduced-motion: no-preference)");
		expect(motion).toMatch(
			/\.topbar-title,\s*\.transcript\[data-entering="true"\]\s*\{\s*animation: session-enter 160ms ease-out/,
		);
		expect(motion).toContain("animation: session-enter 120ms 120ms ease-out backwards");
		expect(rule(".transcript-opening")).toContain("color: var(--text-muted)");
		expect(css).toMatch(/@keyframes session-enter\s*\{\s*from\s*\{\s*opacity: 0;\s*transform: translateX\(8px\)/);
	});

	it("truncates a command used as the tool name before it pushes the status out of the chip", () => {
		const name = rule(".tool-name");
		expect(name).toContain("flex: 0 1 auto");
		expect(name).toContain("min-width: 0");
		expect(name).toContain("overflow: hidden");
		expect(name).toContain("text-overflow: ellipsis");
		expect(css).not.toContain(".tool-duration");
		expect(css).not.toContain('.footer-meta[data-role="elapsed"]');
		expect(rule(".tool-status")).toContain("flex: none");
	});

	it("centers the load-earlier pagination control with theme custom properties", () => {
		const bar = rule(".transcript-load-earlier");
		expect(bar).toContain("display: flex");
		expect(bar).toContain("justify-content: center");
		const btn = rule(".transcript-load-earlier-btn");
		expect(btn).toContain("color: var(--text-muted)");
		expect(btn).toContain("background: var(--bg-sunken)");
		expect(btn).toContain("border: 1px solid var(--border)");
	});

	it("reserves the Markdown scrollbar before WebKit positions the next line on first render", () => {
		const pre = rule(".markdown pre");
		expect(pre).toContain("overflow-x: scroll");
		expect(pre).toContain("padding: 12px 14px 2px");
		expect(mediaBlock("(max-width: 860px)")).toMatch(/\.markdown pre\s*\{\s*padding: 10px 12px 2px/);
	});
	it("wraps long edits without per-line scrollbars covering either half of the diff", () => {
		expect(rule(".diff-split")).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)");
		expect(rule('.diff-split-row[data-kind="change"]')).toContain("display: contents");
		// Large diffs skip off-screen chunk layout and paint via content-visibility.
		expect(rule(".diff-chunk")).toContain("content-visibility: auto");
		expect(rule(".diff-split-chunk")).toContain("content-visibility: auto");
		expect(rule(".diff-split-chunk")).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)");
		expect(rule('.diff-split:not([data-sides="both"]) .diff-split-chunk')).toContain(
			"grid-template-columns: minmax(0, 1fr)",
		);
		expect(rule(".diff-cell")).toContain("min-width: 0");
		expect(rule(".diff-cell-lineno")).toContain("min-width: 40px");
		const code = rule(".diff-cell-text");
		expect(code).toContain("min-width: 0");
		expect(code).toContain("white-space: pre-wrap");
		expect(code).toContain("overflow-wrap: anywhere");
		expect(code).not.toMatch(/overflow(?:-[xy])?\s*:/);
		expect(css).not.toContain(".diff-cell-text::-webkit-scrollbar");
	});
	it("pins the app grid row to the viewport instead of sizing to content", () => {
		const app = rule(".app");
		expect(app).toContain("minmax(0, 1fr)");
		expect(app).toContain("height: 100%");
	});
	it("lets both rails and the transcript share the columns", () => {
		// Both side rails fold to a handle strip, so their columns follow the
		// rails' animated widths instead of fixed pixel tracks.
		expect(rule(".app")).toMatch(/grid-template-columns:\s*auto 1fr auto/);
	});
	it("lets the transcript shrink so it scrolls rather than stretching", () => {
		const transcript = rule(".transcript");
		expect(transcript).toMatch(/min-height:\s*0/);
		expect(transcript).toMatch(/overflow-y:\s*auto/);
	});
	it("keeps the main column from growing past the viewport", () => {
		const main = rule(".main");
		expect(main).toMatch(/min-height:\s*0/);
		expect(main).toMatch(/overflow:\s*hidden/);
	});
	it("gives the composer its own row instead of the chat's last lines", () => {
		const composer = rule(".composer");
		expect(composer).toMatch(/flex:\s*none/);
		expect(composer).not.toMatch(/position:\s*absolute/);
		expect(css).not.toContain(".statusbar");
	});
	it("leaves space between the composer and the window edge", () => {
		expect(rule(".composer")).toMatch(/padding:\s*10px 0 6px/);
	});
	it("names the project on the composer card, outside the input box", () => {
		// A blank session's title is only "New session" and the rail can be folded, so
		// the composer says which folder the prompt runs in. The line sits on the card
		// above the box — never inside it — so it cannot shorten the textarea.
		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/Composer.tsx", import.meta.url)),
			"utf8",
		);
		const strip = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/workspace/components/ProjectStrip.tsx", import.meta.url)),
			"utf8",
		);
		// The strip is a sibling of the box inside the card, not a row of the box.
		const card = composer.slice(composer.indexOf('className="composer-card"'));
		expect(card).toMatch(
			/className="composer-strip"\s*>\s*<ProjectStrip \/>\s*<StatusMetrics \/>\s*<\/div>\s*<div className="composer-box"/,
		);
		expect(rule(".status-metrics")).toContain("margin-left: auto");
		expect(rule(".composer-card")).toContain("container-type: inline-size");
		expect(strip).toContain("state.workspaces[state.activeWorkspaceKey]?.label");
		// The project doubles as the switcher and the workspace actions include a new chat.
		expect(strip).toContain("openWorkspace(");
		expect(strip).toContain("newSession({ harnessId: activeHarness })");
		// Only Settings may persist the default. The strip passes a one-off choice.
		expect(strip).toContain("harnessId: item.id");
		expect(strip).not.toContain("setDefaultHarness");
		expect(rule(".composer-strip")).toMatch(/display:\s*flex/);
		expect(rule(".strip-label")).toEqual(rule(".strip-button"));
		expect(rule(".strip-label")).not.toContain("cursor: pointer");
		expect(css).not.toContain(".strip-label:hover");
		expect(rule(".strip-name")).toMatch(/text-overflow:\s*ellipsis/);
		// The header keeps only the session: the project left the topbar with it.
		const header = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
		expect(header).not.toContain("ActiveProject");
		expect(header).not.toContain("StatusBar");
	});
	it("draws the branch on the composer row in the project chip's shape", () => {
		// The project and the branch open the same kind of menu from the same row
		// but used to look like two widgets: a sans-serif strip button beside a
		// mono pill, with a typed ▾ next to a drawn chevron. The branch now wears
		// the strip's button, and both carets come from the icon set.
		const strip = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/workspace/components/ProjectStrip.tsx", import.meta.url)),
			"utf8",
		);
		const chip = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/workspace/components/BranchChip.tsx", import.meta.url)),
			"utf8",
		);
		expect(strip).toContain('<BranchChip branch={branch} variant="strip"');
		expect(chip).toContain('className={strip ? "strip-button" : "git-branch"}');
		// A typed glyph renders at the system font's size and baseline, not ours.
		expect(chip).not.toContain("▾");
		expect(css).not.toContain(".git-branch-caret");
		expect(strip.indexOf("<HarnessChip />")).toBeGreaterThan(-1);
		expect(strip.indexOf("<HarnessChip />")).toBeLessThan(strip.indexOf("<FolderIcon"));
		expect(strip).toContain('className="strip-menu" data-kind="harness"');
		expect(rule(".strip-menu-item:disabled")).toContain("cursor: not-allowed");
		expect(rule(".strip-menu-meta")).toContain("margin-left: auto");
	});
	it("sizes the harness menu to its icons, longest name and status within the composer", () => {
		const menu = '.strip-menu[data-kind="harness"]';
		expect(rule(menu)).toContain("width: max-content");
		expect(rule(menu)).toContain("min-width: 0");
		expect(rule(menu)).toContain("max-width: min(320px, 100cqi - 6px)");
		expect(rule(menu)).toContain("grid-template-columns: max-content minmax(0, 1fr) max-content");
		expect(rule(menu)).toContain("column-gap: min(8px, 3cqi)");
		expect(rule(menu)).toContain("overflow-y: auto");
		expect(rule(`${menu} .strip-menu-item`)).toContain("grid-template-columns: subgrid");
		expect(rule(`${menu} .strip-menu-item`)).toContain("padding-inline: min(10px, 4cqi)");
		expect(rule(`${menu} .strip-menu-name`)).toContain("overflow-wrap: anywhere");
	});
	it("never puts a horizontal scrollbar across the transcript", () => {
		// `overflow-y: auto` makes the computed `overflow-x` `auto` as well, so one
		// wide element (a big image, a wide table) drew a horizontal scrollbar at
		// the bottom of the chat area. Wide content is clipped, not scrolled.
		const transcript = rule(".transcript");
		expect(transcript).toMatch(/overflow-x:\s*hidden/);
		expect(transcript).toMatch(/overflow-y:\s*auto/);
	});
	it("preserves row spacing and measured heights across virtual pages", () => {
		expect(rule(".history-page")).toContain("flex: none");
		expect(rule(".history-page > * + *")).toContain("margin-top: 18px");
		expect(rule('.history-page[data-last="assistant"] + .message[data-kind="assistant"]')).toContain("margin-top: 6px");
	});
	it("limits WebKit busy animations to GPU-composited spinners", () => {
		expect(css).toContain('.app[data-tauri] :is(.dot[data-pulse="true"]');
		expect(css).not.toContain(".app[data-tauri] .stop-button::before");
		const motion = mediaBlock("(prefers-reduced-motion: no-preference)");
		expect(motion).toContain(
			'.sidebar[data-collapsed="false"] .project-fold-region[data-expanded="true"] .session-mark svg',
		);
		expect(motion).toContain(".stop-ring");
		expect(motion).toContain("animation: session-spin");
		expect(css).toContain("transform: rotate(1turn)");
	});
	it("keeps the sent clock out of the user bubble and shows it on hover", () => {
		// As a last line inside the bubble the clock added a row to every prompt, so
		// it moved into the hover row beside the bubble. It keeps its width while
		// invisible, or the bubble would jump sideways whenever the row is pointed at.
		const clock = rule(".message-time");
		expect(clock).toMatch(/opacity:\s*0/);
		expect(clock).toMatch(/flex:\s*none/);
		expect(clock).not.toMatch(/display:\s*block/);
		expect(rule(".message:hover .message-time")).toMatch(/opacity:\s*1/);
	});
});

describe("notice layout", () => {
	it("keeps toast details to one line until the reader expands them", () => {
		expect(rule(".notice")).toContain("background: var(--bg-elevated)");
		expect(rule(".notice")).toContain("border: 1px solid var(--border)");
		expect(rule('.notice[data-expanded="false"] .notice-detail')).toContain("text-overflow: ellipsis");
		expect(rule('.notice[data-expanded="true"] .notice-body')).toContain("overflow-y: auto");
	});

	it("wraps a long upstream error inside its card", () => {
		// Provider failures reach the transcript as one raw string, and a 524 is a
		// whole JSON document with a URL that has no space to break at. The body is
		// a flex item with `min-width: 0`, so without `overflow-wrap` the text only
		// overflows the notice box and the transcript clips it at the window edge.
		expect(rule(".notice-body")).toMatch(/overflow-wrap:\s*anywhere/);
	});
});

describe("WebKit rendering", () => {
	it("isolates the clock and scrollbar and disables backdrop-filter on Tauri Linux windows", () => {
		const small = rule(".app[data-tauri] :is(.status-metrics, .transcript-scrollbar)");
		expect(small).toContain("contain: layout paint");
		expect(small).toContain("font-variant-numeric: tabular-nums");
		const noBlur = rule(
			".app[data-tauri]\n\t:is(.notice, .header-card, .row-menu-popover, .rail-popover, .session-config-popover, .dialog-backdrop)",
		);
		expect(noBlur).toContain("backdrop-filter: none");
	});

	it("contains WebKit painting at the scrolling viewports, not per message", () => {
		expect(rule(".app[data-tauri] :is(.transcript, .viewer-body)")).toContain("contain: layout paint");
		expect(rule(".message")).not.toContain("will-change");
		expect(rule(".session-open")).not.toContain("padding-right");
	});
});

describe("provider form layout", () => {
	const form = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/ProviderForm.tsx", import.meta.url)),
		"utf8",
	);

	it("keeps identity fields together and model inputs in a predictable grid", () => {
		expect(form).toContain('<div className="provider-identity">');
		const grid = rule(".provider-model-grid");
		expect(grid).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
		expect(grid).toContain("align-items: end");
		expect(rule(".provider-model-meta")).toContain("justify-content: space-between");
		expect(rule(".provider-model-remove")).toContain("flex: none");
	});

	it("stacks fields on narrow screens and keeps checkboxes compact", () => {
		const compact = mediaBlock("(max-width: 540px)");
		expect(compact).toContain(".provider-model-grid");
		expect(compact).toContain("grid-template-columns: minmax(0, 1fr)");
		expect(rule(".provider-check input")).toContain("width: 14px");
	});

	it("constrains the editor and lets its form body scroll", () => {
		const dialog = rule(".provider-dialog");
		expect(dialog).toContain("display: flex");
		expect(dialog).toContain("max-height: min(86vh, 760px)");
		const body = rule(".provider-dialog .dialog-body");
		expect(body).toContain("min-height: 0");
		expect(body).toContain("overflow-y: auto");
	});

	it("marks where a fetched model's specs came from", () => {
		// A filled-in number is only trustworthy if the row says who supplied it:
		// pi's catalog, or the endpoint's bare id with pi's defaults behind it.
		expect(form).toContain('className="provider-model-source"');
		expect(form).toContain("data-source={row.source}");
		expect(form).toContain('"provider.sourceCatalog"');
		expect(form).toContain('"provider.sourceEndpoint"');
		const badge = rule(".provider-model-source");
		expect(badge).toContain("flex: none");
		expect(badge).toContain("margin-left: auto");
		expect(badge).toContain("white-space: nowrap");
		expect(badge).toContain("var(--text-faint)");
		const known = rule('.provider-model-source[data-source="catalog"]');
		expect(known).toContain("var(--accent)");
		expect(known).toContain("var(--accent-soft)");
		// The badge shares the flags row, which must wrap instead of squeezing them.
		expect(rule(".provider-model-meta")).toContain("flex-wrap: wrap");
	});

	it("names the key header choice instead of leaving a bare switch", () => {
		// A lone switch read as an unexplained extra row, and its thumb never moved
		// because the CSS keyed off `aria-checked` while the attribute sat on the
		// wrapping button. Two named halves make the modes and the click target obvious.
		expect(form).toContain('<span>{t("provider.authHeader")}</span>');
		expect(form).toContain('className="settings-choices"');
		expect(form).toContain('t("provider.authHeaderDefault")');
		expect(form).toContain('t("provider.authHeaderBearer")');
		expect(form).toContain('t("provider.authHeaderHint")');
		expect(form).not.toContain("switch-row");
		expect(css).not.toContain("switch-row");
	});

	it("keeps help on fields and reserves inline hints for fetch results", () => {
		expect(form).toContain('title={harness === "pi" && !provider?.hasKey ? t("provider.apiKeyEnv") : undefined}');
		expect(form).toContain('title={t("provider.catalogUrlHint")}');
		expect(form).toContain('className="mcp-hint" role="status"');
		expect(form).not.toContain('className="mcp-note"');
		expect(css).not.toContain(".mcp-field > .mcp-hint");
		expect(rule(".mcp-hint")).toContain("color: var(--text-faint)");
	});
});

describe("composer pickers", () => {
	it("keeps the shared permissions shield visible and distinguishes elevated settings", () => {
		expect(rule('.session-config-control[data-kind="permissions"]')).toContain("flex: none");
		expect(css).toMatch(
			/@container \(min-width: 521px\)\s*\{\s*\.session-config-control\[data-kind="permissions"\] > \.session-config-popover\s*\{\s*width: 336px/,
		);
		expect(css).not.toContain(".session-permission-detail");
		expect(rule('[data-remote="mobile"] .session-config-control > .permissions-trigger')).toContain("width: 34px");
		for (const tone of ["success", "muted", "accent", "warning", "alert", "danger"]) {
			expect(rule(`.session-config-control > .permissions-trigger[data-tone="${tone}"]`)).toContain(
				`color: var(--${tone === "muted" ? "text-muted" : tone})`,
			);
		}
	});

	it("aligns the composer icons with the model and level labels", () => {
		expect(rule(".session-config-control > button")).toContain("line-height: 1.4");
		expect(rule(".session-config-control > button span")).not.toMatch(/padding-block-start|padding-top/);
		for (const selector of [".session-config-control > button", ".codex-fast-mode", ".send-button"]) {
			expect(rule(selector)).toContain("align-items: center");
		}
		for (const selector of [".session-config-control > button", ".codex-fast-mode"]) {
			expect(rule('[data-remote="mobile"] .composer-submit ' + selector)).toContain("height: 34px");
		}
	});

	it("leaves space for the model when the shield, stop and send are visible", () => {
		const compact = css
			.split("@container (max-width: 320px) {")
			.find((section) => section.trimStart().startsWith(".composer-submit {"));
		expect(compact).toMatch(/\.composer-submit\s*\{\s*gap: 2px/);
		expect(compact).toMatch(/\.status-model\s*\{\s*padding-inline-end: 3px/);
		expect(compact).toMatch(/\[data-kind="model"\] > button svg\s*\{\s*display: none/);
		expect(mediaBlock("(max-width: 860px)")).toMatch(/\.composer-submit \.codex-fast-mode\s*\{\s*height: 34px/);
	});

	it("keeps a 28px fast mode target and highlights only the bolt when pressed", () => {
		const button = rule(".codex-fast-mode");
		expect(button).toContain("flex: none");
		expect(button).toContain("justify-content: center");
		expect(rule('.codex-fast-mode + .session-config-control[data-kind="model"] > .status-model')).toContain(
			"padding-inline-start: 2px",
		);
		expect(button).toContain("width: 28px");
		expect(button).toContain("height: 28px");
		expect(button).not.toMatch(/background|border|box-shadow/);
		expect(rule(".codex-fast-mode:hover")).not.toMatch(/background|border|box-shadow/);
		const active = rule('.codex-fast-mode[aria-pressed="true"]');
		expect(active).toContain("color: var(--accent)");
		expect(active).not.toMatch(/background|border|box-shadow/);
	});

	it("anchors desktop segments above the trigger and leaves space for adjacent composer controls", () => {
		expect(rule('.session-config-control[data-kind="thinking"]')).toContain("flex: none");
		expect(rule(".session-config-popover")).toContain("bottom: calc(100% + 8px)");
		const menu = rule(".composer-inline-options .session-config-popover");
		expect(menu).toContain("width: max-content");
		expect(menu).toContain("min-width: 184px");
		expect(menu).toContain("max-width: min(480px, 100cqi - 180px)");
		expect(rule(".composer-inline-options .session-options-choice")).toContain("min-width: 44px");
		expect(rule('.session-config-popover[data-kind="tray"]')).toContain("overflow-y: auto");
	});
});

describe("scoped models in the model picker", () => {
	const dialog = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/ProviderDialog.tsx", import.meta.url)),
		"utf8",
	);
	const picker = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/models/components/SessionConfigControl.tsx", import.meta.url)),
		"utf8",
	);
	const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");

	it("keeps the scope tabs above the scrollable model list", () => {
		expect(picker).toContain("favorites?.keys.length");
		expect(picker).toContain("modelsForScope");
		expect(picker).toContain("useModelFavorites(");
		expect(picker).toContain("<ModelScopeTabs");
		expect(rule(".picker-scope .panel-tab")).toContain("flex: 1");
		expect(rule(".picker-panel")).toContain("min-height: 0");
		expect(rule(".picker-list")).toContain("overflow-y: auto");
		expect(rule(".picker-group .picker-option")).toContain("width: 100%");
		expect(dialog).not.toContain("ScopedModelsCard");
		expect(css).not.toContain(".scoped-models");
	});

	it("floats a star only on the hovered or focused row across every kernel", () => {
		expect(picker).toContain("useModelFavorites(open ? sessionKey : undefined)");
		expect(picker).not.toContain("supportsFavorites");
		expect(picker).toContain("data-keyboard={keyboardNavigation && index === active}");
		expect(rule(".picker-favorite-row")).toContain("position: relative");
		const star = rule(".picker-favorite");
		expect(star).toContain("position: absolute");
		expect(star).toContain("opacity: 0");
		expect(star).toContain("pointer-events: none");
		const active = '.picker-favorite-row:is(:hover, :focus-within, [data-keyboard="true"]) [data-active="true"]';
		expect(rule(active)).toContain("padding-inline-end: 38px");
		expect(rule(`${active} + .picker-favorite`)).toContain("opacity: 1");
		expect(rule(`${active} + .picker-favorite`)).toContain("pointer-events: auto");
		expect(rule('.picker-favorite[aria-pressed="true"]')).toContain("color: var(--accent)");
	});

	it("binds Ctrl+P to pi's scoped-model cycle", () => {
		expect(app).toContain('event.key.toLowerCase() === "p"');
		expect(app).toContain("cycleModel()");
	});
});

describe("default model in the provider list", () => {
	const dialog = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/ProviderDialog.tsx", import.meta.url)),
		"utf8",
	);
	const row = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/ProviderRow.tsx", import.meta.url)),
		"utf8",
	);
	const icons = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/icons.tsx", import.meta.url)),
		"utf8",
	);

	it("states the default above the endpoints, in the accent it is awarded in", () => {
		// The pair lives in settings.json, not in any provider, so it is one card
		// rather than a fact inferred from a highlighted row.
		expect(dialog).toContain("<ProviderDefaultCard");
		expect(dialog).toContain("window.pi.setDefaultModel");
		const card = rule(".provider-default");
		expect(card).toContain("display: flex");
		expect(card).toContain("flex-wrap: wrap");
		expect(card).toContain("var(--bg-sunken)");
		expect(rule('.provider-default[data-set="true"]')).toContain("var(--accent-border)");
		expect(rule('.provider-default[data-set="true"] .provider-default-mark')).toContain("var(--accent)");
		// A long reference must not widen the dialog.
		expect(rule(".provider-default-value")).toContain("text-overflow: ellipsis");
		expect(rule(".provider-default-main")).toContain("min-width: 0");
	});

	it("folds the models under their provider and marks the chosen one", () => {
		expect(row).toContain('className="provider-default-toggle"');
		expect(row).toContain("aria-checked={chosen}");
		expect(row).toContain("onChoose(chosen ? null : { provider: provider.id, id: model.id })");
		expect(rule(".provider-entry")).toContain("flex-direction: column");
		expect(rule(".provider-model-rows")).toContain("border-left: 1px solid var(--border)");
		expect(rule('.provider-model-row[data-default="true"]')).toContain("var(--accent-soft)");
		expect(rule('.provider-default-toggle[aria-checked="true"]')).toContain("var(--accent)");
		// A ring with a check, not a star: a star reads as "favourite", while this
		// control only says which model a new session starts with.
		expect(icons).toContain("DefaultCheckIcon");
		expect(icons).toContain("<circle");
		expect(icons).not.toContain("M12 3.6");
		// The chevron turns with the fold it opens.
		expect(rule('.provider-disclosure[aria-expanded="true"] svg')).toContain("transform: rotate(90deg)");
	});

	it("keeps the folded list scrollable and readable on a phone", () => {
		const list = rule(".provider-list");
		expect(list).toContain("max-height: min(42vh, 340px)");
		expect(rule(".mcp-list")).toContain("overflow-y: auto");
		expect(rule(".provider-model-specs")).toContain("flex-wrap: wrap");
		expect(row).not.toContain("provider-model-key");
		expect(rule(".provider-model-specs:empty")).toContain("display: none");
		const compact = mediaBlock("(max-width: 540px)");
		expect(compact).toContain(".provider-default");
		expect(compact).toContain(".provider-model-rows");
		// The actions wrap under the text column instead of squeezing the model name.
		expect(compact).toContain(".provider-default-main + *");
		expect(rule(".provider-default-provider")).toContain("text-transform: none");
	});
});

describe("skill manager", () => {
	it("keeps long previews selectable and paths visible on small screens", () => {
		expect(rule(".skill-row")).toContain("flex: none");
		expect(rule(".skill-description")).toContain("text-overflow: ellipsis");
		expect(rule(".skill-title")).toContain("text-overflow: ellipsis");
		expect(rule(".skill-path")).toContain("overflow-wrap: anywhere");
		const content = rule(".skill-content");
		expect(content).toContain("overflow-y: auto");
		expect(content).toContain("white-space: pre-wrap");
		expect(content).toContain("user-select: text");
		expect(rule(".skill-warning")).toContain("var(--danger-text)");
	});
});

describe("model provider tabs", () => {
	const dialog = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/ProviderDialog.tsx", import.meta.url)),
		"utf8",
	);

	it("separates custom and built-in provider configurations by tab", () => {
		expect(dialog).toContain('className="panel-tabs provider-tabs"');
		expect(dialog).toContain('role="tablist"');
		expect(dialog).toContain("listBuiltinProviders");
		expect(dialog).toContain('t("provider.tabCustom")');
		expect(dialog).toContain('t("provider.tabBuiltin")');
		expect(dialog).toContain('t("provider.builtinEmpty")');
		expect(dialog).not.toContain("provider.builtinNote");
		expect(dialog).not.toContain("config.path");
		expect(dialog).not.toContain('auth: "api_key"');
		expect(dialog).toContain('t("provider.deleteHint")');
		expect(dialog).toContain('tab === "custom" ? () => setEditing');
		expect(rule(".provider-tabs")).toContain("margin: 0 16px 8px");
		expect(rule(".provider-tabs .panel-tab")).toContain("flex: 1");
	});
});

describe("window chrome", () => {
	it("puts both panel controls and navigation on the draggable title row", () => {
		const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
		const app = readFileSync(new URL("../src/renderer/src/app/Titlebar.tsx", import.meta.url), "utf8");
		expect(config.app.windows[0].decorations).toBe(false);
		expect(app).toMatch(/className="titlebar" data-tauri-drag-region=[^>]+>[\s\S]*?<WindowControls \/>/);
		expect(rule(".app")).toContain("grid-template-rows: 38px minmax(0, 1fr)");
		expect(rule(".titlebar-end")).toContain("margin-left: auto");
		expect(rule(".titlebar-actions")).toContain("display: flex");
		expect(css).not.toContain(".titlebar-badge");
		expect(app).toMatch(
			/<PanelIcon side="left"[\s\S]*<SessionNavigation [\s\S]*<SearchIcon [\s\S]*<PanelIcon side="right"/,
		);
		expect(app).toMatch(/<svg className="titlebar-logo"[\s\S]*?<\/svg>\s*<div className="titlebar-actions"/);
		const logo = rule(".titlebar-logo");
		expect(logo).toContain("pointer-events: none");
		expect(logo).toContain("width: 20px");
		expect(logo).toContain("fill: none");
		expect(logo).toContain("stroke: currentColor");
		expect(logo).not.toContain("background");
		expect(app).not.toContain("MoreActions");
		expect(css).not.toContain(".rail-toggle");
		expect(rule(".window-controls button")).toContain("-webkit-app-region: no-drag");
	});
	it("keeps the window symbols bare and square while the full title strip height stays clickable", () => {
		expect(rule(".window-controls")).toContain("align-self: stretch");
		const button = rule(".window-controls button");
		expect(button).toContain("width: 32px");
		expect(button).toContain("background: transparent");
		expect(button).not.toContain("border-radius");
		expect(rule(".window-controls .ui-icon")).toContain("stroke-linejoin: miter");
		expect(rule(".window-controls button:last-child:hover")).toContain("var(--danger-soft-strong)");
	});
	it("keeps the title bar draggable and spans both columns", () => {
		const titlebar = rule(".titlebar");
		expect(titlebar).toContain("-webkit-app-region: drag");
		expect(titlebar).toContain("grid-column: 1 / -1");
		// The OS has to move the window: a Wayland compositor ignores the positions a
		// client sets, so dragging the strip from the app left it stuck in place.
		expect(rule(".titlebar-button")).toContain("-webkit-app-region: no-drag");
	});
	it("leaves the native strip out of the main-column focus reading", () => {
		// The platform takes presses on a native drag region before the page sees
		// them, and the shell deliberately does not infer a gesture from the pointer
		// entering the strip: a click or a window drag there must change nothing, and
		// a hover must not clear the tint. Nothing may bridge that entry into focus.
		const focus = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/shared/lib/use-main-focus.ts", import.meta.url)),
			"utf8",
		);
		expect(focus).not.toContain("onCaptionEnter");
	});
});

describe("composer metrics", () => {
	const metrics = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/status/components/StatusMetrics.tsx", import.meta.url)),
		"utf8",
	);
	it("shows the wait for the first token beside the rate instead of inside it", () => {
		// A 30s wait followed by 10s of streaming read as 12.5 tok/s when the rate
		// charged the pause; the wait gets its own number, sharing one pill.
		expect(metrics).toContain("formatSeconds");
		expect(metrics).toContain('t("status.ttft")');
		expect(metrics).toContain('t("status.waitingFirstToken")');
		expect(metrics).not.toContain('key: "run"');
		expect(metrics).toContain('key: "ttft"');
		expect(metrics).toContain('key: "rate"');
		expect(rule(".status-metrics")).toContain("gap: 13px");
		expect(rule(".status-metrics > span")).toContain("align-items: center");
		expect(rule(".status-metrics > span")).toContain("gap: 5px");
		expect(rule(".status-metrics .ui-icon")).toContain("stroke-width: 1.8");
		expect(css).not.toContain(".status-metrics > span + span::before");
		expect(metrics).not.toContain('key: "cache"');
		expect(metrics).not.toContain("state.stats");
		expect(css).not.toContain('[data-metric="run"]');
	});
	it("ticks the first-token wait locally, not in the store", () => {
		const clock = readFileSync(
			new URL("../src/renderer/src/features/status/lib/use-run-clock.ts", import.meta.url),
			"utf8",
		);
		expect(metrics).toContain("{ waitElapsed } = useRunClock(");
		expect(metrics).not.toContain("setInterval(");
		expect(clock).toContain("setInterval(tick, 1000)");
		expect(clock).toContain("if (document.hidden) return;");
		// The wait is read from its own baseline, not from the streaming transcript:
		// pi sends the assistant `message_start` only after the provider answered, so
		// a wait keyed to `streaming` was never shown at all.
		expect(metrics).toContain("state.rateStartedAt !== undefined && state.ttft === undefined");
	});
});

describe("session details cards", () => {
	const historyControl = readFileSync(
		fileURLToPath(
			new URL("../src/renderer/src/features/sessions/components/SessionHistoryControl.tsx", import.meta.url),
		),
		"utf8",
	);

	it("centres the animated context fill without a competing CSS rotation", () => {
		const motion = mediaBlock("(prefers-reduced-motion: no-preference)");
		expect(motion).not.toMatch(/\.compact-ring-fill[^{]*\{[^}]*animation:/);
		expect(motion).toMatch(/\.compact-ring-fill\s*\{\s*transform-origin: center;\s*transition: stroke/);
		expect(rule(".compact-ring")).not.toContain("animation:");
		expect(rule(".compact-ring-track")).not.toContain("animation:");
	});

	it("hangs a compact card off each of its buttons without moving the header", () => {
		// Two buttons, one card shape: the context gauge and the outline hang the same
		// card under the header row, so the header keeps its height.
		const card = rule(".header-card");
		expect(card).toContain("position: absolute");
		expect(card).toMatch(/top:\s*calc\(100% \+ 6px\)/);
		expect(card).toMatch(/right:\s*0/);
		expect(card).toMatch(/width:\s*min\(410px/);
		expect(rule(".header-card-control")).toContain("position: relative");
		const compact = rule(".insights-compact");
		expect(compact).toContain("flex: none");
		// Align the button's bottom edge with the context meter.
		expect(compact).toContain("align-self: flex-end");
		expect(compact).toContain("border: 1px solid var(--border-strong)");
		expect(compact).toContain("background: transparent");
		expect(compact).toContain("border-radius: 7px");
		expect(compact).toContain("min-height: 28px");
		expect(compact).toContain("white-space: nowrap");
		expect(rule(".insights-compact:hover:not(:disabled)")).toContain("background: var(--hover)");
		// The compaction button follows the context tone instead of pinning red: the
		// danger colour is reserved for the danger tone.
		expect(rule(".insights-compact")).not.toContain("var(--danger");
		expect(rule('.insights-context[data-tone="warn"] .insights-compact')).toContain("var(--warning)");
		expect(rule('.insights-context[data-tone="danger"] .insights-compact')).toContain("var(--danger-text)");
		expect(rule(".insights-context")).toContain("display: flex");
	});

	it("keeps each card content-led with its own scroll", () => {
		// A card grows with its contents and only then scrolls, so an empty state does
		// not stretch into blank space.
		const body = rule(".header-card-body");
		expect(body).toMatch(/overflow-y:\s*auto/);
		expect(body).toMatch(/min-height:\s*0/);
		expect(body).not.toMatch(/flex:\s*1/);
		// The card body is the only inset: the context card's blocks and the outline's
		// rows both sit in its 16px column, so a hovered row spans the card's content
		// instead of a narrower box inside it.
		expect(body).toMatch(/padding:\s*14px 16px 12px/);
		expect(rule(".history-list")).toMatch(/padding:\s*0/);
		expect(css).toMatch(
			/\.header-card-body \.usage-empty,\s*\.header-card-body \.history-empty\s*\{[^}]*background: var\(--bg-sunken\)/,
		);
		const control = readFileSync(
			fileURLToPath(
				new URL("../src/renderer/src/features/sessions/components/SessionInsightsControl.tsx", import.meta.url),
			),
			"utf8",
		);
		// The outline is a card of its own now, opened by its own button, so neither
		// the fold nor its panel is left in the consumption card.
		expect(control).not.toContain("historyExpanded");
		expect(control).not.toContain("HistoryPanel");
		expect(historyControl).toContain("<HistoryPanel onClose={close} />");
		expect(historyControl).toContain('className="header-card"');
	});

	it("uses a quiet context meter and avoids redundant footer instructions", () => {
		expect(rule(".insights-meter")).toMatch(/overflow:\s*hidden/);
		// Both counts share the meter's width, even in a narrow window.
		expect(rule(".insights-context-usage")).not.toContain("var(--mono)");
		expect(rule(".insights-context-usage")).toContain("tabular-nums");
		expect(rule(".insights-context-usage")).toContain("flex-direction: column");
		expect(rule(".insights-context-usage")).toContain("min-width: 0");
		expect(rule(".insights-context-figures")).toContain("justify-content: space-between");
		expect(rule(".insights-context-figures")).toContain("flex-wrap: wrap");
		expect(rule(".insights-context-counts")).toContain("var(--text-muted)");
		expect(rule(".insights-meter")).toMatch(/height:\s*6px/);
		expect(rule(".insights-meter")).not.toContain("min-width:");
		expect(rule(".insights-meter-fill")).toContain("background: var(--accent)");
		expect(rule('.insights-context[data-tone="warn"] .insights-meter-fill')).toContain("var(--warning)");
		expect(rule('.insights-context[data-tone="danger"] .insights-meter-fill')).toContain("var(--danger)");
		const control = readFileSync(
			fileURLToPath(
				new URL("../src/renderer/src/features/sessions/components/SessionInsightsControl.tsx", import.meta.url),
			),
			"utf8",
		);
		expect(control).not.toContain("insights-foot");
	});
});

describe("usage pane", () => {
	const panel = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/usage/components/UsagePanel.tsx", import.meta.url)),
		"utf8",
	);
	const control = readFileSync(
		fileURLToPath(
			new URL("../src/renderer/src/features/sessions/components/SessionInsightsControl.tsx", import.meta.url),
		),
		"utf8",
	);
	const report = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/usage/components/UsageReport.tsx", import.meta.url)),
		"utf8",
	);

	it("reads the session when the card opens", () => {
		expect(panel).toContain("window.pi.sessionUsage(activePath)");
		expect(panel).toContain("sessionUsageByModel");
		expect(panel).toContain('<div className="usage-empty">');
	});

	it("scrolls with the card instead of growing past the window", () => {
		expect(rule(".header-card")).toMatch(/max-height:\s*min\(500px/);
		expect(rule(".header-card")).toMatch(/width:\s*min\(410px/);
		// On a phone the trigger sits too close to the edge to anchor a wide card,
		// so it pins under the header band — still a popover, still no scrim.
		const phone = mediaBlock("(max-width: 860px)");
		expect(phone).toMatch(/\.header-card \{[^}]*position:\s*fixed/);
	});

	it("aligns the totals with the usage columns and separates the cache hit rate", () => {
		expect(report).toContain("usage-headline");
		expect(report).not.toContain("usage-headline-cost");
		expect(report).toContain("rows.length === 1");
		expect(rule(".usage-headline")).toContain("font-weight: 600");
		expect(rule(".usage-total-rule")).toContain("grid-column: 1 / -1");
		expect(rule(".usage-total")).toContain("font-weight: 600");
		expect(rule(".usage-cache")).toContain("justify-content: space-between");
		expect(rule(".usage-cache")).toContain("padding-top: 12px");
		expect(rule(".usage-cache strong")).toContain("color: var(--usage-cache-read)");
	});

	it("shows the token mix as one labelled bar over one kind table", () => {
		// The token mix is a single stacked bar; the cost distribution is read from
		// the kind table's cost column, so a second bar would only repeat it. Each
		// kind keeps one colour across the bar, the swatches and every expansion.
		expect(rule(".usage-bar")).toContain("display: flex");
		expect(rule(".usage-bar")).toMatch(/overflow:\s*hidden/);
		expect(rule(".usage-kind-grid")).toContain("display: grid");
		expect(css).toMatch(
			/\.usage-list\[data-cost="false"\] \.usage-row,\s*\.usage-kind-grid\[data-cost="false"\] \{[^}]*var\(--usage-col-tokens\);/,
		);
		expect(rule(".usage-swatch")).toMatch(/width:\s*8px/);
		for (const kind of ["input", "output", "cacheRead", "cacheWrite"]) {
			expect(css).toContain(`.usage-bar > span[data-kind="${kind}"]`);
			expect(css).toContain(`.usage-swatch[data-kind="${kind}"]`);
		}
	});

	it("sets every figure in the card on one column grid and one body size", () => {
		// The kind table, the model list and each split share the same two figure
		// columns, so a number lands under the same edge wherever it appears. Splitting
		// them into per-block widths is what made the figures drift out of line.
		expect(rule(".usage-content")).toContain("--usage-col-tokens");
		expect(rule(".usage-content")).toContain("--usage-col-cost");
		expect(rule(".usage-kind-grid")).toContain("var(--usage-col-tokens) var(--usage-col-cost)");
		expect(rule(".usage-row")).toContain("var(--usage-col-tokens) var(--usage-col-cost)");
		expect(css).not.toContain(".usage-detail .usage-kind-grid");
		// Figures are body text with tabular digits; the card uses one monospace-free face.
		for (const selector of [".usage-kind-amount", ".usage-cache strong"]) {
			expect(rule(selector)).toContain("tabular-nums");
			expect(rule(selector)).not.toContain("var(--mono)");
		}
		// `.usage-tokens` and `.usage-cost` share a rule with each other, so it is read
		// from the stylesheet directly rather than through the single-selector helper.
		expect(css).toMatch(/\.usage-tokens,\s*\.usage-cost \{[^}]*tabular-nums/);
		expect(css).not.toMatch(/\.usage-tokens,\s*\.usage-cost \{[^}]*var\(--mono\)/);
		// Captions, body, totals and the model name.
		const start = css.indexOf("/* ---------- model usage ----------");
		const end = css.indexOf("/* ---------- model / thinking picker");
		const section = css.slice(start, end);
		const sizes = new Set([...section.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => m[1]));
		expect([...sizes].sort()).toEqual(["10", "11", "12", "13"]);
	});

	it("keeps the model figures in comparable columns", () => {
		// Tokens and cost keep fixed columns with the share inside each amount
		// cell; a wrapped model name must not shift the figures down the list.
		const row = rule(".usage-row");
		expect(row).toContain("display: grid");
		expect(row).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) var\(--usage-col-tokens\) var\(--usage-col-cost\)/);
		expect(rule(".usage-model")).toMatch(/min-width:\s*0/);
		expect(rule(".usage-model-name")).toMatch(/text-overflow:\s*ellipsis/);
		expect(css).toMatch(/\.usage-tokens,[\s\S]*?\.usage-cost \{[^}]*text-align:\s*right/);
	});

	it("expands a model row into its own split", () => {
		// The list line carries one amount and one share per column; the split
		// per kind is what makes the granularity real, so the row stays a control.
		expect(report).toContain("aria-expanded={open}");
		expect(report).toContain("<UsageModelDetail");
		expect(rule(".usage-detail")).toContain("border-left");
	});

	it("wraps the meta line without stranding a separator", () => {
		// Each figure is unbreakable and carries the dot after it, so a narrow
		// card wraps between figures instead of opening a line with a lone "·".
		expect(rule(".usage-meta > span")).toContain("white-space: nowrap");
		expect(css).toContain(".usage-meta > span:not(:last-child)::after");
		expect(css).not.toContain(".usage-meta > span + span::before");
	});

	it("focuses a background pane before reading its usage", () => {
		// The panels read the active session; a pane that is not the active column
		// must become it first, or the card names another session's bill. The focus
		// happens when the card opens, before any tab mounts and reads.
		expect(control).toContain("beforeAction");
		expect(panel).toContain("sessionUsageByModel(");
	});
});

describe("workspace switcher", () => {
	const dialog = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/workspace/components/WorkspaceDialog.tsx", import.meta.url)),
		"utf8",
	);
	const sidebar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url)),
		"utf8",
	);
	it("browses folders in-app, so the shown path is the one that opens", () => {
		// The folder picker is now the rail heading's action: the project list is
		// the rail itself, so there is no separate project section to put it in.
		expect(sidebar).toContain("openWorkspaceDialog");
		expect(dialog).toContain("browseWorkspace");
		expect(dialog).toContain("resolveWorkspace(target)");
		// The system picker returns the folder it was opened in, not the one the
		// user navigated to, which is what left the app stuck in the old workspace.
		expect(dialog).not.toContain("pickDirectory");
	});
	it("hints at the folders that complete the typed path, and Tab fills them in", () => {
		// A half-typed path used to leave the previous folder's list on screen; the
		// box now answers with the folders the name could become, and Tab inserts
		// what all of them share without leaving the field.
		expect(dialog).toContain("lastSegment(draft.trim())");
		expect(dialog).toContain('event.key === "Tab"');
		expect(dialog).toContain("show(completion.common)");
		expect(dialog).toContain('t("workspace.tabHint")');
		// The typed part of a candidate is dimmed, so the row reads as a suggestion.
		expect(dialog).toContain("workspace-folder-typed");
		expect(rule(".workspace-folder-typed")).toContain("var(--text-faint)");
	});
	it("puts the remove dot outside the chip, shown only on hover", () => {
		// Hiding it with `display: none` shrank the chip, so a chip that grew under
		// the pointer wrapped to the next line and slipped away from it, flickering.
		// Positioned over the chip's corner it never takes part in the layout, and
		// it hangs outside the pill instead of squeezing the folder name.
		const remove = rule(".workspace-recent-remove");
		expect(remove).toMatch(/position:\s*absolute/);
		expect(remove).toMatch(/opacity:\s*0/);
		expect(remove).toMatch(/pointer-events:\s*none/);
		expect(remove).not.toMatch(/display:\s*none/);
		expect(rule(".workspace-recent")).toMatch(/position:\s*relative/);
		expect(css).toMatch(/\.workspace-recent:hover \.workspace-recent-remove,[\s\S]{0,80}opacity:\s*1/);
		expect(css).toContain(".workspace-recent:focus-within .workspace-recent-remove");
	});
});

describe("sidebar navigation", () => {
	const sidebar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url)),
		"utf8",
	);
	it("keeps shortcuts and footer outside the scrolling project tree", () => {
		expect(sidebar).toMatch(
			/sidebar-shortcuts[\s\S]*data-new-session="true"[\s\S]*head-actions[\s\S]*<ArchiveIcon[\s\S]*<ProjectTree[\s\S]*sidebar-footer[\s\S]*<SettingsMenu/,
		);
		expect(rule(".sidebar-shortcuts,\n.sidebar-footer")).toContain("flex: none");
		expect(rule(".sessions-section")).toContain("min-height: 0");
		expect(rule(".session-list")).toContain("overflow-y: auto");
	});
	it("keeps a small inset for session rows that already have a leading icon", () => {
		expect(rule(".project-body")).toContain("padding-left: 8px");
		expect(rule(".session-row-text")).toContain("gap: 1px");
		expect(rule(".session-item-age")).toContain("padding-left: 5px");
		for (const selector of [".project-toggle", ".project-drag-ghost"]) {
			expect(rule(selector)).toContain("gap: 6px");
		}
	});
	it("offers session search only in the titlebar", () => {
		const titlebar = readFileSync(new URL("../src/renderer/src/app/Titlebar.tsx", import.meta.url), "utf8");
		expect(sidebar).not.toContain('role="searchbox"');
		expect(sidebar).not.toContain('t("sidebar.search")');
		expect(css).not.toContain(".sidebar-search");
		expect(titlebar).toContain('aria-haspopup="dialog"');
		expect(titlebar).toContain("onClick={onSearch}");
		expect(rule(".session-search::backdrop")).toContain("background: var(--scrim)");
		expect(rule(".session-results")).toContain("overflow-y: auto");
		expect(rule(".session-result")).toContain("align-items: center");
		expect(titlebar).toContain("disabled={selecting}");
		const input = rule(".session-search-field input");
		expect(input).toContain("min-width: 0");
		expect(input).toContain("height: 100%");
		expect(input).toContain("line-height: normal");
		expect(input).toContain("padding: 0 0 1px");
	});
});

describe("sidebar footer", () => {
	const settings = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/SettingsMenu.tsx", import.meta.url)),
		"utf8",
	);
	it("places the shell version after the theme controls inside the popover", () => {
		expect(settings).toContain("bootstrap?.appVersion");
		expect(settings).not.toContain("runtime.version");
		expect(settings).toMatch(/settings-appearance[\s\S]*<AppVersionButton[^>]*\/>\s*<\/div>\s*\) : null}/);
		const row = rule(".settings-version");
		expect(row).toContain("border-top: 1px solid var(--border)");
		expect(row).toContain("font-size: var(--font-caption)");
		expect(row).toContain("color: var(--text-muted)");
		expect(row).toContain("grid-template-columns: minmax(0, 2fr) minmax(0, 3fr)");
		expect(rule(".settings-version-label")).toContain("tabular-nums");
	});
	it("closes on Escape and on a click outside", () => {
		const dismiss = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/shared/lib/use-dismiss.ts", import.meta.url)),
			"utf8",
		);
		expect(settings).toContain("useDismissPopover");
		expect(dismiss).toContain('addEventListener("pointerdown"');
		expect(dismiss).toContain("contains(event.target");
		expect(dismiss).toContain("useEscapeToClose(close, { enabled: open })");
	});
});

describe("settings app update", () => {
	const settings = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/SettingsMenu.tsx", import.meta.url)),
		"utf8",
	);

	it("keeps the update check mounted and the availability dot on the gear when settings close", () => {
		expect(settings).toMatch(/const update = useAppUpdate\([^)]*\);[\s\S]*settings-menu[\s\S]*\{open \?/);
		expect(settings).toContain("<AppUpdateDialog update={update} />");
		expect(settings).toContain("const indicator = update.available ?? (kernelCount");
		expect(settings).toMatch(/<GearIcon \/>\s*\{indicator \? <span className="settings-update-dot"/);
		expect(rule(".settings-gear")).toContain("position: relative");
		expect(rule(".settings-update-dot")).toContain("position: absolute");
		expect(rule(".settings-update-dot")).toContain("var(--success)");
	});

	it("keeps every update result in the same single-line action slot", () => {
		const action = rule(".settings-update");
		expect(action).toContain("white-space: nowrap");
		expect(action).toContain("max-width: 100%");
		expect(action).toContain("text-overflow: ellipsis");
		expect(rule(".settings-update:disabled")).toContain("justify-self: stretch");
		expect(rule(".settings-update:disabled")).toContain("text-align: right");
		expect(rule('.settings-update[aria-busy="true"]')).toContain("cursor: progress");
	});

	it("keeps a disabled restart action visually inactive", () => {
		expect(rule(".settings-link:disabled")).toContain("color: var(--text-muted)");
		expect(rule(".settings-link:disabled")).toContain("cursor: default");
		expect(rule(".settings-link:hover:not(:disabled)")).toContain("background: var(--accent-soft)");
	});
});

describe("settings popover", () => {
	const settings = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/SettingsMenu.tsx", import.meta.url)),
		"utf8",
	);

	it("keeps the manager doors as quiet icon-led rows, not a card", () => {
		// A bordered card with hairlines around three words read as a table
		// inside the popover, and its bottom edge doubled the appearance zone's
		// hairline. The leading glyphs alone group the rows; each row is its own
		// rounded hover target.
		const links = rule(".settings-links");
		expect(links).toMatch(/flex-direction:\s*column/);
		expect(links).not.toContain("border:");
		expect(links).not.toContain("background:");
		expect(css).not.toContain(".settings-link + .settings-link");
		expect(rule(".settings-link")).not.toContain("border-radius");
		expect(settings).toContain('className="settings-link-icon"');
		for (const icon of ["ProviderIcon", "McpIcon"]) {
			expect(settings).toContain(`<${icon} />`);
		}
	});

	it("makes language and theme rows of the same grammar as the doors", () => {
		// Bare label-left rows were a second alignment system in the same box:
		// a preference row is a manager row with a segment where the chevron
		// sits — same padding, gap and glyph slot — so the whole popover reads
		// as one list, with a single divider between groups.
		expect(settings).toContain('className="settings-appearance"');
		expect(settings).toContain('className="settings-pref"');
		expect(settings).not.toContain('className="settings-inline"');
		expect(rule(".settings-appearance")).toContain("border-top: 1px solid var(--border)");
		const pref = rule(".settings-pref");
		const link = rule(".settings-link");
		expect(pref).toMatch(/padding:\s*6px 8px/);
		expect(link).toMatch(/padding:\s*6px 8px/);
		expect(pref).toMatch(/gap:\s*9px/);
		expect(link).toMatch(/gap:\s*9px/);
		expect(rule(".settings-appearance")).toMatch(/gap:\s*2px/);
		expect(settings).toContain("<GlobeIcon />");
		expect(settings).toContain("<ContrastIcon />");
		const half = rule(".settings-pref .settings-choices button");
		expect(half).toMatch(/display:\s*inline-flex/);
		expect(half).toMatch(/flex:\s*none/);
		// The sun/moon pair makes the theme readable before the words are.
		expect(settings).toContain("<SunIcon />");
		expect(settings).toContain("<MoonIcon />");
	});
});

describe("scrollbars", () => {
	// Chromium derives the thumb length from the scrolled/visible ratio and only
	// floors it at ~16px, so the transcript's thumb shrank to a sliver (hard to
	// grab or even see) as the session grew. A floor keeps it usable.
	it("keeps the thumb grabbable however long the session gets", () => {
		const thumb = rule("::-webkit-scrollbar-thumb");
		expect(thumb).toMatch(/min-height:\s*40px/);
		expect(thumb).toMatch(/min-width:\s*40px/);
	});
	it("reserves a full grab area for both native and transcript thumbs", () => {
		expect(SCROLLBAR_HIT_PX).toBeGreaterThanOrEqual(14);
		expect(rule(":root")).toContain(`--scrollbar-size: ${SCROLLBAR_HIT_PX}px`);
		for (const selector of ["::-webkit-scrollbar", ".transcript-scrollbar"]) {
			expect(rule(selector)).toContain("width: var(--scrollbar-size)");
		}
	});
	it("keeps scrollbar presses clear of the frameless window's resize border", () => {
		expect(rule(":root")).toContain("--resize-inset: 6px");
		expect(mediaBlock("(min-resolution: 1.5dppx)")).toContain("--resize-inset: 10px");
		expect(rule(".transcript-scrollbar")).toContain("right: var(--resize-inset)");
		expect(rule(".split-pane .transcript-inner")).toContain("padding: 0 var(--transcript-gutter)");
		expect(rule(".viewer-body")).toContain("margin-right: var(--resize-inset)");
		expect(rule(".git-history-list")).toContain("margin-right: var(--resize-inset)");
		expect(rule(".git-history")).toContain("margin: 5px -14px 0");
		for (const rail of [".sidebar-clip", ".rightbar-clip"]) {
			expect(rule(rail)).toContain("padding: 1px 0 max(8px, var(--resize-inset))");
		}
		expect(rule(".sidebar-footer")).toContain("padding: 8px 8px 0");
		expect(rule(".sidebar-section.workspace-section")).toContain("padding-bottom: 0");
		expect(rule(".sidebar-section")).toContain("padding: 10px 14px");
		for (const selector of [".file-tree", ".git-changes"]) {
			expect(rule(selector)).toContain("margin: 0 calc(var(--resize-inset) - 14px)");
		}
	});
	it("hugs internal dividers and maximized edges without narrowing the hit area", () => {
		const pill = rule(".transcript-scrollbar-thumb::before");
		expect(pill).toContain("width: 5px");
		expect(pill).toContain("inset: 0 2px 0 auto");
		expect(rule("::-webkit-scrollbar-thumb")).toContain("border: 5px solid transparent");
		const flush = css.match(/[^{}]+\{\s*--resize-inset: 0px;/)?.[0];
		expect(flush).toContain('.window-controls[data-maximized="true"]');
		expect(flush).toContain('.main:has(+ .rightbar[data-collapsed="false"])');
		expect(flush).toContain(".split-pane:not(:last-child)");
	});
	it("keeps the transcript scrollbar clear of the rounded main card corners", () => {
		const mainRadius = Number(rule(".main").match(/border-radius:\s*(\d+)px/)?.[1]);
		const track = rule(".transcript-scrollbar");
		const top = Number(track.match(/top:\s*(\d+)px/)?.[1]);
		const bottom = Number(track.match(/bottom:\s*(\d+)px/)?.[1]);
		expect(top).toBeGreaterThan(0);
		expect(bottom).toBeGreaterThanOrEqual(mainRadius);
	});
	it("ties each thumb directly to its own pane's scroll progress", () => {
		expect(css).toMatch(/\.split-pane-body\s*\{\s*timeline-scope: --chat/);
		expect(css).toContain("scroll-timeline: --chat block");
		expect(css).toContain("animation-timeline: --chat");
		expect(css).toContain("transform: translateY(var(--thumb-travel))");
	});
});

describe("streaming layout cost", () => {
	it("contains layout work inside one message", () => {
		// Each streaming delta re-renders the last message; without containment the
		// whole transcript was laid out again on every one of them.
		expect(rule(".message")).toMatch(/contain:\s*layout style/);
	});
});

describe("workspace panels", () => {
	const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
	const rightbar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/app/Rightbar.tsx", import.meta.url)),
		"utf8",
	);
	it("hosts the merged panel in a third app column, never keyed directly", () => {
		// Keyed by the workspace: a switch remounts the panel so no stale folder's
		// tree or repository status survives the move. The key must sit on the
		// wrapper element — on adjacent component elements, React leaves the old
		// DOM behind and a duplicate section piles up (reproduced against React
		// 19.3 with a minimal two-panel case).
		expect(app).toContain("<Rightbar");
		expect(rightbar).toContain('<div key={cwd} className="workspace-mount">');
		expect(rightbar).toContain("<WorkspacePanel");
		expect(rightbar).not.toMatch(/<WorkspacePanel key=/);
		// The wrapper generates no box, so the section remains a flex item of the
		// rightbar body and the fill chain below keeps working.
		expect(rule(".workspace-mount")).toContain("display: contents");
	});
	it("keeps both tabs above the toolbar and reserves space for Git actions", () => {
		const workspace = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/workspace/components/WorkspacePanel.tsx", import.meta.url)),
			"utf8",
		);
		expect(workspace).not.toContain("HistoryPanel");
		expect(rightbar).toContain("visible={!collapsed}");
		expect(css).not.toMatch(/\.workspace-tab(?:\[aria-selected="true"\]|:hover)\s*\{/);
		expect(rule(".workspace-indicator::after")).toContain("background: var(--accent)");
		expect(rule(".workspace-tabs")).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
		expect(rule(".workspace-toolbar .head-actions")).toContain("flex: none");
		expect(rule(".workspace-toolbar .git-branch-wrap")).toContain("min-width: 0");
		expect(rule(".git-branch-name")).toContain("text-overflow: ellipsis");
		expect(rule(".workspace-toolbar .git-branch-menu")).toContain("100cqi");
	});
	it("keeps both trees laid out and transitions the indicator without moving the layout", () => {
		expect(rule(".workspace-indicator")).toContain("width: 50%");
		expect(rule('.workspace-tabs[data-tab="git"] .workspace-indicator')).toContain("transform: translateX(100%)");
		expect(rule(".workspace-body")).toContain("grid-area: 2 / 1");
		expect(rule(".tree-window")).toContain("gap: inherit");
		expect(rule(".tree-window")).toContain("flex: none");
		const inactive = rule('.workspace-body[data-active="false"]');
		expect(inactive).toContain("opacity: 0");
		expect(inactive).not.toContain("display: none");
		const motion = mediaBlock("(prefers-reduced-motion: no-preference)");
		expect(motion).toMatch(/\.workspace-indicator\s*\{\s*transition: transform/);
		expect(motion).toMatch(/\.workspace-body\s*\{\s*transition:\s*opacity/);
	});
	it("keeps commit search pinned above its results and commit/push icon-only", () => {
		const history = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/workspace/components/GitHistory.tsx", import.meta.url)),
			"utf8",
		);
		const panel = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/workspace/components/WorkspacePanel.tsx", import.meta.url)),
			"utf8",
		);
		expect(rule(".git-history-toolbar")).toContain("flex: none");
		expect(rule(".git-history-search")).toContain("flex: none");
		expect(rule(".git-history-search input")).toContain("min-width: 0");
		expect(history).toContain('role="searchbox"');
		expect(history.indexOf('className="git-history-search"')).toBeLessThan(
			history.indexOf('className="git-history-list"'),
		);
		const commit = panel.match(/<button\s+className="[^"]*git-quick-commit"[\s\S]*?<\/button>/)?.[0];
		expect(commit).toContain("aria-label={label}");
		expect(commit).toContain("disabled={committing || !hasChanges}");
		expect(commit).toContain("<CheckIcon");
		expect(commit).not.toMatch(/>\s*\{label\}/);
	});
	it("gives commit and push the same quiet resting state as refresh", () => {
		expect(rule(".workspace-toolbar .icon-button")).toContain("color: var(--text-muted)");
		expect(css).not.toMatch(/\.git-quick-commit(?::enabled)?\s*\{/);
		expect(rule(".workspace-toolbar .git-quick-commit:focus-visible")).toContain("background: var(--hover)");
		expect(rule('.workspace-toolbar .git-quick-commit[aria-busy="true"]')).not.toContain("--accent");
	});
	it("keeps commit subjects above their metadata in a scrollable Git history", () => {
		expect(rule(".git-commit-subject")).toContain("grid-column: 1 / -1");
		expect(rule(".git-history-list")).toContain("overflow-y: auto");
		expect(rule(".git-history")).toContain("max-height: 45%");
	});
	it("fills the right column, with the trees scrolling internally", () => {
		// The panel is the column's only content: it fills the height and long
		// trees scroll instead of capping the panel at a fixed size.
		const section = rule(".workspace-section");
		expect(section).toMatch(/flex:\s*1 1 auto/);
		expect(section).toMatch(/min-height:\s*0/);
		const body = rule(".workspace-body");
		expect(section).toContain("display: grid");
		expect(body).toMatch(/min-height:\s*0/);
		for (const tree of [".file-tree", ".git-changes"]) {
			const t = rule(tree);
			expect(t, tree).toMatch(/flex:\s*1 1 auto/);
			expect(t, tree).toMatch(/min-height:\s*0/);
			expect(t, tree).toMatch(/overflow-y:\s*auto/);
			expect(t, tree).not.toMatch(/max-height:/);
		}
	});
	it("replaces the summary with the commit's header while its files are listed", () => {
		// A selected commit's tree is the read-only context, so the header takes the
		// summary's slot: the subject says what is being read and the arrow hands
		// the tree back to the working changes.
		const git = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/workspace/components/GitPanel.tsx", import.meta.url)),
			"utf8",
		);
		expect(git).toContain("git-commit-head");
		expect(git).toContain("closeCommit");
		expect(rule(".git-commit-head")).toContain("flex: none");
		expect(rule(".git-commit-head")).toContain("white-space: nowrap");
		// A long subject clips instead of squeezing the hash and the arrow away.
		expect(rule(".git-commit-head-name")).toContain("text-overflow: ellipsis");
		expect(rule(".git-commit-head-hash")).toContain("var(--mono)");
	});
});

describe("collapsible side rails", () => {
	const sidebar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/sessions/components/Sidebar.tsx", import.meta.url)),
		"utf8",
	);
	const rightbar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/app/Rightbar.tsx", import.meta.url)),
		"utf8",
	);
	it("folds by animating the rail's width, not by removing the body", () => {
		// `display: none` on the body made the old fold instant. The width is what
		// animates now; the body fades and slides so the panel leaves cleanly. The
		// width closes to zero — the border with it — so the folded rail keeps no
		// strip at all.
		for (const rail of [".sidebar", ".rightbar"]) {
			expect(rule(rail), rail).toMatch(/transition:[^;]*width/);
			const folded = rule(`${rail}[data-collapsed="true"]`);
			// Anchored so a `border-*-width: 0` cannot satisfy the width check.
			expect(folded, rail).toMatch(/(^|[;{\s])width:\s*0/);
			expect(folded, rail).toContain(rail === ".sidebar" ? "border-right-width: 0" : "border-left-width: 0");
		}
		for (const body of [".sidebar-body", ".rightbar-body"]) {
			expect(rule(body), body).toMatch(/transition:[^;]*opacity/);
			expect(rule(`${body.replace("-body", "")}[data-collapsed="true"] ${body}`), body).toContain("opacity: 0");
			expect(rule(`${body.replace("-body", "")}[data-collapsed="true"] ${body}`), body).not.toContain("display: none");
		}
	});
	it("leaves the folded body out of the tab order", () => {
		// The body stays mounted for the animation, so `inert` — not the display
		// switch — makes sure its controls cannot be reached while folded.
		expect(sidebar).toContain("inert={collapsed}");
		expect(rightbar).toContain("inert={collapsed}");
		expect(sidebar).not.toContain("RailToggle");
		expect(rightbar).not.toContain("RailToggle");
	});
	it("resizes each inner edge independently without covering the transcript scrollbar", () => {
		expect(rule(".sidebar,\n.sidebar-body,\n.rightbar,\n.rightbar-body")).toContain("max-width: var(--panel-limit)");
		expect(sidebar).toContain('<PanelResizer side="left"');
		expect(rightbar).toContain('<PanelResizer side="right"');
		expect(rule(".panel-resizer")).toContain("cursor: col-resize");
		expect(rule(".panel-resizer")).toContain("touch-action: none");
		expect(rule(".sidebar > .panel-resizer")).toContain("right: -6px");
		expect(rule(".rightbar > .panel-resizer")).toContain("left: -6px");
		expect(rule('[data-collapsed="true"] > .panel-resizer')).toContain("display: none");
		expect(rule("aside:has(> .panel-resizer[data-dragging])")).toContain("transition: none");
	});
});

describe("file and diff viewer", () => {
	it("fills the transcript's place and keeps long content scrolling inside", () => {
		// The viewer is inline where the transcript is: it fills the main column
		// with one internal scroller, however long the file is.
		const pane = rule(".viewer-pane");
		expect(pane).toMatch(/flex:\s*1 1 0/);
		expect(pane).toMatch(/min-height:\s*0/);
		const body = rule(".viewer-body");
		expect(body).toMatch(/min-height:\s*0/);
		expect(body).toMatch(/overflow:\s*auto/);
		expect(rule(".viewer-code")).toContain("white-space: pre");
		expect(rule(".viewer-banner")).toContain("flex: none");
		expect(rule(".viewer-conflict-diff")).toContain("overflow: auto");
	});
	it("hides the composer instead of unmounting it while the viewer is open", () => {
		// `display: none` keeps Composer mounted, so the draft text and the
		// attached images are still there when the pane closes.
		expect(rule('.transcript-area[data-viewer="true"] .composer')).toMatch(/display:\s*none/);
		expect(rule('.transcript-area[data-preview="true"] .composer')).toMatch(/display:\s*none/);
	});
});

describe("transcript find bar", () => {
	const view = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/TranscriptView.tsx", import.meta.url)),
		"utf8",
	);
	const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
	const highlightSource = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/lib/search-dom.ts", import.meta.url)),
		"utf8",
	);

	it("floats the bar over the transcript without taking a row from it", () => {
		// The bar is an overlay like the jump-to-latest shortcut: a flex row of
		// its own would shrink the transcript every time it opened.
		const bar = rule(".search-bar");
		expect(bar).toMatch(/position:\s*absolute/);
		expect(bar).toMatch(/z-index:/);
		// The input and the counter keep the bar compact; without a width cap a
		// long query stretches it over the reading column.
		expect(rule(".search-bar-input")).toMatch(/width/);
	});

	it("renders the bar with the transcript and opens it from the global shortcut", () => {
		// The bar mounts beside the scroller (inside `.transcript-area`, which is
		// the positioned ancestor) rather than inside it, so scrolling cannot move it.
		expect(view).toContain("<SearchBar container={ref} />");
		// ⌘/Ctrl + F belongs to the app's own find bar; without preventDefault the
		// browser's find would open over a scroller it cannot reach.
		expect(app).toMatch(/"f"\)\s*{[\s\S]*?preventDefault\(\)[\s\S]*?openSearch\(\)/);
	});

	it("paints matches through highlight layers the stylesheet defines", () => {
		// The DOM pass and the CSS name their layers independently; a rename on
		// either side would silently drop all text highlighting.
		for (const name of ["transcript-search-match", "transcript-search-active"]) {
			expect(highlightSource).toContain(`"${name}"`);
			expect(css).toContain(`::highlight(${name})`);
		}
		// The active layer paints the exact occurrence, so it must be the one
		// the jump scrolls to — guarded so the precise scroll cannot vanish.
		expect(highlightSource).toMatch(/scrollIntoView\(\{ block: "center" \}\)/);
	});
});

describe("compact layout", () => {
	const compact = mediaBlock("(max-width: 860px)");
	const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
	it("turns both rails into drawers over the transcript", () => {
		// The rails must leave the grid entirely, or their 288px + 264px would
		// still be taken out of a phone-width column.
		expect(compact).toContain("--drawer-width: min(86vw, 320px)");
		expect(compact).toContain("grid-template-columns: minmax(0, 1fr)");
		expect(compact).toContain("position: fixed");
		expect(compact).toMatch(/\.sidebar\[data-collapsed="true"\]\s*\{[^}]*transform: translateX\(-100%\)/);
		expect(compact).toMatch(/\.rightbar\[data-collapsed="true"\]\s*\{[^}]*transform: translateX\(100%\)/);
	});
	it("keeps the transcript in place when the workspace drawer opens", () => {
		expect(compact).toMatch(/\.main:has\(\+ \.rightbar\[data-collapsed="false"\]\)\s*\{\s*--resize-inset: inherit/);
	});
	it("starts both shadows and the full-width scrim in sync with the slide", () => {
		expect(compact).toContain("--drawer-motion: 0.28s ease");
		expect(compact).toMatch(/\.sidebar,\s*\.rightbar\s*\{[^}]*will-change: transform/);
		expect(compact).toMatch(/\.sidebar,\s*\.rightbar\s*\{[^}]*transition: transform var\(--drawer-motion\)/);
		expect(compact).toMatch(
			/\.sidebar::before,\s*\.rightbar::before\s*\{[^}]*transition: opacity var\(--drawer-motion\)/,
		);
		expect(compact).toMatch(
			/\.sidebar\[data-collapsed="true"\]::before,\s*\.rightbar\[data-collapsed="true"\]::before\s*\{\s*opacity: 0/,
		);
		expect(compact).toMatch(/\.drawer-scrim\s*\{[^}]*inset: 38px 0 0;[^}]*transition: opacity var\(--drawer-motion\)/);
		expect(compact).toMatch(/\.drawer-scrim:disabled\s*\{[^}]*opacity: 0;[^}]*pointer-events: none/);
		expect(mediaBlock("(prefers-reduced-motion: reduce)")).toMatch(/\.drawer-scrim\s*\{\s*transition: none/);
	});
	it("uses one breakpoint for React and CSS", () => {
		// A mismatch would leave the drawers folded in a desktop grid, or open
		// without the scrim that dismisses them.
		const hook = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/shared/lib/use-compact-layout.ts", import.meta.url)),
			"utf8",
		);
		expect(hook).toContain('"(max-width: 860px)"');
		expect(css).toContain("@media (max-width: 860px)");
	});
	it("lets the window shrink to a phone-sized box", () => {
		// The compact layout is unreachable while the native window refuses to go
		// below the desktop minimum.
		expect(config.app.windows[0].minWidth).toBe(360);
		expect(config.app.windows[0].minHeight).toBe(480);
	});
});

describe("split view layout", () => {
	it("gives the pane grid the transcript's row and lets every cell shrink", () => {
		// Without `min-height: 0` a long answer grows the grid past the window and
		// pushes the composer out of view, exactly like the single
		// transcript did before its own guard.
		const grid = rule(".split-grid");
		expect(grid).toMatch(/min-height:\s*0/);
		expect(grid).toMatch(/flex:\s*1 1 0/);
		expect(rule(".split-pane")).toMatch(/min-height:\s*0/);
		expect(rule(".split-pane-body")).toMatch(/min-height:\s*0/);
		expect(rule(".split-pane-body > .transcript")).toMatch(/overflow-y:\s*auto|min-height:\s*0/);
	});

	it("stacks the panes on a phone instead of shrinking them to strips", () => {
		expect(mediaBlock("(max-width: 860px)")).toMatch(
			/\.split-grid\[data-panes\][^{]*\{[^}]*grid-template-columns:\s*1fr/,
		);
	});

	it("frames each split pane as an independent card and highlights the focused active card", () => {
		expect(rule(".main:has(.split-grid)")).toContain("border: none");
		expect(rule(".main:has(.split-grid)")).toContain("background: transparent");
		const grid = rule(".split-grid");
		expect(grid).toContain("gap: 6px");
		expect(grid).toContain("background: transparent");
		const pane = rule(".split-pane");
		expect(pane).toContain("border-radius: 13px");
		expect(pane).toContain("border: 1px solid var(--border)");
		expect(pane).toContain("overflow: hidden");
		expect(rule('.split-pane:not([data-active="true"])')).toContain("opacity: 0.82");
		expect(css).not.toMatch(/\.split-pane\[data-active="true"\]::(after|before)/);
		expect(css).not.toContain(".split-pane-head::before");
		const active = rule('.split-grid[data-focused="true"] .split-pane[data-active="true"]');
		expect(active).toContain("border-color: var(--accent-border-strong)");
		expect(active).toContain("var(--accent-soft)");
		expect(rule('.split-grid[data-focused="true"] .split-pane[data-active="true"] .split-pane-head')).toContain(
			"background: var(--bg-elevated)",
		);
		expect(rule('.split-grid[data-focused="true"] .split-pane[data-active="true"] .split-pane-name')).toContain(
			"font-weight: 600",
		);
		expect(css).not.toMatch(/\n\.split-pane\[data-active="true"\] \.split-pane-head/);
		const split = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/split/components/SplitPanes.tsx", import.meta.url)),
			"utf8",
		);
		expect(split).not.toContain("split-pane-badge");
		// The main column closes without a text badge and promotes its first pane;
		// the extra panes keep their order.
		expect(split).toContain("closeActivePane");
		expect(split).toContain('closeLabel={t("split.closeMain")}');
		// Every pane takes the session actions once the topbar is gone. An extra
		// pane selects itself first so the action cannot run on another session.
		expect(split).toContain("<SessionHeaderActions");
		expect(split).toContain("showStatus={false}");
		expect(split).toContain("beforeAction={async () =>");
		expect(split).toContain('ready={pane.status === "ready"}');
	});
	it("gives the split grid the topbar's band and moves its actions into the pane", () => {
		const app = readFileSync(fileURLToPath(new URL("../src/renderer/src/app/App.tsx", import.meta.url)), "utf8");
		expect(app).toContain("splitCount > 0 ? null : (");
		expect(app).toContain("<SplitPanes focused={inColumn} />");
		expect(rule(".split-pane-head .topbar-actions")).toContain("flex: none");
		expect(rule(".split-pane-head .topbar-actions .text-button.icon-toggle")).toContain("width: 24px");
	});
});

describe("MCP unavailable rows", () => {
	const dialog = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/settings/components/McpDialog.tsx", import.meta.url)),
		"utf8",
	);
	const extension = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/dialogs/state.ts", import.meta.url)),
		"utf8",
	);

	it("greys out the server pi could not reach instead of toasting on every launch", () => {
		// An unreachable MCP server is the state of the machine, so pi's startup report
		// becomes a row state: the notice path hands the message to the parser, and the
		// dialog greys the row off it. Losing either half brings the toast back.
		expect(extension).toContain("parseMcpReport");
		expect(dialog).toContain('data-unavailable={problem ? "true" : undefined}');
		expect(dialog).toContain('t("mcp.unavailable")');
		expect(css).toContain('.mcp-server[data-unavailable="true"] .mcp-server-name');
		expect(css).toContain('.mcp-server[data-unavailable="true"] .mcp-server-detail');
		expect(rule('.mcp-server-kind[data-unavailable="true"]')).toContain("border-style: dashed");
	});
});

describe("neutral palette", () => {
	function hexValue(block: string, token: string): [number, number, number] {
		const match = block.match(new RegExp(`${token}:\\s*#([0-9a-f]{6})\\b`, "i"));
		expect(match, `missing hex token ${token}`).not.toBeNull();
		const hex = match![1]!;
		return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
	}

	it("keeps light surfaces and borders achromatic with neutral thinking chrome", () => {
		// Blue-heavy off-whites (#f7f8fb / #f1f3f8) sit in CIE Lab's +a* -b* quadrant
		// and read as lavender beside neutral desktop windows. Keep light surfaces
		// strictly achromatic (R = G = B) and avoid purple washes in thinking blocks
		// or primary gradients.
		const light = rule(":root");
		for (const token of [
			"--bg",
			"--bg-elevated",
			"--bg-sunken",
			"--bg-shell",
			"--border",
			"--border-strong",
			"--text",
		]) {
			const [r, g, b] = hexValue(light, token);
			expect([r, g, b], `${token} must be achromatic`).toEqual([r, r, r]);
		}
		expect(light).toContain("--thinking-bg: rgba(0, 0, 0,");
		expect(light).toContain("--accent: #1a73e8;");
		expect(light).toContain("--gradient-accent: linear-gradient(135deg, #1a73e8, #1967d2);");
	});

	it("keeps dark surfaces neutral charcoal instead of blue-violet", () => {
		const dark = rule('html[data-theme="dark"]');
		for (const token of ["--bg", "--bg-elevated", "--bg-sunken"]) {
			const [r, g, b] = hexValue(dark, token);
			expect(Math.max(r, g, b) - Math.min(r, g, b), `${token} channel spread`).toBeLessThanOrEqual(2);
		}
		expect(dark).toContain("--thinking-bg: rgba(255, 255, 255,");
		expect(dark).toContain("--accent: #8ab4f8;");
	});
});

describe("soft surface transitions", () => {
	it("shares a lighter gray across the titlebar, both panels and the exposed frame", () => {
		expect(rule(":root")).toContain("--bg-shell: #f8f8f8");
		for (const selector of [".app", ".titlebar", ".sidebar", ".rightbar"]) {
			expect(rule(selector), selector).toContain("background: var(--bg-shell)");
		}
	});

	it("floats the main workspace as a rounded card inside the shell", () => {
		const main = rule(".main");
		expect(main).toContain("border: 1px solid var(--border)");
		expect(main).toContain("border-radius: 14px");
		expect(main).toContain("margin: 0 6px 6px");
		expect(rule(".sidebar")).toContain("border-right: 0 solid transparent");
		expect(rule(".rightbar")).toContain("border-left: 0 solid transparent");
	});

	it("shares one radius across action buttons, menu items and clickable rows", () => {
		expect(rule(":root")).toContain("--button-radius: 8px");
		for (const selector of ["button", ".session-row", ".project-head", ".history-row", ".workspace-recent"]) {
			expect(rule(selector), selector).toContain("border-radius: var(--button-radius)");
		}
		for (const selector of [
			".titlebar-button",
			".sidebar-link",
			".panel-tab",
			".row-menu-item",
			".selection-actions button",
			".pill",
			".text-button",
			".text-button.icon-toggle",
			".audio-player-toggle",
			".strip-button",
			".attach-button",
			".session-config-control > button",
			".dialog-footer .primary",
			".permission-choice",
		]) {
			expect(rule(selector), selector).not.toContain("border-radius");
		}
		expect(rule(".switch")).toContain("border-radius: 999px");
		expect(rule("span.pill")).toContain("border-radius: 999px");
	});

	it("aligns segmented controls with the inset button corners", () => {
		for (const selector of [".panel-tabs", ".settings-choices", ".mcp-exposure", ".provider-apis"]) {
			expect(rule(selector), selector).toContain("padding: 3px");
			expect(rule(selector), selector).toContain("border-radius: calc(var(--button-radius) + 3px)");
		}
	});

	it("glides a shared sliding indicator behind segmented tabs and respects reduced motion", () => {
		expect(rule(".tab-track")).toContain("position: relative");
		expect(rule(".tab-track > :not(.tab-indicator)")).toContain("z-index: 1");
		const indicator = rule(".tab-indicator");
		expect(indicator).toContain("position: absolute");
		expect(indicator).toContain("border-radius: var(--button-radius)");
		expect(indicator).toContain("pointer-events: none");
		expect(indicator).toContain("opacity: 0");
		expect(rule('.tab-track[data-sliding="true"] > .tab-indicator')).toContain("opacity: 1");
		expect(rule(".session-options-choices > .tab-indicator")).toContain("background: var(--segment-selected)");
		expect(
			rule('.session-options-choices[data-sliding="true"] > .session-options-choice:has(input:checked)'),
		).toContain("background: transparent");
		const motion = mediaBlock("(prefers-reduced-motion: no-preference)");
		expect(motion).toMatch(/\.tab-indicator\[data-animate="true"\]\s*\{[\s\S]*?transition:[\s\S]*?transform 320ms/);
		expect(motion).toMatch(/\.session-options-choice\s*\{\s*transition: color 260ms ease/);
		for (const relativePath of [
			"../src/renderer/src/features/models/components/HarnessOptionControl.tsx",
			"../src/renderer/src/features/models/components/ModelScopeTabs.tsx",
			"../src/renderer/src/features/settings/components/ProviderDialog.tsx",
			"../src/renderer/src/features/settings/components/ProviderForm.tsx",
			"../src/renderer/src/features/settings/components/McpServerForm.tsx",
			"../src/renderer/src/features/settings/components/SettingsMenu.tsx",
			"../src/renderer/src/features/viewer/components/DiffView.tsx",
		]) {
			const source = readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
			expect(source, relativePath).toContain("<TabTrack");
		}
	});

	it("keeps the strip and editor flush inside one focus outline without clipping their menus", () => {
		const card = rule(".composer-card");
		expect(card).not.toMatch(/padding|gap:|overflow: (hidden|clip)/);
		expect(card).toContain("border: 1px solid var(--border)");
		expect(card).toContain("border-radius: 14px");
		expect(card).toContain("background: var(--bg-elevated)");
		const strip = rule(".composer-strip");
		expect(strip).not.toContain("margin");
		expect(strip).toContain("border-radius: 13px 13px 0 0");
		expect(strip).toContain("background: var(--hover-subtle)");
		expect(strip).toContain("border-bottom: 1px solid var(--hover)");
		expect(strip).toContain("min-height: 32px");
		expect(rule(".strip-wrap")).toContain("flex: 0 1 auto");
		expect(rule(".strip-action")).toContain("justify-content: center");
		expect(rule(".composer-box")).not.toMatch(/border|background|box-shadow/);
		expect(rule(".composer-card:focus-within")).toContain("border-color: var(--accent-border-strong)");
		expect(rule('.composer-card:has(> .composer-box[data-dragging="true"])')).toContain("border-color: var(--accent)");
	});

	it("keeps the thinking card corners rounded", () => {
		expect(rule(".thinking")).toContain("border-radius: 12px");
		expect(rule(".thinking")).not.toContain("border-radius: 0 ");
	});

	it("keeps rail labels compact and uses the same reading size for prompts, replies and drafts", () => {
		const root = rule(":root");
		expect(root).toContain("--font-caption: 11px");
		expect(root).toContain("--font-ui: 12px");
		expect(root).toContain("--font-body: 13px");
		expect(rule(".project-toggle")).toContain("font-size: var(--font-body)");
		for (const selector of [".session-item-title", ".file-row", ".git-row"]) {
			expect(rule(selector)).toContain("font-size: var(--font-ui)");
		}
		for (const selector of ["body", ".markdown", ".composer-box textarea"]) {
			expect(rule(selector)).toContain("font-size: var(--font-body)");
		}
		expect(rule(".topbar-title h1")).toContain("font-weight: 500");
		expect(rule(".session-item-age")).toContain("font-size: var(--font-caption)");
	});

	it("pairs Linux CJK sans and modern mono stacks with composer controls and unified icons", () => {
		const root = rule(":root");
		expect(root).not.toContain("--statusbar-height");
		expect(root).toMatch(/--mono:\s*"Ubuntu Sans Mono"/);
		expect(rule(".markdown code")).toContain("font-family: var(--mono)");
		const body = rule("body");
		expect(body).toMatch(/font-family:\s*"Ubuntu Sans"/);
		expect(body).toContain('"Noto Sans CJK SC"');
		expect(rule(".pill")).not.toContain("var(--mono)");
		expect(rule(".pill")).toContain("font-variant-numeric: tabular-nums");
		expect(rule(".file-row")).toContain("font-family: inherit");
		expect(rule(".git-row")).toContain("font-family: inherit");
		expect(rule(".status-metrics")).toContain("font-variant-numeric: tabular-nums");
		const controls = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/app/WindowControls.tsx", import.meta.url)),
			"utf8",
		);
		expect(controls).toContain("<Icon size=");
		expect(controls).toContain("<CrossIcon");
	});

	it("uses the same sizing for both batch actions and keeps the tick inside the SVG", () => {
		const button = rule(".selection-actions button");
		expect(button).toContain("min-height: 28px");
		for (const variant of [".secondary-button", ".danger-button"]) {
			expect(rule(`.selection-actions ${variant}`)).not.toMatch(/border-radius|padding|height|width/);
		}
		expect(rule(".selection-mark path")).toContain("stroke: var(--on-accent)");
		expect(css).not.toMatch(/\.selection-mark[^{]*::after/);
	});

	it("keeps attachments and submit controls on one row while streaming in a narrow composer", () => {
		expect(rule(".composer-row")).toContain("align-items: center");
		expect(rule(".attach-button")).toContain("flex: none");
		expect(rule(".composer-submit")).toContain("min-width: 0");
		expect(css).not.toMatch(/\.composer-row[^{]*\{[^}]*flex-wrap:\s*wrap/);
		expect(css).not.toMatch(/\.composer-submit\s*\{[^}]*flex-basis:\s*100%/);
	});

	it("keeps the send and stop buttons circular", () => {
		expect(rule(".composer-submit .stop-button,\n.composer-submit .send-button")).toContain("border-radius: 50%");
		for (const selector of [".send-button", ".stop-button"]) {
			expect(rule(selector)).toContain("width: 28px");
			expect(rule(selector)).toContain("height: 28px");
		}
	});

	it("keeps shared icons at their intended size and accents the new session action", () => {
		expect(rule(".ui-icon")).toContain("flex: none");
		expect(rule(".icon-surface")).toContain("fill: currentColor");
		expect(css).toMatch(/\.sidebar-link\[data-new-session\] \.icon-detail,[^{]+\{\s*stroke: var\(--accent\)/);
		expect(rule(".file-row[data-open] .ui-icon")).toContain("margin-left: 17px");
		expect(rule(".send-button")).toContain("justify-content: center");
		expect(css).not.toContain(".composer-submit .send-button svg");
	});

	it("reserves space for native macOS traffic lights and hides custom window buttons on darwin", () => {
		expect(rule('html[data-platform="darwin"] .titlebar')).toContain("padding-left: 82px");
		expect(rule('html[data-platform="darwin"] .window-controls')).toContain("display: none");
	});

	it("styles the missing-pi onboarding guide and interactive warning pill with theme tokens", () => {
		const login = rule(".dialog-backdrop > .setup-guide");
		expect(login).toContain("max-height: 90vh");
		expect(login).toContain("overflow-y: auto");
		expect(rule(".setup-login")).toContain("background: var(--bg)");
		expect(rule(".setup-custom > summary")).toContain("cursor: pointer");
		const guide = rule(".setup-guide");
		expect(guide).toContain("max-width: 520px");
		expect(guide).toContain("background: var(--bg-elevated)");
		expect(rule(".setup-fields")).toContain("grid-template-columns: repeat(auto-fit");
		expect(rule(".setup-line")).toContain("flex-wrap: wrap");
		expect(rule(".setup-fields :is(input, select)")).toContain("min-width: 0");
		expect(rule(".setup-feedback")).toContain("overflow-wrap: anywhere");
		expect(rule(".setup-retry")).toContain("background: var(--accent)");
		expect(rule(".setup-retry")).toContain("color: var(--on-accent)");
		expect(rule('.pill[data-tone="warning"]')).toContain("color: var(--warning)");
		expect(rule(".pill-action")).toContain("cursor: pointer");
		expect(mediaBlock("(max-width: 860px)")).toContain(".setup-guide");
	});

	it("reveals mounted message actions on hover without disabled placeholders or composer queue badges", () => {
		expect(rule(".message:hover .message-action")).toContain("opacity: 1");
		expect(rule(".message-action:hover")).toContain("border-color: var(--border-strong)");
		expect(css).not.toContain(".message-action:disabled");
		expect(css).not.toContain(".message-action:not(:disabled)");
		expect(css).not.toContain(".queue-badges");
		expect(css).not.toContain(".queue-badge");
	});

	it("marks dragged projects and paints a non-interactive accent insertion bar", () => {
		expect(rule('.project-group[data-dragging="true"]')).toContain("opacity: 0.45");
		expect(rule(".project-group[data-drop]")).toContain("position: relative");
		const bar = rule(".project-group[data-drop]::before");
		expect(bar).toContain("background: var(--accent)");
		expect(bar).toContain("pointer-events: none");
		expect(bar).toContain("height: 2px");
		expect(rule('.project-group[data-drop="after"]::before')).toContain("bottom: 0");
		expect(rule('.project-tree[data-reordering="true"],\n.project-tree[data-reordering="true"] *')).toContain(
			"user-select: none",
		);
		expect(
			rule('.project-head[data-reorderable="true"],\n.project-head[data-reorderable="true"] .project-toggle'),
		).toContain("cursor: grab");
		expect(
			rule(
				'.project-head[data-reorderable="true"]:active,\n.project-head[data-reorderable="true"] .project-toggle:active',
			),
		).toContain("cursor: grabbing");
		const ghost = rule(".project-drag-ghost");
		expect(ghost).toContain("position: fixed");
		expect(ghost).toContain("pointer-events: none");
		expect(ghost).toContain("background: var(--bg-elevated)");
		expect(ghost).toContain("border: 1px solid var(--border-strong)");
		expect(ghost).toContain("font-size: var(--font-body)");
	});
});

describe("audio players", () => {
	it("draws a cross-platform two-column media card that collapses to a pill when untitled", () => {
		// The native WebKitGTK controls showed a spinner and clashed with the app
		// chrome, and styled range inputs differ across WebView engines, so the
		// <audio> element is hidden and the scrubber is plain CSS elements.
		const player = rule(".audio-player");
		expect(player).toContain("display: inline-flex");
		expect(player).toContain("max-width: 100%");
		expect(player).toContain("border-radius: 999px");
		expect(rule('.audio-player[data-titled="true"]')).toContain("border-radius: 12px");
		expect(rule(".audio-player audio")).toContain("display: none");
		expect(rule(".audio-player-toggle")).toContain("flex: none");
		expect(rule(".audio-player-body")).toContain("flex-direction: column");
		expect(rule(".audio-player-meta")).toContain("justify-content: space-between");
		expect(rule(".audio-player-label")).toContain("text-overflow: ellipsis");
		expect(rule(".audio-player-controls")).toContain("display: flex");
		expect(rule(".audio-player-scrubber")).toContain("min-width: 72px");
		expect(rule(".audio-player-rail")).toContain("border-radius: 999px");
		expect(rule(".audio-player-fill")).toContain("background: var(--accent)");
		expect(rule(".audio-player-thumb")).toContain("pointer-events: none");
		expect(rule(".audio-player-track")).toContain("opacity: 0");
		expect(rule(".audio-player-track")).toContain("appearance: none");
		expect(rule(".audio-player-time")).toContain("font-variant-numeric: tabular-nums");
		expect(rule(".audio-player-time")).toContain("font-size: var(--font-caption)");
	});

	it("centers a wider audio player card in the file viewer", () => {
		const audio = rule(".viewer-audio");
		expect(audio).toContain("display: flex");
		expect(audio).toContain("width: min(500px, calc(100% - 32px))");
		expect(audio).toContain("margin: 32px auto");
		expect(audio).toContain("border-radius: 14px");
	});
});

describe("multi-harness layout contracts", () => {
	it("keeps a single plain new-session link without a harness dropdown", () => {
		expect(css).not.toContain(".harness-picker-trigger");
		expect(css).not.toContain(".sidebar-new-row");
	});

	it("renders compact borderless harness icons inside every session row", () => {
		const badge = rule(".session-harness-badge");
		expect(badge).toMatch(/position:\s*relative/);
		expect(badge).toContain("left: -3px");
		expect(badge).toContain("display: inline-flex");
		expect(badge).toContain("flex: none");
		expect(badge).toContain("width: 20px");
		expect(badge).toContain("height: 20px");
		expect(badge).toContain("color: var(--text-faint)");
		expect(badge).not.toContain("border:");
		expect(rule(".harness-logo")).toContain("flex: none");
	});

	it("keeps tool permissions compact with wrapping actions and scrollable command previews", () => {
		const dialog = rule(".permission-dialog");
		expect(dialog).toContain("width: min(448px, calc(100vw - 24px))");
		expect(dialog).toContain("max-height: calc(100vh - 32px)");
		expect(rule(".permission-body")).toContain("overflow-y: auto");
		expect(rule(".permission-actions")).toContain("flex-wrap: wrap");
		expect(rule(".permission-group")).toContain("flex-wrap: wrap");
		const stackedActions = rule('.permission-actions[data-layout="stacked"]');
		expect(stackedActions).toContain("flex-direction: column");
		expect(stackedActions).toContain("align-items: stretch");
		const stackedGroup = rule('.permission-actions[data-layout="stacked"] .permission-group');
		expect(stackedGroup).toContain("flex-direction: column");
		expect(stackedGroup).toContain("width: 100%");
		expect(stackedGroup).toContain("margin-left: 0");
		const stackedChoice = rule('.permission-actions[data-layout="stacked"] .permission-choice');
		expect(stackedChoice).toContain("width: 100%");
		expect(stackedChoice).toContain("text-align: left");
		expect(rule('.permission-choice[data-kind="reject_always"]')).not.toContain("border-color: transparent");
		expect(mediaBlock("(max-width: 440px)")).toMatch(
			/\.permission-actions:not\(\[data-layout="stacked"\]\)\s*\{[^}]*flex-direction:\s*column/,
		);
		expect(rule(".permission-header h2")).toContain("min-width: 0");
		expect(rule(".dialog-tool-name")).toContain("text-overflow: ellipsis");
		expect(rule(".dialog-preview")).toContain("var(--mono)");
		expect(rule(".dialog-preview")).toContain("overflow-wrap: anywhere");
		expect(rule('.permission-choice[data-kind="allow_once"]')).toContain("background: var(--accent)");
	});

	it("keeps the default choice in the kernel dialog and permission previews bounded", () => {
		expect(css).not.toContain(".settings-harness-popover");
		expect(rule('.kernel-name input[type="radio"]')).toContain("accent-color: var(--accent)");
		expect(rule('.kernel-name input[type="radio"]:focus-visible')).toContain("outline: 2px solid var(--accent)");
		expect(rule('.kernel-name[data-missing="true"]')).toContain("cursor: not-allowed");
		expect(rule(".kernel-default")).toContain("color: var(--accent)");
		expect(rule(".kernel-row .kernel-heading")).toContain("justify-content: flex-start");
		expect(mediaBlock("(max-width: 440px)")).toMatch(/\.kernel-action \.text-button\s*\{\s*padding-inline: 7px/);
		expect(rule(".kernel-config:disabled")).toContain("cursor: progress");
		expect(rule(".dialog-preview")).toContain("max-height: 220px");
		expect(rule(".dialog-preview")).toContain("overflow: auto");
	});

	it("uses defined tokens for the harness strip status metadata", () => {
		const meta = rule(".strip-menu-meta");
		expect(meta).toContain("font-size: var(--font-caption)");
		expect(meta).toContain("color: var(--text-faint)");
		expect(meta).not.toContain("--font-xs");
		expect(meta).not.toContain("--text-subtle");
	});

	it("keeps the remote access dialog bounded with opaque modal surface, scrollable body, and QR container", () => {
		expect(rule(".dialog")).toContain("background: var(--bg-elevated)");
		const dialog = rule(".remote-dialog");
		expect(dialog).toContain("width: min(650px, calc(100vw - 24px))");
		expect(dialog).toContain("max-height: calc(100vh - 32px)");
		expect(rule(".remote-header")).toContain("justify-content: space-between");
		expect(rule(".remote-body")).toContain("overflow-y: auto");
		const columns = rule(".remote-columns");
		expect(columns).toContain("display: grid");
		expect(columns).toContain("grid-template-columns: 252px minmax(0, 1fr)");
		expect(rule(".remote-pane-qr")).toContain("justify-content: center");
		expect(rule(".remote-pane-qr")).toContain("align-items: center");
		expect(rule(".remote-pane-config")).toContain("border-left: 1px solid var(--border)");
		expect(mediaBlock("(max-width: 600px)")).toContain(".remote-columns");
		expect(rule(".remote-status-list")).toContain("justify-content: center");
		expect(rule('.remote-status-dot[data-state="connected"]')).toContain("background: var(--accent)");
		expect(rule('.remote-status-dot[data-state="error"]')).toContain("background: var(--danger-text)");
		expect(rule(".remote-pair-box")).toContain("flex-direction: column");
		expect(rule(".remote-pair-box")).toContain("align-items: center");
		expect(rule(".remote-qr")).toContain("width: 216px");
		expect(rule(".remote-qr")).toContain("background: var(--bg-sunken)");
		expect(rule(".remote-qr svg")).toContain("width: 100%");
		expect(rule(".remote-qr svg")).toContain("shape-rendering: crispEdges");
		expect(rule(".remote-qr-off")).toContain("border-style: dashed");
		expect(rule(".remote-qr-off svg")).toContain("width: 40px");
		expect(rule(".remote-qr-off svg")).toContain("shape-rendering: geometricPrecision");
		expect(rule('.settings-link-icon[data-active="true"]')).toContain("color: var(--accent)");
		expect(rule('.remote-title-icon[data-active="true"]')).toContain("color: var(--accent)");
		expect(rule(".dialog-footer .primary:disabled")).toContain("opacity: 0.55");
		expect(rule(".dialog-footer .primary:disabled")).toContain("cursor: not-allowed");
		expect(rule(".remote-footer")).toContain("justify-content: space-between");
		expect(rule(".remote-footer-error")).toContain("color: var(--danger-text)");
		expect(rule(".remote-device-strip")).toContain("justify-content: flex-end");
		expect(rule(".remote-device-chip")).toContain("width: 34px");
		expect(rule(".remote-device-popover")).toContain("background: var(--bg-elevated)");
		expect(rule(".remote-device-unlink:hover")).toContain("color: var(--danger-text)");
	});

	it("keeps mobile harness icons and names on one row without WebView subgrid support", () => {
		const menu = '[data-remote="mobile"] .strip-menu[data-kind="harness"]';
		expect(rule(`${menu} .strip-menu-item`)).toContain("display: flex");
		expect(rule(".strip-menu-item")).toContain("align-items: center");
		expect(rule(`${menu} .strip-menu-name`)).toContain("white-space: nowrap");
	});
	it("keeps safe-area bottom padding and touch ergonomics for the mobile remote shell", () => {
		expect(rule('[data-remote="mobile"] .composer')).toContain("env(safe-area-inset-bottom)");
		expect(rule('[data-remote="mobile"] .composer-inner')).toContain("padding: 0 8px");
		expect(rule('[data-remote="mobile"] .app')).toContain("touch-action: manipulation");
	});

	it("keeps the session sliders icon unframed and centered in a shield-sized touch target", () => {
		const trigger = rule(".session-config-control > button.session-options-trigger");
		expect(trigger).toContain("background: transparent");
		expect(trigger).not.toMatch(/border|box-shadow/);
		expect(trigger).toContain("justify-content: center");
		expect(trigger).toContain("padding: 0");
		const mobile = rule('[data-remote="mobile"] .session-config-control > .session-options-trigger');
		expect(mobile).toEqual(rule('[data-remote="mobile"] .session-config-control > .permissions-trigger'));
		expect(mobile).toContain("width: 34px");
		expect(mobile).toContain("height: 34px");
	});

	it("uses blue segments with white text and keeps native radio navigation in both themes", () => {
		expect(rule(":root")).toContain("--segment-selected: var(--accent)");
		expect(rule(":root")).toContain("--segment-selected-text: var(--on-accent)");
		const dark = rule('html[data-theme="dark"]');
		expect(dark).toContain("--segment-selected: #1a73e8");
		expect(dark).toContain("--segment-selected-text: #ffffff");
		expect(rule(".session-options-choice")).toContain("position: relative");
		const input = rule(".session-options-choice input");
		for (const property of ["position: absolute", "inset: 0", "width: 100%", "height: 100%", "opacity: 0"]) {
			expect(input).toContain(property);
		}
		expect(input).not.toMatch(/display: none|visibility: hidden|pointer-events: none/);
		const selected = rule(".session-options-choice:has(input:checked)");
		expect(selected).toContain("background: var(--segment-selected)");
		expect(selected).toContain("color: var(--segment-selected-text)");
		expect(rule(".session-options-choice:has(input:focus-visible)")).toContain("outline: 2px solid var(--accent)");
	});

	it("folds secondary composer dropdowns into a full-width tray on narrow cards without clipping top strip menus", () => {
		expect(rule(".composer-inline-options")).toContain("display: contents");
		expect(rule('.session-config-control[data-kind="tray"]')).toContain("display: none");
		expect(rule(".session-options-choices")).toContain("flex-wrap: wrap");
		const shortChoices = rule('.session-options-choices[data-compact="true"] .session-options-choice');
		expect(shortChoices).toContain("flex-basis: 32px");
		expect(shortChoices).toContain("padding-inline: 3px");
		expect(rule('.session-config-control[data-kind="permissions"] .session-options-choices')).toContain(
			"flex-wrap: nowrap",
		);
		expect(css).toMatch(/@container \(max-width: 340px\)\s*\{\s*\.session-options-choice\s*\{[^}]*padding-inline: 2px/);
		expect(css).toMatch(
			/@container \(max-width: 520px\)[\s\S]*?\.composer-strip \.status-metrics\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*calc\(100% \+ 6px\);[^}]*border-radius:\s*999px/,
		);
		expect(css).toMatch(/@container \(max-width: 520px\)[\s\S]*?\.composer-inline-options\s*\{\s*display:\s*none;/);
		expect(css).toMatch(
			/@container \(max-width: 520px\)[\s\S]*?\.session-config-control\[data-kind="tray"\]\s*\{\s*display:\s*inline-flex;/,
		);
		expect(css).toMatch(
			/@container \(max-width: 520px\)[\s\S]*?\.composer-strip \.strip-wrap\s*\{[^}]*max-width:\s*none/,
		);
		expect(css).toMatch(
			/\.session-config-popover\[data-kind="tray"\][\s\S]*?@container \(max-width: 520px\)\s*\{\s*\.session-config-popover\s*\{[^}]*left:\s*0;[^}]*right:\s*0;/,
		);
	});
});
