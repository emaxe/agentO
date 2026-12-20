import type { AgentInstaller } from './base.js';
import {
  commandAvailable,
  probeVersion,
  runCommand,
  type InstallerOptions,
} from './shared.js';
import { createLocator, locationMatches, manualActionError } from './provenance.js';

const LEGACY_PACKAGE = 'kimi-cli';
const DOCS_URL = 'https://www.kimi.com/code/docs/en/kimi-code-cli/guides/migration';
const UV_INSTALL = 'uv tool install --python 3.13 kimi-cli';

/**
 * This AgentO adapter manages the legacy ~/.kimi configuration. The modern
 * @moonshot-ai/kimi-code distribution reads ~/.kimi-code instead, and is not
 * an in-place upgrade of this adapter. Don't replace a user's active Kimi.
 */
export function createKimiInstaller(options: InstallerOptions = {}): AgentInstaller {
  const platform = options.platform ?? process.platform;
  const locate = createLocator(options);
  return {
    agentId: 'kimi',
    manualInstructions: {
      commands: [
        UV_INSTALL,
        '# Install uv if missing: https://docs.astral.sh/uv/getting-started/installation/',
        '# AgentO manages legacy kimi-cli only; the modern kimi-code CLI needs a different adapter.',
      ],
      docsUrl: DOCS_URL,
    },
    async checkInstalled(signal) {
      const result = await probeVersion('kimi', undefined, signal);
      if (!result.installed) return result;
      const location = await locate('kimi');
      // A known modern npm or native installation must not be reported as a
      // confirmed match for the legacy config. Keep unknown provenance unknown.
      if (location && locationMatches(location, (candidate) =>
        candidate.includes('/@moonshot-ai/kimi-code/') ||
        candidate.includes('/.kimi-code/'),
      )) return { installed: false, reason: 'failed' };
      return result;
    },
    async checkEnvironment() {
      return (await commandAvailable('uv'))
        ? { ok: true, missing: [] }
        : { ok: false, missing: ['uv'] };
    },
    async install() {
      if (await locate('kimi')) {
        return { success: false, error: 'A Kimi executable is already on PATH. AgentO will not replace it or migrate its data automatically.' };
      }
      return runCommand('uv', ['tool', 'install', '--python', '3.13', LEGACY_PACKAGE], { platform });
    },
    async update() {
      const location = await locate('kimi');
      if (!location || !locationMatches(location, (candidate) => candidate.includes('/uv/tools/kimi-cli/'))) {
        return manualActionError('update', 'legacy Kimi CLI', location, ['uv tool upgrade kimi-cli (only for legacy uv installs)'], DOCS_URL);
      }
      return runCommand('uv', ['tool', 'upgrade', LEGACY_PACKAGE], { platform });
    },
    async uninstall() {
      const location = await locate('kimi');
      if (!location || !locationMatches(location, (candidate) => candidate.includes('/uv/tools/kimi-cli/'))) {
        return manualActionError('uninstall', 'legacy Kimi CLI', location, [], DOCS_URL);
      }
      return runCommand('uv', ['tool', 'uninstall', LEGACY_PACKAGE], { platform });
    },
  };
}

export const kimiInstaller = createKimiInstaller();
