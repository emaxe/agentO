import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import lockfile from 'proper-lockfile';

const queues = new Map<string, Promise<void>>();
const held = new AsyncLocalStorage<ReadonlySet<string>>();

/** Per-document FIFO in this process, with an interprocess mkdir lock for the same path. */
export async function withFileLock<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const key = resolve(file);
  const parent = held.getStore();
  if (parent?.has(key)) throw new Error('Recursive config file lock');
  const previous = queues.get(key);
  let advance!: () => void;
  const current = new Promise<void>((done) => {
    advance = done;
  });
  queues.set(key, current);
  try {
    await previous;
    await mkdir(dirname(key), { recursive: true, mode: 0o700 });
    // realpath:false permits a first write when the document does not exist.
    const release = await lockfile.lock(key, {
      realpath: false,
      stale: 10_000,
      update: 2_000,
      retries: { retries: 50, minTimeout: 250, maxTimeout: 250, factor: 1 },
    });
    try {
      return await held.run(new Set([...(parent ?? []), key]), operation);
    } finally {
      await release();
    }
  } finally {
    advance();
    if (queues.get(key) === current) queues.delete(key);
  }
}
