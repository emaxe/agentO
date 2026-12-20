import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import {
  commandAvailable,
  defaultVersionRegex,
  probeVersion,
  runCommand,
  type InstallerOptions,
  type ExecutableLocation,
} from './shared.js';
import {
  createLocator,
  isNpmInstall,
  manualActionError,
} from './provenance.js';
import { npmPrefixFor } from './npm-prefix.js';

export interface NpmInstallerConfig {
  readonly agentId: AgentId;
  readonly command: string;
  readonly packageName: string;
  readonly docsUrl: string;
  readonly versionRegex?: RegExp;
  /** Flags inserted before the package spec for install/update, e.g. `--ignore-scripts`. */
  readonly installFlags?: readonly string[];
  /** Display name used in provenance error messages; defaults to the command. */
  readonly displayName?: string;
  readonly manualCommands?: readonly string[];
  readonly windowsManualCommands?: readonly string[];
  readonly updateManualCommands?: readonly string[];
  readonly uninstallManualCommands?: readonly string[];
  /** Platforms where automatic installation is intentionally unsupported. */
  readonly unsupportedPlatforms?: readonly NodeJS.Platform[];
  readonly unsupportedMessage?: string;
  readonly unsupportedMissing?: string;
}

export interface RunNpmOptions {
  platform?: NodeJS.Platform;
  location?: ExecutableLocation;
  extraEnv?: Record<string, string>;
}

export function cleanPackageName(packageName: string): string {
  return packageName.replace(/@[^@/]+$/, '');
}

/** What to try when npm cannot write to its global prefix. */
export function permissionHint(platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? 'Permission denied. Point npm at a user-writable prefix: npm config set prefix %APPDATA%\\npm'
    : 'Permission denied. Point npm at a user-writable prefix: npm config set prefix ~/.npm-global (and add its bin directory to PATH)';
}

/** Runs `npm <args>`; a successful run invalidates the cached PATH. */
export function runNpm(args: string[], opts: RunNpmOptions = {}): Promise<InstallResult> {
  const platform = opts.platform ?? process.platform;
  const prefix = opts.location ? npmPrefixFor(opts.location, platform) : undefined;
  if (opts.location && !prefix) {
    return Promise.resolve({ success: false, error: 'Could not identify the active npm prefix. Update using the package manager that installed this CLI.' });
  }
  return runCommand('npm', prefix ? [...args, '--prefix', prefix] : args, {
    permissionHint: permissionHint(platform),
    platform,
    extraEnv: opts.extraEnv,
  });
}

export function createNpmInstaller(
  config: NpmInstallerConfig,
  options: InstallerOptions = {},
): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const versionRegex = config.versionRegex ?? defaultVersionRegex;
  const locate = createLocator(options);
  const displayName = config.displayName ?? config.command;
  const installFlags = config.installFlags ?? [];
  const manualCommands = [
    ...(config.manualCommands ?? [`npm install -g ${config.packageName}`]),
  ];
  const updateManualCommands = [...(config.updateManualCommands ?? [])];
  const uninstallManualCommands = [...(config.uninstallManualCommands ?? [])];
  const unsupportedReason = config.unsupportedPlatforms?.includes(platform)
    ? (config.unsupportedMessage ?? `Automatic installation is not supported on ${platform}.`)
    : null;

  const unsupportedResult = (): InstallResult => ({
    success: false,
    error: unsupportedReason ?? 'Automatic installation is not supported on this platform.',
  });

  return {
    agentId: config.agentId,

    manualInstructions: {
      commands: manualCommands,
      docsUrl: config.docsUrl,
      ...(config.windowsManualCommands
        ? { windows: { commands: [...config.windowsManualCommands] } }
        : {}),
    },

    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion(config.command, versionRegex, signal);
    },

    async checkEnvironment(): Promise<EnvCheckResult> {
      if (unsupportedReason) {
        return { ok: false, missing: [config.unsupportedMissing ?? 'manual installation'] };
      }
      if (!(await commandAvailable('npm'))) {
        return { ok: false, missing: ['npm'] };
      }
      return { ok: true, missing: [] };
    },

    async install(): Promise<InstallResult> {
      if (unsupportedReason) return unsupportedResult();
      return runNpm(['install', '-g', ...installFlags, config.packageName], { platform });
    },

    async update(): Promise<InstallResult> {
      if (unsupportedReason) return unsupportedResult();
      const location = await locate(config.command);
      if (!location) {
        return manualActionError('update', displayName, null, [], config.docsUrl);
      }
      if (!isNpmInstall(location)) {
        return manualActionError(
          'update',
          displayName,
          location,
          updateManualCommands,
          config.docsUrl,
        );
      }
      return runNpm(
        ['install', '-g', ...installFlags, `${cleanPackageName(config.packageName)}@latest`],
        { platform, location },
      );
    },

    async uninstall(): Promise<InstallResult> {
      if (unsupportedReason) return unsupportedResult();
      const location = await locate(config.command);
      if (!location) {
        return manualActionError('uninstall', displayName, null, [], config.docsUrl);
      }
      if (!isNpmInstall(location)) {
        return manualActionError(
          'uninstall',
          displayName,
          location,
          uninstallManualCommands,
          config.docsUrl,
        );
      }
      return runNpm(['uninstall', '-g', cleanPackageName(config.packageName)], { platform, location });
    },
  };
}
