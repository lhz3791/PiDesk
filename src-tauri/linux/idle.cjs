// Loaded only in the managed pi process. The private socket carries a single
// idle hint, never commands, chat data or references to user files.
const fd = Number(process.env.PIDESK_IDLE_FD);
const port = Number(process.env.PIDESK_IDLE_PORT);
const token = process.env.PIDESK_IDLE_TOKEN;
delete process.env.PIDESK_IDLE_FD;
delete process.env.PIDESK_IDLE_PORT;
delete process.env.PIDESK_IDLE_TOKEN;
const collect = globalThis.__pideskIdleGC;
if (typeof collect === "function") globalThis.__pideskIdleGC = undefined;

// Node forks inherit execArgv. Don't preload this module in tools or workers.
const index = process.execArgv.indexOf("--expose-gc-as=__pideskIdleGC");
if (index >= 0 && process.execArgv[index + 1] === "--require") {
	const argPath = process.execArgv[index + 2];
	const resolved = typeof argPath === "string" ? require("node:path").resolve(argPath) : "";
	const sameFile =
		resolved === __filename || (process.platform === "win32" && resolved.toLowerCase() === __filename.toLowerCase());
	if (sameFile) process.execArgv.splice(index, 3);
}

function attachHints(hints) {
	hints.on("error", () => hints.destroy());
	hints.on("data", () => {
		// Async schedules a V8 collection, not a synchronous pause in an RPC
		// handler. Ignore an unavailable GC; never interfere with pi's stdio.
		try {
			Promise.resolve(collect({ type: "major", execution: "async" })).catch(() => {});
		} catch {
			hints.destroy();
		}
	});
	hints.unref();
}

if (typeof collect === "function") {
	if (Number.isInteger(fd) && fd > 2) {
		try {
			attachHints(new (require("node:net").Socket)({ fd, readable: true, writable: false }));
		} catch {
			// A missing socket must not prevent pi from starting.
		}
	} else if (Number.isInteger(port) && port > 0 && port <= 65535 && typeof token === "string" && token.length > 0) {
		try {
			const hints = require("node:net").createConnection({ host: "127.0.0.1", port }, () => {
				hints.write(token);
			});
			attachHints(hints);
		} catch {
			// A missing socket must not prevent pi from starting.
		}
	}
}
