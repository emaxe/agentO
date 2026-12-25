import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIsolatedEnvironment } from '../test-utils/isolated-environment.js';
import { canonicalWorkspace } from './workspace.js';
import type { LastLaunch } from './ui-state.js';

let fixture: ReturnType<typeof createIsolatedEnvironment>;
let other: string;
/**
 * Workspace keys are what production stores, so compare against the same
 * canonical form. On win32 the fixture path can keep an 8.3 short name
 * (`RUNNER~1`) while `canonicalWorkspace` expands it through the native
 * realpath call, and the two would never match.
 */
let projectWorkspace: string;
let otherWorkspace: string;
const ref = (profileId: string): LastLaunch => ({
  profileId,
  agentId: 'claude-code',
  mode: 'child',
  scope: 'project',
});
beforeEach(async () => {
  fixture = createIsolatedEnvironment();
  other = join(fixture.root, 'other');
  // Distinct Git workspaces must stay distinct even when the inherited TMPDIR
  // is nested in the caller's own repository.
  await mkdir(join(fixture.project, '.git', 'info'), { recursive: true });
  await mkdir(join(other, '.git', 'info'), { recursive: true });
  projectWorkspace = canonicalWorkspace(fixture.project);
  otherWorkspace = canonicalWorkspace(other);
  vi.resetModules();
});
afterEach(() => {
  fixture.dispose();
});

describe('UI state concurrent mutations', () => {
  it('preserves a pin and a recent confirmation from different workspaces', async () => {
    const { setWorkspacePin, writeLastLaunch, readUiState } = await import('./ui-state.js');
    await Promise.all([
      setWorkspacePin(fixture.project, ref('pin'), true),
      writeLastLaunch(ref('recent'), 'a'.repeat(64), { cwd: other }),
    ]);
    const state = await readUiState();
    expect(state.workspaceHistory?.entries).toHaveLength(2);
    expect(
      state.workspaceHistory?.entries.find((e) => e.workspace === projectWorkspace)?.pins,
    ).toEqual([ref('pin')]);
    expect(
      state.workspaceHistory?.entries.find((e) => e.workspace === otherWorkspace)?.recent,
    ).toEqual([ref('recent')]);
  });

  it('preserves pins and deduplicated recent entries in the same workspace', async () => {
    const { setWorkspacePin, writeLastLaunch, readUiState } = await import('./ui-state.js');
    const cwd = fixture.project;
    await Promise.all([
      setWorkspacePin(cwd, ref('p1'), true),
      setWorkspacePin(cwd, ref('p2'), true),
      writeLastLaunch(ref('r1'), undefined, { cwd }),
      writeLastLaunch(ref('r2'), undefined, { cwd }),
      writeLastLaunch(ref('r1'), undefined, { cwd }),
    ]);
    const entry = (await readUiState()).workspaceHistory?.entries[0];
    expect(entry?.pins.map((r) => r.profileId).sort()).toEqual(['p1', 'p2']);
    expect(entry?.recent.map((r) => r.profileId).sort()).toEqual(['r1', 'r2']);
  });
});

async function acrossProcesses(first: string, second: string) {
  const module = JSON.stringify(pathToFileURL(resolve('dist/src/config/ui-state.js')).href);
  const start = (action: string) => {
    const proc = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        'import * as state from ' +
          module +
          ';process.stdout.write("ready");await new Promise(r=>process.stdin.once("data",r));' +
          action,
      ],
      { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let errorText = '';
    proc.stderr.on('data', (data) => (errorText += data));
    const ready = new Promise<void>((done, reject) => {
      proc.stdout.once('data', () => done());
      proc.once('error', reject);
      proc.once('exit', () => reject(new Error('premature child exit')));
    });
    const completed = new Promise<void>((done, reject) => {
      const timer = setTimeout(() => proc.kill('SIGKILL'), 10000);
      proc.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.once('close', (code) => {
        clearTimeout(timer);
        if (code === 0) done();
        else reject(new Error('child ' + code + ': ' + errorText));
      });
    });
    void completed.catch(() => {});
    return { ready, completed, go: () => proc.stdin.end('go'), kill: () => proc.kill() };
  };
  const a = start(first),
    b = start(second);
  try {
    await Promise.all([a.ready, b.ready]);
    a.go();
    b.go();
    await Promise.all([a.completed, b.completed]);
  } finally {
    a.kill();
    b.kill();
    await Promise.allSettled([a.completed, b.completed]);
  }
}

it('retains separate and shared workspace mutations from two real processes', async () => {
  const quote = JSON.stringify;
  const { readUiState } = await import('./ui-state.js');
  await acrossProcesses(
    'await state.setWorkspacePin(' + quote(fixture.project) + ',' + quote(ref('pin1')) + ',true);',
    'await state.writeLastLaunch(' +
      quote(ref('recent1')) +
      ',' +
      quote('b'.repeat(64)) +
      ',{cwd:' +
      quote(other) +
      '});',
  );
  await acrossProcesses(
    'await state.setWorkspacePin(' + quote(fixture.project) + ',' + quote(ref('pin2')) + ',true);',
    'await state.writeLastLaunch(' +
      quote(ref('recent2')) +
      ',' +
      quote('c'.repeat(64)) +
      ',{cwd:' +
      quote(fixture.project) +
      '});',
  );
  const state = await readUiState();
  const entry = state.workspaceHistory?.entries.find((e) => e.workspace === projectWorkspace);
  expect(entry?.pins.map((p) => p.profileId).sort()).toEqual(['pin1', 'pin2']);
  expect(entry?.recent).toEqual([ref('recent2')]);
  expect(entry?.confirmed?.fingerprint).toBe('c'.repeat(64));
  expect(
    state.workspaceHistory?.entries.find((e) => e.workspace === otherWorkspace)?.recent,
  ).toEqual([ref('recent1')]);
});

it('filters untrusted extra values on write, not just on subsequent read', async () => {
  const { writeLastLaunch, setWorkspacePin } = await import('./ui-state.js');
  const unsafe = {
    ...ref('safe'),
    apiKey: 'SECRET_MARKER_06',
    env: { API_KEY: 'SECRET_MARKER_06' },
  };
  await writeLastLaunch(unsafe, 'd'.repeat(64), { cwd: fixture.project });
  await setWorkspacePin(fixture.project, unsafe, true);
  expect(await readFile(join(fixture.home, '.agento', 'ui-state.json'), 'utf8')).not.toContain(
    'SECRET_MARKER_06',
  );
});
