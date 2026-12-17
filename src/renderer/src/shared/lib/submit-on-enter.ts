import type { KeyboardEvent } from "react";

/**
 * Submits a dialog's form on Enter.
 *
 * Every settings form has several single-line fields and one submit; without
 * this the Enter key would do nothing in a field whose form has no native
 * submit. Textareas are not wired to it, because Enter there is a newline.
 */
export function submitOnEnter(submit: () => void): (event: KeyboardEvent<HTMLInputElement>) => void {
	return (event) => {
		if (event.key !== "Enter") return;
		event.preventDefault();
		submit();
	};
}
