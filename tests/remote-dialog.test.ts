import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { applyRemoteConfig, RemoteDialogBody } from "../src/renderer/src/features/settings/components/RemoteDialog";
import type { RemoteStatus } from "../src/shared/protocol/types";

function makeStatus(overrides: Partial<RemoteStatus> = {}): RemoteStatus {
	return {
		enabled: true,
		hostId: "host-1",
		hostName: "Work Linux",
		lanPort: 39450,
		lanRunning: true,
		lan: ["192.168.1.20:39450"],
		relayUrl: "",
		hasRelaySecret: false,
		relayState: "offline",
		keepAliveInBackground: true,
		devices: [
			{
				deviceId: "dev-1",
				deviceName: "Pixel 9",
				devicePub: "pub",
				pairedAt: 1000,
			},
		],
		activeConnections: [
			{
				connId: "c1",
				deviceId: "dev-1",
				deviceName: "Pixel 9",
				transport: "lan",
				connectedAt: 2000,
			},
		],
		...overrides,
	};
}

function renderBody(status: RemoteStatus, extra: { error?: string } = {}) {
	return renderToStaticMarkup(
		createElement(RemoteDialogBody, {
			status,
			onClose: vi.fn(),
			onConfigure: vi.fn(),
			onCreatePairing: vi.fn(),
			onRevoke: vi.fn(),
			...extra,
		}),
	);
}

describe("RemoteDialogBody", () => {
	it("keeps the same two-column layout with a dashed QR placeholder when disabled", () => {
		const html = renderBody(makeStatus({ enabled: false, lanRunning: false, devices: [], activeConnections: [] }));
		expect(html).toContain('class="dialog remote-dialog"');
		expect(html).toContain('class="remote-columns"');
		expect(html).toContain('class="remote-pane-config"');
		expect(html).toContain('class="remote-qr remote-qr-off"');
		expect(html).toContain('class="primary"');
		expect(html).not.toContain('remote-title-icon" data-active="true"');
		expect(html).not.toContain('aria-label="配对手机"');
		expect(html).not.toContain("remote-device-strip");
		expect(html).not.toContain("Android");
		expect(html).not.toContain("安卓");
	});

	it("renders a two-column layout with QR on the left, settings on the right, and hides empty devices and relay status", () => {
		const html = renderBody(
			makeStatus({
				relayUrl: "",
				relayState: "offline",
				devices: [],
				activeConnections: [],
				pairing: {
					uri: "pidesk://pair?d=abc",
					svg: "<svg></svg>",
					expiresAt: Date.now() + 60_000,
					lan: ["192.168.1.20:39450"],
				},
			}),
		);
		expect(html).toContain('class="remote-title-icon" data-active="true"');
		expect(html).toContain('class="remote-columns"');
		expect(html).toContain('class="remote-pane-qr"');
		expect(html).toContain('class="remote-pane-config"');
		expect(html).toContain('class="remote-status-list"');
		expect(html).toContain('data-state="connected"');
		expect(html).not.toContain("中继未连接");
		expect(html).not.toContain("Relay offline");
		expect(html).toContain("<svg></svg>");
		expect(html).toContain('class="remote-pair-caption"');
		expect(html).toContain("192.168.1.20:39450");
		expect(html).not.toContain("remote-device-strip");
		expect(html).toContain('class="primary"');
		expect(html).not.toMatch(/<button[^>]*class="primary"[^>]*disabled=""/);
	});

	it("renders LAN and relay status dots, pairing QR, and paired devices without Android-only copy", () => {
		const html = renderBody(
			makeStatus({
				relayUrl: "wss://relay.example.com/ws",
				hasRelaySecret: true,
				relayState: "connected",
				pairing: {
					uri: "pidesk://pair?d=abc",
					svg: "<svg></svg>",
					expiresAt: Date.now() + 60_000,
					lan: ["192.168.1.20:39450"],
				},
			}),
		);
		expect(html).toContain('class="dialog-header remote-header"');
		expect(html).toContain('class="dialog-body remote-body"');
		expect(html).toContain('class="dialog-footer remote-footer"');
		expect(html).toContain('role="switch"');
		expect(html).toContain("remote-status-dot");
		expect(html).toContain("中继已连接");
		expect(html).toContain('class="remote-pair-caption"');
		expect(html).toContain('class="remote-device-strip"');
		expect(html).toContain('class="remote-device-chip" data-online="true"');
		expect(html).toContain('title="Pixel 9 · 在线 · 局域网"');
		expect(html).toContain("<svg></svg>");
		expect(html).not.toContain("Android");
		expect(html).not.toContain("安卓");
	});

	it("shows error feedback in the dialog footer", () => {
		const errorHtml = renderBody(makeStatus(), { error: "保存失败" });
		expect(errorHtml).toContain('class="remote-footer-error" role="alert"');
		expect(errorHtml).toContain(">保存失败</span>");
	});
});

describe("applyRemoteConfig", () => {
	it("closes the dialog on save without updating status or refreshing the QR code", async () => {
		const next = makeStatus({ hostName: "Updated" });
		const configureRemote = vi.fn().mockResolvedValue(next);
		const setStatus = vi.fn();
		const setError = vi.fn();
		const onClose = vi.fn();
		const closingStates: boolean[] = [];

		const ok = await applyRemoteConfig({
			patch: { hostName: "Updated", lanPort: 39450, relayUrl: "" },
			closeOnSuccess: true,
			configureRemote,
			setStatus,
			setError,
			onClose,
			onClosingChange: (closing) => closingStates.push(closing),
			fallbackError: "保存失败",
		});

		expect(ok).toBe(true);
		expect(configureRemote).toHaveBeenCalledWith({ hostName: "Updated", lanPort: 39450, relayUrl: "" });
		expect(closingStates).toEqual([true]);
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(setStatus).not.toHaveBeenCalled();
		expect(setError).toHaveBeenCalledWith(undefined);
	});

	it("keeps the dialog open and shows error feedback when saving fails", async () => {
		const configureRemote = vi.fn().mockRejectedValue(new Error("Invalid port"));
		const setStatus = vi.fn();
		const setError = vi.fn();
		const onClose = vi.fn();
		const closingStates: boolean[] = [];

		const ok = await applyRemoteConfig({
			patch: { lanPort: 99999 },
			closeOnSuccess: true,
			configureRemote,
			setStatus,
			setError,
			onClose,
			onClosingChange: (closing) => closingStates.push(closing),
			fallbackError: "保存失败",
		});

		expect(ok).toBe(false);
		expect(closingStates).toEqual([true, false]);
		expect(onClose).not.toHaveBeenCalled();
		expect(setStatus).not.toHaveBeenCalled();
		expect(setError).toHaveBeenLastCalledWith("Invalid port");
	});

	it("keeps the dialog open and updates status for switch toggles", async () => {
		const next = makeStatus({ keepAliveInBackground: false });
		const configureRemote = vi.fn().mockResolvedValue(next);
		const setStatus = vi.fn();
		const setError = vi.fn();
		const onClose = vi.fn();

		const ok = await applyRemoteConfig({
			patch: { keepAliveInBackground: false },
			configureRemote,
			setStatus,
			setError,
			onClose,
			fallbackError: "保存失败",
		});

		expect(ok).toBe(true);
		expect(onClose).not.toHaveBeenCalled();
		expect(setStatus).toHaveBeenCalledWith(next);
	});
});
