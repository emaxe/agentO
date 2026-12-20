import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import {
  commandAvailable,
  probeVersion,
  runCommand,
  type InstallerOptions,
} from './shared.js';
import { createLocator } from './provenance.js';

/**
 * Official Hermes installers. `--non-interactive` / `-NonInteractive` keeps the
 * installer non-interactive: AgentO configures the model/provider itself, so the
 * bundled setup wizard would only compete with the generated config.
 */
const POSIX_INSTALL =
  'curl -fsSL https://hermesagent.com/install.sh | bash -s -- --non-interactive';
const WINDOWS_INSTALL =
  '& ([scriptblock]::Create((irm https://hermesagent.com/install.ps1))) -NonInteractive';
const WINDOWS_COMMAND = `$ErrorActionPreference = 'Stop'; ${WINDOWS_INSTALL}`;

export interface HermesInstallerOptions extends InstallerOptions {
  /** Which registry entry this installer belongs to (CLI or Desktop). */
  agentId?: AgentId;
}

/**
 * Installer for Hermes Agent and Hermes Desktop.
 *
 * Hermes is a Python/git distribution, not an npm package:
 * - POSIX: the official shell script (needs `bash`, `curl`, `git`, `tar`).
 * - win32: the official PowerShell one-liner.
 * Both agents share one binary/source checkout, so install/update/uninstall are identical.
 * Update and uninstall use Hermes' own provenance-aware commands with unattended flags.
 */
export function createHermesInstaller(options: HermesInstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const windows = platform === 'win32';
  const agentId = options.agentId ?? ('hermes' as AgentId);
  const locate = createLocator(options);

  const runPowerShell = (): Promise<InstallResult> =>
    runCommand(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_COMMAND],
      { platform },
    );

  return {
    agentId,

    manualInstructions: {
      commands: [POSIX_INSTALL],
      docsUrl: 'https://github.com/NousResearch/hermes-agent',
      windows: { commands: [WINDOWS_INSTALL] },
    },

    /** `hermes --version` prints `Hermes Agent v0.20.0 (2026.8.3)`. */
    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('hermes', undefined, signal);
    },

    /** POSIX needs bash/curl/git/tar for the install script; Windows needs PowerShell. */
    async checkEnvironment(): Promise<EnvCheckResult> {
      if (windows) {
        return (await locate('powershell.exe'))
          ? { ok: true, missing: [] }
          : { ok: false, missing: ['powershell.exe'] };
      }

      const missing: string[] = [];
      for (const dependency of ['bash', 'curl', 'git', 'tar']) {
        if (!(await commandAvailable(dependency))) missing.push(dependency);
      }
      return missing.length === 0 ? { ok: true, missing: [] } : { ok: false, missing };
    },

    async install(): Promise<InstallResult> {
      return windows
        ? runPowerShell()
        : runCommand('bash', ['-o', 'pipefail', '-c', POSIX_INSTALL], { platform });
    },

    /** `--yes` skips config-migration and git-update prompts for unattended runs. */
    async update(): Promise<InstallResult> {
      return runCommand('hermes', ['update', '--yes'], { platform });
    },

    /** The native prompt lets the person choose whether to preserve profiles and data. */
    async uninstall(): Promise<InstallResult> {
      return {
        success: false,
        error: 'Hermes shares its installation and data with Hermes Desktop. Use `hermes uninstall --dry-run`, then remove it interactively or through its original package manager.',
      };
    },
  };
}

export const hermesInstaller = createHermesInstaller({ agentId: 'hermes' as AgentId });

export const hermesDesktopInstaller = createHermesInstaller({
  agentId: 'hermes-desktop' as AgentId,
});
