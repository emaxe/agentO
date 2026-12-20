import { describe, expect, it } from 'vitest';
import { ClaudeCodeAdapter } from '../adapters/claude-code.js';
import { CodexAdapter } from '../adapters/codex.js';
import { OpenCodeAdapter } from '../adapters/opencode.js';
import type { Profile, ProfileModelSettings, Provider } from './schema.js';
import {
  applyLaunchModel,
  getClaudeModels,
  getCodexModel,
  getDefaultProfileModel,
  normalizeProfileForEditing,
} from './profile-models.js';
import { validateProfile } from './validation.js';

const providerId = '00000000-0000-0000-0000-000000000001';
const provider: Provider = {
  id: providerId,
  name: 'Acme',
  type: 'anthropic-compatible',
  apiKey: 'sk-test',
  baseUrl: 'https://api.example.test',
  models: [
    'claude-haiku-4-5',
    'claude-sonnet-4-6',
    'claude-opus-4-7',
    'claude-fable-5-2',
    'claude-sonnet-4-5',
    'claude-opus-4-6',
    'claude-haiku-4',
  ].map((name) => ({ name, capabilities: { image: true, video: false, audio: false } })),
};

const sevenModels = provider.models.map((model) => ({ providerId, model: model.name }));

const explicitSettings: ProfileModelSettings = {
  version: 1,
  defaultModel: 'claude-sonnet-4-6',
  claude: {
    haiku: 'claude-haiku-4-5',
    sonnet: 'claude-sonnet-4-6',
    opus: 'claude-opus-4-7',
    fable: 'claude-fable-5-2',
  },
  codex: { defaultModel: 'claude-opus-4-6' },
};

const explicitProfile: Profile = {
  id: '00000000-0000-0000-0000-000000000002',
  name: 'claude',
  models: sevenModels,
  modelSettings: explicitSettings,
};

describe('profile model settings validation', () => {
  it('accepts seven untiered models with all four Claude aliases', () => {
    expect(() => validateProfile(explicitProfile, [], [provider])).not.toThrow();
  });

  it('rejects duplicate catalog entries', () => {
    expect(() =>
      validateProfile(
        {
          name: 'dup',
          models: [
            { providerId, model: 'claude-sonnet-4-6' },
            { providerId, model: 'claude-sonnet-4-6' },
          ],
          modelSettings: { version: 1, defaultModel: 'claude-sonnet-4-6' },
        },
        [],
        [provider],
      ),
    ).toThrow(/duplicate/i);
  });

  it.each([
    ['defaultModel', { ...explicitSettings, defaultModel: 'missing' }],
    [
      'Claude fable',
      { ...explicitSettings, claude: { ...explicitSettings.claude, fable: 'missing' } },
    ],
    ['Codex default', { ...explicitSettings, codex: { defaultModel: 'missing' } }],
  ])('rejects an unknown %s reference', (_label, modelSettings) => {
    expect(() =>
      validateProfile({ ...explicitProfile, modelSettings }, [], [provider]),
    ).toThrow(/references unknown model/i);
  });

  it('retains legacy tier validation when no explicit settings exist', () => {
    expect(() =>
      validateProfile(
        {
          name: 'legacy',
          models: [
            { providerId, model: 'claude-haiku-4-5' },
            { providerId, model: 'claude-sonnet-4-6' },
          ],
        },
        [],
        [provider],
      ),
    ).toThrow(/missing a tier/i);
  });
});

