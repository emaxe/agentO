/**
 * Build helpers shared by the npm `build` scripts and the Vitest globalSetup.
 *
 * Both paths compile `src/` + `bin/` into `dist/`, so both must leave `dist/`
 * an exact mirror of the current sources and executable.
 */
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

/** Repository root, derived from this file's location in `scripts/`. */
export const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * Removes the previous `dist/` output.
 *
 * `tsc` only writes files for current sources; it never deletes output whose
 * source was removed. Without this step a deleted module keeps its compiled JS
 * in `dist/`, and since `dist` is what the global `agento` command and the
 * published package run, removing a feature from `src/` would leave its code
 * reachable from the CLI.
 */
export function cleanDist() {
  rmSync(join(projectRoot, 'dist'), { recursive: true, force: true });
}

/**
 * Marks the compiled CLI entry point executable.
 *
 * `tsc` emits every file with the mode derived from the source (0644), so a
 * fresh `dist/bin/agento.js` cannot be executed. `npm install -g` fixes the
 * mode when it links bins from a tarball, but `npm link` (the local-development
 * flow) points the global `agento` symlink straight at `dist/bin/agento.js`
 * and does not, which leaves `agento` failing with "permission denied" after a
 * clean rebuild.
 *
 * Windows has no POSIX mode bits there (npm resolves the command through a
 * `.cmd` shim), so the chmod is skipped on win32.
 */
export function makeBinExecutable() {
  if (process.platform === 'win32') return;
  const entry = join(projectRoot, 'dist', 'bin', 'agento.js');
  if (!existsSync(entry)) {
    throw new Error(`missing build output at ${entry}; run "tsc" first.`);
  }
  chmodSync(entry, 0o755);
}
