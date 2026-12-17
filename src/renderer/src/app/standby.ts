/** The composer can already have focus by the time the asynchronous bootstrap
 * reserves a session. Check once on attachment, then let keyboard navigation
 * and pointer presses share the same focus event. */
export function watchComposerFocus(doc: Document, wake: () => void): () => void {
	const check = () => {
		if (doc.activeElement?.matches(".composer textarea")) wake();
	};
	doc.addEventListener("focusin", check);
	check();
	return () => doc.removeEventListener("focusin", check);
}
