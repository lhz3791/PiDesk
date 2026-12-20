import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const helper = fileURLToPath(new URL("../src-tauri/windows/shell-output.cjs", import.meta.url));

// Exercise the same Node preload and child streams as pi without loading the user's extensions.
function run(script: string, pages = "936,936") {
	return execFileSync(process.execPath, ["--require", helper, "-e", script], {
		env: { ...process.env, PIDESK_SHELL_CODE_PAGES: pages },
		timeout: 5000,
	});
}

describe("Windows command output", () => {
	it.skipIf(process.platform === "win32")(
		"handles split GBK on real shell pipes, including stderr without a newline",
		() => {
			const output = run(String.raw`
			const {spawn} = require("node:child_process");
			const child = spawn("sh", ["-c", "printf '\\326'; sleep .03; printf '\\320\\316\\304\\n'; printf '\\264\\355\\316\\363' >&2"], {stdio:["ignore","pipe","pipe"]});
			const out = [], err = [];
			child.stdout.on("data", chunk => out.push(chunk));
			child.stderr.on("data", chunk => err.push(chunk));
			child.on("close", () => process.stdout.write(Buffer.concat([...out, ...err])));
		`);
			expect(output.toString()).toBe("中文\n错误");
		},
	);

	const sample = String.raw`
		const {EventEmitter} = require("node:events");
		const {Readable} = require("node:stream");
		const child = new EventEmitter();
		child.stdout = new Readable({read() {}});
		child.spawnfile = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
		child.spawnargs = ["powershell.exe", "-Command", "sample"];
		require("node:diagnostics_channel").channel("child_process").publish({process: child});
		child.stdout.on("data", data => process.stdout.write(data));
	`;

	it("preserves UTF-8 and changes only the legacy lines in a mixed stream", () => {
		const output = run(
			sample +
				String.raw`
			child.emit("spawn");
			const text = Buffer.from("你好🎉\r\n");
			child.stdout.push(text.subarray(0, 2));
			child.stdout.push(Buffer.concat([text.subarray(2), Buffer.from("d6d0cec40a", "hex"), text]));
			child.stdout.push(null);
		`,
		);
		expect(output.toString()).toBe("你好🎉\r\n中文\n你好🎉\r\n");
	});

	it("keeps a character split at the carry limit intact", () => {
		const output = run(
			sample +
				`
			child.emit("spawn");
			child.stdout.push(Buffer.concat([Buffer.alloc(65536, 65), Buffer.from([0xe4, 0xb8])]));
			child.stdout.push(Buffer.from([0xad, 10]));
			child.stdout.push(Buffer.concat([Buffer.alloc(65536, 66), Buffer.from([0xd6])]));
			child.stdout.push(Buffer.from([0xd0, 10]));
			child.stdout.push(null);
		`,
		);
		expect(output.toString()).toEqual("A".repeat(65536) + "中\n" + "B".repeat(65536) + "中\n");
	});

	const command = 'child.emit("spawn"); child.stdout.push(Buffer.from("d6d0cec4","hex")); child.stdout.push(null);';
	it("leaves RPC transports, unrelated binaries and UTF-8-only systems alone", () => {
		const original = Buffer.from("d6d0cec4", "hex");
		expect(run(sample + "child.stdin = {};" + command)).toEqual(original);
		expect(run(sample + 'child.spawnfile = "node.exe";' + command)).toEqual(original);
		expect(run(sample + command, "65001,65001")).toEqual(original);
		expect(run(sample + command, "65001,936").toString()).toBe("中文");
	});

	it("does not propagate helper settings to the agent's children", () => {
		expect(
			run('console.log(process.execArgv.includes("--require"), process.env.PIDESK_SHELL_CODE_PAGES)').toString(),
		).toBe("false undefined\n");
	});
});
