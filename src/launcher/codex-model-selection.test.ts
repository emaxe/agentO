import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Profile, Provider } from '../config/schema.js';

let homeDir = '';
let projectDir = '';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => homeDir) };
});

vi.mock('./shell-path-resolver.js', () => ({
  shellPathResolver: { resolve: vi.fn().mockResolvedValue('/usr/local/bin:/usr/bin:/bin') },
}));

const provider: Provider = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Acme',
  type: 'openai-compatible',
  apiKey: 'sk-test-secret',
  baseUrl: 'https://api.example.test/v1',
  models: ['m1', 'm2'].map((name) => ({
    name,
    capabilities: { image: true, video: false, audio: false },
  })),
};

const profile: Profile = {
  id: '00000000-0000-0000-0000-000000000002',
  name: 'work',
  models: [
    { providerId: provider.id, model: 'm1' },
    { providerId: provider.id, model: 'm2' },
  ],
  modelSettings: { version: 1, defaultModel: 'm1' },
};

beforeEach(async () => {
  vi.resetModules();
  homeDir = await mkdtemp(join(tmpdir(), 'agento-codex-model-home-'));
  projectDir = await mkdtemp(join(tmpdir(), 'agento-codex-model-project-'));
  vi.stubEnv('CODEX_HOME', join(homeDir, '.codex'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(homeDir, { recursive: true, force: true });
  await rm(projectDir, { recursive: true, force: true });
});

describe('Codex selected launch model', () => {
  it('matches preview, fingerprint, and the written Codex config while leaving stored profile intact', async () => {
    const [{ applyLaunchModel }, { CodexAdapter }, { describeLaunch }, { prepareLaunchTransaction }, { launchFingerprint }] =
      await Promise.all([
        import('../config/profile-models.js'),
        import('../adapters/codex.js'),
        import('./preview.js'),
        import('./transaction.js'),
        import('../tui/launch-confirmation.js'),
      ]);
    const adapter = new CodexAdapter();
    const selectedProfile = applyLaunchModel(profile, 'm2');

    const baseOptions = {
      adapter,
      agentLabel: 'Codex CLI',
      profile,
      providers: [provider],
      mode: 'child' as const,
      scope: 'project' as const,
      cwd: projectDir,
    };
    const selectedOptions = { ...baseOptions, profile: selectedProfile };
    const basePreview = await describeLaunch(baseOptions);
    const selectedPreview = await describeLaunch(selectedOptions);
    expect(basePreview.model).toBe('m1');
    expect(selectedPreview.model).toBe('m2');
    expect(launchFingerprint(selectedOptions, selectedPreview, true)).not.toBe(
      launchFingerprint(baseOptions, basePreview, true),
    );

    const { cleanup } = await prepareLaunchTransaction({
      adapter,
      profile: selectedProfile,
      providers: [provider],
      scope: 'project',
      command: 'codex',
      args: ['-p', 'default'],
      cwd: projectDir,
    });

    const projectConfig = parseToml(
      await readFile(join(projectDir, '.codex', 'config.toml'), 'utf-8'),
    ) as { model?: string };
    const profileConfig = parseToml(
      await readFile(join(homeDir, '.codex', 'default.config.toml'), 'utf-8'),
    ) as { model?: string };
    expect(projectConfig.model).toBe('m2');
    expect(profileConfig.model).toBe('m2');
    expect(adapter.buildConfig(selectedProfile, [provider]).model).toBe('m2');

    await cleanup();
    expect(existsSync(join(projectDir, '.codex', 'config.toml'))).toBe(false);
    expect(existsSync(join(homeDir, '.codex', 'default.config.toml'))).toBe(false);
    expect(profile.modelSettings).toEqual({ version: 1, defaultModel: 'm1' });
  });
});
