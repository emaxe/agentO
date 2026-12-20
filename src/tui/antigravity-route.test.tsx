import React from 'react';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from 'ink-testing-library';

let homeDir = '';

const mocks = vi.hoisted(() => ({
  readAgyModels: vi.fn(),
  createAntigravityRequest: vi.fn(),
}));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => homeDir) };
});

vi.mock('../antigravity/catalog.js', async (original) => ({
  ...(await original<typeof import('../antigravity/catalog.js')>()),
  readAgyModels: mocks.readAgyModels,
}));

vi.mock('../antigravity/launcher.js', async (original) => ({
  ...(await original<typeof import('../antigravity/launcher.js')>()),
  createAntigravityRequest: mocks.createAntigravityRequest,
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 70));

async function poll(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  what: string,
  timeoutMs = 2500,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = lastFrame() ?? '';
    if (predicate(frame)) return frame;
    if (Date.now() > deadline) throw new Error(`Never matched: ${what}\n${frame}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  homeDir = await mkdtemp(join(tmpdir(), 'agento-agy-route-'));
  // Keep the catalog pending: the route must still open immediately without config/profiles.
  mocks.readAgyModels.mockReturnValue(new Promise(() => {}));
  mocks.createAntigravityRequest.mockResolvedValue({
    command: 'agy',
    args: [],
    env: {},
    agentId: 'agy',
    native: true,
  });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await rm(homeDir, { recursive: true, force: true });
});

describe('AgentO TUI Antigravity route', () => {
  it('opens from the numbered main-menu entry without any AgentO config or profile', async () => {
    const onExec = vi.fn();
    const { App } = await import('./App.js');
    const { stdin, lastFrame } = render(<App onExec={onExec} />);

    const menu = await poll(
      lastFrame,
      (frame) => frame.includes('Antigravity CLI (agy)') && frame.includes('1-7'),
      'main menu numbered entry',
    );
    expect(menu).toContain('Providers: 0 · Profiles: 0');

    await settle();
    stdin.write('7');
    const screen = await poll(
      lastFrame,
      (frame) => frame.includes('Agent default') && frame.includes('Enter model ID manually'),
      'native Antigravity screen',
    );
    expect(screen).toContain('Native Google sign-in');
    expect(screen).not.toContain('No profiles');

    await settle();
    stdin.write('\r');
    await poll(lastFrame, () => onExec.mock.calls.length > 0, 'launch requested');
    expect(mocks.createAntigravityRequest).toHaveBeenCalledWith(undefined);
    expect(onExec).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'agy',
        args: [],
        agentId: 'agy',
        native: true,
        relaunch: true,
      }),
    );
    expect(existsSync(join(homeDir, '.agento', 'config.json'))).toBe(false);
  });
});
