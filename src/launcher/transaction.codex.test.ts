import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Profile, Provider } from '../config/schema.js';
import {
  assertFixturePath,
  createIsolatedEnvironment,
} from '../test-utils/isolated-environment.js';

let homeDir = '';
let projectDir = '';

let fixture: ReturnType<typeof createIsolatedEnvironment>;

vi.mock('./shell-path-resolver.js', () => ({
  shellPathResolver: {
    resolve: vi.fn().mockResolvedValue('/usr/local/bin:/usr/bin:/bin'),
  },
}));

const provider: Provider = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Fireworks AI',
  type: 'fireworks',
  apiKey: 'fw-test-key',
  models: [
    {
      name: 'accounts/fireworks/models/kimi-k2',
      capabilities: { image: true, video: false, audio: false },
    },
  ],
};

const profile: Profile = {
  id: '00000000-0000-0000-0000-000000000002',
  name: 'Codex Profile',
  models: [{ providerId: provider.id, model: 'accounts/fireworks/models/kimi-k2', tier: 'base' }],
};

function codexPaths(codexDir = join(homeDir, '.codex')): {
  global: string;
  project: string;
  defaultProfile: string;
} {
  return {
    global: join(codexDir, 'config.toml'),
    project: join(projectDir, '.codex', 'config.toml'),
    defaultProfile: join(codexDir, 'default.config.toml'),
  };
}

async function writeToml(path: string, config: Record<string, unknown>): Promise<void> {
  assertFixturePath(fixture.root, path);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, stringifyToml(config as Parameters<typeof stringifyToml>[0]), 'utf-8');
}

async function readToml(path: string): Promise<Record<string, unknown>> {
  return parseToml(await readFile(path, 'utf-8')) as Record<string, unknown>;
}

async function prepareCodexProject(codexDir?: string) {
  const [{ CodexAdapter }, { prepareLaunchTransaction }] = await Promise.all([
    import('../adapters/codex.js'),
    import('./transaction.js'),
  ]);

  const adapter = new CodexAdapter();
  const paths = codexPaths(codexDir);
  expect(adapter.configPaths(projectDir)).toEqual({ global: paths.global, project: paths.project });
  for (const path of Object.values(paths)) assertFixturePath(fixture.root, path);
  const files = await adapter.snapshotConfigFiles('project', projectDir);
  expect(files.map((file) => file.path)).toEqual(Object.values(paths));
  const { getBackupPath } = await import('../config/store.js');
  assertFixturePath(fixture.root, getBackupPath('codex', 'project', projectDir));

  return prepareLaunchTransaction({
    adapter,
    profile,
    providers: [provider],
    scope: 'project',
    command: 'codex',
    args: ['-p', 'default'],
    cwd: projectDir,
  });
}

