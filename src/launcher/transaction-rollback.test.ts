import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIsolatedEnvironment } from '../test-utils/isolated-environment.js';
import type { AgentAdapter } from '../adapters/base.js';
import type { Profile, Provider } from '../config/schema.js';

const proxies = vi.hoisted(() => ({ openai: vi.fn(), param: vi.fn() }));
vi.mock('../proxy/openai-proxy.js', () => ({ startOpenAIProxy: proxies.openai }));
vi.mock('../proxy/openai-param-proxy.js', async (original) => ({
  ...(await original<typeof import('../proxy/openai-param-proxy.js')>()),
  startOpenAIParamProxy: proxies.param,
}));
vi.mock('./shell-path-resolver.js', () => ({
  shellPathResolver: { resolve: vi.fn().mockResolvedValue('/usr/bin:/bin') },
}));

const provider: Provider = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Fixture',
  type: 'openai-compatible',
  apiKey: 'fixture-key',
  baseUrl: 'https://api.openai.com/v1',
  models: [{ name: 'gpt-6', capabilities: { image: false, video: false, audio: false } }],
};
const profile: Profile = {
  id: '00000000-0000-0000-0000-000000000002',
  name: 'Fixture',
  models: [{ providerId: provider.id, model: 'gpt-6' }],
};
let fixture: ReturnType<typeof createIsolatedEnvironment>;
beforeEach(() => {
  fixture = createIsolatedEnvironment();
  vi.resetModules();
  proxies.openai.mockReset();
  proxies.param.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  fixture.dispose();
});

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function prepare(adapter: AgentAdapter) {
  const { prepareLaunchTransaction } = await import('./transaction.js');
  return prepareLaunchTransaction({
    adapter,
    profile,
    providers: [provider],
    scope: 'project',
    command: 'fixture',
    cwd: fixture.project,
  });
}

function jsonAdapter(id: string, config: Record<string, unknown>): AgentAdapter {
  const path = join(fixture.project, id + '.json');
  return {
    id,
    displayName: id,
    supportedProviderTypes: ['openai-compatible'],
    configPaths: () => ({ global: path, project: path }),
    readConfig: async () => (existsSync(path) ? JSON.parse(await readFile(path, 'utf8')) : null),
    buildConfig: () => config,
    writeConfig: async (value) => put(path, JSON.stringify(value)),
    restoreConfigFile: async (file) => {
      if (file.hadFile) await put(file.path, JSON.stringify(file.content));
      else await rm(file.path, { force: true });
    },
  };
}

