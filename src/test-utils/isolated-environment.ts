import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * A test-only process environment. Install before importing modules that cache
 * homedir() or read agent-specific overrides. Nested fixtures restore exactly
 * the previous values, including absent variables, without touching that home.
 */
export function createIsolatedEnvironment({ isolateTemp = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agento-test-')));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const codexHome = join(root, 'codex-override');
  const hermesHome = join(root, 'hermes-override');
  const temp = join(root, 'temp');
  const values: Record<string, string | undefined> = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(root, 'xdg-config'),
    XDG_DATA_HOME: join(root, 'xdg-data'),
    XDG_CACHE_HOME: join(root, 'xdg-cache'),
    APPDATA: join(root, 'appdata'),
    LOCALAPPDATA: join(root, 'localappdata'),
    // Per-case fixtures can nest their temp directories. At suite setup keep
    // the runner's temp root: existing mkdtemp fixtures have their own cleanup
    // and TUI path assertions should not gain an extra directory level.
    ...(isolateTemp ? { TMPDIR: temp, TEMP: temp, TMP: temp } : {}),
    // Most adapter tests exercise fallback. Opt-in tests use the distinct
    // codexHome/hermesHome directories, never the inherited override.
    CODEX_HOME: undefined,
    HERMES_HOME: undefined,
  };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  let disposed = false;
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
  try {
    for (const path of new Set([...Object.values(values), project, codexHome, hermesHome])) {
      if (path !== undefined) mkdirSync(path, { recursive: true });
    }
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return { root, home, project, codexHome, hermesHome, dispose };
}

/** Fail before a test modifies a path outside its own fixture (including symlink parents). */
export function assertFixturePath(root: string, target: string): void {
  const inside = (path: string): boolean => {
    const rel = relative(root, path);
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
  };
  let path = resolve(target);
  if (!inside(path)) throw new Error('Test path escapes its fixture');
  for (;;) {
    try {
      lstatSync(path);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(path);
      if (parent === path) throw new Error('Test path has no existing fixture ancestor');
      path = parent;
    }
  }
  if (!inside(realpathSync(path))) throw new Error('Test path resolves outside its fixture');
}
