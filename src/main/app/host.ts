import type { Theme } from "@shared/domain/settings";
import type { SystemNotification } from "@shared/protocol/types";

/** Native facilities supplied before the shared helper reads any settings. */
export interface DesktopHost {
	profile: string;
	applyTheme(theme: Theme): void;
	notify(payload: SystemNotification): void;
	clipboard: { writeText(text: string): void | Promise<void> };
	shell: {
		openExternal(url: string): Promise<void>;
		openPath(path: string): Promise<unknown>;
	};
}
