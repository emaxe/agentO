import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createIsolatedEnvironment } from './isolated-environment.js';

function isInsideGit(path: string): boolean {
  // Keep the safety guard independent of the product code under test and
  // avoid importing product modules before per-suite mocks are installed.
  let current = realpathSync(path);
  for (;;) {
    if (existsSync(join(current, '.git'))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** Keep inherited TMPDIR's ESM ancestry, but never let test launches discover
 * the checkout's actual .git/info/exclude through that ancestry. */
export function createSuiteTestEnvironment() {
  const insideGit = isInsideGit(tmpdir());
  const fixture = createIsolatedEnvironment({ isolateTemp: insideGit });
  try {
    if (insideGit) {
      mkdirSync(join(fixture.root, '.git', 'info'), { recursive: true });
    }
    return fixture;
  } catch (error) {
    fixture.dispose();
    throw error;
  }
}

/** Real non-Git tests need a directory outside every Git ancestor, even when
 * TMPDIR points inside a checkout. Fall back to the OS default temporary root. */
export async function mkdtempOutsideGit(prefix: string): Promise<string> {
  let base = tmpdir();
  if (isInsideGit(base)) {
    const keys = ['TMPDIR', 'TMP', 'TEMP'] as const;
    const saved = keys.map((key) => process.env[key]);
    try {
      for (const key of keys) delete process.env[key];
      base = tmpdir();
    } finally {
      keys.forEach((key, i) => {
        if (saved[i] === undefined) delete process.env[key];
        else process.env[key] = saved[i];
      });
    }
  }
  if (isInsideGit(base)) throw new Error('No temporary directory outside a Git repository');
  return mkdtemp(join(base, prefix));
}
