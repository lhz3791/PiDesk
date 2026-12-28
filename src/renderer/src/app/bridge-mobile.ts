import type { DesktopFrame } from "@shared/protocol/desktop";
import type { PiInvokeMap, PiSendMap } from "@shared/protocol/ipc";
import type { PiBridge } from "@shared/protocol/types";
import { t } from "../i18n";
import { createTauriBridge, type TauriTransport } from "./bridge-tauri";

export interface MobileNativeBridge {
	connect(): void;
	dispatch(frameJson: string): void;
	historyContent(reqId: string, key: string): void;
}

interface MobileWindowGlobals extends Window {
	__PIDESK_MOBILE__?: MobileNativeBridge;
	__pideskReceive?: (frame: DesktopFrame) => void;
	__pideskHistoryReply?: (reqId: string, base64: string | null, error?: string) => void;
}

interface PendingRequest {
	resolve(value: unknown): void;
	reject(error: Error): void;
}

function mobileGlobals(): MobileWindowGlobals | undefined {
	if (typeof window === "undefined") return undefined;
	return window as MobileWindowGlobals;
}

export function mobileNative(): MobileNativeBridge | undefined {
	return mobileGlobals()?.__PIDESK_MOBILE__;
}

export function isMobileRemote(): boolean {
	return Boolean(mobileNative());
}

function trimTrailingUndefined(args: readonly unknown[]): unknown[] {
	let end = args.length;
	while (end > 0 && args[end - 1] === undefined) end -= 1;
	return end === args.length ? [...args] : args.slice(0, end);
}

const pendingHistory = new Map<string, { resolve(buf: ArrayBuffer): void; reject(err: Error): void }>();
let historySeq = 0;

/** Decodes a base64 payload returned from Android native `remote:history-content`. */
export function decodeBase64Bytes(base64: string): ArrayBuffer {
	const bin = atob(base64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i += 1) {
		out[i] = bin.charCodeAt(i);
	}
	return out.buffer;
}

export function mobileHistoryContent(key: string): Promise<ArrayBuffer> {
	const native = mobileNative();
	if (!native) return Promise.reject(new Error("Mobile bridge unavailable"));
	const reqId = `h-${++historySeq}`;
	return new Promise<ArrayBuffer>((resolve, reject) => {
		pendingHistory.set(reqId, { resolve, reject });
		native.historyContent(reqId, key);
	});
}

export class MobileTransport implements Pick<TauriTransport, "request" | "send" | "subscribe"> {
	private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
	private readonly pending = new Map<string, PendingRequest>();
	private readonly page = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	private next = 0;
	private failure?: Error;

	constructor(private readonly native: MobileNativeBridge) {
		const globals = mobileGlobals();
		if (globals) {
			globals.__pideskReceive = (frame) => this.receive(frame);
			globals.__pideskHistoryReply = (reqId, base64, error) => {
				const entry = pendingHistory.get(reqId);
				if (!entry) return;
				pendingHistory.delete(reqId);
				if (error !== undefined || base64 === null) {
					entry.reject(new Error(error ?? "History content unavailable"));
				} else {
					try {
						entry.resolve(decodeBase64Bytes(base64));
					} catch (reason) {
						entry.reject(new Error(String(reason)));
					}
				}
			};
		}
		native.connect();
	}

	receive(frame: DesktopFrame): void {
		if (frame.kind === "closed") {
			this.disconnect(new Error(t("status.serviceStopped")));
		} else if (frame.kind === "event") {
			this.listeners.get(frame.channel)?.forEach((listener) => listener(frame.payload));
		} else {
			const request = this.pending.get(frame.id);
			if (!request) return;
			this.pending.delete(frame.id);
			if (frame.error !== undefined) request.reject(new Error(frame.error));
			else request.resolve(frame.data);
		}
	}

	private disconnect(error: Error): void {
		this.failure = error;
		for (const request of this.pending.values()) request.reject(error);
		this.pending.clear();
		for (const entry of pendingHistory.values()) entry.reject(error);
		pendingHistory.clear();
	}

	request<C extends keyof PiInvokeMap>(channel: C, args: PiInvokeMap[C]["args"]): Promise<PiInvokeMap[C]["result"]> {
		if (this.failure) return Promise.reject(this.failure);
		const id = `${this.page}-${++this.next}`;
		return new Promise<PiInvokeMap[C]["result"]>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
			const values = trimTrailingUndefined(args);
			try {
				this.native.dispatch(JSON.stringify({ channel, args: values, id }));
			} catch (reason) {
				this.pending.delete(id);
				reject(new Error(String(reason)));
			}
		});
	}

	send<C extends keyof PiSendMap>(channel: C, args: PiSendMap[C]): void {
		if (this.failure) return;
		try {
			this.native.dispatch(JSON.stringify({ channel, args }));
		} catch (err) {
			console.error(err);
		}
	}

	subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
		const set = this.listeners.get(channel) ?? new Set<(value: unknown) => void>();
		this.listeners.set(channel, set);
		const handler = listener as (payload: unknown) => void;
		set.add(handler);
		return () => set.delete(handler);
	}
}

/** Installs the Android remote bridge onto `window.pi` when running inside the mobile shell. */
export function installMobileBridge(onDownloaded?: (name: string) => void): boolean {
	const native = mobileNative();
	const globals = mobileGlobals();
	if (!native || !globals) return false;
	const transport = new MobileTransport(native);
	if (onDownloaded) transport.subscribe("mobile:downloaded", onDownloaded);
	const bridge = createTauriBridge(transport);
	bridge.openPath = async (target) => {
		try {
			await transport.request("pi:open-path", [target]);
		} catch (error) {
			if (error instanceof Error && error.message === "Operation not allowed over remote access") {
				throw new Error(t("viewer.downloadUpdate"), { cause: error });
			}
			throw new Error(t(/^(?:https?:\/\/|mailto:)/i.test(target) ? "viewer.linkFailed" : "viewer.downloadFailed"), {
				cause: error,
			});
		}
	};
	(globals as Window & { pi?: PiBridge }).pi = bridge;
	return true;
}
