/**
 * The TUI ⇄ agent cycle, and specifically its failure paths.
 *
 * `cleanup()` restores the agent's config and clears its active backup. It used
 * to be skipped whenever the agent failed to start for any reason other than a
 * missing binary, which left the config patched and the backup active — the next
 * launch then refused with "Active backup already exists" until the user ran
 * `agento restore` by hand.
 */
import { describe, it, expect, vi } from 'vitest';
import { isEnoent, runTuiLoop } from './run-loop.js';
import type { ExecRequest } from '../launcher/independent.js';

function request(overrides: Partial<ExecRequest> = {}): ExecRequest {
  return {
    command: 'claude',
    args: [],
    env: {},
    cleanup: vi.fn().mockResolvedValue(undefined),
    agentId: 'claude-code',
    profileId: 'prof-1',
    ...overrides,
  };
}

function enoent(): NodeJS.ErrnoException {
  const err = new Error('spawn claude ENOENT') as NodeJS.ErrnoException;
  err.code = 'ENOENT';
  return err;
}

/** startTui stub that yields the given requests in order, then `null`. */
function scriptedTui(...requests: (ExecRequest | null)[]) {
  const queue = [...requests];
  return vi.fn().mockImplementation(() => Promise.resolve(queue.shift() ?? null));
}

describe('isEnoent', () => {
  it('recognises a spawn ENOENT', () => {
    expect(isEnoent(enoent())).toBe(true);
  });

  it('rejects everything else', () => {
    expect(isEnoent(new Error('boom'))).toBe(false);
    expect(isEnoent('ENOENT')).toBe(false);
    expect(isEnoent(undefined)).toBe(false);
  });
});

