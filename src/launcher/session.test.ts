import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { spawnCommand } from '../platform/spawn.js';
import { runPreparedSession, sessionExitCode, waitForAgent } from './session.js';
vi.mock('../platform/spawn.js', () => ({ spawnCommand: vi.fn() }));
const base = { command: 'fixture', args: [], env: {} };

describe('single owner of prepared sessions', () => {
  it('waits for exit after post-spawn error, closes exactly once, detaches signals', async () => {
    const child = Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });
    vi.mocked(spawnCommand).mockReturnValueOnce(child as unknown as ReturnType<typeof spawnCommand>);
    const listeners = process.listenerCount('SIGINT');
    const cleanup = vi.fn(async () => { throw new Error('restore failed'); });
    const request = { ...base, cleanup };
    const spawn = () => waitForAgent(request, '/fixture', { platform: 'darwin' });
    const one = runPreparedSession(request, spawn);
    const two = runPreparedSession(request, spawn);
    expect(one).toBe(two);
    await vi.waitFor(() => expect(process.listenerCount('SIGINT')).toBe(listeners + 1));
    child.emit('spawn');
    child.emit('error', new Error('process failed'));
    expect(cleanup).not.toHaveBeenCalled();
    child.emit('exit', 7);
    child.emit('close', 7);
    child.emit('error', new Error('late event'));
    const result = await one;
    expect(result.code).toBe(7);
    expect(result.error).toEqual(new Error('process failed'));
    expect(result.cleanupError).toEqual(new Error('restore failed'));
    expect(cleanup).toHaveBeenCalledOnce();
    expect(process.listenerCount('SIGINT')).toBe(listeners);
  });

  it.each([false, true])('independent outcome started=%s selects one cleanup', async started => {
    const request = { ...base, rollback: vi.fn(), stopProxy: vi.fn() };
    const error = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const result = await runPreparedSession(request, async () => ({ started, code: started ? 7 : null, signalled: false, ...(started ? {} : { error }) }));
    expect(request.rollback).toHaveBeenCalledTimes(started ? 0 : 1);
    expect(request.stopProxy).toHaveBeenCalledTimes(started ? 1 : 0);
    expect(sessionExitCode(result)).toBe(started ? 7 : 127);
  });

  it('does not claim success after failed cleanup; preserves nonzero agent code', async () => {
    const result = await runPreparedSession({ ...base, cleanup: async () => { throw new Error('restore'); } }, async () => 0);
    expect(result.code).toBe(0);
    expect(sessionExitCode(result)).toBe(1);
    expect(sessionExitCode({ ...result, code: 7 })).toBe(7);
  });
});
