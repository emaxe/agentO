import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { findGitRoot } from './git-exclude.js';

function canonicalPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    return absolute;
  }
}

/**
 * Stable workspace identity for unassigned UI state.
 *
 * Nested directories map to their Git root; linked worktrees keep their own root
 * (`.git` is a file there, which findGitRoot detects). Non-Git directories fall
 * back to the canonical working directory. Symlinks are resolved so two paths to
 * the same directory share one workspace key. Launching still uses the exact
 * process cwd for paths and fingerprints.
 */
export function canonicalWorkspace(startDir: string = process.cwd()): string {
  const start = canonicalPath(startDir);
  const root = findGitRoot(start) ?? start;
  return canonicalPath(root);
}
