import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import { commandAvailable, defaultVersionRegex, probeVersion, runCommand, type InstallerOptions } from './shared.js';
import { createLocator, isNpmInstall, locationMatches, manualActionError } from './provenance.js';
import { runNpm } from './npm.js';

const NPM_PACKAGE = '@opencode/cli';
const LEGACY_NPM_PACKAGE = 'opencode-ai';
const DOCS_URL = 'https://opencode.ai/docs';
const POSIX_MANUAL = [
  'curl -fsSL https://opencode.ai/v2/install | bash',
  '# or via npm:',
  `npm install -g ${NPM_PACKAGE}`,
];
const WINDOWS_MANUAL = [
  '# Windows package managers are not supported. Download a standalone binary:',
  '# https://opencode.ai/docs',
];

/**
 * Installer for OpenCode CLI (v2).
 *
 * - macOS/Linux: official install script or the documented npm package `@opencode/cli`.
 *   AgentO auto-installs with npm so uninstall can be routed safely; updates use the
 *   maintainer's self-updater (`opencode upgrade`).
 * - Windows: package managers are documented as unsupported; manual standalone download only.
 */
export function createOpenCodeInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const locate = createLocator(options);
  const windows = platform === 'win32';
  const unsupported =
    'Automatic installation of OpenCode is not supported on Windows: Windows package managers are not supported. Use the manual standalone binary.';

  return {
    agentId: 'opencode' as AgentId,

    manualInstructions: {
      commands: windows ? WINDOWS_MANUAL : POSIX_MANUAL,
      docsUrl: DOCS_URL,
      windows: { commands: WINDOWS_MANUAL },
    },

    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('opencode', defaultVersionRegex, signal);
    },

    async checkEnvironment(): Promise<EnvCheckResult> {
      if (windows) return { ok: false, missing: ['manual installation'] };
      if (!(await commandAvailable('npm'))) return { ok: false, missing: ['npm'] };
      return { ok: true, missing: [] };
    },

    async install(): Promise<InstallResult> {
      if (windows) return { success: false, error: unsupported };
      return runNpm(['install', '-g', NPM_PACKAGE], { platform });
    },

    async update(): Promise<InstallResult> {
      const location = await locate('opencode');
      if (!location) {
        return manualActionError('update', 'OpenCode', null, [], DOCS_URL);
      }
      if (
        isNpmInstall(location) &&
        locationMatches(location, (entry) => entry.includes('/node_modules/opencode-ai/'))
      ) {
        // AgentO previously installed the V1 `opencode-ai` package; migrate it to the
        // current `@opencode/cli` package instead of claiming the old package is current.
        const removed = await runNpm(['uninstall', '-g', LEGACY_NPM_PACKAGE], {
          platform,
          location,
        });
        if (!removed.success) return removed;
        return runNpm(['install', '-g', `${NPM_PACKAGE}@latest`], { platform, location });
      }
      return runCommand('opencode', ['upgrade'], { platform });
    },

    async uninstall(): Promise<InstallResult> {
      const location = await locate('opencode');
      if (!location) {
        return manualActionError('uninstall', 'OpenCode', null, [], DOCS_URL);
      }
      if (!isNpmInstall(location)) {
        return manualActionError(
          'uninstall',
          'OpenCode',
          location,
          ['opencode uninstall --dry-run', 'opencode uninstall'],
          DOCS_URL,
        );
      }
      const packageName = locationMatches(location, (entry) =>
        entry.includes('/node_modules/opencode-ai/'),
      )
        ? LEGACY_NPM_PACKAGE
        : NPM_PACKAGE;
      return runNpm(['uninstall', '-g', packageName], { platform, location });
    },
  };
}

export const openCodeInstaller = createOpenCodeInstaller();
