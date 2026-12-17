/**
 * Composer presentation rules.
 *
 * The model dropdown drops the provider from the closed control, so provider
 * grouping in the open list is what keeps models distinguishable. These are
 * pure functions extracted from the component so they can be checked without a
 * DOM.
 */
import { describe, expect, it } from "vitest";

import type { ModelSummary } from "../src/shared/protocol/types";

async function groupModels(): Promise<(models: ModelSummary[]) => Array<[string, ModelSummary[]]>> {
	const source = await import("../src/renderer/src/features/models/model");
	return source.groupModelsByProvider;
}

function model(provider: string, id: string, name = id): ModelSummary {
	return {
		id,
		name,
		provider,
		api: "test",
		reasoning: false,
		input: ["text"],
		contextWindow: 1000,
		maxTokens: 100,
	};
}

describe("model grouping", () => {
	it("groups models by provider, preserving order of first appearance", async () => {
		const group = await groupModels();
		const groups = group([model("anthropic", "sonnet"), model("openai", "gpt-5"), model("anthropic", "opus")]);

		expect(groups.map(([provider]) => provider)).toEqual(["anthropic", "openai"]);
		expect(groups[0]![1].map((m) => m.id)).toEqual(["sonnet", "opus"]);
		expect(groups[1]![1].map((m) => m.id)).toEqual(["gpt-5"]);
	});

	it("returns one group for a single provider", async () => {
		const group = await groupModels();
		const groups = group([model("opendesign", "a"), model("opendesign", "b")]);
		expect(groups).toHaveLength(1);
		expect(groups[0]![1]).toHaveLength(2);
	});

	it("handles an empty model list", async () => {
		const group = await groupModels();
		expect(group([])).toEqual([]);
	});

	it("keeps every model exactly once", async () => {
		const group = await groupModels();
		const input = [model("p1", "a"), model("p2", "b"), model("p1", "c"), model("p3", "d")];
		const flattened = group(input).flatMap(([, models]) => models);
		expect(flattened).toHaveLength(input.length);
		expect(new Set(flattened)).toEqual(new Set(input));
	});
});

describe("picker row detail", () => {
	async function detail(): Promise<(model: ModelSummary) => string | null> {
		const source = await import("../src/renderer/src/features/models/model");
		return source.modelDetail;
	}

	it("drops the id when it only respells the display name", async () => {
		// Providers derive the name from the id, so printing both said one name
		// twice; case and space-vs-dash spelling are the same word.
		const modelDetail = await detail();
		expect(modelDetail(model("bigmodel", "glm-5.3-flash", "GLM-5.3-Flash"))).toBeNull();
		expect(modelDetail(model("p", "deepseek-v4", "DeepSeek V4"))).toBeNull();
		expect(modelDetail(model("p", "glm-5.3-flash"))).toBeNull();
	});

	it("keeps an id that says something the name doesn't", async () => {
		// The dated revision is what set_model and the config files answer to.
		const modelDetail = await detail();
		expect(modelDetail(model("bailian", "deepseek-v4.1-flash-1017", "DeepSeek V4.1 Flash"))).toBe(
			"deepseek-v4.1-flash-1017",
		);
	});
});
