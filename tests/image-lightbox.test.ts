import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/renderer/src/app/store", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/renderer/src/app/store")>();
	// Zustand v5 reads `getInitialState()` during `renderToStaticMarkup` (SSR);
	// delegating to `getState()` lets component tests render against patched state.
	const usePiStore = Object.assign(<T>(selector?: (state: ReturnType<typeof actual.usePiStore.getState>) => T) => {
		const state = actual.usePiStore.getState();
		return selector ? selector(state) : state;
	}, actual.usePiStore);
	return { ...actual, usePiStore };
});

import { usePiStore } from "../src/renderer/src/app/store";
import { TranscriptItemView } from "../src/renderer/src/features/chat/components/Transcript";
import { ForkIcon, PencilIcon } from "../src/renderer/src/shared/ui/icons";
import { ZoomableImage } from "../src/renderer/src/shared/ui/ZoomableImage";
import type { TranscriptItem } from "../src/renderer/src/features/chat/lib/transcript";
import { DEFAULT_ACP_CAPABILITIES } from "../src/shared/domain/harness";
import { sessionState } from "./helpers/session";

const css = readFileSync(fileURLToPath(new URL("../src/renderer/src/styles.css", import.meta.url)), "utf8");

function rule(selector: string): string {
	const pattern = new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "m");
	const match = css.match(pattern);
	expect(match, `missing CSS rule for ${selector}`).not.toBeNull();
	return match![2];
}

const DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

function withStoreState<T>(patch: Partial<ReturnType<typeof usePiStore.getState>>, fn: () => T): T {
	const prev = usePiStore.getState();
	usePiStore.setState(patch);
	try {
		return fn();
	} finally {
		usePiStore.setState(prev);
	}
}

/**
 * Pictures the user sends were read-only thumbnails: the composer preview and
 * the settled user message both showed a stamp-sized image with no way to read
 * the text inside it. Both now enlarge over the app when clicked.
 */
