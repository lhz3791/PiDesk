/** Layout contracts for the UI described below. See tests/helpers/layout.ts. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { css, rule } from "./helpers/layout";

describe("transcript disclosure defaults", () => {
	const markdown = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/Markdown.tsx", import.meta.url)),
		"utf8",
	);
	const transcript = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/Transcript.tsx", import.meta.url)),
		"utf8",
	);

	it("opens only the active thinking block", () => {
		const thinking = markdown.slice(markdown.indexOf("export const Thinking"));
		expect(thinking).toContain("useState(latest)");
		// The active block follows the transcript; a manual toggle wins.
		expect(thinking).toContain("if (!touched.current) setOpen(latest)");
	});

	it("keeps tool chips collapsed by default, even on errors", () => {
		const chip = markdown.slice(markdown.indexOf("export const ToolChip"), markdown.indexOf("interface ThinkingProps"));
		expect(chip).toContain("useState(false)");
		expect(transcript).not.toContain("defaultOpen");
	});

	it("delegates markdown link clicks to MarkdownLink with safe external and local routing", () => {
		const linkComponent = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/MarkdownLink.tsx", import.meta.url)),
			"utf8",
		);
		const linkHelper = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/lib/markdown-link.ts", import.meta.url)),
			"utf8",
		);
		expect(markdown).toContain("a: MarkdownLink");
		expect(linkHelper).toContain("isExternalHref");
		expect(linkHelper).toContain("/^(?:https?:\\/\\/|mailto:)/i");
		expect(linkComponent).toContain('target.kind === "external"');
		expect(linkComponent).toContain("window.pi.openPath(target.url)");
		expect(linkComponent).toContain("resolveLocalLinkTarget");
	});

	it("keeps a bounded result preview under the newest chip only", () => {
		expect(markdown).toContain("previewToolOutput");
		expect(markdown).toContain("tool-preview-hint");
		// Older chips fold to their header only, so the preview is gated on `latest`.
		expect(markdown).toContain("latest && preview");
		// The preview is what bounds a chip's height: full details stay behind a click.
		expect(rule(".tool-pre")).toContain("max-height");
	});

	it("keeps command and diff tools from echoing their argument JSON", () => {
		// bash puts the command in the heading and edit names its file there, so an
		// expanded chip opens on the result or the patch instead of a JSON echo. A
		// command that did not fit is repeated as plain text, not as arguments.
		expect(markdown).toContain("showArguments && Object.keys(args).length > 0");
		// Every built-in tool's heading carries its primary argument, so none of
		// them needs the JSON echo under it.
		const headline = /const HEADLINE_ARG_TOOLS = new Set\(\[([\s\S]*?)\]\)/.exec(markdown)?.[1] ?? "";
		for (const tool of [
			"bash",
			"powershell",
			"shell",
			"edit",
			"read",
			"write",
			"grep",
			"find",
			"ls",
			"glob",
			"tool_search",
		]) {
			expect(headline, tool).toContain(`"${tool}"`);
		}
		// write's readable content replaces its arguments and its success sentence.
		expect(markdown).toContain("latest && !open && !patch ? previewToolOutput(name, written ?? output)");
		expect(markdown).toContain('<pre className="tool-pre">{written}</pre>');
	});

	it("opens a long command on hover and in the expanded body", () => {
		// The heading is one ellipsized line; its title carries the full value, so a
		// long or multi-line command is readable without opening the chip.
		expect(markdown).toContain("title={headline?.value}");
		expect(rule(".tool-summary")).toMatch(/white-space:\s*nowrap/);
		// Clicking expands the chip, and a command does not fit a heading line: the
		// body prints it raw so line breaks and the cut tail survive.
		expect(markdown).toContain("showCommand");
		expect(markdown).toContain('className="tool-pre tool-command"');
		expect(rule(".tool-command")).toMatch(/border-bottom/);
	});

	it("tallies an edit's changed lines on the heading, after the file name", () => {
		// The tally trails a short path and stays at the line's end when the path is
		// long, so the counts survive truncation.
		expect(markdown).toContain('t("tool.changedLines", diffStat)');
		expect(rule('.tool-chip[data-diffstat="true"] .tool-summary')).toMatch(/flex:\s*0 1 auto/);
		expect(rule(".tool-diffstat")).toMatch(/margin-right:\s*auto/);
		// The heading tally is the only one, so the diff view drops its own row.
		expect(markdown).toContain("showStats={false}");
	});

	it("opens tool bodies without section captions", () => {
		// The chip's heading names the call and the body is the result; captions
		// like "arguments" or "result" only pushed the content down.
		expect(markdown).not.toContain("tool-section-label");
		expect(markdown).not.toContain('t("tool.arguments")');
		expect(markdown).not.toContain('t("tool.result")');
		// Arguments still show for the tools whose summary is not the whole call.
		expect(markdown).toContain('className="tool-pre tool-arguments"');
		expect(rule(".tool-arguments")).toMatch(/border-bottom/);
	});

	it("keeps the duration from taking half the tool heading", () => {
		// Both spans used `.tool-summary`, so each claimed `flex: 1` and the command
		// ellipsized at the halfway mark instead of the end of the row.
		expect(markdown).toContain('className="tool-duration"');
		expect(rule(".tool-duration")).toMatch(/flex:\s*none/);
	});

	it("never breaks the tool name or status across lines", () => {
		// In a narrow split pane the header used to shrink its labels with the
		// summary; "成功" then wrapped between its two CJK characters and the
		// trailing status stood vertically. Only the summary may give way.
		expect(rule(".tool-status")).toMatch(/flex:\s*none/);
		expect(rule(".tool-status")).toMatch(/white-space:\s*nowrap/);
		expect(rule(".tool-name")).toMatch(/flex:\s*none/);
		expect(rule(".tool-name")).toMatch(/white-space:\s*nowrap/);
	});
});

describe("transcript spacing", () => {
	const transcript = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/Transcript.tsx", import.meta.url)),
		"utf8",
	);
	// The user branch of the item view, where the bubble and its clock live.
	const userBubble = transcript.slice(
		transcript.indexOf('item.kind === "user"'),
		transcript.indexOf('item.kind === "assistant"'),
	);

	it("does not render a streaming badge above the answer", () => {
		// The answer appearing is itself the progress signal; the badge added a
		// row of chrome above every response.
		expect(transcript).not.toContain("streaming-marker");
		// The "waiting" hint stays: it is only shown before any delta arrives, and
		// without it a slow first token would look like a dead UI.
		expect(transcript).toContain('t("message.waiting")');
	});

	it("keeps consecutive assistant messages tight instead of a full gap apart", () => {
		expect(rule(".transcript-inner > * + *")).toContain("margin-top: 18px");
		expect(rule('.message[data-kind="assistant"] + .message[data-kind="assistant"]')).toContain("margin-top: 6px");
	});

	it("does not reserve a row for the hover-only message footer", () => {
		const footer = rule(".message-footer");
		expect(footer).toContain("position: absolute");
		expect(footer).not.toContain("min-height");
	});

	it("keeps the sent clock out of the bubble and shows it on hover", () => {
		// A clock line inside the bubble added a row to every prompt, so the time
		// moved into the hover row beside the bubble and appears only while that row
		// is pointed at.
		expect(userBubble).toContain("formatTime(item.timestamp, locale)");
		const row = userBubble.indexOf('className="message-row"');
		const time = userBubble.indexOf('className="message-time"');
		const body = userBubble.indexOf('className="message-body"');
		expect(row).toBeGreaterThan(-1);
		expect(time).toBeGreaterThan(row);
		expect(body).toBeGreaterThan(time);
		const clock = rule(".message-time");
		expect(clock).toMatch(/opacity:\s*0/);
		expect(clock).not.toMatch(/display:\s*block/);
		expect(rule(".message:hover .message-time")).toMatch(/opacity:\s*1/);
	});
});

describe("message images", () => {
	it("keeps markdown images inside the chat column", () => {
		// A screenshot linked with `![…](…)` used to render at its intrinsic size
		// and widen the transcript past the visible chat area.
		const image = rule(".markdown img");
		expect(image).toMatch(/max-width:\s*100%/);
		expect(image).toMatch(/max-height:/);
		expect(image).toMatch(/height:\s*auto/);
	});

	it("keeps user attachments as thumbnails inside the bubble", () => {
		const thumbnail = rule(".images img");
		expect(thumbnail).toMatch(/max-width:\s*min\(220px,\s*100%\)/);
		expect(thumbnail).toMatch(/max-height:\s*180px/);
		// The click-to-enlarge button must respect the same cap, not size the row
		// from the picture's intrinsic width.
		const button = rule(".images .zoomable-image");
		expect(button).toMatch(/max-width:\s*min\(220px,\s*100%\)/);
		expect(button).toMatch(/max-height:\s*180px/);
	});

	it("opens a sent attachment over the app instead of only in the bubble", () => {
		// The lightbox is portalled and fixed: an overlay inside the transcript
		// would scroll away with the message that opened it.
		const lightbox = rule(".image-lightbox");
		expect(lightbox).toMatch(/position:\s*fixed/);
		expect(lightbox).toContain("inset: 0");
		expect(rule(".zoomable-image")).toMatch(/cursor:\s*zoom-in/);
	});

	it("keeps a zoomed tool image inside its chip", () => {
		// The button used to size itself from the image's intrinsic width, so the
		// chip clipped the zoomed picture instead of showing it.
		expect(rule(".tool-image")).toMatch(/max-width:\s*100%/);
	});
});

describe("transcript viewport", () => {
	const scroller = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/lib/use-stick-to-bottom.ts", import.meta.url)),
		"utf8",
	);
	const bar = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/TranscriptScrollbar.tsx", import.meta.url)),
		"utf8",
	);
	const view = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/TranscriptView.tsx", import.meta.url)),
		"utf8",
	);

	it("re-pins when the composer takes height away from the transcript", () => {
		// The composer now sits in flow, so a multi-line draft or an attachment row
		// shrinks the viewport. Watching only the content would leave the newest
		// line below the fold until the next streamed token nudged it back.
		expect(scroller).toContain("observer.observe(element)");
		expect(scroller).toContain("observer.observe(content)");
	});

	it("runs the transcript's scrollbar past the composer while clearing the card corners", () => {
		// The transcript stops above the composer, so its native scrollbar would too
		// and the thumb could never be dragged to the bottom of the window. The
		// track is drawn outside the scroller across the chat column, inset at the
		// ends so `.main`'s rounded bottom corner never clips the thumb.
		expect(rule(".transcript-area")).toMatch(/position:\s*relative/);
		const track = rule(".transcript-scrollbar");
		expect(track).toMatch(/position:\s*absolute/);
		expect(track).toContain("top: 6px");
		expect(track).toContain("bottom: 14px");
	});

	it("hides the native transcript scrollbar", () => {
		expect(rule(".transcript")).toContain("scrollbar-width: none");
		expect(rule(".transcript::-webkit-scrollbar")).toMatch(/display:\s*none/);
	});

	it("keeps the custom thumb quiet until the reader scrolls it", () => {
		// Same rule as the native thumbs: streaming output moves the thumb every
		// frame, and permanent chrome for that is noise.
		expect(rule(".transcript-scrollbar-thumb")).toContain("opacity: 0");
		expect(css).toContain(".transcript.is-scrolling ~ .transcript-scrollbar");
		expect(css).toContain('.transcript-scrollbar[data-dragging="true"]');
		// The bar is outside the scroller, so it has to reveal itself through the
		// same hook the app-wide listeners use.
		expect(bar).toContain("revealScrollbar(element)");
	});

	it("leaves the gutter to the transcript and keeps the thumb easy to grab", () => {
		// A track that took the pointer hid wheel scrolling along the window edge;
		// only the thumb's hit box should receive a press.
		expect(rule(".transcript-scrollbar")).toContain("pointer-events: none");
		const thumb = rule(".transcript-scrollbar-thumb");
		expect(thumb).toContain("pointer-events: auto");
		expect(thumb).toContain("left: 0");
		expect(thumb).toContain("right: 0");
	});

	it("paints the thumb from the scroller's live metrics", () => {
		// Neither the content growing nor the composer shrinking fires a scroll
		// event on its own, so the bar watches both.
		expect(bar).toContain("thumbGeometry(");
		expect(bar).toContain('if (!nativeTimeline) element.addEventListener("scroll"');
		expect(bar).toContain("ResizeObserver");
	});

	it("coalesces drag events without remeasuring or restarting reveal timers", () => {
		const move = bar.slice(bar.indexOf("const drag ="), bar.indexOf("const onEnd ="));
		expect(move).toContain("if (!frame) frame = requestAnimationFrame(drag)");
		expect(move).not.toMatch(/scrollHeight|clientHeight|getBoundingClientRect|revealScrollbar/);
		expect(bar).toMatch(/cancelAnimationFrame\(frame\);\s*drag\(\);/);
	});

	it("pauses following while the custom scrollbar is dragged", () => {
		// The bar is a sibling of the scroller, so its presses never reach the
		// transcript's own pointerdown handler.
		expect(view).toContain("<TranscriptScrollbar");
		expect(view).toContain("onDragStart={beginScrollbarDrag}");
		expect(scroller).toContain("beginScrollbarDrag");
	});
});

describe("jump to latest", () => {
	const view = readFileSync(
		fileURLToPath(new URL("../src/renderer/src/features/chat/components/TranscriptView.tsx", import.meta.url)),
		"utf8",
	);

	it("floats above the composer instead of taking a transcript row", () => {
		const button = rule(".jump-to-bottom");
		expect(button).toMatch(/position:\s*absolute/);
		// The composer keeps its own row, so the shortcut has to sit above that row.
		expect(button).toContain("var(--composer-height");
	});

	it("is only rendered while the user is away from the bottom", () => {
		expect(view).toContain("atBottom ? null :");
		expect(view).toContain("scrollToBottom");
		// Hover on a message must not steal the pointer from the button.
		expect(view).toContain('className="jump-to-bottom"');
	});
});
