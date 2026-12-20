import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import {
  commandAvailable,
  defaultVersionRegex,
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

const NPM_PACKAGE = '@anthropic-ai/claude-code';
const DOCS_URL = 'https://docs.anthropic.com/en/docs/claude-code/setup';
const WINGET_ID = 'Anthropic.ClaudeCode';

function isClaudeNative(location: ExecutableLocation): boolean {
  return locationMatches(
    location,
    (entry) =>
      entry.includes('/.local/share/claude/versions/') ||
      /\/\.local\/bin\/claude(?:\.exe)?$/.test(entry),
  );
}

function claudeBrewCask(location: ExecutableLocation): string | null {
  if (!isBrewInstall(location)) return null;
  if (locationMatches(location, (entry) => entry.includes('/caskroom/claude-code@latest/'))) {
    return 'claude-code@latest';
  }
  if (locationMatches(location, (entry) => entry.includes('/caskroom/claude-code/'))) {
    return 'claude-code';
  }
  return null;
}

/**
 * Installer for Claude Code.
 *
 * Documented installs include the native installer, npm, Homebrew cask and WinGet.
 * AgentO installs with the documented npm package; updates route by actual installation
 * provenance (npm / native launcher / Homebrew / WinGet) and refuse unknown channels
 * rather than running a package manager against another copy.
 */
export function createClaudeCodeInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const locate = createLocator(options);
  const windows = platform === 'win32';

  return {
    agentId: 'claude-code' as AgentId,

    manualInstructions: {
      commands: [`npm install -g ${NPM_PACKAGE}@latest`],
      docsUrl: DOCS_URL,
    },

    async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
      return probeVersion('claude', defaultVersionRegex, signal);
    },

    async checkEnvironment(): Promise<EnvCheckResult> {
      if (!(await commandAvailable('npm'))) return { ok: false, missing: ['npm'] };
      return { ok: true, missing: [] };
    },

    install: () => runNpm(['install', '-g', `${NPM_PACKAGE}@latest`], { platform }),

    async update(): Promise<InstallResult> {
      const location = await locate('claude');
      if (!location) {
        return manualActionError('update', 'Claude Code', null, [], DOCS_URL);
      }
      if (isNpmInstall(location)) {
        return runNpm(['install', '-g', `${NPM_PACKAGE}@latest`], { platform, location });
      }
      if (isClaudeNative(location)) {
        return runCommand('claude', ['update'], { platform });
      }
      const cask = claudeBrewCask(location);
      if (cask) {
        return runCommand('brew', ['upgrade', cask], { platform });
      }
      if (isWingetInstall(location)) {
        return runCommand(
          'winget',
          [
            'upgrade',
            WINGET_ID,
            '-e',
            '--accept-source-agreements',
            '--accept-package-agreements',
          ],
          { platform },
        );
      }
      return manualActionError(
        'update',
        'Claude Code',
        location,
        [
          'claude update',
          `npm install -g ${NPM_PACKAGE}@latest`,
          'brew upgrade claude-code',
          `winget upgrade ${WINGET_ID}`,
        ],
        DOCS_URL,
      );
    },

    async uninstall(): Promise<InstallResult> {
      const location = await locate('claude');
      if (!location) {
        return manualActionError('uninstall', 'Claude Code', null, [], DOCS_URL);
      }
      if (isNpmInstall(location)) {
        return runNpm(['uninstall', '-g', NPM_PACKAGE], { platform, location });
      }
      const cask = claudeBrewCask(location);
      if (cask) {
        return runCommand('brew', ['uninstall', '--cask', cask], { platform });
      }
      if (isWingetInstall(location)) {
        return runCommand('winget', ['uninstall', WINGET_ID], { platform });
      }
      if (isClaudeNative(location)) {
        return manualActionError(
          'uninstall',
          'Claude Code',
          location,
          windows
            ? [
                'Remove-Item -Path "$env:USERPROFILE\\.local\\bin\\claude.exe" -Force',
                'Remove-Item -Path "$env:USERPROFILE\\.local\\share\\claude" -Recurse -Force',
              ]
            : ['rm -f ~/.local/bin/claude', 'rm -rf ~/.local/share/claude'],
          DOCS_URL,
        );
      }
      return manualActionError('uninstall', 'Claude Code', location, [], DOCS_URL);
    },
  };
}

export const claudeCodeInstaller = createClaudeCodeInstaller();
