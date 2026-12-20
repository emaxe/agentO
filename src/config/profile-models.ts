import type {
  ClaudeModelAssignments,
  CodexModelAssignments,
  Profile,
  ProfileModel,
  ProfileModelSettings,
} from './schema.js';

export const CLAUDE_MODEL_ROLES = ['haiku', 'sonnet', 'opus', 'fable'] as const;
export type ClaudeModelRole = (typeof CLAUDE_MODEL_ROLES)[number];

export interface ResolvedClaudeModels {
  defaultModel: ProfileModel;
  haiku: ProfileModel;
  sonnet: ProfileModel;
  opus: ProfileModel;
  /** Undefined when not assigned; never silently mapped to Sonnet/default. */
  fable?: ProfileModel;
}

export function profileModelKey(entry: Pick<ProfileModel, 'providerId' | 'model'>): string {
  return `${entry.providerId}\0${entry.model}`;
}

export function getProfileModel(profile: Profile, modelId: string): ProfileModel | undefined {
  return profile.models.find((model) => model.model === modelId);
}

export function requireProfileModel(
  profile: Profile,
  modelId: string,
  roleLabel: string,
): ProfileModel {
  const model = getProfileModel(profile, modelId);
  if (!model) {
    throw new Error(
      `Profile "${profile.name}" ${roleLabel} references unknown model "${modelId}".`,
    );
  }
  return model;
}

/** Legacy implicit base selection: tier=base, otherwise the first model. */
export function getLegacyBaseModel(profile: Profile): ProfileModel | undefined {
  return profile.models.find((model) => model.tier === 'base') ?? profile.models[0];
}

/**
 * Default model for generic adapters. Explicit profiles use modelSettings.defaultModel;
 * legacy profiles keep the tier=base/first fallback. Tolerant for read-only UI lists,
 * adapters perform the strict reference check through resolveBaseModel.
 */
export function getDefaultProfileModel(profile: Profile): ProfileModel | undefined {
  if (profile.modelSettings) {
    return getProfileModel(profile, profile.modelSettings.defaultModel);
  }
  return getLegacyBaseModel(profile);
}

/** Codex's effective starting model (optional Codex override, then default). */
export function getCodexModel(profile: Profile): ProfileModel | undefined {
  const override = profile.modelSettings?.codex?.defaultModel;
  if (override) return getProfileModel(profile, override);
  return getDefaultProfileModel(profile);
}

/**
 * Claude role resolution. Legacy profiles preserve the old small/base/smart
 * mapping and fallbacks; explicit profiles use the assigned roles, fall back to
 * the profile default for haiku/sonnet/opus, and leave an unassigned Fable unset.
 */
export function getClaudeModels(profile: Profile): ResolvedClaudeModels {
  if (profile.modelSettings) {
    const settings = profile.modelSettings;
    const defaultModel = requireProfileModel(profile, settings.defaultModel, 'default model');
    const haiku = settings.claude?.haiku
      ? requireProfileModel(profile, settings.claude.haiku, 'Claude haiku model')
      : defaultModel;
    const sonnet = settings.claude?.sonnet
      ? requireProfileModel(profile, settings.claude.sonnet, 'Claude sonnet model')
      : defaultModel;
    const opus = settings.claude?.opus
      ? requireProfileModel(profile, settings.claude.opus, 'Claude opus model')
      : defaultModel;
    const fable = settings.claude?.fable
      ? requireProfileModel(profile, settings.claude.fable, 'Claude fable model')
      : undefined;
    return {
      defaultModel,
      haiku,
      sonnet,
      opus,
      ...(fable ? { fable } : {}),
    };
  }

  const base = getLegacyBaseModel(profile);
  if (!base) throw new Error(`Profile "${profile.name}" has no models`);
  const small = profile.models.find((model) => model.tier === 'small') ?? base;
  const smart = profile.models.find((model) => model.tier === 'smart') ?? base;
  return {
    defaultModel: base,
    haiku: small,
    sonnet: base,
    opus: smart,
  };
}

/**
 * Produces an explicit editable form for a profile. Legacy small/base/smart
 * assignments are materialized with their implicit fallbacks so saving an old
 * profile through the new editor does not change the launched configuration.
 */
