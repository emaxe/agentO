import type { AgentAdapter } from './base.js';
import type { Profile, Provider } from '../config/schema.js';

export const AGY_NATIVE_ONLY_MESSAGE =
  'Antigravity CLI uses native Google sign-in and cannot run AgentO API profiles. Launch it with "agento agy" or from the Antigravity CLI main-menu entry.';

function rejectProfileLaunch(): never {
  throw new Error(AGY_NATIVE_ONLY_MESSAGE);
}

/**
 * Registry-only descriptor for Google Antigravity CLI (`agy`).
 *
 * It is intentionally not a config adapter: AgentO never reads, migrates,
 * patches, or backs up Antigravity auth/settings files. Ordinary API profiles
 * are never compatible with it; the native launcher owns its launch path.
 */
export const agyAdapter: AgentAdapter = {
  id: 'agy',
  displayName: 'Antigravity CLI',
  nativeOnly: true,
  supportedProviderTypes: [],
  configPaths() {
    return {
      global: 'Native Google sign-in (not managed by AgentO)',
      project: 'Native Google sign-in (not managed by AgentO)',
    };
  },
  async readConfig(): Promise<null> {
    return null;
  },
  buildConfig(_profile: Profile, _providers: Provider[]): Record<string, unknown> {
    return rejectProfileLaunch();
  },
  async writeConfig(): Promise<void> {
    rejectProfileLaunch();
  },
};
