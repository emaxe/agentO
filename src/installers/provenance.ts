import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { candidatePaths } from '../platform/resolve-executable.js';
import { npmPrefixFor } from './npm-prefix.js';
import { resolvedEnv, type ExecutableLocation, type InstallerOptions } from './shared.js';

export interface LocateOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (file: string) => boolean;
  realpath?: (file: string) => string;
}

/**
 * Finds the executable that would run for `command` using the same PATH semantics as the
 * platform spawn layer. Returns both the PATH entry and the symlink target so callers can
 * distinguish package-manager installations from native/standalone installers.
 */
export async function locateExecutable(
  command: string,
  options: LocateOptions = {},
): Promise<ExecutableLocation | null> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? (await resolvedEnv());
  const exists = options.exists ?? ((file: string) => {
    try {
      if (platform !== 'win32') accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
  const resolveRealPath = options.realpath ?? realpathSync;
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const found = candidatePaths(command, env, platform, pathApi).find((candidate) =>
    exists(candidate),
  );
  if (!found) return null;
  let realPath = found;
  try {
    realPath = resolveRealPath(found);
  } catch {
    // Broken or inaccessible symlink target: keep the PATH entry.
  }
  return { path: found, realPath };
}

/** Locator used by installers; tests can inject `InstallerOptions.locate`. */
export function createLocator(
  options: InstallerOptions,
): (command: string) => Promise<ExecutableLocation | null> {
  if (options.locate) return options.locate;
  const platform = options.platform ?? process.platform;
  return (command) => locateExecutable(command, { platform });
}

function normalizedPaths(location: ExecutableLocation): string[] {
  return [location.path, location.realPath].map((entry) => entry.replace(/\\/g, '/').toLowerCase());
}

export function locationMatches(
  location: ExecutableLocation,
  matches: (normalizedPath: string) => boolean,
): boolean {
  return normalizedPaths(location).some(matches);
}

/** npm global installs resolve into node_modules; Windows shims live in the global npm dir. */
export function isNpmInstall(location: ExecutableLocation): boolean {
  if (isBrewInstall(location) || isNixInstall(location)) return false;
  const platform = path.win32.isAbsolute(location.path) && !path.posix.isAbsolute(location.path)
    ? 'win32'
    : 'linux';
  return npmPrefixFor(location, platform) !== undefined;
}

/** Homebrew formulae resolve into Cellar; casks resolve into Caskroom. */
export function isBrewInstall(location: ExecutableLocation): boolean {
  return locationMatches(
    location,
    (entry) => entry.includes('/cellar/') || entry.includes('/caskroom/'),
  );
}

/** WinGet packages/links live under the WinGet directory. */
export function isWingetInstall(location: ExecutableLocation): boolean {
  return locationMatches(
    location,
    (entry) => entry.includes('/winget/packages/') || entry.includes('/winget/links/'),
  );
}

export function isNixInstall(location: ExecutableLocation): boolean {
  return locationMatches(location, (entry) => entry.startsWith('/nix/store/') || entry.includes('/nix/store/'));
}

export function manualActionError(
  action: 'update' | 'uninstall',
  displayName: string,
  location: ExecutableLocation | null,
  commands: string[],
  docsUrl: string,
): { success: false; error: string } {
  if (!location) {
    return {
      success: false,
      error: `${displayName} is not installed or not found on PATH. See ${docsUrl}`,
    };
  }
  const lines = [
    `Cannot safely ${action} ${displayName}: unrecognized installation at ${location.path}.`,
  ];
  if (commands.length > 0) {
    lines.push(`Use the documented manual path: ${commands.join(' ; ')}`);
  }
  lines.push(`See ${docsUrl}`);
  return { success: false, error: lines.join('\n') };
}
