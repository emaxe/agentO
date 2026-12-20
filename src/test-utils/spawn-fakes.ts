import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawnCommand, spawnCommandSync } from '../platform/spawn.js';

type ChildProcess = ReturnType<typeof spawnCommand>;
type SpawnSyncReturns<T> = Omit<
  ReturnType<typeof spawnCommandSync>,
  'stdout' | 'stderr' | 'output'
> & {
  stdout: T;
  stderr: T;
  output: Array<T | null>;
};

/** A fake child that emits stderr (if any) and then `close` with `code`. */
export function fakeChild(code: number, stderr = ''): ChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  });
  setImmediate(() => {
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    child.stderr.end();
    child.emit('close', code, null);
  });
  return child as unknown as ChildProcess;
}

/** A fake child that fails to spawn. */
export function failingChild(error: Error): ChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  });
  setImmediate(() => child.emit('error', error));
  return child as unknown as ChildProcess;
}

/** A `spawnSync` result. */
export function syncResult(
  partial: Partial<SpawnSyncReturns<string>> & { error?: Error & { code?: string } },
): SpawnSyncReturns<string> {
  return {
    status: 0,
    signal: null,
    output: [],
    pid: 1,
    stdout: '',
    stderr: '',
    ...partial,
  } as SpawnSyncReturns<string>;
}

export function errnoError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

/**
 * Simulates an asynchronous command/probe child. Leave result absent to exercise deadlines.
 * Output is emitted synchronously right before `close`, like a fully drained stdio stream.
 */
export function fakeProbe(result?: ReturnType<typeof syncResult>): ChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: () => true,
  });
  if (result) {
    setImmediate(() => {
      if (result.error) child.emit('error', result.error);
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout));
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr));
      child.stdout.end();
      child.stderr.end();
      child.emit('close', result.status, result.signal);
    });
  }
  return child as unknown as ChildProcess;
}