describe('profile model resolution', () => {
  it('resolves explicit default and Codex start model separately', () => {
    expect(getDefaultProfileModel(explicitProfile)?.model).toBe('claude-sonnet-4-6');
    expect(getCodexModel(explicitProfile)?.model).toBe('claude-opus-4-6');
  });

  it('maps all four explicit Claude roles including Fable', () => {
    const mapped = getClaudeModels(explicitProfile);
    expect(mapped.defaultModel.model).toBe('claude-sonnet-4-6');
    expect(mapped.haiku.model).toBe('claude-haiku-4-5');
    expect(mapped.sonnet.model).toBe('claude-sonnet-4-6');
    expect(mapped.opus.model).toBe('claude-opus-4-7');
    expect(mapped.fable?.model).toBe('claude-fable-5-2');
  });

  it('passes the complete Claude picker as non-secret per-session settings', () => {
    const models = explicitProfile.models.map((model, index) =>
      index === 6 ? { ...model, label: 'Extra fast' } : model,
    );
    const args = new ClaudeCodeAdapter().buildArgs({ ...explicitProfile, models });
    expect(args[0]).toBe('--settings');
    const options = JSON.parse(args[1]!).modelPicker.options;
    expect(options.map((entry: { model: string }) => entry.model)).toEqual(models.map((model) => model.model));
    expect(options[6]).toEqual({ model: models[6]!.model, label: 'Extra fast' });
    expect(args[1]).not.toContain(provider.apiKey);
  });

  it('never maps unassigned Fable to Sonnet/default', () => {
    const profile: Profile = {
      ...explicitProfile,
      modelSettings: {
        version: 1,
        defaultModel: 'claude-sonnet-4-6',
        claude: { sonnet: 'claude-sonnet-4-6' },
      },
    };
    expect(getClaudeModels(profile).fable).toBeUndefined();
    const config = new ClaudeCodeAdapter().buildConfig(profile, [provider]);
    const env = config.env as Record<string, string>;
    expect(env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBeUndefined();
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('claude-sonnet-4-6');
  });

  it('uses explicit top-level default for generic adapters and Codex override for Codex', () => {
    const openCode = new OpenCodeAdapter().buildConfig(explicitProfile, [provider]);
    expect(openCode.model).toBe('anthropic/claude-sonnet-4-6');

    const codex = new CodexAdapter().buildConfig(explicitProfile, [provider]);
    expect(codex.model).toBe('claude-opus-4-6');
    expect(codex.profiles?.default.model).toBe('claude-opus-4-6');
  });

  it('overrides a launch model consistently without mutating the stored profile', () => {
    const selected = applyLaunchModel(explicitProfile, 'claude-opus-4-7');
    expect(selected).not.toBe(explicitProfile);
    expect(getDefaultProfileModel(selected)?.model).toBe('claude-opus-4-7');
    expect(getCodexModel(selected)?.model).toBe('claude-opus-4-7');
    expect(selected.modelSettings?.claude).toEqual(explicitSettings.claude);
    expect(getDefaultProfileModel(explicitProfile)?.model).toBe('claude-sonnet-4-6');
    expect(() => applyLaunchModel(explicitProfile, 'missing')).toThrow(/unknown model/i);
  });
});

describe('legacy profile compatibility', () => {
  const legacyProfile: Profile = {
    id: '00000000-0000-0000-0000-000000000003',
    name: 'legacy',
    models: [
      { providerId, model: 'claude-haiku-4-5', tier: 'small' },
      { providerId, model: 'claude-sonnet-4-6', tier: 'base' },
      { providerId, model: 'claude-opus-4-7', tier: 'smart' },
    ],
  };

  it('keeps legacy model reuse valid and collapses shared rows on conversion', () => {
    const shared = 'claude-sonnet-4-6';
    const legacy: Profile = {
      ...legacyProfile,
      models: [
        { providerId, model: shared, tier: 'small' },
        { providerId, model: shared, tier: 'base' },
        { providerId, model: shared, tier: 'smart' },
      ],
    };
    expect(() => validateProfile(legacy, [], [provider])).not.toThrow();
    const migrated = normalizeProfileForEditing(legacy);
    expect(migrated.models.map((item) => item.model)).toEqual([shared]);
    expect(migrated.modelSettings.claude).toEqual({ haiku: shared, sonnet: shared, opus: shared });
    expect(() => validateProfile({ ...legacy, ...migrated }, [], [provider])).not.toThrow();
  });

  it('converts small/base/smart including implicit fallbacks on edit', () => {
    const normalized = normalizeProfileForEditing(legacyProfile);
    expect(normalized.modelSettings).toEqual({
      version: 1,
      defaultModel: 'claude-sonnet-4-6',
      claude: {
        haiku: 'claude-haiku-4-5',
        sonnet: 'claude-sonnet-4-6',
        opus: 'claude-opus-4-7',
      },
    });
    expect(normalized.models.every((model) => !model.tier)).toBe(true);

    const partial: Profile = {
      ...legacyProfile,
      models: [
        { providerId, model: 'claude-haiku-4-5', tier: 'small' },
        { providerId, model: 'claude-sonnet-4-6', tier: 'base' },
      ],
    };
    expect(normalizeProfileForEditing(partial).modelSettings.claude).toEqual({
      haiku: 'claude-haiku-4-5',
      sonnet: 'claude-sonnet-4-6',
      opus: 'claude-sonnet-4-6',
    });
  });

  it('keeps the legacy Claude env mapping identical after conversion', () => {
    const adapter = new ClaudeCodeAdapter();
    const before = adapter.buildConfig(legacyProfile, [provider]);
    const converted: Profile = {
      ...legacyProfile,
      ...normalizeProfileForEditing(legacyProfile),
    };
    const after = adapter.buildConfig(converted, [provider]);
    expect(after).toEqual(before);
    expect((after.env as Record<string, string>).ANTHROPIC_DEFAULT_FABLE_MODEL).toBeUndefined();
  });

  it('keeps legacy single-model fallback behavior unchanged', () => {
    const single: Profile = {
      id: '00000000-0000-0000-0000-000000000004',
      name: 'single',
      models: [{ providerId, model: 'claude-sonnet-4-6' }],
    };
    const env = new ClaudeCodeAdapter().buildConfig(single, [provider]).env as Record<
      string,
      string
    >;
    expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('claude-sonnet-4-6');
    expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('claude-sonnet-4-6');
    expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('claude-sonnet-4-6');
    expect(env.ANTHROPIC_DEFAULT_FABLE_MODEL).toBeUndefined();
  });
});