describe('Codex project launch transaction', () => {
  beforeEach(() => {
    fixture = createIsolatedEnvironment();
    homeDir = fixture.home;
    projectDir = fixture.project;
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    fixture.dispose();
  });

  it('keeps the inherited Codex decoy byte-for-byte unchanged and uses fallback in a nested fixture', async () => {
    const decoy = join(fixture.root, 'inherited-codex');
    const hermesDecoy = join(fixture.root, 'inherited-hermes');
    await mkdir(decoy);
    await mkdir(hermesDecoy);
    const initial = {
      'config.toml': 'model = "decoy-original"\n',
      'default.config.toml': 'model = "decoy-profile"\n',
      'untouched.txt': 'decoy sentinel\n',
    };
    for (const [name, bytes] of Object.entries(initial)) await writeFile(join(decoy, name), bytes);
    await writeFile(join(hermesDecoy, 'config.yaml'), 'model: decoy\n');
    vi.stubEnv('CODEX_HOME', decoy);
    vi.stubEnv('HERMES_HOME', hermesDecoy);
    const nested = createIsolatedEnvironment();
    try {
      homeDir = nested.home;
      projectDir = nested.project;
      vi.resetModules();
      expect(process.env.CODEX_HOME).toBeUndefined();
      expect(process.env.HERMES_HOME).toBeUndefined();
      const { cleanup } = await prepareCodexProject();
      expect(existsSync(codexPaths().global)).toBe(true);
      expect(existsSync(codexPaths().defaultProfile)).toBe(true);
      await cleanup();
      expect(existsSync(codexPaths().global)).toBe(false);
      expect(existsSync(codexPaths().defaultProfile)).toBe(false);
      expect(existsSync(codexPaths().project)).toBe(false);
      expect((await readdir(decoy)).sort()).toEqual(Object.keys(initial).sort());
      for (const [name, bytes] of Object.entries(initial)) {
        expect(await readFile(join(decoy, name))).toEqual(Buffer.from(bytes));
      }
      expect(await readdir(hermesDecoy)).toEqual(['config.yaml']);
      expect(await readFile(join(hermesDecoy, 'config.yaml'), 'utf-8')).toBe('model: decoy\n');
    } finally {
      nested.dispose();
    }
    expect(process.env.CODEX_HOME).toBe(decoy);
    expect(process.env.HERMES_HOME).toBe(hermesDecoy);
  });

  it('honors a separate temporary CODEX_HOME override through backup, write and cleanup', async () => {
    vi.stubEnv('CODEX_HOME', fixture.codexHome);
    const paths = codexPaths(fixture.codexHome);
    const original = { theme: 'override' };
    await writeToml(paths.global, original);
    const { cleanup } = await prepareCodexProject(fixture.codexHome);
    const { readBackup, backupExists } = await import('../config/store.js');
    const backup = await readBackup('codex', 'project', projectDir);
    expect(backup?.files.map((file) => file.path)).toEqual(Object.values(paths));
    expect(backup?.files.map((file) => file.hadFile)).toEqual([true, false, false]);
    expect(await readToml(paths.global)).toHaveProperty('theme', 'override');
    expect(await readToml(paths.defaultProfile)).toHaveProperty('model', profile.models[0].model);
    expect(existsSync(codexPaths().global)).toBe(false);
    await cleanup();
    expect(await readToml(paths.global)).toEqual(original);
    expect(existsSync(paths.defaultProfile)).toBe(false);
    expect(existsSync(paths.project)).toBe(false);
    expect(backupExists('codex', 'project', projectDir)).toBe(false);
    expect(existsSync(codexPaths().global)).toBe(false);
  });

  it('backs up all three Codex files, writes all, and cleanup restores all', async () => {
    const paths = codexPaths();
    const originalGlobal = {
      theme: 'dark',
      model_providers: {
        existing: {
          name: 'Existing',
          base_url: 'https://existing.test/v1',
          env_key: 'EXISTING_API_KEY',
          wire_api: 'responses',
        },
      },
      // Legacy profile keys should be stripped during launch, restored on cleanup
      default_profile: 'old',
      profiles: { old: { model: 'old-global-model', model_provider: 'existing' } },
    };
    const originalProject = { model: 'old-project-model' };
    const originalProfile = { model: 'old-profile-model', model_provider: 'old' };
    await writeToml(paths.global, originalGlobal);
    await writeToml(paths.project, originalProject);
    await writeToml(paths.defaultProfile, originalProfile);

    const { cleanup } = await prepareCodexProject();

    const { readBackup, backupExists } = await import('../config/store.js');
    const backup = await readBackup('codex', 'project', projectDir);
    expect(backup?.files.map((file) => file.path)).toEqual([
      paths.global,
      paths.project,
      paths.defaultProfile,
    ]);
    expect(backup?.files.map((file) => file.hadFile)).toEqual([true, true, true]);

    // Global config should NOT have legacy profile keys after write
    const globalDuringLaunch = await readToml(paths.global);
    expect(globalDuringLaunch.theme).toBe('dark');
    expect(globalDuringLaunch.model_providers).toHaveProperty('fireworks-ai');
    expect(globalDuringLaunch.default_profile).toBeUndefined();
    expect(globalDuringLaunch.profiles).toBeUndefined();

    // Project config unchanged
    expect(await readToml(paths.project)).toEqual({ model: 'accounts/fireworks/models/kimi-k2' });

    // Profile file has flat model/model_provider
    const profileDuringLaunch = await readToml(paths.defaultProfile);
    expect(profileDuringLaunch.model).toBe('accounts/fireworks/models/kimi-k2');
    expect(profileDuringLaunch.model_provider).toBe('fireworks-ai');
    expect(profileDuringLaunch.profiles).toBeUndefined();
    expect(profileDuringLaunch.default_profile).toBeUndefined();

    await cleanup();

    // All three files restored to original
    expect(await readToml(paths.global)).toEqual(originalGlobal);
    expect(await readToml(paths.project)).toEqual(originalProject);
    expect(await readToml(paths.defaultProfile)).toEqual(originalProfile);
    expect(backupExists('codex', 'project', projectDir)).toBe(false);
  });

  it('cleanup deletes all three Codex files when none existed before launch', async () => {
    const paths = codexPaths();

    const { cleanup } = await prepareCodexProject();

    const { readBackup } = await import('../config/store.js');
    const backup = await readBackup('codex', 'project', projectDir);
    expect(backup?.files.map((file) => file.hadFile)).toEqual([false, false, false]);
    expect(existsSync(paths.global)).toBe(true);
    expect(existsSync(paths.project)).toBe(true);
    expect(existsSync(paths.defaultProfile)).toBe(true);

    await cleanup();

    expect(existsSync(paths.global)).toBe(false);
    expect(existsSync(paths.project)).toBe(false);
    expect(existsSync(paths.defaultProfile)).toBe(false);
  });

  it('cleanup restores existing global config and deletes newly-created project/profile configs', async () => {
    const paths = codexPaths();
    const originalGlobal = { notify: ['terminal'], default_profile: 'old' };
    await writeToml(paths.global, originalGlobal);

    const { cleanup } = await prepareCodexProject();

    const { readBackup } = await import('../config/store.js');
    const backup = await readBackup('codex', 'project', projectDir);
    expect(backup?.files.map((file) => file.hadFile)).toEqual([true, false, false]);

    await cleanup();

    expect(await readToml(paths.global)).toEqual(originalGlobal);
    expect(existsSync(paths.project)).toBe(false);
    expect(existsSync(paths.defaultProfile)).toBe(false);
  });

  it('cleanup deletes a newly-created global config, restores existing project config, and deletes newly-created profile config', async () => {
    const paths = codexPaths();
    const originalProject = { model: 'original-project-model' };
    await writeToml(paths.project, originalProject);

    const { cleanup } = await prepareCodexProject();

    const { readBackup } = await import('../config/store.js');
    const backup = await readBackup('codex', 'project', projectDir);
    expect(backup?.files.map((file) => file.hadFile)).toEqual([false, true, false]);

    await cleanup();

    expect(existsSync(paths.global)).toBe(false);
    expect(await readToml(paths.project)).toEqual(originalProject);
    expect(existsSync(paths.defaultProfile)).toBe(false);
  });

  it('cleanup restores existing profile config and deletes newly-created global/project configs', async () => {
    const paths = codexPaths();
    const originalProfile = { model: 'original-profile-model', model_provider: 'original' };
    await writeToml(paths.defaultProfile, originalProfile);

    const { cleanup } = await prepareCodexProject();

    const { readBackup } = await import('../config/store.js');
    const backup = await readBackup('codex', 'project', projectDir);
    expect(backup?.files.map((file) => file.hadFile)).toEqual([false, false, true]);

    await cleanup();

    expect(existsSync(paths.global)).toBe(false);
    expect(existsSync(paths.project)).toBe(false);
    expect(await readToml(paths.defaultProfile)).toEqual(originalProfile);
  });

  it('does not write either Codex file when an active project backup already exists', async () => {
    const paths = codexPaths();
    const originalGlobal = { preserve: true };
    const originalProject = { model: 'original-project-model' };
    const originalProfile = { model: 'original-profile-model', model_provider: 'original' };
    await writeToml(paths.global, originalGlobal);
    await writeToml(paths.project, originalProject);
    await writeToml(paths.defaultProfile, originalProfile);

    const { writeBackup, getBackupPath } = await import('../config/store.js');
    assertFixturePath(fixture.root, getBackupPath('codex', 'project', projectDir));
    await writeBackup('codex', 'project', {
      cwd: projectDir,
      files: [
        { path: paths.global, format: 'toml', hadFile: true, content: originalGlobal },
        { path: paths.project, format: 'toml', hadFile: true, content: originalProject },
        { path: paths.defaultProfile, format: 'toml', hadFile: true, content: originalProfile },
      ],
    });

    await expect(prepareCodexProject()).rejects.toThrow('Active backup already exists');

    expect(await readToml(paths.global)).toEqual(originalGlobal);
    expect(await readToml(paths.project)).toEqual(originalProject);
    expect(await readToml(paths.defaultProfile)).toEqual(originalProfile);
  });
});