describe('runTuiLoop', () => {
  it('does nothing when the user quits without launching', async () => {
    const startTui = scriptedTui(null);
    const spawnAgent = vi.fn();

    await runTuiLoop({ startTui, spawnAgent });

    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('spawns the agent and restores the config afterwards', async () => {
    const req = request();
    const spawnAgent = vi.fn().mockResolvedValue(0);

    await runTuiLoop({ startTui: scriptedTui(req), spawnAgent });

    expect(spawnAgent).toHaveBeenCalledWith('claude', [], {});
    expect(req.cleanup).toHaveBeenCalledTimes(1);
  });

  it('restores the config when the agent could not be started at all', async () => {
    const req = request();
    const boom = new Error('EACCES: permission denied');
    const spawnAgent = vi.fn().mockRejectedValue(boom);

    // The error still surfaces — it just no longer skips cleanup on its way out.
    await expect(runTuiLoop({ startTui: scriptedTui(req), spawnAgent })).rejects.toThrow('EACCES');
    expect(req.cleanup).toHaveBeenCalledTimes(1);
  });

  it('restores the config when the agent exits non-zero', async () => {
    const req = request();
    const spawnAgent = vi.fn().mockResolvedValue(1);

    await runTuiLoop({ startTui: scriptedTui(req), spawnAgent });

    expect(req.cleanup).toHaveBeenCalledTimes(1);
  });

  it('reopens the TUI with an error when the binary is missing', async () => {
    const req = request({ command: 'kimi', agentId: 'kimi' });
    const startTui = scriptedTui(req, null);
    const spawnAgent = vi.fn().mockRejectedValue(enoent());

    await runTuiLoop({ startTui, spawnAgent }, { dev: true });

    expect(req.cleanup).toHaveBeenCalledTimes(1);
    expect(startTui).toHaveBeenNthCalledWith(2, {
      dev: true,
      initialScreen: 'launch',
      launchError: {
        agentId: 'kimi',
        profileId: 'prof-1',
        error: 'Command "kimi" not found',
      },
    });
  });

  it('falls back to the command name when the request carries no agent id', async () => {
    const req = request({ agentId: undefined });
    const startTui = scriptedTui(req, null);
    const spawnAgent = vi.fn().mockRejectedValue(enoent());

    await runTuiLoop({ startTui, spawnAgent });

    expect(startTui.mock.calls[1]?.[0].launchError.agentId).toBe('claude');
  });

  it('loops again when the request asks for a relaunch', async () => {
    const first = request({ relaunch: true });
    const second = request();
    const spawnAgent = vi.fn().mockResolvedValue(0);

    await runTuiLoop({ startTui: scriptedTui(first, second), spawnAgent });

    expect(spawnAgent).toHaveBeenCalledTimes(2);
    expect(first.cleanup).toHaveBeenCalledTimes(1);
    expect(second.cleanup).toHaveBeenCalledTimes(1);
  });

  it('prints launch warnings before handing over the terminal', async () => {
    const order: string[] = [];
    const req = request({ warnings: ['added to .git/info/exclude: /.claude/settings.json'] });
    const warn = vi.fn((m: string) => void order.push(`warn:${m}`));
    const spawnAgent = vi.fn().mockImplementation(() => {
      order.push('spawn');
      return Promise.resolve(0);
    });

    await runTuiLoop({ startTui: scriptedTui(req), spawnAgent, warn });

    expect(warn).toHaveBeenCalledWith(
      'Warning: added to .git/info/exclude: /.claude/settings.json',
    );
    expect(order).toEqual([
      'warn:Warning: added to .git/info/exclude: /.claude/settings.json',
      'spawn',
    ]);
  });

  it('pauses stdin before every spawn', async () => {
    const beforeSpawn = vi.fn();
    const spawnAgent = vi.fn().mockResolvedValue(0);

    await runTuiLoop({
      startTui: scriptedTui(request({ relaunch: true }), request()),
      spawnAgent,
      beforeSpawn,
    });

    expect(beforeSpawn).toHaveBeenCalledTimes(2);
  });

  it('prints a post-launch summary with the exit code and restore status', async () => {
    const notice = vi.fn();
    await runTuiLoop({
      startTui: scriptedTui(request()),
      spawnAgent: vi.fn().mockResolvedValue(3),
      notice,
    });

    expect(notice).toHaveBeenCalledWith('Claude Code exited (code 3). Config restored.');
  });

  it('says the config was left patched in independent mode', async () => {
    const notice = vi.fn();
    await runTuiLoop({
      startTui: scriptedTui(request({ cleanup: undefined })),
      spawnAgent: vi.fn().mockResolvedValue(0),
      notice,
    });

    expect(notice).toHaveBeenCalledWith(
      'Claude Code exited (code 0). Config left patched (independent mode).',
    );
  });

  it('tolerates a request with no cleanup hook', async () => {
    const spawnAgent = vi.fn().mockResolvedValue(0);
    await expect(
      runTuiLoop({ startTui: scriptedTui(request({ cleanup: undefined })), spawnAgent }),
    ).resolves.toBeUndefined();
  });

  it('restores the config but does not reopen the TUI once shouldStop reports a signal', async () => {
    const first = request({ relaunch: true });
    const second = request();
    const startTui = scriptedTui(first, second);
    const spawnAgent = vi.fn().mockResolvedValue(null);

    await runTuiLoop({ startTui, spawnAgent, shouldStop: () => true });

    expect(first.cleanup).toHaveBeenCalledTimes(1);
    expect(spawnAgent).toHaveBeenCalledTimes(1);
    expect(startTui).toHaveBeenCalledTimes(1);
  });

  it('keeps looping while shouldStop is false', async () => {
    const spawnAgent = vi.fn().mockResolvedValue(0);

    await runTuiLoop({
      startTui: scriptedTui(request({ relaunch: true }), request()),
      spawnAgent,
      shouldStop: () => false,
    });

    expect(spawnAgent).toHaveBeenCalledTimes(2);
  });
  it('returns to the main menu with separate agent and cleanup results when restore fails', async () => {
    const startTui = scriptedTui(
      request({
        relaunch: true,
        cleanup: vi.fn().mockRejectedValue(new Error('disk unavailable')),
      }),
      null,
    );
    await runTuiLoop({ startTui, spawnAgent: vi.fn().mockResolvedValue(3), notice: vi.fn() });
    expect(startTui).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        initialScreen: 'main',
        outcome: {
          agent: 'Claude Code exited (code 3).',
          recovery: expect.stringContaining('restoration failed'),
        },
      }),
    );
  });

  it('returns to the AgentO main menu after a native Antigravity session exits', async () => {
    const req = request({
      command: 'agy',
      args: ['--model', 'gemini-4-neon-high'],
      env: { HOME: '/home/u' },
      agentId: 'agy',
      profileId: undefined,
      native: true,
      relaunch: true,
      cleanup: undefined,
    });
    const startTui = scriptedTui(req, null);
    const spawnAgent = vi.fn().mockResolvedValue(0);
    const notice = vi.fn();

    await runTuiLoop({ startTui, spawnAgent, notice });

    expect(spawnAgent).toHaveBeenCalledWith('agy', ['--model', 'gemini-4-neon-high'], {
      HOME: '/home/u',
    });
    expect(startTui).toHaveBeenNthCalledWith(2, {
      initialScreen: 'main',
      outcome: {
        agent: 'Antigravity CLI exited (code 0).',
        recovery: 'Native session ended; no AgentO-managed config was changed.',
      },
    });
    expect(notice).toHaveBeenCalledWith(
      'Antigravity CLI exited (code 0). Native session ended; no AgentO-managed config was changed.',
    );
  });

  it('reopens the native Antigravity route when agy is missing', async () => {
    const req = request({
      command: 'agy',
      args: [],
      agentId: 'agy',
      profileId: undefined,
      native: true,
      relaunch: true,
      cleanup: undefined,
    });
    const startTui = scriptedTui(req, null);
    await runTuiLoop({ startTui, spawnAgent: vi.fn().mockRejectedValue(enoent()) });

    expect(startTui).toHaveBeenNthCalledWith(2, {
      initialScreen: 'antigravity',
      launchError: {
        agentId: 'agy',
        profileId: undefined,
        error: 'Command "agy" not found',
      },
    });
  });
});