export function normalizeProfileForEditing(profile: Profile): {
  models: ProfileModel[];
  modelSettings: ProfileModelSettings;
} {
  const models = profile.models.map((model) => ({
    providerId: model.providerId,
    model: model.model,
    ...(model.label ? { label: model.label } : {}),
  }));

  if (profile.modelSettings) {
    const settings = profile.modelSettings;
    const defaultModel = requireProfileModel(profile, settings.defaultModel, 'default model').model;
    const claude: ClaudeModelAssignments = {};
    for (const role of CLAUDE_MODEL_ROLES) {
      const modelId = settings.claude?.[role];
      if (modelId) {
        requireProfileModel(profile, modelId, `Claude ${role} model`);
        claude[role] = modelId;
      }
    }
    let codex: CodexModelAssignments | undefined;
    if (settings.codex?.defaultModel) {
      requireProfileModel(profile, settings.codex.defaultModel, 'Codex default model');
      codex = { defaultModel: settings.codex.defaultModel };
    }
    return {
      models,
      modelSettings: {
        version: 1,
        defaultModel,
        ...(Object.keys(claude).length > 0 ? { claude } : {}),
        ...(codex ? { codex } : {}),
      },
    };
  }

  const base = getLegacyBaseModel(profile);
  if (!base) throw new Error(`Profile "${profile.name}" has no models`);
  const small = profile.models.find((model) => model.tier === 'small') ?? base;
  const smart = profile.models.find((model) => model.tier === 'smart') ?? base;
  // Old profiles could assign the same model ID to more than one tier.
  // Keep the role bindings, but collapse duplicate catalog rows on conversion.
  const uniqueModels = new Map<string, ProfileModel>();
  for (const entry of models) {
    if (!uniqueModels.has(profileModelKey(entry))) uniqueModels.set(profileModelKey(entry), entry);
  }
  return {
    models: [...uniqueModels.values()],
    modelSettings: {
      version: 1,
      defaultModel: base.model,
      claude: {
        haiku: small.model,
        sonnet: base.model,
        opus: smart.model,
      },
    },
  };
}

/**
 * Returns a one-off effective profile with a selected starting model. Not persisted:
 * launch history/pins keep the stored profile default.
 */
export function applyLaunchModel(profile: Profile, modelId?: string): Profile {
  if (!modelId) return profile;
  const selected = requireProfileModel(profile, modelId, 'launch model');
  if (profile.modelSettings) {
    return {
      ...profile,
      modelSettings: {
        ...profile.modelSettings,
        defaultModel: selected.model,
        codex: {
          ...(profile.modelSettings.codex ?? {}),
          defaultModel: selected.model,
        },
      },
    };
  }
  const normalized = normalizeProfileForEditing(profile);
  return {
    ...profile,
    models: normalized.models,
    modelSettings: {
      ...normalized.modelSettings,
      defaultModel: selected.model,
      codex: {
        ...(normalized.modelSettings.codex ?? {}),
        defaultModel: selected.model,
      },
    },
  };
}

/** Human-readable assignment labels that depend on one model. */
export function modelSettingsAssignmentLabels(
  settings: ProfileModelSettings,
  modelId: string,
): string[] {
  const labels: string[] = [];
  if (settings.defaultModel === modelId) labels.push('default');
  for (const role of CLAUDE_MODEL_ROLES) {
    if (settings.claude?.[role] === modelId) labels.push(`Claude ${role}`);
  }
  const codexModel = settings.codex?.defaultModel ?? settings.defaultModel;
  if (codexModel === modelId) labels.push('Codex start default');
  return labels;
}

export function getModelAssignmentLabels(profile: Profile, modelId: string): string[] {
  if (profile.modelSettings) {
    return modelSettingsAssignmentLabels(profile.modelSettings, modelId);
  }
  const base = getLegacyBaseModel(profile);
  if (!base) return [];
  const small = profile.models.find((model) => model.tier === 'small') ?? base;
  const smart = profile.models.find((model) => model.tier === 'smart') ?? base;
  const labels: string[] = [];
  const add = (label: string) => {
    if (!labels.includes(label)) labels.push(label);
  };
  if (base.model === modelId) {
    add('default');
    add('Claude sonnet');
    add('Codex start default');
  }
  if (small.model === modelId) add('Claude haiku');
  if (smart.model === modelId) add('Claude opus');
  return labels;
}
