// Explicit Windows compatibility option. Convert only shell output pipes before
// pi reads them. Commands, stdin, RPC, MCP transports and saved data stay intact.
const { isUtf8 } = require("node:buffer");
const { subscribe } = require("node:diagnostics_channel");
const { win32 } = require("node:path");

function decoderFor(pages) {
	const labels = { 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 54936: "gb18030" };
	for (const page of pages.split(",")) {
		if (!/^\d+$/.test(page) || page === "65001") continue;
		try {
			return new TextDecoder(labels[page] ?? "windows-" + page, { fatal: true });
		} catch {
			// Node builds with reduced ICU data may not include this code page.
		}
	}
}

function convert(pipe, decoder) {
	if (!pipe || pipe.readableEncoding) return;
	const push = pipe.push.bind(pipe);
	let pending = Buffer.alloc(0);
	function decode(bytes) {
		if (isUtf8(bytes) || bytes.includes(0)) return bytes;
		try {
			return Buffer.from(decoder.decode(bytes));
		} catch {
			return undefined;
		}
	}

	// The caller already has listeners on this specific stream by the spawn
	// event. Feed the same Readable so close, backpressure and errors still work.
	pipe.push = (chunk, encoding) => {
		if (chunk === null) {
			if (pending.length) push(decode(pending) ?? pending);
			pending = Buffer.alloc(0);
			return push(null);
		}
		if (!Buffer.isBuffer(chunk)) return push(chunk, encoding);
		const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk;
		pending = Buffer.alloc(0);
		if (isUtf8(bytes) || bytes.includes(0)) return push(bytes);

		// A pipe read can split either a UTF-8 or GBK character. Decide by
		// complete line, bounding the carry for commands with no line breaks.
		const parts = [];
		let start = 0;
		for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
			const line = bytes.subarray(start, end + 1);
			parts.push(decode(line) ?? line);
			start = end + 1;
		}
		let tail = bytes.subarray(start);
		if (isUtf8(tail)) parts.push(tail);
		else {
			// A long line may end mid-character even at the carry limit. Try
			// UTF-8 boundaries first, then the system decoder's strict result.
			if (tail.length > 64 * 1024) {
				const prefixes = [0, 1, 2, 3].map((n) => tail.subarray(0, tail.length - n));
				const valid = prefixes.find(isUtf8);
				for (const part of valid ? [valid] : prefixes) {
					const text = decode(part);
					if (!text) continue;
					parts.push(text);
					tail = tail.subarray(part.length);
					break;
				}
				if (tail.length > 3) {
					parts.push(tail);
					tail = Buffer.alloc(0);
				}
			}
			pending = Buffer.from(tail);
		}
		return parts.length ? push(Buffer.concat(parts)) : true;
	};
}

function watchShell({ process: child }) {
	child.once("spawn", () => {
		// Only noninteractive command invocations with no stdin. In particular,
		// a shell running a bidirectional JSON server must keep its raw pipes.
		if (child.stdin || !child.spawnfile) return;
		const name = win32
			.basename(child.spawnfile)
			.toLowerCase()
			.replace(/\.exe$/, "");
		if (!["bash", "sh", "cmd", "powershell", "pwsh"].includes(name)) return;
		if (!child.spawnargs?.some((arg) => /^(?:-[a-z]*c|-command|\/c)$/i.test(arg))) return;
		convert(child.stdout, decoder);
		convert(child.stderr, decoder);
	});
}

const decoder = decoderFor(process.env.PIDESK_SHELL_CODE_PAGES ?? "");
delete process.env.PIDESK_SHELL_CODE_PAGES;
// Node forks inherit execArgv. Keep the converter in the agent process only.
const index = process.execArgv.findIndex(
	(arg, i, args) =>
		args[i - 1] === "--require" && win32.resolve(arg).toLowerCase() === win32.resolve(__filename).toLowerCase(),
);
if (index > 0) process.execArgv.splice(index - 1, 2);
if (decoder) subscribe("child_process", watchShell);
