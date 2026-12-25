/**
 * CLI command: `agento profile`
 *
 * Subcommands: list, add, remove.
 */
import { modelCatalogWarnings } from '../../config/model-catalog.js';
import { Command } from 'commander';
import { listProfiles, addProfile, removeProfile } from '../../profiles/profile-manager.js';
import { listProviders } from '../../providers/provider-manager.js';
import {
  ProfileModelSettingsSchema,
  type ModelTier,
  type ProfileModel,
  type ProfileModelSettings,
  type Provider,
} from '../../config/schema.js';

const VALID_TIERS: ModelTier[] = ['small', 'base', 'smart'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseModelsJson(
  input: string,
  providers: Provider[],
): { models: ProfileModel[]; modelSettings?: ProfileModelSettings } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input) as unknown;
  } catch (error) {
    throw new Error(
      `Invalid --models-json: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.models) || parsed.models.length === 0) {
    throw new Error('--models-json must be a JSON object with a non-empty "models" array.');
  }

  const models: ProfileModel[] = parsed.models.map((raw, index) => {
    if (!isRecord(raw)) {
      throw new Error(`--models-json: models[${index}] must be an object.`);
    }
    const providerRef =
      typeof raw.provider === 'string' && raw.provider.trim()
        ? raw.provider.trim()
        : typeof raw.providerId === 'string' && raw.providerId.trim()
          ? raw.providerId.trim()
          : undefined;
    if (!providerRef) {
      throw new Error(`--models-json: models[${index}] requires "provider" or "providerId".`);
    }
    const providerId = resolveProviderId(providerRef, providers);
    if (!providerId) {
      throw new Error(
        `Unknown provider "${providerRef}". Use a provider name or id from "agento provider list".`,
      );
    }
    const model = typeof raw.model === 'string' ? raw.model.trim() : '';
    if (!model) {
      throw new Error(`--models-json: models[${index}].model must be a non-empty string.`);
    }
    if (raw.tier !== undefined && !(VALID_TIERS as string[]).includes(String(raw.tier))) {
      throw new Error(
        `--models-json: models[${index}].tier must be one of ${VALID_TIERS.join(', ')}.`,
      );
    }
    if (raw.label !== undefined && (typeof raw.label !== 'string' || !raw.label.trim())) {
      throw new Error(`--models-json: models[${index}].label must be a non-empty string.`);
    }
    return {
      providerId,
      model,
      ...(raw.tier !== undefined ? { tier: raw.tier as ModelTier } : {}),
      ...(typeof raw.label === 'string' ? { label: raw.label.trim() } : {}),
    };
  });

  let modelSettings: ProfileModelSettings | undefined;
  if (parsed.modelSettings !== undefined) {
    const rawSettings = isRecord(parsed.modelSettings)
      ? {
          ...parsed.modelSettings,
          ...(parsed.modelSettings.version === undefined ? { version: 1 } : {}),
        }
      : parsed.modelSettings;
    const settingsResult = ProfileModelSettingsSchema.safeParse(rawSettings);
    if (!settingsResult.success) {
      const details = settingsResult.error.issues
        .map((issue) => `${issue.path.join('.') || 'modelSettings'}: ${issue.message}`)
        .join('; ');
      throw new Error(`Invalid modelSettings: ${details}`);
    }
    modelSettings = settingsResult.data;
  } else if (models.length > 1 && models.every((model) => !model.tier)) {
    modelSettings = { version: 1, defaultModel: models[0]!.model };
  }

  return {
    models,
    ...(modelSettings ? { modelSettings } : {}),
  };
}

/**
 * Resolve a provider reference (name, case-insensitive, or UUID) to its id.
 * Lets `agento profile add -m Acme:gpt` use the friendly name instead of a UUID.
 */
function resolveProviderId(ref: string, providers: Provider[]): string | null {
  const lower = ref.toLowerCase();
  const byId = providers.find((p) => p.id.toLowerCase() === lower);
  if (byId) return byId.id;
  const byName = providers.find((p) => p.name.toLowerCase() === lower);
  return byName ? byName.id : null;
}

/** Builds the `profile` CLI command. */
export function createProfileCommand(): Command {
  const cmd = new Command('profile').description('Manage profiles');

  cmd
    .command('list')
    .description('List all profiles')
    .option('--json', 'Output JSON')
    .action(async (opts: { json?: boolean }) => {
      try {
        const profiles = await listProfiles();
        const providers = await listProviders();
        const nameOf = (id: string): string => providers.find((p) => p.id === id)?.name ?? id;
        if (opts.json) {
          console.log(JSON.stringify({ profiles }, null, 2));
        } else if (profiles.length === 0) {
          console.log('No profiles configured.');
        } else {
          profiles.forEach((p) => {
            console.log(`  ${p.name} (id: ${p.id})`);
            p.models.forEach((m, i) => {
              const tierStr = m.tier ? ` [${m.tier}]` : '';
              console.log(
                `    ${i + 1}. provider: ${nameOf(m.providerId)}, model: ${m.model}${tierStr}`,
              );
            });
          });
        }
        process.exitCode = 0;
        return;
      } catch (err) {
        console.error('Error:', err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  cmd
    .command('add')
    .description('Add a new profile')
    .requiredOption('-n, --name <name>', 'Profile name')
    .option(
      '-m, --models <models>',
      'Comma-separated list of providerName:modelName[:tier] (provider name or UUID; tier ∈ small|base|smart, optional).',
    )
    .option(
      '--models-json <json>',
      'JSON object with "models" (each with provider/providerId and model) and optional "modelSettings" (defaultModel, claude roles, codex defaultModel).',
    )
    .action(async (opts: { name: string; models?: string; modelsJson?: string }) => {
      try {
        if (opts.models && opts.modelsJson) {
          throw new Error('Use either --models or --models-json, not both.');
        }
        if (!opts.models && !opts.modelsJson) {
          throw new Error('Provide --models or --models-json.');
        }

        const providers = await listProviders();
        let input: { name: string; models: ProfileModel[]; modelSettings?: ProfileModelSettings };

        if (opts.modelsJson) {
          input = { name: opts.name, ...parseModelsJson(opts.modelsJson, providers) };
        } else {
          const models: ProfileModel[] = [];
          for (const raw of opts.models!.split(',')) {
            const parts = raw.trim().split(':');
            if (parts.length < 2) continue;
            const providerRef = parts[0]!;
            // Последний сегмент может быть tier; иначе всё после provider — модель.
            const last = parts[parts.length - 1]!;
            let model: string;
            let tier: ModelTier | undefined;
            if (parts.length >= 3 && (VALID_TIERS as string[]).includes(last)) {
              tier = last as ModelTier;
              model = parts.slice(1, -1).join(':');
            } else {
              model = parts.slice(1).join(':');
            }
            if (!providerRef || !model) continue;
            const providerId = resolveProviderId(providerRef, providers);
            if (!providerId) {
              console.error(
                `Error: Unknown provider "${providerRef}". ` +
                  `Use a provider name or id from "agento provider list".`,
              );
              process.exit(1);
              return;
            }
            models.push(tier ? { providerId, model, tier } : { providerId, model });
          }

          if (models.length === 0) {
            console.error('Error: No valid models provided. Format: providerId:modelName[:tier]');
            process.exit(1);
          }

          // All models in a profile must belong to the same provider
          const firstProviderId = models[0]!.providerId;
          for (const m of models) {
            if (m.providerId !== firstProviderId) {
              console.error(
                `Error: all models in a profile must belong to the same provider. ` +
                  `Conflicting model "${m.model}" uses provider "${m.providerId}" instead of "${firstProviderId}".`,
              );
              process.exit(1);
            }
          }

          if (models.length > 1) {
            if (models.some((m) => !m.tier)) {
              console.error(
                'Error: with multiple models every entry must include a tier (small|base|smart)',
              );
              process.exit(1);
            }
            if (!models.some((m) => m.tier === 'base')) {
              console.error('Error: at least one model must have tier=base');
              process.exit(1);
            }
          } else {
            // Одна модель: tier игнорируется.
            delete models[0]!.tier;
          }
          input = { name: opts.name, models };
        }

        const profile = await addProfile(input);
        for (const warning of modelCatalogWarnings(profile.models, providers)) console.warn(`Warning: ${warning}`);
        console.log(`Profile "${profile.name}" added (id: ${profile.id})`);
        process.exitCode = 0;
        return;
      } catch (err) {
        console.error('Error:', err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  cmd
    .command('remove <name>')
    .description('Remove a profile by name or id')
    .action(async (name: string) => {
      try {
        await removeProfile(name);
        console.log(`Profile "${name}" removed.`);
        process.exitCode = 0;
        return;
      } catch (err) {
        console.error('Error:', err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  return cmd;
}
