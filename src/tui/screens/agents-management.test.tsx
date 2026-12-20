import React, { useEffect } from 'react';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render, cleanup } from 'ink-testing-library';
import type { AgentInstallStatus } from '../../config/store.js';
const { probeVersion } = vi.hoisted(() => ({ probeVersion: vi.fn() }));
vi.mock('../../installers/shared.js', async (original) => ({
  ...(await original<typeof import('../../installers/shared.js')>()),
  probeVersion,
}));
let homeDir = '';
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  homedir: () => homeDir,
}));
vi.mock('./AgentAction.js', () => ({
  AgentAction: ({ onDone }: { onDone: (result: { success: boolean }) => void }) => {
    useEffect(() => {
      onDone({ success: true });
    }, []);
    return null;
  },
}));
beforeEach(async () => {
  vi.resetModules();
  homeDir = await mkdtemp(join(tmpdir(), 'agento-management-'));
});
afterEach(async () => {
  cleanup();
  await rm(homeDir, { recursive: true, force: true });
});
const delay = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('agent management status', () => {
  it.each([
    { key: 'd', checked: { installed: false, reason: 'not-found' }, expected: { installed: false }, message: 'uninstalled' },
    { key: 'u', checked: { installed: true, version: 'new' }, expected: { installed: true, version: 'new' }, message: 'installed (new)' },
    { key: 'd', checked: { installed: true, version: 'fallback' }, expected: { installed: true, version: 'fallback' }, message: 'still on PATH' },
    { key: 'u', checked: { installed: false, reason: 'not-found' }, expected: { installed: false }, message: 'not found on PATH' },
    { key: 'u', checked: { installed: false, reason: 'timeout' }, expected: { installed: true, version: 'old' }, message: 'could not be verified' },
  ])('refreshes launch caches after $key: $message', async ({ key, checked, expected, message }) => {
    probeVersion.mockReset();
    probeVersion.mockResolvedValue(checked);
    const { Agents } = await import('./Agents.js');
    const { readAgentStatusCache, writeAgentStatusCache } = await import('../../config/store.js');
    await writeAgentStatusCache({ 'claude-code': { installed: true, version: 'old' } });
    const cache: Record<string, AgentInstallStatus> = {
      'claude-code': { installed: true, version: 'old' },
    };
    const onAgentStatusChange = vi.fn();
    const ui = render(
      <Agents
        agentStatusCache={cache}
        onAgentStatusChange={onAgentStatusChange}
        onBack={() => {}}
      />,
    );
    for (let n = 0; !ui.lastFrame()?.includes('▶ Claude Code [global]') && n < 80; n++)
      await delay();
    expect(ui.lastFrame()).toContain('▶ Claude Code [global]');
    // Ink paints the row before its passive input subscription is refreshed.
    await new Promise((resolve) => setTimeout(resolve, 100));
    ui.stdin.write(key);
    for (
      let n = 0;
      !ui.lastFrame()?.includes(message) &&
      n < 80;
      n++
    )
      await delay();
    expect(ui.lastFrame()).toContain(message);
    expect(cache['claude-code']).toEqual(expected);
    if (checked.reason === 'timeout') expect(onAgentStatusChange).not.toHaveBeenCalled();
    else expect(onAgentStatusChange).toHaveBeenCalledWith('claude-code', expected);
    expect((await readAgentStatusCache())['claude-code']).toEqual(expected);
  });
});
