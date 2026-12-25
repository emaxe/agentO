import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

let testDir = '';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => testDir) };
});

beforeEach(async () => {
  vi.resetModules();
  const { tmpdir } = await vi.importActual<typeof import('node:os')>('node:os');
  testDir = await mkdtemp(join(tmpdir(), 'agento-ui-state-'));
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

async function getState() {
  return import('./ui-state.js');
}

describe('ui state', () => {
  it('returns an empty state when the file does not exist', async () => {
    const { readUiState } = await getState();
    expect(await readUiState()).toEqual({});
  });

  it('round-trips the last launch', async () => {
    const { readUiState, writeLastLaunch } = await getState();
    await writeLastLaunch({
      profileId: '00000000-0000-0000-0000-000000000002',
      agentId: 'claude-code',
      mode: 'child',
      scope: 'global',
    });

    expect(await readUiState()).toEqual({
      lastLaunch: {
        profileId: '00000000-0000-0000-0000-000000000002',
        agentId: 'claude-code',
        mode: 'child',
        scope: 'global',
      },
    });

    const raw = JSON.parse(
      await readFile(join(testDir, '.agento', 'ui-state.json'), 'utf-8'),
    ) as unknown;
    expect(raw).toMatchObject({ lastLaunch: { agentId: 'claude-code' } });
  });

  it('ignores malformed or unknown data', async () => {
    const { readUiState } = await getState();
    await mkdir(join(testDir, '.agento'), { recursive: true });
    const path = join(testDir, '.agento', 'ui-state.json');

    await writeFile(path, '{not json', 'utf-8');
    expect(await readUiState()).toEqual({});

    await writeFile(path, JSON.stringify({ lastLaunch: { agentId: 'nope' } }), 'utf-8');
    expect(await readUiState()).toEqual({});
  });
  it('migrates legacy lastLaunch/confirmedLaunch without introducing workspace data', async () => {
    const { parseUiState } = await getState();
    const lastLaunch = {
      profileId: 'p',
      agentId: 'copilot' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    const fingerprint = 'a'.repeat(64);
    const parsed = parseUiState({
      lastLaunch,
      confirmedLaunch: { version: 1, fingerprint },
      unknownFutureField: true,
    });
    expect(parsed).toEqual({ lastLaunch, confirmedLaunch: { version: 1, fingerprint } });
    expect(parsed.workspaceHistory).toBeUndefined();
  });

  it('records bounded workspace recent runs and pins with safe metadata', async () => {
    const { readUiState, setWorkspacePin, writeLastLaunch } = await getState();
    const repo = join(testDir, 'repo');
    const cwd = join(repo, 'nested');
    await mkdir(join(repo, '.git'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    const workspace = await realpath(repo);
    const fingerprint = 'b'.repeat(64);
    const metadata = {
      workspace,
      profileId: 'p1',
      profileName: 'work',
      agentId: 'claude-code' as const,
      agentLabel: 'Claude Code',
      model: 'm1',
      providerName: 'Acme',
      mode: 'child' as const,
      scope: 'project' as const,
      cwd,
      envOnly: false,
      files: [{ path: join(cwd, '.claude', 'settings.json'), action: 'create' as const }],
      envKeys: ['ANTHROPIC_AUTH_TOKEN'],
      mergeEnabled: true,
    };
    const first = { profileId: 'p1', agentId: 'claude-code' as const, mode: 'child' as const, scope: 'project' as const };
    await writeLastLaunch(first, fingerprint, { cwd, metadata });
    const afterFirst = await readUiState();
    const firstEntry = afterFirst.workspaceHistory?.entries.find(
      (item) => item.workspace === workspace,
    );
    expect(firstEntry?.confirmed?.metadata).toMatchObject({
      workspace,
      profileName: 'work',
      envKeys: ['ANTHROPIC_AUTH_TOKEN'],
    });
    const raw = await readFile(join(testDir, '.agento', 'ui-state.json'), 'utf-8');
    expect(raw).toContain('ANTHROPIC_AUTH_TOKEN');
    expect(raw).not.toContain('sk-');
    for (let i = 0; i < 10; i++) {
      await writeLastLaunch(
        { profileId: `p${i + 2}`, agentId: 'codex', mode: 'independent', scope: 'global' },
        `${i}`.repeat(64),
        { cwd },
      );
    }
    const pinned = await setWorkspacePin(cwd, first, true);
    expect(pinned.workspaceHistory?.version).toBe(1);
    const entry = pinned.workspaceHistory?.entries.find((item) => item.workspace === workspace);
    expect(entry?.recent.length).toBeLessThanOrEqual(8);
    expect(entry?.pins).toEqual([first]);
  });

  it('caps pins at three and unpins by profile+agent combination', async () => {
    const { setWorkspacePin } = await getState();
    const cwd = join(testDir, 'repo');
    const refs = [1, 2, 3, 4].map((n) => ({
      profileId: `p${n}`,
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    }));
    let state = await setWorkspacePin(cwd, refs[0]!, true);
    state = await setWorkspacePin(cwd, refs[1]!, true);
    state = await setWorkspacePin(cwd, refs[2]!, true);
    state = await setWorkspacePin(cwd, refs[3]!, true);
    const pins = state.workspaceHistory?.entries[0]?.pins ?? [];
    expect(pins).toHaveLength(3);
    expect(pins.map((p) => p.profileId)).toEqual(['p4', 'p3', 'p2']);

    state = await setWorkspacePin(cwd, { ...refs[2]!, mode: 'independent' }, false);
    expect(state.workspaceHistory?.entries[0]?.pins.map((p) => p.profileId)).toEqual(['p4', 'p2']);
  });

  it('drops malformed workspace history and caps untrusted arrays', async () => {
    const { parseUiState } = await getState();
    expect(
      parseUiState({ workspaceHistory: { version: 99, entries: [{ workspace: 'x', recent: [], pins: [] }] } })
        .workspaceHistory,
    ).toBeUndefined();
    const many = Array.from({ length: 100 }, (_, i) => ({
      profileId: `p${i}`,
      agentId: 'claude-code',
      mode: 'child',
      scope: 'project',
    }));
    const entries = Array.from({ length: 100 }, (_, i) => ({
      workspace: `/ws/${i}`,
      recent: many,
      pins: many,
      confirmed: { version: 1, fingerprint: 'c'.repeat(64), metadata: { secret: 'nope' } },
    }));
    const parsed = parseUiState({
      workspaceHistory: { version: 1, entries },
      confirmedLaunch: { version: 1, fingerprint: 'f'.repeat(64), metadata: { secret: 'nope' } },
    });
    expect(parsed.workspaceHistory?.entries.length).toBeLessThanOrEqual(20);
    expect(parsed.workspaceHistory?.entries[0]?.recent.length).toBeLessThanOrEqual(8);
    expect(parsed.workspaceHistory?.entries[0]?.pins.length).toBeLessThanOrEqual(3);
    // Malformed metadata is dropped, but the valid fingerprint remains usable.
    expect(parsed.confirmedLaunch).toEqual({ version: 1, fingerprint: 'f'.repeat(64) });
    expect(parsed.workspaceHistory?.entries[0]?.confirmed).toEqual({
      version: 1,
      fingerprint: 'c'.repeat(64),
    });
  });

  it('accepts versioned confirmation digests and drops obsolete or malformed confirmations', async () => {
    const { parseUiState, writeLastLaunch, readUiState } = await getState();
    const lastLaunch = {
      profileId: 'p',
      agentId: 'copilot' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    const fingerprint = 'a'.repeat(64);
    await writeLastLaunch(lastLaunch, fingerprint);
    expect((await readUiState()).confirmedLaunch).toEqual({ version: 1, fingerprint });
    expect(
      parseUiState({ lastLaunch, confirmedLaunch: { version: 0, fingerprint } }).confirmedLaunch,
    ).toBeUndefined();
    expect(
      parseUiState({ lastLaunch, confirmedLaunch: { version: 1, fingerprint: 'secret' } })
        .confirmedLaunch,
    ).toBeUndefined();
  });
});

describe('named workspace pins', () => {
  it('names, renames, removes names and rejects stale edits or duplicates', async () => {
    const { setWorkspacePin, nameWorkspacePin, readUiState } = await getState();
    const cwd = join(testDir, 'repo');
    const ref = { profileId: 'one', agentId: 'codex' as const, mode: 'child' as const, scope: 'project' as const };
    const second = { ...ref, profileId: 'two' };
    await setWorkspacePin(cwd, ref, true);
    await setWorkspacePin(cwd, second, true);
    await nameWorkspacePin(cwd, ref, undefined, ' Work ');
    await expect(nameWorkspacePin(cwd, second, undefined, 'work')).rejects.toThrow('already exists');
    await expect(nameWorkspacePin(cwd, ref, undefined, 'other')).rejects.toThrow('changed');
    await nameWorkspacePin(cwd, ref, 'work', 'renamed');
    await expect(setWorkspacePin(cwd, ref, false)).rejects.toThrow('Remove');
    await nameWorkspacePin(cwd, ref, 'renamed', undefined);
    expect((await readUiState()).workspaceHistory?.entries[0]?.pins).toContainEqual(ref);
  });

  it('protects three named pins and a named workspace from eviction', async () => {
    const { setWorkspacePin, nameWorkspacePin, writeLastLaunch, readUiState } = await getState();
    const cwd = join(testDir, 'repo');
    const ref = { profileId: 'one', agentId: 'codex' as const, mode: 'child' as const, scope: 'project' as const };
    for (let i = 0; i < 3; i++) {
      const pin = { ...ref, profileId: String(i) };
      await setWorkspacePin(cwd, pin, true);
      await nameWorkspacePin(cwd, pin, undefined, 'name' + i);
    }
    await expect(setWorkspacePin(cwd, ref, true)).rejects.toThrow('All pins');
    for (let i = 0; i < 22; i++) await writeLastLaunch(ref, undefined, { cwd: join(testDir, 'other' + i) });
    expect((await readUiState()).workspaceHistory?.entries.find(entry => entry.pins.length === 3)?.pins.map(pin => pin.name)).toEqual(['name2', 'name1', 'name0']);
  });
});

it('keeps a workspace preference separate from name and last launch', async () => {
  const { setWorkspacePin, setWorkspacePreference, nameWorkspacePin, readUiState, writeLastLaunch } = await getState();
  const cwd = join(testDir, 'repo');
  const ref = { profileId: 'one', agentId: 'codex' as const, mode: 'child' as const, scope: 'project' as const };
  await setWorkspacePin(cwd, ref, true);
  await setWorkspacePreference(cwd, ref);
  await nameWorkspacePin(cwd, ref, undefined, 'name');
  await writeLastLaunch({ ...ref, profileId: 'two' }, undefined, { cwd });
  expect((await readUiState()).workspaceHistory?.entries[0]?.preferred).toEqual(ref);
  await setWorkspacePreference(cwd);
  expect((await readUiState()).workspaceHistory?.entries[0]?.preferred).toBeUndefined();
});
