/** Isolated real Codex adapter and store; no agent or provider is contacted. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIsolatedEnvironment } from '../test-utils/isolated-environment.js';
import type { AgentAdapter } from '../adapters/base.js';
import type { LaunchTransactionOptions } from './transaction.js';

vi.mock('./shell-path-resolver.js', () => ({
  shellPathResolver: { resolve: vi.fn().mockResolvedValue('/usr/bin') },
}));

let fixture: ReturnType<typeof createIsolatedEnvironment>;
beforeEach(() => {
  vi.resetModules();
  fixture = createIsolatedEnvironment();
});
afterEach(() => {
  vi.restoreAllMocks();
  fixture.dispose();
});

const provider = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Fixture',
  type: 'openai-compatible' as const,
  apiKey: 'synthetic-only',
  baseUrl: 'http://127.0.0.1:1/v1',
  models: [{ name: 'fixture-model', capabilities: { image: false, video: false, audio: false } }],
};
const profile = {
  id: '00000000-0000-0000-0000-000000000002',
  name: 'Fixture',
  models: [{ providerId: provider.id, model: 'fixture-model' }],
};

async function prepare(adapter: AgentAdapter, extra: Partial<LaunchTransactionOptions> = {}) {
  const { prepareLaunchTransaction } = await import('./transaction.js');
  return prepareLaunchTransaction({
    adapter, profile, providers: [provider], scope: 'project',
    command: 'fixture', cwd: fixture.project, ...extra,
  });
}

async function put(file: string, text: string) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

const snapshot = async (files: string[]) => Promise.all(files.map(async file =>
  existsSync(file) ? (await readFile(file)).toString('base64') : null));

async function setup() {
  const { CodexAdapter } = await import('../adapters/codex.js');
  const adapter = new CodexAdapter();
  const paths = adapter.configPaths(fixture.project);
  const store = await import('../config/store.js');
  await put(paths.project, 'model = "original"\n');
  const addressed = store.getBackupPath('codex', 'project', fixture.project);
  const legacy = store.getBackupPath('codex', 'project');
  const other = join(fixture.root, 'other.toml');
  async function reserveOther(file = other) {
    if (!existsSync(file)) await put(file, 'model = "foreign-running"\n');
    process.kill(process.ppid, 0);
    await store.writeBackup('codex', 'project', {
      sessionId: 'foreign-session', pid: process.ppid,
      files: [{ path: file, format: 'toml', hadFile: true, content: { model: 'foreign-original' } }],
    });
  }
  async function stale(cwd?: string) {
    const stopped = spawnSync(process.execPath, ['-e', ''], { timeout: 5000 });
    expect(stopped.status).toBe(0);
    expect(stopped.pid).toBeGreaterThan(0);
    await store.writeBackup('codex', 'project', {
      cwd, sessionId: 'old-session', pid: stopped.pid,
      files: [{ path: paths.project, format: 'toml', hadFile: true, content: { model: 'original' } }],
    });
    await put(paths.project, 'model = "crashed-patch"\n');
  }
  return { adapter, paths, store, addressed, legacy, other, reserveOther, stale };
}

describe('independent manifest in legacy location', () => {
  it('cleanup restores only its own manifest and preserves unrelated live legacy bytes', async () => {
    const f = await setup();
    const result = await prepare(f.adapter);
    await f.reserveOther();
    const before = await snapshot([f.legacy, f.other]);
    await result.cleanup();
    const after = await snapshot([f.legacy, f.other]);
    console.log('LEGACY_CLEANUP', { legacyExists: existsSync(f.legacy), unchanged: after.map((v, i) => v === before[i]) });
    expect(after).toEqual(before);
    expect(existsSync(f.addressed)).toBe(false);
    expect(parse(await readFile(f.paths.project, 'utf8'))).toEqual({ model: 'original' });
    await result.cleanup();
    expect(await snapshot([f.legacy, f.other])).toEqual(before);
  });

  it('stale recovery preserves unrelated live legacy bytes and refuses new launch', async () => {
    const f = await setup();
    await f.stale(fixture.project);
    await f.reserveOther();
    const before = await snapshot([f.legacy, f.other]);
    const write = vi.spyOn(f.adapter, 'writeConfig');
    const outcome = await prepare(f.adapter).then(() => 'launched', error => String(error));
    const after = await snapshot([f.legacy, f.other]);
    console.log('LEGACY_STALE', { outcome, legacyExists: existsSync(f.legacy), unchanged: after.map((v, i) => v === before[i]) });
    expect(after).toEqual(before);
    expect(outcome).toContain('Active backup already exists');
    expect(existsSync(f.addressed)).toBe(false);
    expect(parse(await readFile(f.paths.project, 'utf8'))).toEqual({ model: 'original' });
    expect(write).not.toHaveBeenCalled();
  });

  it('cleanup refuses to restore an overlapping foreign reservation before any writes', async () => {
    const f = await setup();
    const result = await prepare(f.adapter);
    // Codex project has multiple files; overlap only on the second path.
    await f.reserveOther(f.paths.project);
    const paths = [f.addressed, f.legacy, f.paths.project, f.paths.global,
      join(dirname(f.paths.global), 'default.config.toml')];
    const before = await snapshot(paths);
    await expect(result.cleanup()).rejects.toThrow('shared config file');
    expect(await snapshot(paths)).toEqual(before);
  });

  it('rollback after a failed launch write also keeps separate legacy bytes', async () => {
    const f = await setup();
    let before: Awaited<ReturnType<typeof snapshot>> = [];
    vi.spyOn(f.adapter, 'writeConfig').mockImplementationOnce(async () => {
      await put(f.paths.project, 'model = "partial-write"\n');
      await f.reserveOther();
      before = await snapshot([f.legacy, f.other]);
      throw new Error('fixture partial write failed');
    });
    await expect(prepare(f.adapter)).rejects.toThrow('fixture partial write failed');
    expect(before.every(value => value !== null)).toBe(true);
    expect(await snapshot([f.legacy, f.other])).toEqual(before);
    expect(existsSync(f.addressed)).toBe(false);
    expect(parse(await readFile(f.paths.project, 'utf8'))).toEqual({ model: 'original' });
  });

  it('stale recovery of the only legacy v2 manifest allows launch and clean restore', async () => {
    const f = await setup();
    await f.stale();
    const result = await prepare(f.adapter);
    expect(result.warnings).toContain('Recovered config from a previous crashed session');
    expect(existsSync(f.legacy)).toBe(false);
    expect(existsSync(f.addressed)).toBe(true);
    await result.cleanup();
    expect(existsSync(f.addressed)).toBe(false);
    expect(parse(await readFile(f.paths.project, 'utf8'))).toEqual({ model: 'original' });
  });

  it('a late cleanup does not restore a different session selected through legacy fallback', async () => {
    const f = await setup();
    const result = await prepare(f.adapter);
    const { restoreBackupForAgent } = await import('../config/backup-restore.js');
    await restoreBackupForAgent(f.adapter, 'project', fixture.project);
    await f.reserveOther();
    const paths = [f.legacy, f.other, f.paths.project];
    const before = await snapshot(paths);
    await result.cleanup();
    expect(await snapshot(paths)).toEqual(before);
  });

  it.each(['stale', 'cleanup'] as const)('%s retains both manifests if restore throws', async mode => {
    const f = await setup();
    let action: () => Promise<unknown>;
    if (mode === 'stale') {
      await f.stale(fixture.project);
      action = () => prepare(f.adapter);
    } else {
      const result = await prepare(f.adapter);
      action = result.cleanup;
    }
    await f.reserveOther();
    const paths = [f.addressed, f.legacy, f.other, f.paths.project];
    const before = await snapshot(paths);
    vi.spyOn(f.adapter, 'restoreConfigFile').mockRejectedValueOnce(new Error('fixture restore failed'));
    await expect(action()).rejects.toThrow('fixture restore failed');
    expect(await snapshot(paths)).toEqual(before);
  });
});
