import path from 'node:path';
import type { ExecutableLocation } from './shared.js';

/**
 * Derives the prefix of the active npm global package, not that of whichever
 * npm currently wins PATH. This is important when nvm and system npm coexist.
 * Local node_modules/.bin, pnpm, Bun and Yarn installs do not qualify.
 */
export function npmPrefixFor(
  location: ExecutableLocation,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform === 'win32') {
    const launcher = location.path.replace(/\\/g, '/');
    const target = location.realPath.replace(/\\/g, '/');
    if (!path.win32.isAbsolute(location.path)) return undefined;
    const prefix = path.win32.dirname(location.path);
    const dir = prefix.replace(/\\/g, '/').toLowerCase();
    const matches = target.toLowerCase().startsWith(dir + '/node_modules/');
    const npmShim = /\/npm\/[^/]+\.(cmd|bat|ps1)$/i.test(launcher);
    return matches || npmShim ? prefix : undefined;
  }
  const target = location.realPath;
  if (!path.posix.isAbsolute(target) || /\/(?:\.pnpm|\.bun|\.yarn|pnpm)\//i.test(target)) {
    return undefined;
  }
  const marker = '/lib/node_modules/';
  const i = target.indexOf(marker);
  if (i < 0) return undefined;
  return target.slice(0, i) || '/';
}
