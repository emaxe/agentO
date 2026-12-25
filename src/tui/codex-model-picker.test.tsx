import React from 'react';
import { mkdtemp, rm } from 'node:fs/promises';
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

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => homeDir) };
});

async function poll(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  what: string,
  timeoutMs = 4000,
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

const providerId = '00000000-0000-0000-0000-000000000001';
const profileId = '00000000-0000-0000-0000-000000000002';

beforeEach(async () => {
  vi.resetModules();
  homeDir = await mkdtemp(join(tmpdir(), 'agento-codex-picker-'));
  prepareChildMock.mockReset();
  prepareChildMock.mockResolvedValue({
    execReq: { command: 'codex', args: ['-p', 'default'], env: {} },
    cleanup: vi.fn(),
    warnings: [],
  });
  const { writeConfig } = await import('../config/store.js');
  await writeConfig({
    providers: [
      {
        id: providerId,
        name: 'Acme',
        type: 'openai-compatible',
        apiKey: 'sk-test-secret',
        baseUrl: 'https://api.example.test/v1',
        models: ['m1', 'm2'].map((name) => ({
          name,
          capabilities: { image: true, video: false, audio: false },
        })),
      },
    ],
    profiles: [
      {
        id: profileId,
        name: 'work',
        models: [
          { providerId, model: 'm1' },
          { providerId, model: 'm2' },
        ],
        modelSettings: { version: 1, defaultModel: 'm1' },
      },
    ],
    settings: {
      defaultLaunchMode: 'child',
      defaultConfigScope: 'project',
      mergeAgentConfigs: true,
    },
  });
  const { writeLastLaunch } = await import('../config/ui-state.js');
  await writeLastLaunch({
    profileId,
    agentId: 'codex',
    mode: 'child',
    scope: 'project',
  });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await rm(homeDir, { recursive: true, force: true });
});

describe('Codex launch model picker', () => {
  it('rejects a stale profile editor in the launch wizard and reloads on cancel', async () => {
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const { listProfiles, updateProfile } = await import('../profiles/profile-manager.js');
    const ui = render(<LaunchAgent onBack={() => {}} agentStatusCache={await installedCache()} />);
    try {
      await poll(ui.lastFrame, (frame) => frame.includes('Profile: work'), 'profile selected');
      await settle();
      ui.stdin.write('\r');
      await poll(ui.lastFrame, (frame) => frame.includes('▶ Codex CLI'), 'codex highlighted');
      await settle();
      ui.stdin.write('e');
      await poll(ui.lastFrame, (frame) => frame.includes('Edit Profile'), 'editor open');
      const current = (await listProfiles())[0]!;
      const updated = await updateProfile(current.id, {
        modelSettings: { version: 1, defaultModel: 'm2' },
      });
      await settle();
      ui.stdin.write('\t');
      await settle();
      ui.stdin.write('s');
      await settle();
      ui.stdin.write('s');
      await poll(
        ui.lastFrame,
        (frame) => frame.includes('changed') && frame.includes('reopen'),
        'conflict visible',
      );
      expect(await listProfiles()).toEqual([updated]);
      await settle();
      ui.stdin.write('\u001b');
      await poll(
        ui.lastFrame,
        (frame) => frame.includes('Codex start model: m2 (profile default)'),
        'fresh default after cancel',
      );
    } finally {
      ui.unmount();
    }
  }, 10000);

  it('uses the selected model in preview, fingerprint metadata, and launch config; repeat returns to default', async () => {
    const onExec = vi.fn();
    const cache = await installedCache();
    const { LaunchAgent } = await import('./screens/LaunchAgent.js');
    const ui = render(<LaunchAgent onBack={() => {}} onExec={onExec} agentStatusCache={cache} />);
    await poll(ui.lastFrame, (frame) => frame.includes('Profile: work'), 'profile selected');
    await settle();
    ui.stdin.write('\r');
    await poll(ui.lastFrame, (frame) => frame.includes('▶ Codex CLI'), 'codex highlighted');
    const agentFrame = await poll(
      ui.lastFrame,
      (frame) => frame.includes('Codex start model: m1 (profile default)'),
      'default fast path shown',
    );
    expect(agentFrame).toContain('c model');

    await settle();
    ui.stdin.write('c');
    const picker = await poll(
      ui.lastFrame,
      (frame) => frame.includes('Codex Start Model'),
      'model picker opens',
    );
    expect(picker).toContain('m1 [profile default]');
    expect(picker).toContain('One-off for this launch');
    await settle();
    ui.stdin.write('\u001B[B');
    await settle();
    ui.stdin.write('\r');
    await poll(
      ui.lastFrame,
      (frame) =>
        frame.includes('Codex start model: m2') && frame.includes('one-off; profile default: m1'),
      'one-off selection shown',
    );

    await settle();
    ui.stdin.write('\r');
    const preview = await poll(
      ui.lastFrame,
      (frame) => frame.includes('Launch Preview') && frame.includes('Model:    m2'),
      'preview shows selected model',
    );
    expect(preview).toContain('Codex CLI');
    expect(prepareChildMock).not.toHaveBeenCalled();

    await settle();
    ui.stdin.write('\r');
    await poll(ui.lastFrame, () => onExec.mock.calls.length > 0, 'launch prepared');
    expect(prepareChildMock).toHaveBeenCalledTimes(1);
    const launchOptions = prepareChildMock.mock.calls[0]?.[0] as {
      profile: {
        modelSettings?: { defaultModel?: string; codex?: { defaultModel?: string } };
      };
    };
    expect(launchOptions.profile.modelSettings?.defaultModel).toBe('m2');
    expect(launchOptions.profile.modelSettings?.codex?.defaultModel).toBe('m2');
    const { getAgentCommand } = await import('../agents/registry.js');
    const codex = getAgentCommand('codex', { dev: true })!;
    expect(
      codex.adapter.buildConfig(launchOptions.profile, [
        {
          id: providerId,
          name: 'Acme',
          type: 'openai-compatible',
          apiKey: 'sk-test-secret',
          baseUrl: 'https://api.example.test/v1',
          models: ['m1', 'm2'].map((name) => ({
            name,
            capabilities: { image: true, video: false, audio: false },
          })),
        },
      ]).model,
    ).toBe('m2');
    const { runPreparedSession } = await import('../launcher/session.js');
    await runPreparedSession(onExec.mock.calls[0]![0], async()=>0);
    const { readUiState } = await import('../config/ui-state.js');
    const state = await readUiState();
    expect(state.workspaceHistory?.entries[0]?.recent[0]).toEqual({
      profileId,
      agentId: 'codex',
      mode: 'child',
      scope: 'project',
    });
    expect(state.workspaceHistory?.entries[0]?.confirmed?.metadata).toBeUndefined();
    expect(state.confirmedLaunch?.metadata).toBeUndefined();
    expect(JSON.stringify(state)).not.toContain('m2');
    expect(state.confirmedLaunch?.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(state)).not.toContain('sk-test-secret');

    ui.unmount();
    prepareChildMock.mockClear();
    onExec.mockClear();
    const repeat = render(
      <LaunchAgent repeatLast onBack={() => {}} onExec={onExec} agentStatusCache={cache} />,
    );
    const repeatPreview = await poll(
      repeat.lastFrame,
      (frame) => frame.includes('Launch Preview') && frame.includes('Model:    m1'),
      'repeat uses stored profile default and requires review',
    );
    expect(repeatPreview).not.toContain('Model:    m2');
    expect(prepareChildMock).not.toHaveBeenCalled();
  }, 15_000);
});
