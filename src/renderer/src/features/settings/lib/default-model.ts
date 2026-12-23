/**
 * The default-model rows of the provider screen.
 *
 * pi stores the default as a bare `provider/id` pair, which may name a built-in
 * provider which `models.json` does not describe at all. These helpers keep that
 * case honest: a reference is always displayable, while the friendly name and the
 * specs appear only when the list actually knows the model.
 */
import type {
	BuiltinProviderSummary,
	DefaultModel,
	ModelProviderSummary,
	ProviderModelSummary,
} from "@shared/protocol/types";

/** A live model list can identify providers without disclosing how the user signed in. */
export type ListedBuiltinProvider = Omit<BuiltinProviderSummary, "auth"> & { auth?: BuiltinProviderSummary["auth"] };

/** The fields the default rows need from either provider tab. */
type NamedProvider = Pick<ModelProviderSummary | BuiltinProviderSummary, "id" | "name" | "models">;

export function isDefaultModel(defaultModel: DefaultModel | undefined, provider: string, id: string): boolean {
	return defaultModel?.provider === provider && defaultModel.id === id;
}

/** The provider a default belongs to, looking through the custom list first. */
export function providerOfDefault(
	providers: readonly NamedProvider[],
	defaultModel: DefaultModel | undefined,
	builtinProviders: readonly NamedProvider[] = [],
): NamedProvider | undefined {
	if (!defaultModel) return undefined;
	return (
		providers.find((provider) => provider.id === defaultModel.provider) ??
		builtinProviders.find((provider) => provider.id === defaultModel.provider)
	);
}

/**
 * How the default model is named on screen: its display name when the list has
 * one, and the id pi sends otherwise, so a built-in or deleted model still reads
 * as something the user can act on.
 */
export function defaultModelName(
	providers: readonly NamedProvider[],
	defaultModel: DefaultModel,
	builtinProviders: readonly NamedProvider[] = [],
): string {
	const provider = providerOfDefault(providers, defaultModel, builtinProviders);
	const model = provider?.models.find((entry) => entry.id === defaultModel.id);
	return model?.name || defaultModel.id;
}

/** The provider's display name, or its id when it has none. */
export function providerLabel(provider: NamedProvider): string {
	return provider.name || provider.id;
}

/** One model's display name, falling back to the id pi sends to the endpoint. */
export function modelLabel(model: ProviderModelSummary): string {
	return model.name || model.id;
}
