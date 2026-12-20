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
  isNixInstall,
  isNpmInstall,
  manualActionError,
} from './provenance.js';
import { runNpm } from './npm.js';

const NPM_PACKAGE = '@earendil-works/pi-coding-agent';
const DOCS_URL = 'https://pi.dev/docs/latest/quickstart';

/**
 * Installer for Pi.
 *
 * Documented channels: pi.dev install scripts (self-updated with `pi update`) or npm
 * with `--ignore-scripts`. AgentO auto-installs with npm; updates use npm for an npm-owned
 * binary and `pi update` for installer-owned binaries; Nix installs stay package-manager owned.
 */
export function createPiInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const locate = createLocator(options);
  const windows = platform === 'win32';

  return {
    agentId: 'pi' as AgentId,

    manualInstructions: {
      commands: [`npm install -g --ignore-scripts ${NPM_PACKAGE}`],
      docsUrl: DOCS_URL,
    },

    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('pi', defaultVersionRegex, signal);
    },

    async checkEnvironment(): Promise<EnvCheckResult> {
      if (!(await commandAvailable('npm'))) return { ok: false, missing: ['npm'] };
      return { ok: true, missing: [] };
    },

    install: () => runNpm(['install', '-g', '--ignore-scripts', NPM_PACKAGE], { platform }),

    async update(): Promise<InstallResult> {
      const location = await locate('pi');
      if (!location) {
        return manualActionError('update', 'Pi', null, [], DOCS_URL);
      }
      if (isNpmInstall(location)) {
        return runNpm(
          ['install', '-g', '--ignore-scripts', `${NPM_PACKAGE}@latest`],
          { platform, location },
        );
      }
      if (isNixInstall(location)) {
        return manualActionError(
          'update',
          'Pi',
          location,
          ['nix profile upgrade pi'],
          DOCS_URL,
        );
      }
      return runCommand('pi', ['update'], { platform });
    },

    async uninstall(): Promise<InstallResult> {
      const location = await locate('pi');
      if (!location) {
        return manualActionError('uninstall', 'Pi', null, [], DOCS_URL);
      }
      if (isNpmInstall(location)) {
        return runNpm(['uninstall', '-g', NPM_PACKAGE], { platform, location });
      }
      return manualActionError(
        'uninstall',
        'Pi',
        location,
        windows
          ? ['powershell -c "irm https://pi.dev/install.ps1 | iex"', 'nix profile remove pi']
          : ['curl -fsSL https://pi.dev/install.sh | sh', 'nix profile remove pi'],
        DOCS_URL,
      );
    },
  };
}

export const piInstaller = createPiInstaller();
