import type { AgentInstaller, InstallCheckResult, EnvCheckResult, InstallResult } from './base.js';
import type { AgentId } from '../config/schema.js';
import { probeVersion, runCommand } from './shared.js';

const POSIX_INSTALL = 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
const WINDOWS_GUIDE = '# Official Windows install steps: https://antigravity.google/docs/getting-started/';
const MANUAL_ONLY =
  'Automatic installation of Google Antigravity CLI is not supported. Follow the official guide.';

/**
 * Manual-only installer for Google Antigravity CLI (`agy`).
 *
 * AgentO only detects the installed binary and shows the official installation
 * guide. On explicit update it invokes agy’s native updater. It never signs in or patches settings.
 */
export const agyInstaller: AgentInstaller = {
  agentId: 'agy' as AgentId,
  manualOnly: true,

  manualInstructions: {
    commands: [POSIX_INSTALL],
    docsUrl: 'https://antigravity.google/docs/getting-started/',
    windows: { commands: [WINDOWS_GUIDE] },
  },

  /** `agy --version` prints the bare version (for example `1.5.32`). */
  async checkInstalled(signal?: AbortSignal): Promise<InstallCheckResult> {
    return probeVersion('agy', undefined, signal, { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  },

  async checkEnvironment(): Promise<EnvCheckResult> {
    return { ok: false, missing: ['manual installation'] };
  },

  update: () => runCommand('agy', ['update']),

  async install(): Promise<InstallResult> {
    return { success: false, error: MANUAL_ONLY };
  },
};
