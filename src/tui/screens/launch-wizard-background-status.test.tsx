/**
 * Agent install status is stale-while-revalidate: the picker opens immediately
 * with the last verified cache, background checks update rows in place, and
 * Enter validates only the highlighted agent before deciding launch vs install.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { cleanup, render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInstaller, InstallCheckResult } from '../../installers/base.js';

const mocks = vi.hoisted(() => ({
  checks: {} as Record<string, () => Promise<InstallCheckResult>>,
}));

let homeDir = '';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => homeDir) };
});

vi.mock('../../agents/registry.js', async () => {
  const { claudeCodeAdapter } = await import('../../adapters/claude-code.js');
  const makeAgent = (id: 'alpha' | 'beta', label: string) => {
    const installer = {
      agentId: id,
      checkInstalled: () => {
        const check = mocks.checks[id];
        if (!check) return new Promise<InstallCheckResult>(() => {});
        return check();
      },
      checkEnvironment: async () => ({ ok: true, missing: [] }),
      install: async () => ({ success: true }),
      manualInstructions: { commands: ['install'], docsUrl: 'https://example.test' },
    } as unknown as AgentInstaller;
    return {
      id,
      label,
      command: id,
      adapter: claudeCodeAdapter,
      installer,
    };
  };
  const agents = [makeAgent('alpha', 'Alpha'), makeAgent('beta', 'Beta')];
  return {
    listAgents: () => agents,
    getAgent: (id: string) => agents.find((agent) => agent.id === id),
    getAgentCommand: (id: string) => agents.find((agent) => agent.id === id),
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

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
    await new Promise((r) => setTimeout(r, 20));
  }
}

const settle = () => new Promise((r) => setTimeout(r, 80));

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const DELAY = () => new Promise((r) => setTimeout(r, 40));

async function press(stdin: { write: (value: string) => void }, value: string) {
  await settle();
  stdin.write(value);
  await settle();
}

describe('Launch wizard background agent status', () => {
  beforeEach(async () => {
    vi.resetModules();
    cleanup();
    homeDir = await mkdtemp(join(tmpdir(), 'agento-background-status-'));
    for (const key of Object.keys(mocks.checks)) delete mocks.checks[key];
    const { writeConfig } = await import('../../config/store.js');
    const providerId = '00000000-0000-0000-0000-000000000001';
    await writeConfig({
      providers: [
        {
          id: providerId,
          name: 'Acme',
          type: 'openai-compatible',
          apiKey: 'sk-test',
          baseUrl: 'https://api.example.com/v1',
          models: [{ name: 'm1', capabilities: { image: true, video: false, audio: false } }],
        },
      ],
      profiles: [
        {
          id: '00000000-0000-0000-0000-000000000002',
          name: 'work',
          models: [{ providerId, model: 'm1' }],
        },
      ],
      settings: {
        defaultLaunchMode: 'child',
        defaultConfigScope: 'project',
        mergeAgentConfigs: true,
      },
    });
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  async function openAgentStep(
    cache: Record<string, { installed: boolean; version?: string }> | undefined,
  ) {
    const { writeAgentStatusCache } = await import('../../config/store.js');
    if (cache) await writeAgentStatusCache(cache);
    const { LaunchAgent } = await import('./LaunchAgent.js');
    const ui = render(<LaunchAgent onBack={() => {}} agentStatusCache={cache} />);
    await poll(ui.lastFrame, (f) => f.includes('Profile: work'), 'profile step');
    await press(ui.stdin, '\r');
    return ui;
  }

  it('opens immediately with cached statuses and Enter waits only for the selected check', async () => {
    const alpha = deferred<InstallCheckResult>();
    const beta = deferred<InstallCheckResult>();
    const alphaCheck = vi.fn(() => alpha.promise);
    const betaCheck = vi.fn(() => beta.promise);
    mocks.checks.alpha = alphaCheck;
    mocks.checks.beta = betaCheck;

    const ui = await openAgentStep({
      alpha: { installed: true, version: '1.0.0' },
      beta: { installed: false },
    });

    const first = await poll(
      ui.lastFrame,
      (f) => f.includes('Select Agent') && f.includes('Alpha v1.0.0') && f.includes('Beta (not installed)'),
      'picker with cached statuses while checks are pending',
    );
    expect(first).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
    expect(first).not.toContain('Alpha checking');
    expect(first.indexOf('Alpha')).toBeLessThan(first.indexOf('Beta'));
    await waitFor(
      () => alphaCheck.mock.calls.length === 1 && betaCheck.mock.calls.length === 1,
      'background checks started',
    );
    alphaCheck.mockClear();
    betaCheck.mockClear();

    // Enter works while both checks are still pending; pressing twice must not
    // duplicate the selected probe.
    await press(ui.stdin, '\r');
    await press(ui.stdin, '\r');
    expect(alphaCheck).not.toHaveBeenCalled();
    expect(betaCheck).not.toHaveBeenCalled();

    // Only Alpha needs to resolve; Beta's slow check must not gate the launch.
    alpha.resolve({ installed: true, version: '1.0.0' });
    const preview = await poll(
      ui.lastFrame,
      (f) => f.includes('Launch Preview') && f.includes('Agent:    Alpha'),
      'preview opens after selected check only',
    );
    expect(preview).not.toContain('Agent:    Beta');
  }, 15_000);

  it('updates removed and newly available agents in place and persists the results', async () => {
    const alpha = deferred<InstallCheckResult>();
    const beta = deferred<InstallCheckResult>();
    mocks.checks.alpha = () => alpha.promise;
    mocks.checks.beta = () => beta.promise;

    const cache = { alpha: { installed: true, version: '1.0.0' }, beta: { installed: false } };
    const ui = await openAgentStep(cache);
    await poll(
      ui.lastFrame,
      (f) => f.includes('Alpha v1.0.0') && f.includes('Beta (not installed)'),
      'cached statuses shown',
    );

    // Alpha was removed, Beta was installed since the cache was written.
    alpha.resolve({ installed: false, reason: 'not-found' });
    beta.resolve({ installed: true, version: '2.0.0' });
    const updated = await poll(
      ui.lastFrame,
      (f) =>
        f.includes('▶ Alpha (not installed)') &&
        f.includes('Beta v2.0.0'),
      'statuses refreshed in place',
    );
    expect(updated.indexOf('Alpha')).toBeLessThan(updated.indexOf('Beta'));

    const { readAgentStatusCache } = await import('../../config/store.js');
    for (let attempt = 0; ; attempt++) {
      const persisted = await readAgentStatusCache();
      if (
        persisted.alpha?.installed === false &&
        persisted.beta?.installed === true &&
        persisted.beta.version === '2.0.0'
      ) {
        break;
      }
      if (attempt >= 50) throw new Error("Background statuses were not persisted");
      await DELAY();
    }

    // Selecting the freshly installed Beta launches instead of opening install.
    await press(ui.stdin, '\u001B[B');
    await press(ui.stdin, '\r');
    const preview = await poll(
      ui.lastFrame,
      (f) => f.includes('Launch Preview') && f.includes('Agent:    Beta'),
      'stale false flag did not offer install for newly available Beta',
    );
    expect(preview).not.toContain('Install: Beta');
  }, 15_000);

  it('keeps the last verified state on timeout/error and leaves no-cache failures unknown', async () => {
    const alpha = deferred<InstallCheckResult>();
    const beta = deferred<InstallCheckResult>();
    mocks.checks.alpha = () => alpha.promise;
    mocks.checks.beta = () => beta.promise;

    const cache = { beta: { installed: true, version: '1.0.0' } };
    const ui = await openAgentStep(cache);
    await poll(
      ui.lastFrame,
      (f) => f.includes('Alpha (checking...)') && f.includes('Beta v1.0.0'),
      'unknown distinguished from cached installed',
    );
    expect(ui.lastFrame()).not.toContain('Alpha (not installed)');

    alpha.resolve({ installed: false, reason: 'timeout' });
    beta.resolve({ installed: false, reason: 'failed' });
    const frame = await poll(
      ui.lastFrame,
      (f) => f.includes('Alpha (status unknown)') && f.includes('Beta v1.0.0'),
      'probe failures do not overwrite known state or invent missing state',
    );
    expect(frame).not.toContain('Alpha (not installed)');
    expect(frame).not.toContain('Beta (not installed)');

    const { readAgentStatusCache } = await import('../../config/store.js');
    const persisted = await readAgentStatusCache();
    expect(persisted.alpha).toBeUndefined();
    expect(persisted.beta).toEqual({ installed: true, version: '1.0.0' });

    // A failed probe for an unknown agent does not offer an install.
    await press(ui.stdin, '\u001B[B');
    await poll(ui.lastFrame, (f) => f.includes('▶ Alpha (status unknown)'), 'Alpha selected');
    await press(ui.stdin, '\r');
    await poll(
      ui.lastFrame,
      (f) => f.includes('Launch Preview') && f.includes('Agent:    Alpha'),
      'probe failure does not offer install for unknown/failed probe',
    );
  }, 15_000);

  it('treats genuine not-found as missing and opens install', async () => {
    const alpha = deferred<InstallCheckResult>();
    const beta = deferred<InstallCheckResult>();
    mocks.checks.alpha = () => alpha.promise;
    mocks.checks.beta = () => beta.promise;

    const ui = await openAgentStep({
      alpha: { installed: true, version: '1.0.0' },
      beta: { installed: true },
    });
    await poll(ui.lastFrame, (f) => f.includes('Alpha v1.0.0'), 'cached state shown');
    alpha.resolve({ installed: false, reason: 'not-found' });
    beta.resolve({ installed: true });
    await poll(
      ui.lastFrame,
      (f) => f.includes('▶ Alpha (not installed)'),
      'removed agent updated to missing',
    );

    await press(ui.stdin, '\r');
    const install = await poll(
      ui.lastFrame,
      (f) => f.includes('Install: Alpha') && f.includes('Agent is not installed.'),
      'genuine missing opens install instead of launching',
    );
    expect(install).not.toContain('Launch Preview');
  }, 15_000);

  it('shows unknown status for an empty cache without blocking navigation', async () => {
    const alpha = deferred<InstallCheckResult>();
    const beta = deferred<InstallCheckResult>();
    mocks.checks.alpha = () => alpha.promise;
    mocks.checks.beta = () => beta.promise;

    const ui = await openAgentStep(undefined);
    const pending = await poll(
      ui.lastFrame,
      (f) => f.includes('▶ Alpha (checking...)') && f.includes('Beta (checking...)'),
      'empty cache unknown rows while checks are pending',
    );
    expect(pending).not.toContain('(not installed)');
    expect(pending).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);

    await press(ui.stdin, '\u001B[B');
    await poll(ui.lastFrame, (f) => f.includes('▶ Beta (checking...)'), 'navigation while pending');
    await press(ui.stdin, '\u001B[A');
    await poll(ui.lastFrame, (f) => f.includes('▶ Alpha (checking...)'), 'navigation back while pending');

    alpha.resolve({ installed: false, reason: 'timeout' });
    beta.resolve({ installed: false, reason: 'timeout' });
    await poll(
      ui.lastFrame,
      (f) =>
        f.includes('▶ Alpha (status unknown)') &&
        f.includes('Beta (status unknown)'),
      'no-cache probe failures stay unknown',
    );
  }, 15_000);

  it('revalidates on Preview Enter before launching a stale installed agent', async () => {
    const alpha = deferred<InstallCheckResult>();
    const beta = deferred<InstallCheckResult>();
    mocks.checks.alpha = () => alpha.promise;
    mocks.checks.beta = () => beta.promise;

    const ui = await openAgentStep({
      alpha: { installed: true, version: '1.0.0' },
      beta: { installed: true },
    });
    await poll(ui.lastFrame, (f) => f.includes('Alpha v1.0.0'), 'cached state');
    await press(ui.stdin, 'v');
    await poll(ui.lastFrame, (f) => f.includes('Launch Preview') && f.includes('Agent:    Alpha'), 'preview opens');

    alpha.resolve({ installed: false, reason: 'not-found' });
    beta.resolve({ installed: true });
    await press(ui.stdin, '\r');
    await poll(
      ui.lastFrame,
      (f) => f.includes('Install: Alpha') && f.includes('Agent is not installed.'),
      'preview confirmation validates selected agent before launch',
    );
  }, 15_000);
});
