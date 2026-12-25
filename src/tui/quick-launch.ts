import { describeIncompatibility } from '../agents/compatibility.js';
import { getAgent, type AgentRegistryEntry } from '../agents/registry.js';
import type { AgentOConfig, Profile } from '../config/schema.js';
import { resolveBaseModel } from '../adapters/resolve-base-model.js';
import {
  getWorkspaceEntry,
  type NamedPin,
  type LastLaunch,
  type UiState,
} from '../config/ui-state.js';

export interface ResolvedLaunch {
  ref: NamedPin;
  profile: Profile;
  agent: AgentRegistryEntry;
  profileName: string;
  agentLabel: string;
  model?: string;
  providerName?: string;
  pinned?: boolean;
}

export type LaunchResolution =
  | { ok: true; launch: ResolvedLaunch }
  | { ok: false; reason: string };

const MAX_RECENT_DISPLAY = 3;

export function resolveLaunchReference(
  config: AgentOConfig,
  ref: NamedPin,
  dev?: boolean,
): LaunchResolution {
  const profile = config.profiles.find((candidate) => candidate.id === ref.profileId);
  if (!profile) {
    return { ok: false, reason: `Profile "${ref.profileId}" no longer exists.` };
  }
  const agent = getAgent(ref.agentId, { dev: dev ?? true });
  if (!agent) {
    return { ok: false, reason: `Agent "${ref.agentId}" is not available.` };
  }
  const incompatible = describeIncompatibility(agent.adapter, profile, config.providers);
  if (incompatible) return { ok: false, reason: incompatible };
  const selected = agent.adapter.resolveModel?.(profile, config.providers) ?? resolveBaseModel(profile, config.providers);
  const model = selected.model.model;
  const providerName = selected.provider.name;
  return {
    ok: true,
    launch: {
      ref,
      profile,
      agent,
      profileName: profile.name,
      agentLabel: agent.label,
      ...(model ? { model } : {}),
      ...(providerName ? { providerName } : {}),
    },
  };
}

export interface QuickLaunchView {
  workspace: string;
  pinned: ResolvedLaunch[];
  recent: ResolvedLaunch[];
  workspaceLast?: ResolvedLaunch;
  fallbackLast?: ResolvedLaunch;
  repeat?: { launch: ResolvedLaunch; needsReview: boolean };
  last?: ResolvedLaunch;
  lastNeedsReview: boolean;
  invalidReferences?: number;
  preferred?: ResolvedLaunch;
  invalidPreference?: boolean;
}

function combinationKey(ref: LastLaunch): string {
  return `${ref.profileId}\0${ref.agentId}`;
}

function refKey(ref: LastLaunch): string {
  return `${ref.profileId}\0${ref.agentId}\0${ref.mode}\0${ref.scope}`;
}

/**
 * Resolves the current workspace's pins/recent runs for the main menu.
 *
 * Stale profile/agent/provider references are omitted and can never launch.
 * The global legacy lastLaunch is only exposed as a fallback that requires
 * normal review; it never changes the launch directory (callers always use
 * process.cwd()).
 */
export function buildQuickLaunchView(
  config: AgentOConfig,
  ui: UiState,
  workspace: string,
  dev?: boolean,
): QuickLaunchView {
  const entry = getWorkspaceEntry(ui, workspace);
  const preferred = entry?.preferred ? resolveLaunchReference(config, entry.preferred, dev) : undefined;
  const pinned: ResolvedLaunch[] = [];
  const pinnedCombos = new Set<string>();
  for (const ref of entry?.pins ?? []) {
    if (pinned.length >= 3) break;
    const combination = combinationKey(ref);
    if (pinnedCombos.has(combination)) continue;
    const resolved = resolveLaunchReference(config, ref, dev);
    if (!resolved.ok) continue;
    pinned.push({ ...resolved.launch, pinned: true });
    pinnedCombos.add(combination);
  }

  let workspaceLast: ResolvedLaunch | undefined;
  const recentCandidates: ResolvedLaunch[] = [];
  const seenRecent = new Set<string>();
  for (const ref of entry?.recent ?? []) {
    const resolved = resolveLaunchReference(config, ref, dev);
    if (!resolved.ok) continue;
    if (!workspaceLast) workspaceLast = resolved.launch;
    const key = refKey(ref);
    if (seenRecent.has(key)) continue;
    seenRecent.add(key);
    recentCandidates.push(resolved.launch);
  }

  const recent = recentCandidates
    .filter((launch) => !pinnedCombos.has(combinationKey(launch.ref)))
    .slice(0, MAX_RECENT_DISPLAY)
    .map((launch) => ({ ...launch, pinned: false }));

  let fallbackLast: ResolvedLaunch | undefined;
  if (!workspaceLast && ui.lastLaunch) {
    const resolved = resolveLaunchReference(config, ui.lastLaunch, dev);
    if (resolved.ok) fallbackLast = resolved.launch;
  }

  const repeat = workspaceLast
    ? { launch: workspaceLast, needsReview: false }
    : fallbackLast
      ? { launch: fallbackLast, needsReview: true }
      : undefined;
  const last = workspaceLast ?? fallbackLast;

  const invalidReferences = [...(entry?.pins ?? []), ...(entry?.recent ?? []), ...(ui.lastLaunch ? [ui.lastLaunch] : [])].filter(ref => !resolveLaunchReference(config, ref, dev).ok).length;
  return {
    workspace,
    ...(preferred?.ok ? { preferred: preferred.launch } : preferred ? { invalidPreference: true } : {}),
    ...(invalidReferences ? { invalidReferences } : {}),
    pinned,
    recent,
    ...(workspaceLast ? { workspaceLast } : {}),
    ...(fallbackLast ? { fallbackLast } : {}),
    ...(repeat ? { repeat } : {}),
    ...(last ? { last } : {}),
    lastNeedsReview: Boolean(!workspaceLast && fallbackLast),
  };
}
