import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import {
  commandAvailable,
  probeVersion,
  runCommand,
  type InstallerOptions,
} from './shared.js';
import {
  createLocator,
  isBrewInstall,
  manualActionError,
} from './provenance.js';

const FORMULA = 'block-goose-cli';
const SCRIPT_COMMAND =
  'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash';
const DOCS_URL = 'https://goose-docs.ai/docs/getting-started/installation';
const WINDOWS_MANUAL = [
  SCRIPT_COMMAND,
  '# or in PowerShell:',
  'Invoke-WebRequest -Uri "https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1" -OutFile "download_cli.ps1"',
  '.\\download_cli.ps1',
];
const WINDOWS_UNSUPPORTED =
  'Automatic installation of Goose is not supported on Windows. Use the manual instructions.';

/**
 * Installer for the Goose CLI agent.
 *
 * - macOS: Homebrew formula when `brew` is available, otherwise the official script.
 * - Linux: the official script (`CONFIGURE=false` for unattended installs).
 * - Windows: documented Git Bash/PowerShell manual steps only (the script configuration
 *   flow is interactive and has no documented noninteractive switch).
 * Updates use Homebrew for brew-owned installs and `goose update` otherwise.
 */
export function createGooseInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const windows = platform === 'win32';
  const darwin = platform === 'darwin';
  const locate = createLocator(options);
  const posixManual = darwin
    ? [SCRIPT_COMMAND, `# or: brew install ${FORMULA}`]
    : [SCRIPT_COMMAND];

  return {
    agentId: 'goose' as AgentId,

    manualInstructions: {
      commands: windows ? WINDOWS_MANUAL : posixManual,
      docsUrl: DOCS_URL,
      windows: { commands: WINDOWS_MANUAL },
    },

    /** Checks whether `goose --version` succeeds and parses the version string. */
    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('goose', undefined, signal);
    },

    /** Verifies that an automatic install channel is available. */
    async checkEnvironment(): Promise<EnvCheckResult> {
      if (windows) return { ok: false, missing: ['manual installation'] };
      if (darwin && (await commandAvailable('brew'))) return { ok: true, missing: [] };
      const [bash, curl] = await Promise.all([
        commandAvailable('bash'),
        commandAvailable('curl'),
      ]);
      if (bash && curl) return { ok: true, missing: [] };
      const missing: string[] = [];
      if (darwin) missing.push('brew');
      if (!curl) missing.push('curl');
      if (!bash) missing.push('bash');
      return { ok: false, missing };
    },

    async install(): Promise<InstallResult> {
      if (windows) return { success: false, error: WINDOWS_UNSUPPORTED };
      if (darwin && (await commandAvailable('brew'))) {
        return runCommand('brew', ['install', FORMULA], { platform });
      }
      const [bash, curl] = await Promise.all([
        commandAvailable('bash'),
        commandAvailable('curl'),
      ]);
      if (!bash || !curl) {
        return {
          success: false,
          error: 'No supported installer found: brew, or curl and bash, are required.',
        };
      }
      return runCommand('bash', ['-o', 'pipefail', '-c', SCRIPT_COMMAND], { platform });
    },

    async update(): Promise<InstallResult> {
      const location = await locate('goose');
      if (!location) {
        return manualActionError('update', 'Goose', null, [], DOCS_URL);
      }
      if (isBrewInstall(location)) {
        return runCommand('brew', ['upgrade', FORMULA], { platform });
      }
      return runCommand('goose', ['update'], { platform });
    },

    async uninstall(): Promise<InstallResult> {
      const location = await locate('goose');
      if (!location) {
        return manualActionError('uninstall', 'Goose', null, [], DOCS_URL);
      }
      if (isBrewInstall(location)) {
        return runCommand('brew', ['uninstall', FORMULA], { platform });
      }
      return manualActionError(
        'uninstall',
        'Goose',
        location,
        [`# Remove the Goose executable at ${location.path}`],
        DOCS_URL,
      );
    },
  };
}

export const gooseInstaller = createGooseInstaller();
