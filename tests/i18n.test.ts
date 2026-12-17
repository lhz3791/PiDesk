/**
 * Translation catalogue.
 *
 * The TypeScript dictionary type already guarantees that every key exists in both
 * languages; these tests pin the runtime behaviour (interpolation, fallback) and
 * the relative-time wording.
 */
import { describe, expect, it } from "vitest";

import { formatRelativeTime, translate } from "../src/renderer/src/i18n/messages";

const NOW = new Date("2024-05-01T12:00:00Z").getTime();
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

describe("translate", () => {
	it("uses Chinese by default and interpolates placeholders", () => {
		expect(translate("zh", "sidebar.messages", { count: 3 })).toBe("3条消息");
		expect(translate("en", "sidebar.messages", { count: 3 })).toBe("3 msg");
	});

	it("leaves unknown placeholders untouched", () => {
		expect(translate("en", "update.available")).toBe("Version {version} is available");
		expect(translate("en", "update.available", { version: "1.4.0" })).toBe("Version 1.4.0 is available");
		expect(translate("zh", "update.available", { version: "1.4.0" })).toBe("发现新版本 1.4.0");
	});

	it("translates session titles", () => {
		expect(translate("zh", "session.untitled")).toBe("新会话");
		expect(translate("en", "session.untitled")).toBe("New session");
	});
});

describe("formatRelativeTime", () => {
	it("formats each window in both languages", () => {
		expect(formatRelativeTime(minutesAgo(0), "zh", NOW)).toBe("刚刚");
		expect(formatRelativeTime(minutesAgo(5), "zh", NOW)).toBe("5分钟前");
		expect(formatRelativeTime(minutesAgo(120), "zh", NOW)).toBe("2小时前");
		expect(formatRelativeTime(minutesAgo(60 * 24 * 3), "zh", NOW)).toBe("3天前");

		expect(formatRelativeTime(minutesAgo(0), "en", NOW)).toBe("just now");
		expect(formatRelativeTime(minutesAgo(5), "en", NOW)).toBe("5m ago");
		expect(formatRelativeTime(minutesAgo(120), "en", NOW)).toBe("2h ago");
		expect(formatRelativeTime(minutesAgo(60 * 24 * 3), "en", NOW)).toBe("3d ago");
	});

	it("falls back to a localized date for older sessions", () => {
		const old = new Date("2024-01-01T00:00:00Z").toISOString();
		expect(formatRelativeTime(old, "en", NOW)).toBe(new Date(old).toLocaleDateString("en-US"));
		expect(formatRelativeTime(old, "zh", NOW)).toBe(new Date(old).toLocaleDateString("zh-CN"));
	});

	it("ignores an unparseable timestamp", () => {
		expect(formatRelativeTime("nope", "en", NOW)).toBe("");
	});
});
