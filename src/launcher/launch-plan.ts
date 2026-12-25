import { createHash } from 'node:crypto';
import type { AgentAdapter, LaunchScope } from '../adapters/base.js';
import { resolveBaseModel } from '../adapters/resolve-base-model.js';
import type { LaunchMode, Profile, Provider } from '../config/schema.js';
import { collectProxyUpstreams, type ProxyCandidate } from '../proxy/openai-param-proxy.js';

/** One `modelProviders` entry as written by the Qwen adapter. */
export interface QwenModelEntry {
  id?: unknown;
  baseUrl?: unknown;
  [key: string]: unknown;
}

/** Purely describes Qwen's qualifying upstreams without opening a listener. */
export function qwenProxyUpstreams(config: Record<string, unknown>): string[] {
  const groups = config.modelProviders;
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return [];
  const candidates: ProxyCandidate[] = [];
  for (const value of Object.values(groups)) {
    if (!Array.isArray(value)) continue;
    for (const rawEntry of value) {
      if (typeof rawEntry !== 'object' || rawEntry === null) continue;
      const entry = rawEntry as QwenModelEntry;
      candidates.push({ model: String(entry.id ?? ''), baseUrl: String(entry.baseUrl ?? '') });
    }
  }

  return collectProxyUpstreams(candidates);
}

export function claudeProxyKind(provider: Provider, config: Record<string, unknown>): 'responses' | 'openai' | 'scrubber' | undefined {
  if (provider.type === 'anthropic-compatible') return;
  const env = config.env as Record<string, unknown> | undefined;
  if (typeof env?.ANTHROPIC_BASE_URL !== 'string' || !env.ANTHROPIC_BASE_URL) return;
  if (provider.type === 'responses-compatible' ||
      (provider.type === 'custom-api' && provider.customApiModes?.responses && !provider.customApiModes.anthropic && !provider.customApiModes.openai)) return 'responses';
  if (provider.type === 'openai-compatible' ||
      (provider.type === 'custom-api' && provider.customApiModes?.openai && !provider.customApiModes.anthropic)) return 'openai';
  return 'scrubber';
}

/** Public label only; upstream URLs and credentials stay in the generated config. */
export function describeLaunchConnection(adapter: AgentAdapter, profile: Profile, providers: Provider[], config?: Record<string, unknown>): 'Direct' | 'Via proxy' {
  const written = config ?? adapter.buildConfig(profile, providers);
  if (adapter.id === 'qwen') return qwenProxyUpstreams(written).length ? 'Via proxy' : 'Direct';
  if (adapter.id === 'claude-code') {
    return claudeProxyKind(resolveBaseModel(profile, providers).provider, written) ? 'Via proxy' : 'Direct';
  }
  return 'Direct';
}

export interface LaunchSelection {
  adapter: AgentAdapter;
  profile: Profile;
  providers: Provider[];
}

/** Sensitive material: internal to launcher; never return it from a UI preview. */
export function calculateLaunchMaterial({ adapter, profile, providers }: LaunchSelection) {
  const config = adapter.envOnly ? {} : adapter.buildConfig(profile, providers);
  const env = adapter.buildEnv?.(profile, providers);
  const args = adapter.buildArgs?.(profile);
  return { config, env, args, connection: describeLaunchConnection(adapter, profile, providers, config) };
}

/** Read-only expected paths, not a backup snapshot to reuse at execution time. */
export async function plannedPaths(adapter: AgentAdapter, scope: LaunchScope, cwd: string) {
  if (adapter.envOnly) return [];
  const paths = adapter.snapshotConfigFiles
    ? (await adapter.snapshotConfigFiles(scope, cwd)).map(file => file.path)
    : [adapter.configPaths(cwd)[scope]];
  return [...new Set(paths.filter(Boolean))];
}

/** Preserve the existing versioned digest; no secret or generated material is serialized to UI state. */
export function launchDigest(
  options: LaunchSelection & { mode: LaunchMode; scope: LaunchScope; cwd?: string },
  paths: string[],
  mergeEnabled: boolean,
  material = calculateLaunchMaterial(options),
): string {
  const ids = new Set(options.profile.models.map(model => model.providerId));
  return createHash('sha256').update(JSON.stringify({
    version: 1, agent: options.adapter.id, profile: options.profile,
    providers: options.providers.filter(provider => ids.has(provider.id)),
    mode: options.mode, scope: options.scope, cwd: options.cwd ?? process.cwd(), files: paths,
    config: material.config, env: material.env,
    ...(material.args?.length ? { args: material.args } : {}), mergeEnabled,
  })).digest('hex');
}

export interface LaunchConfirmation {
  fingerprint: string;
  mode: LaunchMode;
  modelOverride?: string;
}

export class LaunchReviewChangedError extends Error {
  constructor() {
    super('Launch configuration changed since review. Review the current configuration before launching.');
    this.name = 'LaunchReviewChangedError';
  }
}
