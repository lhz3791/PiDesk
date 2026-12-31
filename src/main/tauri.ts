/** A single compatibility operation on stdin. This tool has no agent
 * controller, desktop IPC table, network listener or event loop
 * waiting for another command. Rust owns all live processes and state. */
import { mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import { errorMessage } from "@shared/domain/errors";
import { isHarnessId, type HarnessId } from "@shared/domain/harness";
import { isPiMissingError } from "@shared/domain/runtime";
import { draftFromEntry, type SessionLine } from "@shared/domain/revert";
import type { PiInvokeMap } from "@shared/protocol/ipc";
import type { PiRuntimeInfo, KernelUpdate, KernelId } from "@shared/protocol/types";
import { importDesktopSettings } from "./app/settings-store";
import { appState } from "./app/state";
import { initialCwd, initWorkspaces, persistWorkspaceList } from "./app/workspace";
import { runQuickCommitLocal, type CommitTarget } from "./features/git";
import { deleteMcpServer, listMcpServers, saveMcpServer, setMcpServerEnabled } from "./features/mcp";
import {
	deleteModelProvider,
	fetchProviderModels,
	listBuiltinProviders,
	listModelProviders,
	saveModelProvider,
	setDefaultModel,
} from "./features/providers";
import { resolvePiRuntime } from "./features/runtime";
import {
	archivePiSessions,
	deletePiSessions,
	renamePiSession,
	repairSessionHeader,
	restorePiSessions,
	rewriteSessionAfterRevert,
} from "./features/sessions";
import { deleteSkill, listSkills, readSkill } from "./features/skills";
import { getProjectTrust } from "./features/trust";
import {
	checkAppUpdate,
	downloadAppUpdate,
	addKernel,
	verifyAddition,
	checkKernels,
	installKernel,
	verifyKernel,
	type KernelInputs,
} from "./features/updates";
import { browseWorkspace, resolveWorkspacePath } from "./features/workspace";
import { kernelConfigDir } from "./platform/kernel-config";
import { initErrorLog, logError } from "./platform/logger";

const profile = process.argv[2];
if (!profile || !isAbsolute(profile)) throw new Error("An absolute desktop profile is required");
mkdirSync(profile, { recursive: true, mode: 0o700 });
initErrorLog(join(profile, "logs"));
try {
	importDesktopSettings(profile);
} catch (error) {
	logError("settings-import", error);
}
appState.profile = profile;
initWorkspaces();
const folders = appState.workspaces;
function checked(cwd: string): string {
	if (!folders.keyOf(cwd)) throw new Error("That folder is not open");
	return cwd;
}

type Commands = {
	[K in keyof PiInvokeMap]?: (
		...args: PiInvokeMap[K]["args"]
	) => PiInvokeMap[K]["result"] | Promise<PiInvokeMap[K]["result"]>;
};
const commands: Commands = {
	"pi:browse-workspace": (input) => browseWorkspace(input, initialCwd()),
	"pi:resolve-workspace": (input) => resolveWorkspacePath(input.trim(), initialCwd()),
	"pi:open-workspaces": () => folders.list(),
	"pi:workspace-add": (input) => {
		const target = resolveWorkspacePath(input, initialCwd());
		if (!target.ok || !folders.add(target.cwd).ok) throw new Error("That folder could not be opened");
		persistWorkspaceList();
		return folders.list();
	},
	"pi:workspace-close": (key) => {
		if (!folders.keyOf(key)) return folders.list();
		if (!folders.remove(key)) throw new Error("The last open workspace cannot be closed");
		persistWorkspaceList({ lastCwd: folders.active()?.cwd });
		return folders.list();
	},
	"pi:workspace-reorder": (order) => {
		if (Array.isArray(order) && folders.reorder(order)) persistWorkspaceList();
		return folders.list();
	},
	"pi:archive-sessions": archivePiSessions,
	"pi:restore-sessions": restorePiSessions,
	"pi:delete-sessions": (paths) => deletePiSessions(paths),
	"pi:rename-session": (path, name) => renamePiSession(path, name.trim()),
	"pi:skills-list": (kernel, cwd) => listSkills(kernel, checked(cwd)),
	"pi:skills-read": (kernel, cwd, id) => readSkill(kernel, checked(cwd), id),
	"pi:skills-delete": (kernel, cwd, id) => deleteSkill(kernel, checked(cwd), id),
};

interface ToolCall {
	channel: string;
	args: unknown[];
	commitTarget?: CommitTarget;
	sessionModels?: unknown[];
	runtime?: PiRuntimeInfo;
	harness?: HarnessId;
}
async function execute({
	channel,
	args,
	commitTarget,
	sessionModels,
	runtime,
	harness: rawHarness,
}: ToolCall): Promise<unknown> {
	const harness: HarnessId = isHarnessId(rawHarness) ? rawHarness : "pi";
	const path = String(args[0] ?? "");
	switch (channel) {
		case "pi:mcp-list":
			return listMcpServers(harness);
		case "pi:mcp-save":
			return saveMcpServer(args[0] as Parameters<typeof saveMcpServer>[0], harness);
		case "pi:mcp-delete":
			return deleteMcpServer(String(args[0] ?? ""), harness);
		case "pi:mcp-set-enabled":
			return setMcpServerEnabled(String(args[0] ?? ""), Boolean(args[1]), harness);
		case "pi:model-providers-list":
			return listModelProviders(harness);
		case "pi:model-builtin-providers":
			return listBuiltinProviders(harness);
		case "pi:model-provider-save":
			return saveModelProvider(args[0] as Parameters<typeof saveModelProvider>[0], harness);
		case "pi:model-provider-delete":
			return deleteModelProvider(String(args[0] ?? ""), harness);
		case "pi:model-provider-default":
			return setDefaultModel(args[0] as Parameters<typeof setDefaultModel>[0], harness);
		case "pi:model-provider-catalog":
			return fetchProviderModels(args[0] as Parameters<typeof fetchProviderModels>[0], harness, sessionModels);
		case "pi:get-bootstrap": {
			const cwd = initialCwd();
			let resolvedRuntime: PiRuntimeInfo | undefined;
			let runtimeMissing = false;
			try {
				resolvedRuntime = await resolvePiRuntime(cwd, undefined, "manifest");
			} catch (error) {
				runtimeMissing = isPiMissingError(errorMessage(error));
			}
			return {
				cwd,
				workspaces: folders.list(),
				activeWorkspace: folders.keyOf(cwd) ?? cwd,
				runtime: resolvedRuntime,
				...(runtimeMissing ? { runtimeMissing: true } : {}),
				platform: process.platform,
			};
		}
		// Private helper channels: only Rust reaches these, with its compiled version.
		case "kernels:config-dir":
			return kernelConfigDir(path as KernelId);
		case "kernels:runtime":
			return resolvePiRuntime(checked(path), undefined, "manifest").catch(() => null);
		case "kernels:add":
			return addKernel(args[0] as KernelInputs, args[1] as KernelId);
		case "kernels:verify-add":
			return verifyAddition(args[0] as KernelInputs, args[1] as KernelId);
		case "kernels:check":
			return checkKernels(args[0] as KernelInputs);
		case "kernels:install":
			return installKernel(args[0] as KernelInputs, args[1] as KernelUpdate, args[2] === true);
		case "kernels:verify":
			return verifyKernel(args[0] as KernelInputs, args[1] as KernelUpdate);
		case "update:check":
			return checkAppUpdate(String(args[0] ?? ""));
		case "update:prepare":
			return downloadAppUpdate(String(args[0] ?? ""), join(profile, "updates"));
		case "prepare":
			return {
				runtime: runtime ?? (await resolvePiRuntime(checked(path), undefined, "manifest")),
				approve: getProjectTrust(checked(path)) !== false,
			};
		case "repair":
			return repairSessionHeader(path, checked(String(args[1])));
		case "cut": {
			const draft = draftFromEntry(args[2] as SessionLine);
			if (!draft.text.trim() || !rewriteSessionAfterRevert(path, String(args[1])).removed)
				throw new Error("That message is no longer in the session");
			// Rust owns the .revert-bak until the live agent reloads successfully.
			return draft;
		}
		case "pi:git-quick-commit":
			if (!commitTarget) throw new Error("Missing commit target");
			return runQuickCommitLocal(checked(path), commitTarget);
		default: {
			const invoke = commands[channel as keyof PiInvokeMap] as ((...args: unknown[]) => unknown) | undefined;
			if (!invoke || !Object.hasOwn(commands, channel)) throw new Error("Unknown tool");
			return invoke(...args);
		}
	}
}
void execute(JSON.parse(readFileSync(0, "utf8")) as ToolCall).then(
	(data) => process.stdout.write(JSON.stringify({ data })),
	(error: unknown) => process.stdout.write(JSON.stringify({ error: errorMessage(error) })),
);
