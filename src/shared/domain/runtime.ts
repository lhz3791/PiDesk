/**
 * Shared constants and detection helpers for the user's local pi CLI runtime.
 *
 * Keeping the missing-CLI message and detector in one pure module lets the main
 * helper throw an ordinary error while the renderer reliably distinguishes
 * "pi is not installed" from an unexpected process crash.
 */

export const PI_PACKAGE_NAME = "@earendil-works/pi-coding-agent";
export const PI_INSTALL_COMMAND = `npm i -g ${PI_PACKAGE_NAME}`;
export const PI_AUTH_COMMAND = "pi auth";

export const PI_CLI_MISSING_MARKER = "Could not find the pi CLI";

export const PI_CLI_MISSING_MESSAGE = `${PI_CLI_MISSING_MARKER}. Install it with \`${PI_INSTALL_COMMAND}\`, or set PIDESK_CLI to the path of pi's dist/cli.js.`;

/** True when an error string reports that no local pi CLI could be located. */
export function isPiMissingError(message: string | undefined): boolean {
	return Boolean(message && message.includes(PI_CLI_MISSING_MARKER));
}
