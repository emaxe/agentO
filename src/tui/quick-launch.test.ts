import { describe, expect, it } from 'vitest';
import type { AgentOConfig, Provider } from '../config/schema.js';
import type { UiState } from '../config/ui-state.js';
import { buildQuickLaunchView, resolveLaunchReference } from './quick-launch.js';

const providerId = '00000000-0000-0000-0000-000000000001';
const profileId = '00000000-0000-0000-0000-000000000002';

const provider: Provider = {
  id: providerId,
  name: 'Acme',
  type: 'openai-compatible',
  apiKey: 'sk-test',
  baseUrl: 'https://api.example.test/v1',
  models: [{ name: 'm1', capabilities: { image: true, video: false, audio: false } }],
};

const config: AgentOConfig = {
  providers: [provider],
  profiles: [
    {
      id: profileId,
      name: 'work',
      models: [{ providerId, model: 'm1' }],
    },
  ],
  settings: { defaultLaunchMode: 'child', defaultConfigScope: 'project', mergeAgentConfigs: true },
};

const ref = {
  profileId,
  agentId: 'claude-code' as const,
  mode: 'child' as const,
  scope: 'project' as const,
};

describe('quick launch resolution', () => {
  it('resolves a valid workspace launch reference', () => {
    const result = resolveLaunchReference(config, ref);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.launch.profileName).toBe('work');
  });

  it('shows the effective Codex assignment rather than generic default', () => {
    const selected = { ...config, profiles: [{ ...config.profiles[0]!, models: [{providerId, model:'m1'}, {providerId, model:'codex-only'}], modelSettings: {version:1 as const, defaultModel:'m1', codex:{ defaultModel:'codex-only' }} }] };
    const codex = resolveLaunchReference(selected, {...ref, agentId:'codex'});
    const generic = resolveLaunchReference(selected, ref);
    expect(codex.ok && codex.launch.model).toBe('codex-only');
    expect(generic.ok && generic.launch.model).toBe('m1');
  });

  it('rejects removed profiles and incompatible providers', () => {
    const missing = resolveLaunchReference(config, { ...ref, profileId: 'missing' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason.toLowerCase()).toContain('profile');

    const anthropicOnly: AgentOConfig = {
      ...config,
      providers: [{ ...provider, type: 'anthropic-compatible' }],
    };
    const incompatible = resolveLaunchReference(anthropicOnly, { ...ref, agentId: 'qwen' });
    expect(incompatible.ok).toBe(false);
    if (!incompatible.ok) expect(incompatible.reason.toLowerCase()).toContain('support');
  });

  it('separates workspace history and falls back to global last only with review', () => {
    const ui: UiState = {
      lastLaunch: ref,
      workspaceHistory: {
        version: 1,
        entries: [
          {
            workspace: 'repo-a',
            pins: [ref],
            recent: [
              ref,
              { ...ref, agentId: 'codex', mode: 'independent', scope: 'global' },
            ],
            confirmed: { version: 1, fingerprint: 'a'.repeat(64) },
          },
        ],
      },
    };

    const viewA = buildQuickLaunchView(config, ui, 'repo-a');
    expect(viewA.pinned).toHaveLength(1);
    expect(viewA.recent).toHaveLength(1);
    expect(viewA.recent[0]?.ref.agentId).toBe('codex');
    expect(viewA.repeat).toMatchObject({ needsReview: false });
    expect(viewA.repeat?.launch.ref).toEqual(ref);

    const viewB = buildQuickLaunchView(config, ui, 'repo-b');
    expect(viewB.pinned).toEqual([]);
    expect(viewB.recent).toEqual([]);
    expect(viewB.repeat?.needsReview).toBe(true);
    expect(viewB.repeat?.launch.ref).toEqual(ref);
    expect(viewB.lastNeedsReview).toBe(true);
  });

  it('omits stale pinned/recent references from the view', () => {
    const ui: UiState = {
      workspaceHistory: {
        version: 1,
        entries: [
          {
            workspace: 'repo-a',
            pins: [{ ...ref, profileId: 'gone' }],
            recent: [{ ...ref, profileId: 'gone' }, ref],
          },
        ],
      },
    };
    const view = buildQuickLaunchView(config, ui, 'repo-a');
    expect(view.pinned).toEqual([]);
    expect(view.recent.map((item) => item.ref.profileId)).toEqual([profileId]);
    expect(view.workspaceLast?.ref.profileId).toBe(profileId);
  });
});
