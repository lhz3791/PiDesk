import { createContext, useContext, useState, type ReactNode } from "react";

// A live tool remounts when its assistant message settles. Keep explicit
// clicks in this transcript only, without writing to session or UI settings.
const OpenTools = createContext<Map<string, boolean> | null>(null);

export function ToolDisclosures({
	children,
	initial,
}: {
	children: ReactNode;
	initial?: Iterable<readonly [string, boolean]>;
}) {
	const [opened] = useState(() => new Map<string, boolean>(initial));
	return <OpenTools.Provider value={opened}>{children}</OpenTools.Provider>;
}

export function useToolDisclosure(id?: string, group = false) {
	const opened = useContext(OpenTools);
	const key = group ? `group:${id}` : `call:${id}`;
	// An expanded single call can become the first row in a growing group.
	const [open, setOpen] = useState(() => Boolean(id && (opened?.get(key) ?? (group && opened?.get(`call:${id}`)))));
	function change(value: boolean) {
		if (id) opened?.set(key, value);
		setOpen(value);
	}
	return [open, change] as const;
}
