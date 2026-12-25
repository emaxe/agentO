import React from 'react';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from 'ink-testing-library';

const prepareChildMock = vi.hoisted(() => vi.fn());

vi.mock('../installers/shared.js', async (original) => ({
  ...(await original<typeof import('../installers/shared.js')>()),
  probeVersion: vi.fn(async () => ({ installed: true })),
}));

vi.mock('../launcher/child.js', () => ({
  prepareChild: prepareChildMock,
}));

let homeDir = '';
let rootDir = '';
let originalCwd = '';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => homeDir) };
});

async function poll(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  what: string,
  timeoutMs = 3000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = lastFrame() ?? '';
    if (predicate(frame)) return frame;
    if (Date.now() > deadline) throw new Error(`Never matched: ${what}\n${frame}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

async function installedCache() {
  const { listAgents } = await import('../agents/registry.js');
  return Object.fromEntries(
    listAgents({ dev: true }).map((agent) => [agent.id, { installed: true }]),
  );
}

async function writeBaseConfig() {
  const { writeConfig } = await import('../config/store.js');
  const providerId = '00000000-0000-0000-0000-000000000001';
  const workId = '00000000-0000-0000-0000-000000000002';
  const personalId = '00000000-0000-0000-0000-000000000003';
  await writeConfig({
    providers: [
      {
        id: providerId,
        name: 'Acme',
        type: 'openai-compatible',
        apiKey: 'sk-test-secret',
        baseUrl: 'https://api.example.test/v1',
        models: [{ name: 'm1', capabilities: { image: true, video: false, audio: false } }],
      },
    ],
    profiles: [
      { id: workId, name: 'work', models: [{ providerId, model: 'm1' }] },
      { id: personalId, name: 'personal', models: [{ providerId, model: 'm1' }] },
    ],
    settings: {
      defaultLaunchMode: 'child',
      defaultConfigScope: 'project',
      mergeAgentConfigs: true,
    },
  });
  return { providerId, workId, personalId };
}

async function makeRepo(name: string): Promise<{ repo: string; nested: string }> {
  const repo = join(rootDir, name);
  const nested = join(repo, 'packages', 'app');
  await mkdir(join(repo, '.git'), { recursive: true });
  await mkdir(nested, { recursive: true });
  return { repo: await realpath(repo), nested: await realpath(nested) };
}

beforeEach(async () => {
  vi.resetModules();
  originalCwd = process.cwd();
  homeDir = await mkdtemp(join(tmpdir(), 'agento-quick-home-'));
  rootDir = await mkdtemp(join(tmpdir(), 'agento-quick-workspace-'));
  prepareChildMock.mockReset();
  prepareChildMock.mockResolvedValue({
    execReq: { command: 'fake-agent', args: [], env: {} },
    cleanup: vi.fn(),
  });
});

afterEach(async () => {
  cleanup();
  process.chdir(originalCwd);
  vi.restoreAllMocks();
  await rm(homeDir, { recursive: true, force: true });
  await rm(rootDir, { recursive: true, force: true });
});

describe('workspace quick launches', () => {
  it('shows recent runs for the current workspace and pins/unpins with p', async () => {
    const { workId } = await writeBaseConfig();
    const { repo, nested } = await makeRepo('repo-a');
    process.chdir(nested);
    const { writeLastLaunch, readUiState } = await import('../config/ui-state.js');
    const ref = {
      profileId: workId,
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    await writeLastLaunch(ref, undefined, { cwd: nested });

    const { App } = await import('./App.js');
    const { stdin, lastFrame } = render(<App />);
    const frame = await poll(
      lastFrame,
      (value) => value.includes('Quick launches') && value.includes('work → Claude Code'),
      'quick recent launch shown',
    );
    expect(frame).toContain('· work → Claude Code (child, project)');
    await settle();
    stdin.write('\t');
    await poll(lastFrame, (value) => value.includes('p pin/unpin'), 'quick focus hint');
    await settle();

    stdin.write('p');
    await poll(
      lastFrame,
      (value) => value.includes('★ work → Claude Code'),
      'pin reflected on menu',
    );
    expect((await readUiState()).workspaceHistory?.entries[0]?.pins).toEqual([ref]);

    stdin.write('p');
    await poll(
      lastFrame,
      (value) => value.includes('· work → Claude Code'),
      'unpin reflected on menu',
    );
    expect((await readUiState()).workspaceHistory?.entries[0]?.pins).toEqual([]);
    expect(repo).toBeTruthy();
  });

  it('routes a pinned quick launch through preview/transaction using current cwd and stored scope', async () => {
    const { workId } = await writeBaseConfig();
    const { nested } = await makeRepo('repo-a');
    process.chdir(nested);
    const { writeLastLaunch, readUiState, setWorkspacePin } = await import('../config/ui-state.js');
    const ref = {
      profileId: workId,
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'global' as const,
    };
    await writeLastLaunch(ref, undefined, { cwd: nested });
    await setWorkspacePin(nested, ref, true);
    const onExec = vi.fn();
    const cache = await installedCache();
    const { App } = await import('./App.js');
    const { stdin, lastFrame } = render(<App onExec={onExec} agentStatusCache={cache} />);
    await poll(
      lastFrame,
      (frame) => frame.includes('Quick launches') && frame.includes('★ work → Claude Code'),
      'pinned quick launch shown',
    );
    await settle();
    stdin.write('\t');
    await poll(lastFrame, (frame) => frame.includes('p pin/unpin'), 'quick focus');
    await settle();
    stdin.write('\r');
    const preview = await poll(
      lastFrame,
      (frame) => frame.includes('Launch Preview') && frame.includes('scop'),
      'quick launch opens preview',
    );
    expect(prepareChildMock).not.toHaveBeenCalled();
    expect(preview).toContain('Scope:    global');
    await settle();
    stdin.write('\r');
    await poll(
      lastFrame,
      () => onExec.mock.calls.length > 0,
      'quick launch executes after preview confirmation',
    );
    expect(prepareChildMock).toHaveBeenCalledTimes(1);
    expect(prepareChildMock.mock.calls[0]?.[0]).toMatchObject({
      cwd: nested,
      scope: 'global',
    });
    const { runPreparedSession } = await import('../launcher/session.js');
    await runPreparedSession(onExec.mock.calls[0]![0],async()=>0);
    const state = await readUiState();
    const entry = state.workspaceHistory?.entries[0];
    expect(entry?.pins).toEqual([ref]);
    expect(entry?.recent[0]).toEqual(ref);
    expect(entry?.confirmed?.metadata).toMatchObject({
      cwd: nested,
      scope: 'global',
      profileName: 'work',
    });
    const raw = await readFile(join(homeDir, '.agento', 'ui-state.json'), 'utf-8');
    expect(raw).not.toContain('sk-test-secret');
  });

  it('separates workspaces and requires review for fallback r from another repository', async () => {
    const { workId } = await writeBaseConfig();
    const repoA = await makeRepo('repo-a');
    const repoB = await makeRepo('repo-b');
    process.chdir(repoA.repo);
    const { writeLastLaunch, readUiState } = await import('../config/ui-state.js');
    const ref = {
      profileId: workId,
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    await writeLastLaunch(ref, 'a'.repeat(64), { cwd: repoA.repo });

    process.chdir(repoB.repo);
    const cache = await installedCache();
    const onExec = vi.fn();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const ui = render(
      <LaunchAgent repeatLast onBack={vi.fn()} onExec={onExec} agentStatusCache={cache} />,
    );
    const preview = await poll(
      ui.lastFrame,
      (frame) => frame.includes('Launch Preview') && frame.includes('Enter launch'),
      'fallback repeat opens review',
    );
    expect(prepareChildMock).not.toHaveBeenCalled();
    expect(onExec).not.toHaveBeenCalled();
    expect(preview).toContain('Configuration changed; review is required.');
    expect(preview).toContain('Directory:');
    expect(preview.replace(/\s+/g, '')).toContain(repoB.repo.replace(/\s+/g, '').slice(-12));
    await settle();
    ui.stdin.write('\r');
    await poll(ui.lastFrame, () => onExec.mock.calls.length > 0, 'reviewed fallback launch ran');
    expect(prepareChildMock.mock.calls[0]?.[0]).toMatchObject({ cwd: repoB.repo });
    const { runPreparedSession } = await import('../launcher/session.js');
    await runPreparedSession(onExec.mock.calls[0]![0],async()=>0);
    const state = await readUiState();
    expect(state.workspaceHistory?.entries.map((entry) => entry.workspace)).toEqual(
      expect.arrayContaining([repoA.repo, repoB.repo]),
    );
    expect(onExec).toHaveBeenCalledTimes(1);
  });

  it('requires review when the exact cwd changes inside the same Git workspace', async () => {
    const { workId, providerId } = await writeBaseConfig();
    const repoA = await makeRepo('repo-a');
    process.chdir(repoA.repo);
    const { getAgent } = await import('../agents/registry.js');
    const { describeLaunch } = await import('../launcher/preview.js');
    const { launchFingerprint } = await import('./launch-confirmation.js');
    const { buildLaunchMetadata } = await import('./preview-summary.js');
    const { writeLastLaunch } = await import('../config/ui-state.js');
    const { readConfig } = await import('../config/store.js');
    const config = await readConfig();
    const profile = config.profiles[0]!;
    const options = {
      adapter: getAgent('claude-code')!.adapter,
      agentLabel: 'Claude Code',
      profile,
      providers: config.providers,
      mode: 'child' as const,
      scope: 'project' as const,
      cwd: repoA.repo,
    };
    const preview = await describeLaunch(options);
    const ref = {
      profileId: workId,
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    await writeLastLaunch(ref, launchFingerprint(options, preview, true), {
      cwd: repoA.repo,
      metadata: buildLaunchMetadata(options, preview, true),
    });
    expect(providerId).toBeTruthy();

    process.chdir(repoA.nested);
    const cache = await installedCache();
    const onExec = vi.fn();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const ui = render(
      <LaunchAgent repeatLast onBack={vi.fn()} onExec={onExec} agentStatusCache={cache} />,
    );
    const frame = await poll(
      ui.lastFrame,
      (value) => value.includes('Launch Preview') && value.includes('Enter launch'),
      'nested cwd opens review',
    );
    expect(prepareChildMock).not.toHaveBeenCalled();
    expect(frame).toContain('Directory:');
    expect(frame.replace(/\s+/g, '')).toContain(repoA.nested.replace(/\s+/g, '').slice(-12));
    await settle();
    ui.stdin.write('\r');
    await poll(ui.lastFrame, () => onExec.mock.calls.length > 0, 'nested cwd launch runs');
    expect(prepareChildMock.mock.calls[0]?.[0]).toMatchObject({ cwd: repoA.nested });
  });

  it('requires review for changed profile and scope and blocks removed/incompatible targets', async () => {
    const { workId, personalId } = await writeBaseConfig();
    const repoA = await makeRepo('repo-a');
    process.chdir(repoA.repo);
    const { getAgent } = await import('../agents/registry.js');
    const { describeLaunch } = await import('../launcher/preview.js');
    const { launchFingerprint } = await import('./launch-confirmation.js');
    const { buildLaunchMetadata } = await import('./preview-summary.js');
    const { writeLastLaunch } = await import('../config/ui-state.js');
    const { readConfig, writeConfig } = await import('../config/store.js');
    const config = await readConfig();
    const profile = config.profiles[0]!;
    const options = {
      adapter: getAgent('claude-code')!.adapter,
      agentLabel: 'Claude Code',
      profile,
      providers: config.providers,
      mode: 'child' as const,
      scope: 'project' as const,
      cwd: repoA.repo,
    };
    const preview = await describeLaunch(options);
    await writeLastLaunch(
      { profileId: workId, agentId: 'claude-code', mode: 'child', scope: 'project' },
      launchFingerprint(options, preview, true),
      { cwd: repoA.repo, metadata: buildLaunchMetadata(options, preview, true) },
    );

    const cache = await installedCache();
    const onExec = vi.fn();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const changed = render(
      <LaunchAgent
        initialLaunch={{
          profileId: personalId,
          agentId: 'claude-code',
          mode: 'child',
          scope: 'global',
        }}
        onBack={vi.fn()}
        onExec={onExec}
        agentStatusCache={cache}
      />,
    );
    const frame = await poll(
      changed.lastFrame,
      (value) => value.includes('Launch Preview') && value.includes('Enter launch'),
      'changed profile/scope opens review',
    );
    expect(frame).toContain('Profile: work → personal');
    expect(frame).toContain('Scope: project → global');
    expect(prepareChildMock).not.toHaveBeenCalled();
    changed.unmount();

    config.profiles = config.profiles.filter((item) => item.id !== personalId);
    await writeConfig(config);
    const stale = render(
      <LaunchAgent
        initialLaunch={{
          profileId: personalId,
          agentId: 'claude-code',
          mode: 'child',
          scope: 'project',
        }}
        onBack={vi.fn()}
        onExec={onExec}
        agentStatusCache={cache}
      />,
    );
    await poll(stale.lastFrame, (value) => value.includes('Launch unavailable'), 'stale error');
    expect(prepareChildMock).not.toHaveBeenCalled();
    stale.unmount();

    config.providers[0] = { ...config.providers[0]!, type: 'anthropic-compatible' };
    await writeConfig(config);
    const incompatible = render(
      <LaunchAgent
        initialLaunch={{
          profileId: workId,
          agentId: 'qwen',
          mode: 'child',
          scope: 'project',
        }}
        onBack={vi.fn()}
        onExec={onExec}
        agentStatusCache={cache}
      />,
    );
    await poll(
      incompatible.lastFrame,
      (value) => value.includes('Launch unavailable'),
      'incompatible error',
    );
    expect(prepareChildMock).not.toHaveBeenCalled();
    expect(onExec).not.toHaveBeenCalled();
  });

  it('does not record previews or failed preparation as recent launches', async () => {
    const { workId } = await writeBaseConfig();
    const repoA = await makeRepo('repo-a');
    process.chdir(repoA.repo);
    const { readUiState } = await import('../config/ui-state.js');
    const cache = await installedCache();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const ref = {
      profileId: workId,
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };

    const previewOnly = render(
      <LaunchAgent
        initialLaunch={ref}
        onBack={vi.fn()}
        onExec={vi.fn()}
        agentStatusCache={cache}
      />,
    );
    await poll(
      previewOnly.lastFrame,
      (value) => value.includes('Launch Preview') && value.includes('Enter launch'),
      'preview shown',
    );
    expect((await readUiState()).workspaceHistory).toBeUndefined();
    previewOnly.unmount();

    prepareChildMock.mockRejectedValueOnce(new Error('prepare failed'));
    const failed = render(
      <LaunchAgent
        initialLaunch={ref}
        onBack={vi.fn()}
        onExec={vi.fn()}
        agentStatusCache={cache}
      />,
    );
    await poll(
      failed.lastFrame,
      (value) => value.includes('Launch Preview') && value.includes('Enter launch'),
      'preview shown again',
    );
    await settle();
    failed.stdin.write('\r');
    await poll(failed.lastFrame, (value) => value.includes('prepare failed'), 'failure shown');
    expect((await readUiState()).workspaceHistory).toBeUndefined();
  });

  it('hands a prepared cleanup hook to the caller even when the UI cache cannot be written', async () => {
    const { workId } = await writeBaseConfig();
    const repo = await makeRepo('cache-failure');
    process.chdir(repo.repo);
    const state = await import('../config/ui-state.js');
    vi.spyOn(state, 'writeLastLaunch').mockRejectedValueOnce(new Error('fixture cache error'));
    const cleanupHook = vi.fn().mockResolvedValue(undefined);
    prepareChildMock.mockResolvedValueOnce({
      execReq: { command: 'fake-agent', args: [], env: {} },
      cleanup: cleanupHook,
    });
    const onExec = vi.fn();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const ui = render(
      <LaunchAgent
        initialLaunch={{
          profileId: workId,
          agentId: 'claude-code',
          mode: 'child',
          scope: 'project',
        }}
        onBack={vi.fn()}
        onExec={onExec}
        agentStatusCache={await installedCache()}
      />,
    );
    await poll(
      ui.lastFrame,
      (f) => f.includes('Launch Preview') && f.includes('Enter launch'),
      'review',
    );
    await settle();
    ui.stdin.write('\r');
    await poll(ui.lastFrame, () => onExec.mock.calls.length > 0, 'handoff despite cache failure');
    const { runTuiLoop } = await import('./run-loop.js');
    await runTuiLoop({
      startTui: vi.fn().mockResolvedValueOnce(onExec.mock.calls[0][0]).mockResolvedValueOnce(null),
      spawnAgent: vi.fn().mockResolvedValue(0),
    });
    expect(cleanupHook).toHaveBeenCalledOnce();
  });

  it('cleans a late prepared session after unmount and ignores a second Enter', async () => {
    const { workId } = await writeBaseConfig();
    const repo = await makeRepo('late-prepare');
    process.chdir(repo.repo);
    const cleanupHook = vi.fn().mockResolvedValue(undefined);
    let finish!: (value: unknown) => void;
    prepareChildMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const onExec = vi.fn();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const ui = render(<LaunchAgent initialLaunch={{ profileId: workId, agentId: 'claude-code', mode: 'child', scope: 'project' }} onBack={vi.fn()} onExec={onExec} agentStatusCache={await installedCache()} />);
    await poll(ui.lastFrame, f => f.includes('Launch Preview') && f.includes('Enter launch'), 'review');
    await settle();
    ui.stdin.write('\r'); ui.stdin.write('\r');
    await vi.waitFor(() => expect(prepareChildMock).toHaveBeenCalledOnce());
    ui.unmount();
    finish({ execReq: { command: 'fake-agent', args: [], env: {} }, cleanup: cleanupHook });
    await vi.waitFor(() => expect(cleanupHook).toHaveBeenCalledOnce());
    expect(onExec).not.toHaveBeenCalled();
  });

  it('opens preview with v from a quick launch even when its confirmation matches', async () => {
    const { workId, providerId } = await writeBaseConfig();
    const repoA = await makeRepo('repo-a');
    process.chdir(repoA.repo);
    const { getAgent } = await import('../agents/registry.js');
    const { describeLaunch } = await import('../launcher/preview.js');
    const { launchFingerprint } = await import('./launch-confirmation.js');
    const { buildLaunchMetadata } = await import('./preview-summary.js');
    const { writeLastLaunch, setWorkspacePin } = await import('../config/ui-state.js');
    const { readConfig } = await import('../config/store.js');
    const config = await readConfig();
    const profile = config.profiles[0]!;
    const options = {
      adapter: getAgent('claude-code')!.adapter,
      agentLabel: 'Claude Code',
      profile,
      providers: config.providers,
      mode: 'child' as const,
      scope: 'project' as const,
      cwd: repoA.repo,
    };
    const preview = await describeLaunch(options);
    const ref = {
      profileId: workId,
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    await writeLastLaunch(ref, launchFingerprint(options, preview, true), {
      cwd: repoA.repo,
      metadata: buildLaunchMetadata(options, preview, true),
    });
    await setWorkspacePin(repoA.repo, ref, true);
    expect(providerId).toBeTruthy();
    const onExec = vi.fn();
    const cache = await installedCache();
    const { App } = await import('./App.js');
    const { stdin, lastFrame } = render(<App onExec={onExec} agentStatusCache={cache} />);
    await poll(
      lastFrame,
      (frame) => frame.includes('Quick launches') && frame.includes('★ work → Claude Code'),
      'pinned quick launch shown',
    );
    await settle();
    stdin.write('\t');
    await poll(lastFrame, (frame) => frame.includes('p pin/unpin'), 'quick focus');
    await settle();
    stdin.write('v');
    await poll(
      lastFrame,
      (frame) => frame.includes('Launch Preview') && frame.includes('Enter launch'),
      'v opens preview despite matching confirmation',
    );
    expect(prepareChildMock).not.toHaveBeenCalled();
    expect(onExec).not.toHaveBeenCalled();
    await settle();
    stdin.write('\r');
    await poll(lastFrame, () => onExec.mock.calls.length > 0, 'preview confirmation executes');
    expect(prepareChildMock).toHaveBeenCalledTimes(1);
  });

  it('toggles technical details in preview while keeping summary and warnings visible', async () => {
    const { workId } = await writeBaseConfig();
    const repoA = await makeRepo('repo-a');
    process.chdir(repoA.repo);
    const cache = await installedCache();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const ui = render(
      <LaunchAgent
        initialLaunch={{
          profileId: workId,
          agentId: 'claude-code',
          mode: 'child',
          scope: 'project',
        }}
        onBack={vi.fn()}
        onExec={vi.fn()}
        agentStatusCache={cache}
      />,
    );
    const frame = await poll(
      ui.lastFrame,
      (value) =>
        value.includes('Launch Preview') &&
        value.includes('Technical details hidden') &&
        value.includes('Enter launch'),
      'preview summary',
    );
    expect(frame).toContain("What's changed");
    expect(frame).toContain('Where:');
    expect(frame).toContain('After exit:');
    expect(frame).toContain('Warning:');
    expect(frame).toContain('Agent:    Claude Code');
    await settle();
    ui.stdin.write('d');
    const expanded = await poll(ui.lastFrame, value => value.includes('Technical details') && !value.includes('Technical details hidden'), 'details expanded');
    expect(expanded).toContain('Files:');

    await settle();
    ui.stdin.write('d');
    await poll(
      ui.lastFrame,
      (value) => value.includes('Technical details hidden') && value.includes('Agent:    Claude Code'),
      'details collapsed again',
    );
  });
});
