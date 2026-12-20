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
  isNpmInstall,
  manualActionError,
} from './provenance.js';
import { runNpm } from './npm.js';

const NPM_PACKAGE = '@kilocode/cli';
const DOCS_URL = 'https://kilo.ai/docs/code-with-ai/platforms/cli';

/**
 * Installer for Kilo Code CLI.
 *
 * Documented install: npm `@kilocode/cli`. Updates use npm for npm-owned installs and
 * `kilo upgrade` otherwise. `kilo uninstall` removes related files, so non-npm removal
 * is left to the documented manual command instead of being run automatically.
 */
export function createKiloInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const locate = createLocator(options);

  return {
    agentId: 'kilo' as AgentId,

    manualInstructions: {
      commands: [`npm install -g ${NPM_PACKAGE}`],
      docsUrl: DOCS_URL,
    },

    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('kilo', defaultVersionRegex, signal);
    },

    async checkEnvironment(): Promise<EnvCheckResult> {
      if (!(await commandAvailable('npm'))) return { ok: false, missing: ['npm'] };
      return { ok: true, missing: [] };
    },

    install: () => runNpm(['install', '-g', NPM_PACKAGE], { platform }),

    async update(): Promise<InstallResult> {
      const location = await locate('kilo');
      if (!location) {
        return manualActionError('update', 'Kilo Code', null, [], DOCS_URL);
      }
      if (isNpmInstall(location)) {
        return runNpm(['install', '-g', `${NPM_PACKAGE}@latest`], { platform, location });
      }
      return runCommand('kilo', ['upgrade'], { platform });
    },

    async uninstall(): Promise<InstallResult> {
      const location = await locate('kilo');
      if (!location) {
        return manualActionError('uninstall', 'Kilo Code', null, [], DOCS_URL);
      }
      if (isNpmInstall(location)) {
        return runNpm(['uninstall', '-g', NPM_PACKAGE], { platform, location });
      }
      return manualActionError(
        'uninstall',
        'Kilo Code',
        location,
        ['kilo uninstall'],
        DOCS_URL,
      );
    },
  };
}

export const kiloInstaller = createKiloInstaller();
