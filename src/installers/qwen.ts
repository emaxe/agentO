import { createNpmInstaller } from './npm.js';
import type { InstallerOptions } from './shared.js';
import type { AgentId } from '../config/schema.js';

const STANDALONE_UNINSTALL_POSIX =
  'curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/uninstall-qwen-standalone.sh | bash';
const STANDALONE_UNINSTALL_WINDOWS =
  'irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/uninstall-qwen-standalone.ps1 | iex';

export function createQwenInstaller(options: InstallerOptions = {}) {
  const platform = options.platform ?? process.platform;
  return createNpmInstaller(
    {
      agentId: 'qwen' as AgentId,
      command: 'qwen',
      packageName: '@qwen-code/qwen-code@latest',
      docsUrl: 'https://github.com/QwenLM/qwen-code',
      displayName: 'Qwen CLI',
      installFlags: [],
      manualCommands: ['npm install -g @qwen-code/qwen-code@latest'],
      uninstallManualCommands: [
        platform === 'win32' ? STANDALONE_UNINSTALL_WINDOWS : STANDALONE_UNINSTALL_POSIX,
        '# or: brew uninstall qwen-code',
      ],
      updateManualCommands: [
        '# Update using the method that installed Qwen Code (documented install commands are in the docs)',
      ],
    },
    options,
  );
}

export const qwenInstaller = createQwenInstaller();