describe("zoomable images", () => {
	it("wraps a thumbnail in a button that opens the overlay", () => {
		const html = renderToStaticMarkup(createElement(ZoomableImage, { src: DATA_URL, alt: "shot.png" }));
		expect(html).toContain('class="zoomable-image"');
		expect(html).toContain(`src="${DATA_URL}"`);
		expect(html).toContain('alt="shot.png"');
		// Closed by default, so the static render has no overlay and no scroll lock.
		expect(html).not.toContain("image-lightbox");
	});

	it("offers editing the message before forking it, under the pencil", () => {
		withStoreState({ status: "ready", session: null }, () => {
			const item: TranscriptItem = { id: "u1", kind: "user", text: "run the tests", timestamp: 1_700_000_000_000 };
			const html = renderToStaticMarkup(createElement(TranscriptItemView, { item, fromEnd: 0 }));
			const actions = [...html.matchAll(/class="message-action"[^>]*aria-label="([^"]+)"/g)];
			expect(actions).toHaveLength(2);
			expect(html).not.toContain("disabled");
			// Editing is the plain, expected reading; the pencil says it without a
			// legend, and it comes first because it is what a hovered bubble is for.
			expect(actions[0]![1]).not.toBe(actions[1]![1]);
			const pencil = html.indexOf(renderToStaticMarkup(createElement(PencilIcon, { size: 13 })));
			expect(pencil).toBeGreaterThan(-1);
			expect(pencil).toBeLessThan(html.indexOf(renderToStaticMarkup(createElement(ForkIcon))));
		});
	});

	it("only offers Codex actions at the start of a turn", () => {
		const item: TranscriptItem = { id: "u1", kind: "user", text: "again", timestamp: 1 };
		withStoreState({ status: "ready", activeHarness: "codex" }, () => {
			const steer = renderToStaticMarkup(createElement(TranscriptItemView, { item }));
			expect(steer).not.toContain('class="message-action"');
			const turn = renderToStaticMarkup(createElement(TranscriptItemView, { item: { ...item, entryId: "entry" } }));
			expect([...turn.matchAll(/class="message-action"/g)]).toHaveLength(2);
		});
	});

	it("only offers the actions supported by the active backend", () => {
		const item: TranscriptItem = { id: "u1", kind: "user", text: "hello", timestamp: 0 };
		for (const fork of [true, false]) {
			for (const edit of [true, false]) {
				const activeCapabilities = {
					...DEFAULT_ACP_CAPABILITIES,
					fork,
					revert: edit ? ("chat-only" as const) : (false as const),
				};
				withStoreState({ status: "ready", activeCapabilities }, () => {
					const html = renderToStaticMarkup(createElement(TranscriptItemView, { item }));
					expect(html.includes(renderToStaticMarkup(createElement(PencilIcon, { size: 13 })))).toBe(edit);
					expect(html.includes(renderToStaticMarkup(createElement(ForkIcon)))).toBe(fork);
				});
			}
		}
	});

	it("shows message actions during active runs and omits them only while unavailable or pending echo", () => {
		const settled: TranscriptItem = { id: "u1", kind: "user", text: "hello", timestamp: 1_700_000_000_000 };
		const pending: TranscriptItem = { ...settled, streaming: true };

		withStoreState({ status: "starting", session: null }, () => {
			expect(renderToStaticMarkup(createElement(TranscriptItemView, { item: settled, fromEnd: 0 }))).not.toContain(
				'class="message-action"',
			);
		});

		withStoreState({ status: "ready", session: sessionState("s1", { isStreaming: true }) }, () => {
			// Settled user rows stay editable/forkable mid-run; clicking aborts the turn first.
			const streamingHtml = renderToStaticMarkup(createElement(TranscriptItemView, { item: settled, fromEnd: 0 }));
			expect([...streamingHtml.matchAll(/class="message-action"/g)]).toHaveLength(2);
			expect(streamingHtml).not.toContain("disabled");
			// Optimistic user rows still wait for pi's echo before showing edit/fork actions.
			expect(renderToStaticMarkup(createElement(TranscriptItemView, { item: pending, fromEnd: 0 }))).not.toContain(
				'class="message-action"',
			);
		});

		withStoreState({ status: "ready", session: sessionState("s1", { isStreaming: false }) }, () => {
			const readyHtml = renderToStaticMarkup(createElement(TranscriptItemView, { item: settled, fromEnd: 0 }));
			expect([...readyHtml.matchAll(/class="message-action"/g)]).toHaveLength(2);
			expect(readyHtml).not.toContain("disabled");
		});
	});

	it("renders the images of a sent user message as zoomable thumbnails", () => {
		const item: TranscriptItem = {
			id: "u1",
			kind: "user",
			text: "what is on this screenshot?",
			images: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }],
			timestamp: 1_700_000_000_000,
		};
		const html = renderToStaticMarkup(createElement(TranscriptItemView, { item }));
		expect(html).toContain('class="images"');
		expect(html).toContain('class="zoomable-image"');
		expect(html).toContain(`src="${DATA_URL}"`);
	});

	it("keeps the composer preview clickable underneath the remove button", () => {
		const composer = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/features/chat/components/DraftChips.tsx", import.meta.url)),
			"utf8",
		);
		expect(composer).toContain("ZoomableImage");
		// The remove dot sits beside the fill-the-box thumbnail inside the chip, above
		// the zoom button that covers the lead box.
		expect(rule(".composer-chip-lead .zoomable-image")).toContain("width: 100%");
		expect(rule(".composer-chip-remove")).toMatch(/z-index:\s*1/);
		// The same chip shape carries files, so the two cannot drift apart again.
		expect(composer).toContain("function DraftChip(");
		expect(composer).toContain('className="composer-chips"');
	});

	it("covers the app above the dialogs and closes on a click", () => {
		const overlay = rule(".image-lightbox");
		expect(overlay).toMatch(/position:\s*fixed/);
		expect(overlay).toContain("inset: 0");
		expect(overlay).toContain("display: flex");
		expect(Number(/z-index:\s*(\d+)/.exec(overlay)?.[1])).toBeGreaterThan(
			Number(/z-index:\s*(\d+)/.exec(rule(".dialog-backdrop"))?.[1]),
		);
		expect(overlay).toMatch(/cursor:\s*zoom-out/);
		const source = readFileSync(
			fileURLToPath(new URL("../src/renderer/src/shared/ui/ZoomableImage.tsx", import.meta.url)),
			"utf8",
		);
		// Portalled: the composer clips and the transcript scrolls, so in place the
		// enlarged picture would be cut off.
		expect(source).toContain("createPortal");
		// The Escape listener is the shared one, so a new overlay cannot forget the
		// dismissal its own copy would have to repeat.
		expect(source).toContain("useEscapeToClose(onClose)");
		expect(source).toContain("event.stopPropagation()");
	});

	it("scales the enlarged picture down to the viewport without cropping", () => {
		const image = rule(".image-lightbox img");
		expect(image).toMatch(/min-width:\s*0/);
		expect(image).toMatch(/min-height:\s*0/);
		expect(image).toMatch(/max-width:\s*100%/);
		expect(image).toMatch(/max-height:\s*100%/);
		expect(image).toMatch(/object-fit:\s*contain/);
	});
});
