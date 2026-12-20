import type { DescribeLaunchOptions, LaunchPreview } from '../launcher/preview.js';
import type { ConfirmedLaunch, LaunchMetadata } from '../config/ui-state.js';
import { canonicalWorkspace } from '../config/workspace.js';
import { isAbsolute, relative, resolve } from 'node:path';

export interface PreviewComparison {
  kind: 'first' | 'unchanged' | 'changed' | 'unknown';
  changes: string[];
  message: string;
}

export interface PreviewSummary {
  whatChanged: string[];
  where: string[];
  afterExit: string;
  globalFiles: string[];
  touchesGlobalFiles: boolean;
}

/** Builds persisted public metadata; credentials and endpoints never enter it. */
export function buildLaunchMetadata(
  options: DescribeLaunchOptions,
  preview: LaunchPreview,
  mergeEnabled: boolean,
  workspace: string = canonicalWorkspace(options.cwd ?? preview.cwd),
): LaunchMetadata {
  return {
    workspace,
    profileId: options.profile.id,
    profileName: options.profile.name,
    agentId: preview.agentId as LaunchMetadata['agentId'],
    agentLabel: preview.agentLabel,
    model: preview.model,
    providerName: preview.providerName,
    mode: preview.mode,
    scope: preview.scope,
    cwd: preview.cwd,
    envOnly: preview.envOnly,
    files: preview.files.map((file) => ({ path: file.path, action: file.action })),
    envKeys: [...preview.envKeys],
    mergeEnabled,
  };
}

function diffFiles(previous: LaunchMetadata['files'], current: LaunchMetadata['files']): string[] {
  const changes: string[] = [];
  const previousByPath = new Map(previous.map((file) => [file.path, file.action]));
  const currentByPath = new Map(current.map((file) => [file.path, file.action]));
  for (const file of current) {
    const oldAction = previousByPath.get(file.path);
    if (!oldAction) {
      changes.push(`Files: add ${file.action} ${file.path}`);
    } else if (oldAction !== file.action) {
      changes.push(`Files: ${file.path} ${oldAction} → ${file.action}`);
    }
  }
  for (const file of previous) {
    if (!currentByPath.has(file.path)) changes.push(`Files: remove ${file.path}`);
  }
  return changes;
}

function diffEnvKeys(previous: string[], current: string[]): string[] {
  const oldSet = new Set(previous);
  const newSet = new Set(current);
  const added = current.filter((key) => !oldSet.has(key));
  const removed = previous.filter((key) => !newSet.has(key));
  const changes: string[] = [];
  if (added.length > 0) changes.push(`Environment variable names: +${added.join(', ')}`);
  if (removed.length > 0) changes.push(`Environment variable names: -${removed.join(', ')}`);
  return changes;
}

function diffMetadata(previous: LaunchMetadata, current: LaunchMetadata): string[] {
  const changes: string[] = [];
  if (previous.agentId !== current.agentId || previous.agentLabel !== current.agentLabel) {
    changes.push(`Agent: ${previous.agentLabel} → ${current.agentLabel}`);
  }
  if (previous.profileId !== current.profileId || previous.profileName !== current.profileName) {
    changes.push(`Profile: ${previous.profileName} → ${current.profileName}`);
  }
  if (previous.model !== current.model) changes.push(`Model: ${previous.model} → ${current.model}`);
  if (previous.providerName !== current.providerName) {
    changes.push(`Provider: ${previous.providerName} → ${current.providerName}`);
  }
  if (previous.mode !== current.mode) changes.push(`Mode: ${previous.mode} → ${current.mode}`);
  if (previous.scope !== current.scope) changes.push(`Scope: ${previous.scope} → ${current.scope}`);
  if (previous.cwd !== current.cwd) {
    changes.push(`Directory: ${previous.cwd} → ${current.cwd}`);
  }
  if (previous.envOnly !== current.envOnly) {
    const label = (envOnly: boolean) => (envOnly ? 'environment only' : 'config files');
    changes.push(`Delivery: ${label(previous.envOnly)} → ${label(current.envOnly)}`);
  }
  changes.push(...diffFiles(previous.files, current.files));
  changes.push(...diffEnvKeys(previous.envKeys, current.envKeys));
  if (previous.mergeEnabled !== current.mergeEnabled) {
    changes.push(
      `Config merge setting: ${previous.mergeEnabled ? 'on' : 'off'} → ${current.mergeEnabled ? 'on' : 'off'}`,
    );
  }
  return changes;
}

