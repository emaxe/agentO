/**
 * High-level CRUD operations for API providers.
 *
 * All functions read and write the central `~/.agento/config.json` via
 * {@link readConfig} / {@link mutateConfig} so that every change is persisted
 * immediately.
 */
import { providerConnectionChanged } from '../config/defaults.js';
import { randomUUID } from 'node:crypto';
import { assertRecordUnchanged } from '../config/edit-conflict.js';
import { readConfig, mutateConfig } from '../config/store.js';
import { ProviderSchema, type Provider } from '../config/schema.js';
import { validateProvider } from '../config/validation.js';

/** Input for creating a new provider. `type` is widened to `string` so CLI opts don't need a cast. */
export type CreateProviderInput = Omit<Provider, 'id' | 'type'> & { type: string };

/** Returns all configured providers. */
export async function listProviders(): Promise<Provider[]> {
  const config = await readConfig();
  return config.providers;
}

/**
 * Adds a new provider after running domain validation and Zod schema parsing.
 * Generates a UUID for the provider id.
 * @returns The newly created provider.
 */
export async function addProvider(input: CreateProviderInput): Promise<Provider> {
  return mutateConfig((config) => {
    validateProvider(input, config.providers);
    const provider = ProviderSchema.parse({ ...input, id: randomUUID() });
    const newConfig = { ...config, providers: [...config.providers, provider] };
    config.providers = newConfig.providers;
    return provider;
  });
}

/**
 * Updates an existing provider by id, running domain validation before persisting.
 * @throws Error if the provider is not found.
 */
export async function updateProvider(
  id: string,
  updates: Partial<CreateProviderInput>,
  expected?: Provider,
): Promise<Provider> {
  return mutateConfig((config) => {
    const index = config.providers.findIndex((p) => p.id === id);
    if (index === -1) throw new Error(`Provider not found: ${id}`);
    // Compare after acquiring the lock. A whole editor draft is not a patch:
    // stale credentials and endpoints must never be combined across revisions.
    assertRecordUnchanged(config.providers[index]!, expected, 'Provider');
    const previous=config.providers[index]!;
    if (updates.apiKey===undefined && providerConnectionChanged(previous,{...previous,...updates}))
      throw new Error('Connection changed. Provide an API key explicitly for the new endpoint.');
    validateProvider({ ...previous, ...updates }, config.providers, id);
    const updated = ProviderSchema.parse({ ...config.providers[index], ...updates });
    const newConfig = {
      ...config,
      providers: config.providers.map((p, i) => (i === index ? updated : p)),
    };
    config.providers = newConfig.providers;
    return updated;
  });
}

/**
 * Removes a provider by id or name.
 * @throws Error if no matching provider is found, or if a profile still references it.
 */
export async function removeProvider(idOrName: string): Promise<void> {
  return mutateConfig((config) => {
    const index = config.providers.findIndex((p) => p.id === idOrName || p.name === idOrName);
    if (index === -1) throw new Error(`Provider not found: ${idOrName}`);

    const provider = config.providers[index]!;
    // A profile pointing at a deleted provider is a broken profile: validation
    // only runs when the profile is written, so the failure would otherwise
    // surface much later, at launch time. Refuse the delete and name the profiles.
    const usedBy = config.profiles.filter((profile) =>
      profile.models.some((model) => model.providerId === provider.id),
    );
    if (usedBy.length > 0) {
      throw new Error(
        `Provider "${provider.name}" is used by profile(s): ${usedBy.map((p) => p.name).join(', ')}. ` +
          'Remove or update those profiles first.',
      );
    }

    const newConfig = { ...config, providers: config.providers.filter((_, i) => i !== index) };
    config.providers = newConfig.providers;
  });
}

/**
 * Looks up a provider by id or name.
 * @returns The matched provider, or `undefined` if none found.
 */
export async function findProvider(idOrName: string): Promise<Provider | undefined> {
  const config = await readConfig();
  return config.providers.find((p) => p.id === idOrName || p.name === idOrName);
}
