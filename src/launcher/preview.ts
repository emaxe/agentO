/**
 * Read-only description of what a launch would change.
 *
 * Used by the TUI preview (`v` in the agent picker) and `agento launch
 * --dry-run`. It deliberately calls only side-effect-free adapter methods:
 * `buildConfig` / `buildEnv` are pure, `snapshotConfigFiles` reads existing
 * files, and the git-exclude check resolves patterns without writing them.
 */
import { existsSync } from 'node:fs';
import type { AgentAdapter, LaunchScope } from '../adapters/base.js';
import { resolveBaseModel } from '../adapters/resolve-base-model.js';
import { getClaudeModels } from '../config/profile-models.js';
import type { LaunchMode, Profile, Provider } from '../config/schema.js';
import { backupExists, getBackupPath, readBackup, type BackupManifest } from '../config/store.js';
import { findGitRoot, toExcludePattern } from '../config/git-exclude.js';
import { modelCatalogWarnings } from '../config/model-catalog.js';
import { findConfigConflict } from '../config/config-operation.js';
import { isProcessAlive } from '../platform/process-alive.js';
import { calculateLaunchMaterial, plannedPaths, launchDigest } from './launch-plan.js';

export interface LaunchPreviewFile {
  path: string;
  action: 'create' | 'update';
}

export interface LaunchPreview {
  agentId: string;
  agentLabel: string;
  profileName: string;
  cwd: string;
  model: string;
  claudeAssignments?: { haiku: string; sonnet: string; opus: string; fable?: string; pickerCount: number };
  providerName: string;
  mode: LaunchMode;
  scope: LaunchScope;
  envOnly: boolean;
  files: LaunchPreviewFile[];
  envKeys: string[];
  backup: {
    active: boolean;
    path?: string;
    stale?: boolean;
  };
  gitExclude: string[];
  warnings: string[];
  conflict?: string;
  recoveryTarget?: import('../config/errors.js').RecoveryTarget;
  connection?: 'Direct' | 'Via proxy';
}

export interface DescribeLaunchOptions {
  adapter: AgentAdapter;
  agentLabel?: string;
  profile: Profile;
  providers: Provider[];
  mode: LaunchMode;
  scope: LaunchScope;
  cwd?: string;
}

function staleBackup(manifest: BackupManifest | null): boolean {
  return Boolean(
    manifest?.pid !== undefined && Number.isInteger(manifest.pid) && manifest.pid > 0 && !isProcessAlive(manifest.pid),
  );
}

/** Builds the preview without touching disk (other than reads). */
export async function describeLaunch(options: DescribeLaunchOptions): Promise<LaunchPreview> {
  return (await describeLaunchReview(options, true)).preview;
}

