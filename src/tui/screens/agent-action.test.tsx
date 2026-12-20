import React from 'react';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentAction } from './AgentAction.js';

const mocks = vi.hoisted(() => ({
  getAgent: vi.fn(),
  update: vi.fn(),
  uninstall: vi.fn(),
  checkInstalled: vi.fn(),
}));
vi.mock('../../agents/registry.js', () => ({ getAgent: mocks.getAgent }));

const views: ReturnType<typeof render>[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  mocks.checkInstalled.mockResolvedValue({ installed: true, version: '1.0.0' });
  mocks.getAgent.mockReturnValue({
    label: 'Test Agent',
    installer: {
      update: mocks.update,
      uninstall: mocks.uninstall,
      checkInstalled: mocks.checkInstalled,
    },
  });
});
afterEach(() => {
  for (const view of views.splice(0)) view.unmount();
  vi.restoreAllMocks();
});

async function waitForFrame(view: ReturnType<typeof render>, text: string) {
  await vi.waitFor(() => expect(view.lastFrame()).toContain(text));
  await new Promise((resolve) => setImmediate(resolve));
}

async function setup(mode: 'update' | 'uninstall' = 'update') {
  const onBack = vi.fn();
  const onDone = vi.fn();
  const view = render(<AgentAction agentId="qwen" mode={mode} onBack={onBack} onDone={onDone} />);
  views.push(view);
  await waitForFrame(view, 'Yes');
  return { ...view, onBack, onDone };
}

describe('agent update/uninstall action', () => {
  it('reports missing installer', async () => {
    mocks.getAgent.mockReturnValue({ label: 'Test Agent' });
    const view = await setup();
    view.stdin.write('\r');
    await waitForFrame(view, 'Installer not found');
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('reports unsupported update without throwing when installer has no update method', async () => {
    mocks.getAgent.mockReturnValue({ label: 'Test Agent', installer: {} });
    const view = await setup();
    view.stdin.write('\r');
    await waitForFrame(view, 'Update is not supported for Test Agent');
    expect(view.lastFrame()).toContain('Retry');
  });

  it('catches synchronous exceptions from the installer action', async () => {
    mocks.update.mockImplementation(() => {
      throw new Error('sync failure');
    });
    const view = await setup();
    view.stdin.write('\r');
    await waitForFrame(view, 'sync failure');
  });

  it('shows a rejected action as recoverable error', async () => {
    mocks.uninstall.mockRejectedValue(new Error('permission denied'));
    const view = await setup('uninstall');
    view.stdin.write('\r');
    await waitForFrame(view, 'permission denied');
    expect(view.onDone).not.toHaveBeenCalled();
  });

  it('does not report update success when the CLI disappears from PATH', async () => {
    mocks.update.mockResolvedValue({ success: true });
    mocks.checkInstalled.mockResolvedValue({ installed: false, reason: 'not-found' });
    const view = await setup('update');
    view.stdin.write('\r');
    await waitForFrame(view, 'was not found on PATH');
    expect(view.lastFrame()).not.toContain('✓ Test Agent updated successfully');
  });

  it('does not report uninstall success while another installation is still on PATH', async () => {
    mocks.uninstall.mockResolvedValue({ success: true });
    mocks.checkInstalled.mockResolvedValue({ installed: true, version: '1.0.0' });
    const view = await setup('uninstall');
    view.stdin.write('\r');
    await waitForFrame(view, 'still installed (version 1.0.0)');
    expect(view.lastFrame()).not.toContain('✓ Test Agent uninstalled successfully');
  });

  it('succeeds after update verification when CLI remains installed', async () => {
    mocks.update.mockResolvedValue({ success: true });
    mocks.checkInstalled.mockResolvedValue({ installed: true, version: '1.0.0' });
    const view = await setup('update');
    view.stdin.write('\r');
    await waitForFrame(view, 'updated successfully');
    view.stdin.write('\r');
    await vi.waitFor(() => expect(view.onDone).toHaveBeenCalledWith({ success: true }));
  });

  it('succeeds after uninstall verification when CLI is gone', async () => {
    mocks.uninstall.mockResolvedValue({ success: true });
    mocks.checkInstalled.mockResolvedValue({ installed: false, reason: 'not-found' });
    const view = await setup('uninstall');
    view.stdin.write('\r');
    await waitForFrame(view, 'uninstalled successfully');
  });
});
