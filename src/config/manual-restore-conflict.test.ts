import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIsolatedEnvironment } from '../test-utils/isolated-environment.js';

const cli = resolve('dist/bin/agento.js');
let fixture: ReturnType<typeof createIsolatedEnvironment>;

beforeEach(() => {
  vi.resetModules();
  fixture = createIsolatedEnvironment();
});
afterEach(() => fixture.dispose());

async function snapshot(paths: string[]) {
  return Promise.all(paths.map(async path =>
    existsSync(path) ? (await readFile(path)).toString('base64') : null));
}

type Entry = 'CLI' | 'TUI';
async function restore(entry: Entry, cwd: string) {
  if (entry === 'CLI') {
    const result = spawnSync(process.execPath, [cli, 'restore', '-a', 'codex', '-s', 'project'], {
      cwd, env: process.env, encoding: 'utf8', timeout: 8000,
    });
    if (result.error) throw result.error;
    return { ok: result.status === 0, message: result.stdout + result.stderr };
  }
  const { restoreBackupForAgent } = await import('./backup-restore.js');
  const { codexAdapter } = await import('../adapters/codex.js');
  try {
    return { ok: await restoreBackupForAgent(codexAdapter, 'project', cwd), message: 'Restored' };
  } catch (error) {
    return { ok: false, message: String(error), conflict: (error as { conflict?: unknown }).conflict };
  }
}