describe('rollback of failed preparation (real config and manifest, injected faults)', () => {
  it('restores an existing Codex file and deletes newly created file after second write fails', async () => {
    const { CodexAdapter } = await import('../adapters/codex.js');
    const { backupExists } = await import('../config/store.js');
    const adapter = new CodexAdapter();
    const paths = adapter.configPaths(fixture.project);
    const original = 'theme = "dark"\n';
    await put(paths.global, original);
    const profileFile = join(dirname(paths.global), 'default.config.toml');
    vi.spyOn(adapter, 'writeConfig').mockImplementationOnce(async () => {
      await put(paths.global, 'theme = "changed"\n');
      await put(profileFile, 'model = "partial"\n');
      throw new Error('second write failed');
    });
    await expect(prepare(adapter)).rejects.toThrow('second write failed');
    expect((await readFile(paths.global, 'utf8')).trim()).toBe(original.trim());
    expect(existsSync(profileFile)).toBe(false);
    expect(existsSync(paths.project)).toBe(false);
    expect(backupExists('codex', 'project', fixture.project)).toBe(false);
  });

  it('restores after proxy start rejection and allows a subsequent launch', async () => {
    const adapter = jsonAdapter('claude-code', { env: { ANTHROPIC_BASE_URL: provider.baseUrl } });
    const { backupExists } = await import('../config/store.js');
    const path = adapter.configPaths().project;
    await put(path, '{"old":true}');
    proxies.openai.mockRejectedValueOnce(new Error('listen denied'));
    await expect(prepare(adapter)).rejects.toThrow('listen denied');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ old: true });
    expect(backupExists(adapter.id, 'project', fixture.project)).toBe(false);
    const stop = vi.fn().mockResolvedValue(undefined);
    proxies.openai.mockResolvedValueOnce({ url: 'http://127.0.0.1:12345', stop });
    const result = await prepare(adapter);
    await result.cleanup();
    await result.cleanup();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('closes the first Qwen proxy when the second start fails even when stop fails', async () => {
    const adapter = jsonAdapter('qwen', {
      modelProviders: {
        openai: [
          { id: 'gpt-6', baseUrl: 'https://api.openai.com/v1' },
          { id: 'gpt-6.1', baseUrl: 'https://openrouter.ai/api/v1' },
        ],
      },
    });
    const { backupExists } = await import('../config/store.js');
    const stop = vi.fn().mockRejectedValue(new Error('stop failed'));
    proxies.param
      .mockResolvedValueOnce({ url: 'http://127.0.0.1:12345', stop })
      .mockRejectedValueOnce(new Error('second proxy failed'));
    await expect(prepare(adapter)).rejects.toThrow(/second proxy failed.*stop failed/s);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(existsSync(adapter.configPaths().project)).toBe(false);
    expect(backupExists(adapter.id, 'project', fixture.project)).toBe(false);
  });

  it('closes Claude proxy when rewrite fails and retains manifest if restore fails', async () => {
    const adapter = jsonAdapter('claude-code', { env: { ANTHROPIC_BASE_URL: provider.baseUrl } });
    const { readBackup } = await import('../config/store.js');
    const original = { preserved: 'original' };
    await put(adapter.configPaths().project, JSON.stringify(original));
    const write = adapter.writeConfig;
    vi.spyOn(adapter, 'writeConfig')
      .mockImplementationOnce(write)
      .mockRejectedValueOnce(new Error('rewrite failed'));
    const stop = vi.fn().mockResolvedValue(undefined);
    proxies.openai.mockResolvedValueOnce({ url: 'http://127.0.0.1:12345', stop });
    const restore = vi
      .spyOn(adapter, 'restoreConfigFile')
      .mockRejectedValueOnce(new Error('restore failed'));
    await expect(prepare(adapter)).rejects.toThrow(/rewrite failed.*restore failed/s);
    expect(stop).toHaveBeenCalledTimes(1);
    const manifest = await readBackup(adapter.id, 'project', fixture.project);
    expect(manifest?.files[0].content).toEqual(original);
    restore.mockRestore();
    const { restoreBackupForAgent } = await import('../config/backup-restore.js');
    expect(await restoreBackupForAgent(adapter, 'project', fixture.project)).toBe(true);
    expect(JSON.parse(await readFile(adapter.configPaths().project, 'utf8'))).toEqual(original);
  });

  it('cleanup restores even when stop rejects, and only stops once', async () => {
    const adapter = jsonAdapter('claude-code', { env: { ANTHROPIC_BASE_URL: provider.baseUrl } });
    const { backupExists } = await import('../config/store.js');
    const stop = vi.fn().mockRejectedValue(new Error('stop failed'));
    proxies.openai.mockResolvedValueOnce({ url: 'http://127.0.0.1:12345', stop });
    const result = await prepare(adapter);
    await expect(result.cleanup()).rejects.toThrow('stop failed');
    expect(existsSync(adapter.configPaths().project)).toBe(false);
    expect(backupExists(adapter.id, 'project', fixture.project)).toBe(false);
    await result.cleanup().catch(() => {});
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('env-only failed computation writes no config or backup', async () => {
    const adapter = {
      ...jsonAdapter('fixture-env', {}),
      envOnly: true,
      buildEnv: () => {
        throw new Error('env failed');
      },
    };
    const { backupExists } = await import('../config/store.js');
    await expect(prepare(adapter)).rejects.toThrow('env failed');
    expect(existsSync(adapter.configPaths().project)).toBe(false);
    expect(backupExists(adapter.id, 'project', fixture.project)).toBe(false);
  });
});
