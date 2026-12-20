import { describe, expect, it } from 'vitest';
import { copilotAdapter } from '../adapters/copilot.js';
import type { DescribeLaunchOptions, LaunchPreview } from '../launcher/preview.js';
import type { LaunchMetadata } from '../config/ui-state.js';
import { p } from '../test-utils/paths.js';
import {
  buildLaunchMetadata,
  compareLaunchPreview,
  summarizeLaunchPreview,
} from './preview-summary.js';

const options: DescribeLaunchOptions = {
  adapter: copilotAdapter,
  agentLabel: 'Copilot CLI',
  profile: {
    id: 'profile-1',
    name: 'work',
    models: [{ providerId: 'provider-1', model: 'm1' }],
  },
  providers: [
    {
      id: 'provider-1',
      name: 'Acme',
      type: 'openai-compatible',
      apiKey: 'sk-secret-value',
      baseUrl: 'https://api.example.test/v1',
      models: [{ name: 'm1', capabilities: { image: true, video: false, audio: false } }],
    },
  ],
  mode: 'child',
  scope: 'project',
  cwd: p('repo', 'app'),
};

const preview: LaunchPreview = {
  agentId: 'copilot',
  agentLabel: 'Copilot CLI',
  profileName: 'work',
  cwd: options.cwd!,
  model: 'm1',
  providerName: 'Acme',
  mode: 'child',
  scope: 'project',
  envOnly: true,
  files: [],
  envKeys: ['COPILOT_MODEL'],
  backup: { active: false },
  gitExclude: [],
  warnings: ['Configuration is delivered through environment variables; no config file is written.'],
};

function metadata(overrides: Partial<LaunchMetadata> = {}): LaunchMetadata {
  return {
    ...buildLaunchMetadata(options, preview, true, 'repo-root'),
    ...overrides,
  };
}

describe('buildLaunchMetadata', () => {
  it('stores only safe non-secret launch metadata', () => {
    const built = buildLaunchMetadata(options, preview, true, 'repo-root');
    expect(built).toMatchObject({
      workspace: 'repo-root',
      profileId: 'profile-1',
      profileName: 'work',
      agentId: 'copilot',
      agentLabel: 'Copilot CLI',
      model: 'm1',
      providerName: 'Acme',
      mode: 'child',
      scope: 'project',
      cwd: options.cwd,
      envOnly: true,
      files: [],
      envKeys: ['COPILOT_MODEL'],
      mergeEnabled: true,
    });
    expect(JSON.stringify(built)).not.toContain('sk-secret-value');
    expect(JSON.stringify(built)).not.toContain('api.example.test');
  });
});

describe('compareLaunchPreview', () => {
  it('describes a first launch as requiring review', () => {
    const result = compareLaunchPreview({ fingerprint: 'a'.repeat(64), metadata: metadata() }, undefined);
    expect(result.kind).toBe('first');
    expect(result.message.toLowerCase()).toContain('review');
  });

  it('reports no changes for the same fingerprint and metadata', () => {
    const current = { fingerprint: 'a'.repeat(64), metadata: metadata() };
    const result = compareLaunchPreview(current, { version: 1, ...current });
    expect(result.kind).toBe('unchanged');
    expect(result.message.toLowerCase()).toContain('no changes');
  });

  it('reports changed profile, model, mode, scope and directory metadata', () => {
    const previous = { fingerprint: 'a'.repeat(64), metadata: metadata() };
    const current = {
      fingerprint: 'b'.repeat(64),
      metadata: metadata({
        profileId: 'profile-2',
        profileName: 'personal',
        model: 'm2',
        mode: 'independent',
        scope: 'global',
        cwd: p('repo', 'other'),
      }),
    };
    const result = compareLaunchPreview(current, { version: 1, ...previous });
    expect(result.kind).toBe('changed');
    expect(result.changes.join('\n')).toContain('Profile: work → personal');
    expect(result.changes.join('\n')).toContain('Model: m1 → m2');
    expect(result.changes.join('\n')).toContain('Mode: child → independent');
    expect(result.changes.join('\n')).toContain('Scope: project → global');
    expect(result.changes.join('\n')).toContain('Directory:');
  });

  it('requires review when the fingerprint changed without a public metadata diff (e.g. key/endpoint)', () => {
    const previous = { fingerprint: 'a'.repeat(64), metadata: metadata() };
    const current = { fingerprint: 'b'.repeat(64), metadata: metadata() };
    const result = compareLaunchPreview(current, { version: 1, ...previous });
    expect(result.kind).toBe('unknown');
    expect(result.message).toContain('Configuration changed');
    expect(result.message.toLowerCase()).toContain('review is required');
    expect(JSON.stringify(result)).not.toContain('sk-secret');
  });

  it('handles legacy confirmations without metadata conservatively', () => {
    const current = { fingerprint: 'b'.repeat(64), metadata: metadata() };
    expect(
      compareLaunchPreview(current, { version: 1, fingerprint: 'a'.repeat(64) }).message,
    ).toContain('Configuration changed');
    expect(compareLaunchPreview(current, { version: 1, fingerprint: 'b'.repeat(64) }).kind).toBe(
      'unchanged',
    );
  });

  it('does not diff metadata from another workspace', () => {
    const previous = {
      fingerprint: 'a'.repeat(64),
      metadata: metadata({ workspace: 'other-workspace', profileName: 'work' }),
    };
    const current = { fingerprint: 'b'.repeat(64), metadata: metadata({ profileName: 'personal' }) };
    const result = compareLaunchPreview(current, { version: 1, ...previous });
    expect(result.changes).toEqual([]);
    expect(result.message).toContain('Configuration changed');
  });
});

describe('summarizeLaunchPreview', () => {
  it('prominently flags project scope touching global files and auto/manual restore', () => {
    const previewWithGlobal: LaunchPreview = {
      ...preview,
      envOnly: false,
      files: [
        { path: p('repo', 'app', '.codex', 'config.toml'), action: 'create' },
        { path: p('home', '.codex', 'config.toml'), action: 'update' },
      ],
    };
    const summary = summarizeLaunchPreview(previewWithGlobal, {
      kind: 'first',
      changes: [],
      message: 'First launch in this workspace; review is required.',
    });
    expect(summary.touchesGlobalFiles).toBe(true);
    expect(summary.where.join('\n')).toContain('PROJECT SCOPE ALSO TOUCHES GLOBAL FILES');
    expect(summary.afterExit).toContain('restored automatically');
  });

  it('states env-only delivery and independent manual restore', () => {
    const envSummary = summarizeLaunchPreview(
      { ...preview, mode: 'independent' },
      { kind: 'first', changes: [], message: 'Review required.' },
    );
    expect(envSummary.where.join('\n')).toContain('env-only');
    expect(envSummary.afterExit).toContain('nothing to restore');

    const fileSummary = summarizeLaunchPreview(
      { ...preview, envOnly: false, mode: 'independent', files: [] },
      { kind: 'first', changes: [], message: 'Review required.' },
    );
    expect(fileSummary.afterExit).toContain('restore manually');
  });
});