describe.each(['CLI', 'TUI'] as const)('%s manual restore', entry => {
  it.each([false, true])('blocks a live foreign reservation on the SECOND file (hadFile=%s)', async hadFile => {
    const { writeBackup, getBackupPath, deleteBackup } = await import('./store.js');
    const a = fixture.project;
    const b = join(fixture.root, 'project B');
    await mkdir(b);
    const first = join(a, 'first.toml');
    const shared = join(b, 'shared.toml');
    const unrelated = join(b, 'unrelated.toml');
    for (const path of [first, shared, unrelated]) await writeFile(path, 'model = "running"\n');
    // The lexical alias must still collide with the canonical physical path.
    const alias = b + sep + '..' + sep + 'project B' + sep + 'shared.toml';
    const owner = process.ppid;
    process.kill(owner, 0);
    const stopped = spawnSync(process.execPath, ['-e', ''], { timeout: 5000 });
    expect(stopped.status).toBe(0);
    await writeBackup('codex', 'project', { cwd: a, sessionId: 'old-A', pid: stopped.pid, files: [
      { path: first, format: 'toml', hadFile: true, content: { model: 'original-first' } },
      { path: alias, format: 'toml', hadFile, content: hadFile ? { model: 'original-shared' } : null },
    ] });
    await writeBackup('codex', 'project', { cwd: b, sessionId: 'live-B', pid: owner, files: [
      { path: shared, format: 'toml', hadFile: true, content: { model: 'owner-original' } },
    ] });
    const aBackup = getBackupPath('codex', 'project', a);
    const bBackup = getBackupPath('codex', 'project', b);
    // A third live reservation is disjoint; it must never block A by agent ID alone.
    await writeBackup('codex', 'global', { sessionId: 'unrelated', pid: owner, files: [
      { path: unrelated, format: 'toml', hadFile: false, content: null },
    ] });
    const unaffected = getBackupPath('codex', 'global');
    const paths = [first, shared, aBackup, bBackup, unrelated, unaffected];
    const before = await snapshot(paths);
    const blocked = await restore(entry, a);
    const after = await snapshot(paths);
    console.log('MANUAL_RESTORE', entry, hadFile, {
      ok: blocked.ok, unchanged: after.map((value, index) => value === before[index]),
      sharedExists: existsSync(shared), oldBackupExists: existsSync(aBackup),
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toContain('shared config file');
    expect(blocked.message).toContain(b);
    expect(blocked.message).toContain('still running');
    expect(blocked.message).not.toContain('Restored');
    expect(blocked.message).not.toContain('Run "agento restore');
    if (entry === 'TUI') expect('conflict' in blocked && blocked.conflict).toMatchObject({
      target: { agentId: 'codex', scope: 'project', cwd: b }, ownerLive: true,
    });
    expect(after).toEqual(before);
    // Fixture-only removal simulates resolving the other reservation safely.
    await deleteBackup({ path: bBackup });
    expect((await restore(entry, a)).ok).toBe(true);
    expect(parse(await readFile(first, 'utf8'))).toEqual({ model: 'original-first' });
    if (hadFile) expect(parse(await readFile(shared, 'utf8'))).toEqual({ model: 'original-shared' });
    else expect(existsSync(shared)).toBe(false);
    expect(existsSync(aBackup)).toBe(false);
    expect(await snapshot([unrelated, unaffected])).toEqual(before.slice(4));
  });

  it('resolves legacy selected backup and checks its actual fallback config path', async () => {
    const { writeBackup, getBackupPath, deleteBackup } = await import('./store.js');
    const cwd = fixture.project;
    const file = join(cwd, '.codex', 'config.toml');
    const legacy = getBackupPath('codex', 'project');
    await mkdir(dirname(file), { recursive: true });
    await mkdir(dirname(legacy), { recursive: true });
    await writeFile(file, 'model = "running"\n');
    await writeFile(legacy, JSON.stringify({ model: 'legacy-original' }));
    await writeBackup('opencode', 'global', { pid: process.ppid, files: [
      { path: file, format: 'toml', hadFile: false, content: null },
    ] });
    const other = getBackupPath('opencode', 'global');
    const before = await snapshot([file, legacy, other]);
    const result = await restore(entry, cwd);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('opencode');
    expect(await snapshot([file, legacy, other])).toEqual(before);
    await deleteBackup({ path: other });
    expect((await restore(entry, cwd)).ok).toBe(true);
    expect(parse(await readFile(file, 'utf8'))).toEqual({ model: 'legacy-original' });
    expect(existsSync(legacy)).toBe(false);
  });

  it('removes only the selected manifest, not a disjoint v2 legacy-location backup', async () => {
    const { writeBackup, getBackupPath } = await import('./store.js');
    const cwd = fixture.project;
    const selected = join(cwd, 'selected.toml');
    const other = join(fixture.root, 'other.toml');
    await writeFile(selected, 'model = "patched"\n');
    await writeFile(other, 'model = "other"\n');
    // A migrated installation can already contain both locations. Create the
    // scoped one first because normal writeBackup refuses to overwrite legacy.
    await writeBackup('codex', 'project', { cwd, files: [
      { path: selected, format: 'toml', hadFile: false, content: null },
    ] });
    await writeBackup('codex', 'project', { files: [
      { path: other, format: 'toml', hadFile: true, content: { model: 'prior' } },
    ] });
    const legacy = getBackupPath('codex', 'project');
    const before = await snapshot([other, legacy]);
    expect((await restore(entry, cwd)).ok).toBe(true);
    expect(existsSync(selected)).toBe(false);
    expect(existsSync(getBackupPath('codex', 'project', cwd))).toBe(false);
    expect(await snapshot([other, legacy])).toEqual(before);
  });
});

it('rechecks the reservation created while manual restore waits on the operation lock', async () => {
  const { writeBackup, getBackupPath } = await import('./store.js');
  const { withConfigOperation } = await import('./config-operation.js');
  const a = fixture.project;
  const b = join(fixture.root, 'late-owner');
  await mkdir(b);
  const shared = join(a, 'shared.toml');
  await writeFile(shared, 'model = "running"\n');
  await writeBackup('codex', 'project', { cwd: a, files: [
    { path: shared, format: 'toml', hadFile: false, content: null },
  ] });
  let pending!: ReturnType<typeof restore>;
  let before: Awaited<ReturnType<typeof snapshot>> = [];
  const files = [shared, getBackupPath('codex', 'project', a), getBackupPath('codex', 'project', b)];
  await withConfigOperation(async () => {
    let settled = false;
    pending = restore('TUI', a).finally(() => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 350));
    expect(settled).toBe(false);
    await writeBackup('codex', 'project', { cwd: b, pid: process.ppid, files: [
      { path: shared, format: 'toml', hadFile: true, content: { model: 'original' } },
    ] });
    before = await snapshot(files);
  });
  const result = await pending;
  expect(result.ok).toBe(false);
  expect(result.message).toContain('shared config file');
  expect(await snapshot(files)).toEqual(before);
});
