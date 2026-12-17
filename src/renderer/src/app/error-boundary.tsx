import { Component, type ErrorInfo, type ReactNode } from "react";

import { errorMessage } from "@shared/domain/errors";

import { reportRendererError } from "./error-report";
import { useT } from "../i18n";

/**
 * The app-shell crash boundary: a render error anywhere below `App` swaps the
 * whole shell for one screen instead of leaving a blank window. The stack and
 * the component chain go to the on-disk log (the user cannot report them from a
 * dead UI), while the screen itself only needs to explain and offer a way out.
 *
 * React does not run boundaries during a server render, which does not matter:
 * the app only ever renders in a browser.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
	state = { message: null as string | null };

	static getDerivedStateFromError(error: unknown): { message: string } {
		return { message: errorMessage(error) };
	}

	componentDidCatch(error: unknown, info: ErrorInfo): void {
		// The component stack names which part of the shell failed; the error's
		// own stack may be absent for thrown non-Errors.
		const stack = [error instanceof Error ? error.stack : undefined, info.componentStack ?? undefined]
			.filter(Boolean)
			.join("\n");
		reportRendererError(errorMessage(error), stack || undefined);
	}

	render(): ReactNode {
		return this.state.message === null ? this.props.children : <CrashScreen message={this.state.message} />;
	}
}

/** The fallback: the translator is a hook, so the screen is its own component. */
export function CrashScreen({ message }: { message: string }): ReactNode {
	const t = useT();
	return (
		<div className="crash-screen">
			<h1>{t("crash.title")}</h1>
			<p>{t("crash.detail")}</p>
			<pre>{message}</pre>
			<button type="button" onClick={() => window.location.reload()}>
				{t("crash.reload")}
			</button>
		</div>
	);
}
