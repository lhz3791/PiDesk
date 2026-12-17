/** The OS window title; absent in node-environment tests. */
export function applyDocumentTitle(title: string): void {
	if (typeof document !== "undefined") document.title = title;
}