/** The UI consumes only the safe view and digest, computed from one set of material. */
export async function describeLaunchReview(options: DescribeLaunchOptions, mergeEnabled: boolean) {
  const { adapter, profile, providers, mode, scope } = options;
  const cwd = options.cwd ?? process.cwd();
  const agentLabel = options.agentLabel ?? adapter.displayName;

  // Both throw on a broken profile; the caller runs compatibility checks first.
  const material = calculateLaunchMaterial(options);
  const { connection } = material;
  const envKeys = Object.keys(material.env ?? {});

  const paths = await plannedPaths(adapter, scope, cwd);
  const files = paths.map((path) => ({
    path,
    action: (existsSync(path) ? 'update' : 'create') as LaunchPreviewFile['action'],
  }));

  const active = backupExists(adapter.id, scope, cwd);
  const expectedBackupPath = getBackupPath(adapter.id, scope, cwd);
  const backupPath = active ? (existsSync(expectedBackupPath) ? expectedBackupPath : getBackupPath(adapter.id, scope)) : undefined;
  const manifest = active ? await readBackup(adapter.id, scope, cwd) : null;
  const stale = active ? staleBackup(manifest) : undefined;

  const gitRoot = scope === 'project' && files.length > 0 ? findGitRoot(cwd) : null;
  const gitExclude = gitRoot
    ? files
        .map((file) => toExcludePattern(gitRoot, file.path))
        .filter((pattern): pattern is string => pattern !== null)
    : [];

  const conflict = adapter.envOnly ? undefined : await findConfigConflict(
    files, adapter.id, stale ? backupPath : undefined,
  );
  const warnings: string[] = [];
  if (conflict) warnings.push(`BLOCKED: ${conflict.message}`);
  warnings.push(...modelCatalogWarnings(profile.models, providers));
  if (adapter.envOnly) {
    warnings.push(
      'Configuration is delivered through environment variables; no config file is written.',
    );
  }
  if (active) {
    warnings.push(
      stale
        ? 'A stale backup from a previous session will be restored automatically before patching.'
        : `An active backup already exists (${backupPath}); the launch will stop until you run "agento restore -a ${adapter.id} -s ${scope}".`,
    );
  }
  if (scope === 'project' && files.length > 0) {
    if (gitExclude.length > 0) {
      warnings.push(
        `Generated config may contain your API key; it will be added to .git/info/exclude: ${gitExclude.join(', ')}`,
      );
    } else if (!gitRoot) {
      warnings.push(
        'Current directory is not inside a git repository; generated config is not excluded from version control.',
      );
    }
  }
  if (adapter.id === 'claude-code') {
    try {
      const { provider } = resolveBaseModel(profile, providers);
      if (connection === 'Via proxy') {
        warnings.push(
          `A local protocol-translation proxy will be started for Claude Code (${provider.type}).`,
        );
      }
    } catch {
      /* compatibility check already reported a broken profile */
    }
  }

  if (adapter.id === 'qwen' && connection === 'Via proxy') warnings.push('A local parameter-translation proxy will be started for Qwen.');
  if (mode === 'independent' && connection === 'Via proxy') warnings.push('Proxy stops when the agent exits. The patched local URL then stops working; restore manually.');
  const effectiveModel =
    adapter.resolveModel?.(profile, providers) ?? resolveBaseModel(profile, providers);
  const claude = adapter.id === 'claude-code' && profile.modelSettings ? getClaudeModels(profile) : undefined;

  const preview: LaunchPreview = {
    agentId: adapter.id,
    agentLabel,
    profileName: profile.name,
    cwd,
    model: effectiveModel.model.model,
    ...(claude ? { claudeAssignments: {
      haiku: claude.haiku.model,
      sonnet: claude.sonnet.model,
      opus: claude.opus.model,
      ...(claude.fable ? { fable: claude.fable.model } : {}),
      pickerCount: profile.models.length > 1 ? profile.models.length : 0,
    } } : {}),
    providerName: effectiveModel.provider.name,
    mode,
    scope,
    envOnly: Boolean(adapter.envOnly),
    files,
    envKeys,
    backup: {
      active,
      ...(backupPath ? { path: backupPath } : {}),
      ...(stale !== undefined ? { stale } : {}),
    },
    gitExclude,
    warnings,
    connection,
    ...(conflict ? { conflict: conflict.message, recoveryTarget: conflict.target } : {}),
  };
  return { preview, fingerprint: launchDigest(options, paths, mergeEnabled, material) };
}

/** Human-readable lines shared by the TUI preview and `launch --dry-run`. */
export function describePreviewLines(preview: LaunchPreview): string[] {
  const lines = [
    `Agent:    ${preview.agentLabel} (${preview.agentId})`,
    `Profile:  ${preview.profileName}`,
    `Model:    ${preview.model} (${preview.providerName})`,
    `Directory: ${preview.cwd}`,
    `Mode:     ${preview.mode} — ${preview.mode === 'child' ? 'config is restored when the agent exits' : 'config stays patched; restore later'}`,
    `Scope:    ${preview.scope} — ${preview.scope === 'global' ? 'home directory config (all projects)' : 'adapter-selected files listed below; may include home directory config'}`,
  ];

  if (preview.connection) lines.push(`Connection: ${preview.connection}`);
  if (preview.claudeAssignments) {
    const assignments = preview.claudeAssignments;
    lines.push('Claude model aliases:');
    for (const role of ['haiku', 'sonnet', 'opus', 'fable'] as const) {
      lines.push('  ' + role + ': ' + (assignments[role] ?? 'not overridden'));
    }
    if (assignments.pickerCount > 0) {
      lines.push('Claude session model list: ' + assignments.pickerCount + ' entries');
    }
  }

  if (preview.envOnly) {
    lines.push('Config:   environment variables only (no file is written)');
  } else if (preview.files.length === 0) {
    lines.push('Config:   nothing to write');
  } else {
    lines.push('Files:');
    for (const file of preview.files) {
      lines.push(`  ${file.action === 'create' ? 'create' : 'update'}  ${file.path}`);
    }
  }

  lines.push(`Env:      ${preview.envKeys.length > 0 ? preview.envKeys.join(', ') : '(none)'}`);
  lines.push(
    `Backup:   ${
      preview.backup.active
        ? `active${preview.backup.stale ? ' (stale, will be recovered)' : ''} — ${preview.backup.path}`
        : 'none'
    }`,
  );
  if (preview.gitExclude.length > 0) {
    lines.push(`Git:      exclude ${preview.gitExclude.join(', ')}`);
  }

  return lines;
}
