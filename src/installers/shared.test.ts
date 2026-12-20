import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnCommand } from '../platform/spawn.js';
import { shellPathResolver } from '../launcher/shell-path-resolver.js';
import { COMMAND_TIMEOUT_MS, commandAvailable, probeVersion, runCommand } from './shared.js';
import { fakeChild, fakeProbe, syncResult } from '../test-utils/spawn-fakes.js';

vi.mock('../platform/spawn.js', () => ({
  spawnCommand: vi.fn(),
  spawnCommandSync: vi.fn(),
}));

vi.mock('../launcher/shell-path-resolver.js', () => ({
  shellPathResolver: { resolve: vi.fn(), invalidate: vi.fn() },
}));

type Child = ReturnType<typeof spawnCommand>;

function controllableChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });
  return child as unknown as Child & {
    stderr: PassThrough;
    stdout: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(shellPathResolver.resolve).mockResolvedValue('/resolved/bin');
});

describe('runCommand', () => {
  it('waits for close and captures stderr written after exit', async () => {
    const child = controllableChild();
    vi.mocked(spawnCommand).mockReturnValue(child);

    const result = runCommand('npm', ['install', '-g', 'pkg']);
    let settled = false;
    void result.then(() => {
      settled = true;
    });

    await vi.waitFor(() => expect(spawnCommand).toHaveBeenCalledOnce());
    child.stderr.emit('data', Buffer.from('late '));
    child.emit('exit', 1, null);
    await Promise.resolve();
    expect(settled).toBe(false);
    child.stderr.emit('data', Buffer.from('error'));
    child.stderr.end();
    child.emit('close', 1, null);

    await expect(result).resolves.toEqual({ success: false, error: 'late error' });
  });

  it('settles once on spawn error even if close follows', async () => {
    const child = controllableChild();
    vi.mocked(spawnCommand).mockReturnValue(child);

    const result = runCommand('npm', ['install', '-g', 'pkg']);
    await vi.waitFor(() => expect(spawnCommand).toHaveBeenCalledOnce());
    child.emit(
      'error',
      Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' }),
    );
    child.emit('close', 1, null);

    const resolution = await result;
    expect(resolution.success).toBe(false);
    expect(resolution.error).toContain('spawn npm ENOENT');
    expect(resolution.error).toContain('npm is not installed or not on PATH');
  });

  it('kills the command and fails when the deadline expires', async () => {
    vi.useFakeTimers();
    try {
      const child = controllableChild();
      vi.mocked(spawnCommand).mockReturnValue(child);
      const result = runCommand('npm', ['install', '-g', 'pkg'], {
        timeoutMs: 5000,
        platform: 'linux',
      });
      await vi.advanceTimersByTimeAsync(5000);
      await expect(result).resolves.toEqual({
        success: false,
        error: 'npm timed out after 5s',
      });
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses a bounded default deadline for installs', () => {
    expect(COMMAND_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });

  it('resolves success and invalidates PATH on close exit 0', async () => {
    vi.mocked(spawnCommand).mockReturnValue(fakeChild(0));

    await expect(runCommand('npm', ['install', '-g', 'pkg'])).resolves.toEqual({ success: true });
    expect(shellPathResolver.invalidate).toHaveBeenCalledOnce();
  });
});

describe('commandAvailable / probeVersion', () => {
  it('probes asynchronously instead of blocking in spawnSync', async () => {
    vi.mocked(spawnCommand).mockReturnValue(fakeProbe(syncResult({ stdout: '1.2.3' })));

    await expect(commandAvailable('npm')).resolves.toBe(true);
    expect(spawnCommand).toHaveBeenCalledWith(
      'npm',
      ['--version'],
      expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe'] }),
    );
  });

  it('does not report availability on timeout', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(spawnCommand).mockReturnValue(fakeProbe());
      const result = commandAvailable('npm');
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('parses a version from stdout and stderr', async () => {
    vi.mocked(spawnCommand).mockReturnValue(
      fakeProbe(syncResult({ stdout: 'name', stderr: ' v9.8.7\n' })),
    );
    await expect(probeVersion('tool')).resolves.toEqual({ installed: true, version: '9.8.7' });
  });
});
