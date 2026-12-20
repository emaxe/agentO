import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import {
  commandAvailable,
  defaultVersionRegex,
  probeVersion,
  runCommand,
  type InstallerOptions,
} from './shared.js';
import {
  createLocator,
  isBrewInstall,
  isNpmInstall,
  locationMatches,
  manualActionError,
} from './provenance.js';
import { runNpm } from './npm.js';

const NPM_PACKAGE = '@openai/codex';
const DOCS_URL = 'https://github.com/openai/codex';

/**
 * Installer for Codex CLI.
 *
 * Documented channels: standalone installer (recommended), npm `@openai/codex`, and
 * Homebrew cask `codex`. AgentO auto-installs with npm; update/uninstall detect the
 * active installation before touching a package manager and otherwise fall back to the
 * documented manual path.
 */
export function createCodexInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const locate = createLocator(options);
  const windows = platform === 'win32';

  return {
    agentId: 'codex' as AgentId,

    manualInstructions: {
      commands: [`npm install -g ${NPM_PACKAGE}`],
      docsUrl: DOCS_URL,
    },

    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('codex', defaultVersionRegex, signal);
    },

    async checkEnvironment(): Promise<EnvCheckResult> {
      if (!(await commandAvailable('npm'))) return { ok: false, missing: ['npm'] };
      return { ok: true, missing: [] };
    },

    install: () => runNpm(['install', '-g', NPM_PACKAGE], { platform }),

    async update(): Promise<InstallResult> {
      const location = await locate('codex');
      if (!location) {
        return manualActionError('update', 'Codex CLI', null, [], DOCS_URL);
      }
      if (locationMatches(location, (candidate) => candidate.includes('/.codex/packages/app-server-daemon/'))) {
        return { success: false, error: 'The Codex on PATH belongs to the Codex desktop app. Manage it in the desktop app; installing another CLI will not update this copy.' };
      }
      if (isNpmInstall(location)) {
        return runNpm(['install', '-g', NPM_PACKAGE], { platform, location });
      }
      if (isBrewInstall(location)) {
        return runCommand('brew', ['upgrade', '--cask', 'codex'], { platform });
      }
      return manualActionError(
        'update',
        'Codex CLI',
        location,
        windows
          ? [
              'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
              'codex update',
            ]
          : ['curl -fsSL https://chatgpt.com/codex/install.sh | sh', 'codex update'],
        DOCS_URL,
      );
    },

    async uninstall(): Promise<InstallResult> {
      const location = await locate('codex');
      if (!location) {
        return manualActionError('uninstall', 'Codex CLI', null, [], DOCS_URL);
      }
      if (locationMatches(location, (candidate) => candidate.includes('/.codex/packages/app-server-daemon/'))) {
        return { success: false, error: 'The Codex on PATH belongs to the Codex desktop app. Manage it in the desktop app; installing another CLI will not update this copy.' };
      }
      if (isNpmInstall(location)) {
        return runNpm(['uninstall', '-g', NPM_PACKAGE], { platform, location });
      }
      if (isBrewInstall(location)) {
        return runCommand('brew', ['uninstall', '--cask', 'codex'], { platform });
      }
      return manualActionError('uninstall', 'Codex CLI', location, [], DOCS_URL);
    },
  };
}

export const codexInstaller = createCodexInstaller();
