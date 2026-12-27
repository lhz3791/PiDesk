import { afterEach, describe, expect, it, vi } from "vitest";

import {
	installMobileBridge,
	isMobileRemote,
	mobileHistoryContent,
	type MobileNativeBridge,
} from "../src/renderer/src/app/bridge-mobile";
import type { DesktopFrame } from "../src/shared/protocol/desktop";
import type { PiBridge } from "../src/shared/protocol/types";

describe("mobile bridge", () => {
	const originalWindow = (globalThis as { window?: unknown }).window;

	afterEach(() => {
		(globalThis as { window?: unknown }).window = originalWindow;
	});

	it("installs window.pi, correlates requests, forwards events, and decodes history bytes", async () => {
		const dispatched: string[] = [];
		const globals: Record<string, unknown> = {};
		const native: MobileNativeBridge = {
			connect: vi.fn(),
			dispatch: (frameJson) => {
				dispatched.push(frameJson);
				const parsed = JSON.parse(frameJson) as { id?: string; channel: string };
				if (parsed.id && parsed.channel === "pi:list-workspaces") {
					const receive = globals.__pideskReceive as (frame: DesktopFrame) => void;
					receive({ kind: "reply", id: parsed.id, data: ["/repo/a"] });
				}
			},
			historyContent: (reqId) => {
				const reply = globals.__pideskHistoryReply as (id: string, b64: string | null, err?: string) => void;
				reply(reqId, btoa('[{"type":"text","text":"ok"}]'));
			},
		};
		globals.__PIDESK_MOBILE__ = native;
		(globalThis as { window?: unknown }).window = globals;

		expect(isMobileRemote()).toBe(true);
		expect(installMobileBridge()).toBe(true);
		expect(native.connect).toHaveBeenCalledTimes(1);

		const pi = globals.pi as PiBridge;
		const workspaces = await pi.listWorkspaces();
		expect(workspaces).toEqual(["/repo/a"]);

		const received: string[] = [];
		pi.onEvent((event) => received.push(event.type));
		(globals.__pideskReceive as (frame: DesktopFrame) => void)({
			kind: "event",
			channel: "pi:event",
			payload: [{ type: "agent_start" }, { type: "agent_end" }],
		});
		expect(received).toEqual(["agent_start", "agent_end"]);

		const buf = await mobileHistoryContent("k".repeat(43));
		expect(new TextDecoder().decode(buf)).toBe('[{"type":"text","text":"ok"}]');
	});
});
