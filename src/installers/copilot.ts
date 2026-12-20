import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import {
  commandAvailable,
  probeVersion,
  runCommand,
  type ExecutableLocation,
  type InstallerOptions,
} from './shared.js';
import {
  createLocator,
  isBrewInstall,
  isNpmInstall,
  isWingetInstall,
  locationMatches,
  manualActionError,
} from './provenance.js';
import { runNpm } from './npm.js';

const WINGET_ID = 'GitHub.Copilot';
const NPM_PACKAGE = '@github/copilot';
const DOCS_URL = 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli';
const WINGET_FLAGS = ['--accept-source-agreements', '--accept-package-agreements'];
/** Documented npm workaround for users whose ~/.npmrc sets ignore-scripts=true. */
const NPM_SCRIPT_ENV = { npm_config_ignore_scripts: 'false' };

type Channel = 'brew' | 'winget' | 'npm';

const MANUAL_COMMANDS = {
  darwin: [
    'brew install --cask copilot-cli',
    '# or: npm install -g @github/copilot',
    '# or: curl -fsSL https://gh.io/copilot-install | bash',
  ],
  win32: [`winget install --id ${WINGET_ID} -e`, `npm install -g ${NPM_PACKAGE}`],
  linux: [
    `npm install -g ${NPM_PACKAGE}`,
    '# or: brew install --cask copilot-cli',
    '# or: curl -fsSL https://gh.io/copilot-install | bash',
  ],
};

function isScriptCopilot(location: ExecutableLocation): boolean {
  return locationMatches(
    location,
    (entry) =>
      /\/\.local\/bin\/copilot(?:\.exe)?$/.test(entry) ||
      /\/usr\/local\/bin\/copilot(?:\.exe)?$/.test(entry),
  );
}

/**
 * Installer for the GitHub Copilot CLI agent.
 *
 * Documented channels:
 * - macOS/Linux: Homebrew cask `copilot-cli`, npm `@github/copilot`, install script
 * - Windows: WinGet `GitHub.Copilot`, then npm
 *
 * Install chooses an available documented manager. Update and uninstall inspect the
 * active executable path and route only to that owning manager (or the CLI's documented
 * `copilot update` for script installs); unknown sources fall back to manual instructions.
 */
export function createCopilotInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const locate = createLocator(options);
  const key = platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'win32' : 'linux';

  async function pickInstallChannel(): Promise<Channel | null> {
    if (platform === 'darwin') {
      if (await commandAvailable('brew')) return 'brew';
      if (await commandAvailable('npm')) return 'npm';
      return null;
    }
    if (platform === 'win32') {
      if (await commandAvailable('winget')) return 'winget';
      if (await commandAvailable('npm')) return 'npm';
      return null;
    }
    if (await commandAvailable('npm')) return 'npm';
    if (await commandAvailable('brew')) return 'brew';
    return null;
  }

  async function runInstall(channel: Channel | null): Promise<InstallResult> {
    switch (channel) {
      case 'brew':
        return runCommand('brew', ['install', '--cask', 'copilot-cli'], { platform });
      case 'winget':
        return runCommand(
          'winget',
          ['install', '--id', WINGET_ID, '-e', ...WINGET_FLAGS],
          { platform },
        );
      case 'npm':
        return runNpm(['install', '-g', NPM_PACKAGE], { platform, extraEnv: NPM_SCRIPT_ENV });
      default:
        return { success: false, error: 'No supported package manager found' };
    }
  }

  async function runOwnedAction(action: 'update' | 'uninstall'): Promise<InstallResult> {
    const location = await locate('copilot');
    if (!location) {
      return manualActionError(action, 'GitHub Copilot CLI', null, [], DOCS_URL);
    }
    if (isNpmInstall(location)) {
      const args =
        action === 'update'
          ? ['install', '-g', NPM_PACKAGE]
          : ['uninstall', '-g', NPM_PACKAGE];
      return runNpm(args, { platform, location, extraEnv: NPM_SCRIPT_ENV });
    }
    if (isBrewInstall(location)) {
      return runCommand(
        'brew',
        [action === 'update' ? 'upgrade' : 'uninstall', '--cask', 'copilot-cli'],
        { platform },
      );
    }
    if (isWingetInstall(location)) {
      if (action === 'uninstall') {
        return runCommand('winget', ['uninstall', '--id', WINGET_ID, '-e'], { platform });
      }
      return runCommand(
        'winget',
        ['upgrade', '--id', WINGET_ID, '-e', ...WINGET_FLAGS],
        { platform },
      );
    }
    if (action === 'update' && isScriptCopilot(location)) {
      return runCommand('copilot', ['update'], { platform });
    }
    return manualActionError(
      action,
      'GitHub Copilot CLI',
      location,
      action === 'uninstall'
        ? [`# Remove the executable at ${location.path}`]
        : ['# Update with the method that installed Copilot CLI'],
      DOCS_URL,
    );
  }

  return {
    agentId: 'copilot' as AgentId,

    manualInstructions: {
      commands: MANUAL_COMMANDS[key],
      docsUrl: DOCS_URL,
      windows: { commands: MANUAL_COMMANDS.win32 },
    },

    /** Checks whether `copilot --version` succeeds and parses the version string. */
    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('copilot', /GitHub Copilot CLI (\d+\.\d+\.\d+[^\s]*)/, signal);
    },

    /** Verifies that a package manager for this platform is available. */
    async checkEnvironment(): Promise<EnvCheckResult> {
      if ((await pickInstallChannel()) !== null) return { ok: true, missing: [] };
      if (platform === 'darwin') return { ok: false, missing: ['brew', 'npm'] };
      if (platform === 'win32') return { ok: false, missing: ['winget', 'npm'] };
      return { ok: false, missing: ['npm', 'brew'] };
    },

    install: async () => runInstall(await pickInstallChannel()),
    update: () => runOwnedAction('update'),
    uninstall: () => runOwnedAction('uninstall'),
  };
}

export const copilotInstaller = createCopilotInstaller();