/**
 * Compares the current launch with the previous confirmed launch for the same
 * workspace. Public metadata only; if the fingerprint changed without a public
 * diff (e.g. credentials/endpoint changed), says configuration changed and
 * review is required without guessing what changed.
 */
export function compareLaunchPreview(
  current: { fingerprint: string; metadata: LaunchMetadata },
  previous?: ConfirmedLaunch,
): PreviewComparison {
  if (!previous) {
    return {
      kind: 'first',
      changes: [],
      message: 'First launch in this workspace; review is required.',
    };
  }
  const canDiffSameWorkspace =
    previous.metadata !== undefined &&
    previous.metadata.workspace === current.metadata.workspace;
  if (canDiffSameWorkspace) {
    const changes = diffMetadata(previous.metadata!, current.metadata);
    if (changes.length > 0) {
      return { kind: 'changed', changes, message: changes.join('; ') };
    }
    if (previous.fingerprint === current.fingerprint) {
      return {
        kind: 'unchanged',
        changes: [],
        message: 'No changes since the last confirmed launch.',
      };
    }
    return {
      kind: 'unknown',
      changes: [],
      message: 'Configuration changed; review is required.',
    };
  }
  if (previous.fingerprint === current.fingerprint) {
    return {
      kind: 'unchanged',
      changes: [],
      message: 'No changes since the last confirmed launch.',
    };
  }
  return {
    kind: 'unknown',
    changes: [],
    message: 'Configuration changed; review is required.',
  };
}

function isPathInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function summarizeLaunchPreview(
  preview: LaunchPreview,
  comparison: PreviewComparison,
): PreviewSummary {
  const whatChanged =
    comparison.changes.length > 0 ? comparison.changes : [comparison.message];
  const creates = preview.files.filter((file) => file.action === 'create').length;
  const updates = preview.files.filter((file) => file.action === 'update').length;
  const delivery = preview.envOnly
    ? 'env-only (no files written)'
    : preview.files.length === 0
      ? 'no config files'
      : `${preview.files.length} file(s) (${creates} create, ${updates} update)`;
  const scope = preview.scope === 'global' ? 'global scope (home config)' : 'project scope';
  const where = [`${scope} · ${delivery}`];
  if (preview.backup.active) {
    where.push(
      preview.backup.stale
        ? 'Existing backup: stale; will be recovered automatically.'
        : 'Existing backup: active; launch stops until it is restored.',
    );
  }
  const globalFiles =
    preview.scope === 'project'
      ? preview.files.filter((file) => !isPathInside(preview.cwd, file.path)).map((file) => file.path)
      : [];
  const touchesGlobalFiles = preview.scope === 'project' && globalFiles.length > 0;
  if (touchesGlobalFiles) {
    where.push(`PROJECT SCOPE ALSO TOUCHES GLOBAL FILES: ${globalFiles.join(', ')}`);
  }
  const afterExit = preview.envOnly
    ? `No config files are changed; environment variables only (${preview.mode} mode; nothing to restore).`
    : preview.mode === 'child'
      ? 'Config restored automatically when the agent exits (child mode).'
      : 'Config stays patched after exit; restore manually with "agento restore" (independent mode).';
  return { whatChanged, where, afterExit, globalFiles, touchesGlobalFiles };
}
