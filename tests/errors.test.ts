/**
 * Error text shown to the user.
 *
 * Notices are rendered verbatim, so anything that reaches `errorMessage()` must be
 * a sentence a person can read without an extra `Error:` label on top.
 */
import { describe, expect, it } from "vitest";

import { errorMessage } from "../src/shared/domain/errors";

describe("errorMessage", () => {
	it("strips the Error label", () => {
		expect(errorMessage(new Error("Error: Nothing to compact"))).toBe("Nothing to compact");
	});

	it("leaves a plain message alone", () => {
		expect(errorMessage(new Error("pi is not running"))).toBe("pi is not running");
	});

	it("stringifies values that are not Errors", () => {
		expect(errorMessage("boom")).toBe("boom");
		expect(errorMessage(undefined)).toBe("undefined");
	});
});
