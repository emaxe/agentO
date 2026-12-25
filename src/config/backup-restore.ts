import type { AgentAdapter } from '../adapters/base.js';
import { unlinkWithRetry } from './atomic-write.js';
import type { LaunchScope } from './schema.js';
import type { BackupEntry, BackupManifest, BackupManifestFile } from './store.js';
import { deleteBackup, readBackupEntry } from './store.js';
import { isProcessAlive } from '../platform/process-alive.js';
import { findConfigConflict, withConfigOperation } from './config-operation.js';
import { ConfigConflictError } from './errors.js';

function missingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function removeIfExists(path: string): Promise<void> {
  try {
    await unlinkWithRetry(path);
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
}

function firstBackupFile(manifest: BackupManifest): BackupManifestFile | undefined {
  return manifest.files[0];
}

/**
 * Restores the primary agent config file described by a backup manifest.
 * Kept for single-file callers and legacy backup compatibility.
 */
export async function restorePrimaryBackupFile(
  adapter: AgentAdapter,
  manifest: BackupManifest,
  scope: LaunchScope,
  cwd?: string,
): Promise<void> {
  const file = firstBackupFile(manifest);
  const restoreCwd = cwd ?? manifest.cwd;

  // Gracefully handle manifest with zero files (e.g. from a previous snapshot that returned []).
  if (!file) return;

  if (file.hadFile) {
    await adapter.writeConfig(file.content as Record<string, unknown>, scope, restoreCwd);
    return;
  }

  const configPath = file.path || adapter.configPaths(restoreCwd)[scope];
  await removeIfExists(configPath);
}

/**
 * Restores every file described by a backup manifest.
 *
 * Single-file manifests use the adapter's existing writeConfig pipeline.
 * Multi-file manifests require an adapter file-level restore hook so each
 * physical path can be restored or removed independently.
 */
export async function restoreBackupManifest(
  adapter: AgentAdapter,
  manifest: BackupManifest,
  scope: LaunchScope,
  cwd?: string,
): Promise<void> {
  // Gracefully handle manifest with zero files (e.g. from a previous snapshot that returned []).
  if (manifest.files.length === 0) {
    return;
  }

  const restoreCwd = cwd ?? manifest.cwd;
  if (adapter.restoreConfigFile) {
    for (const file of manifest.files) {
      await adapter.restoreConfigFile(file, scope, restoreCwd);
    }
    return;
  }

  if (manifest.files.length > 1) {
    throw new Error(
      `Backup for ${manifest.agentId} (${manifest.scope}) contains multiple files, but ${adapter.id} does not support file-level restore`,
    );
  }

  await restorePrimaryBackupFile(adapter, manifest, scope, restoreCwd);
}

/**
 * Reads the active backup for an agent/scope, restores *every* file described
 * by the manifest, and deletes the backup. Shared by the TUI Agents screen so
 * multi-file manifests (e.g. Codex project scope) are restored completely —
 * restoring only the primary file and then deleting the manifest leaves the
 * remaining files patched with no way back.
 *
 * @returns `true` when a backup existed and was restored, `false` otherwise.
 */
/** Foreign live owner is authoritative; the current launcher may recover its own failed cleanup. */
export function assertBackupOwnerStopped(manifest: BackupManifest): void {
  const pid = manifest.pid;
  if (pid !== undefined && Number.isInteger(pid) && pid > 0 && pid !== process.pid && isProcessAlive(pid)) {
    throw new Error(`Backup owner PID ${pid} is still running. Stop the agent before restoring; no files changed.`);
  }
}

/**
 * Restore only the entry selected (and owner checked) by the caller.
 * Caller holds withConfigOperation throughout selection, validation and deletion.
 */
export async function restoreSelectedBackup(
  adapter: AgentAdapter,
  selected: BackupEntry,
  scope: LaunchScope,
  cwd?: string,
  additionalPaths: string[] = [],
): Promise<void> {
  const { manifest } = selected;
  // Check the entire manifest before any restore, not one file at a time.
  // Legacy records have no path; single-file writeConfig also resolves its
  // target through the adapter rather than necessarily using file.path.
  const restoreCwd = cwd ?? manifest.cwd;
  const files = manifest.files.map(file => ({
    path: file.path || adapter.configPaths(restoreCwd)[scope],
  }));
  if (!adapter.restoreConfigFile && manifest.files.length === 1 && manifest.files[0].hadFile) {
    files.push({ path: adapter.configPaths(restoreCwd)[scope] });
  }
  const conflict = await findConfigConflict(
    [...files, ...additionalPaths.map(path => ({ path }))],
    adapter.id,
    selected.path,
  );
  if (conflict) throw new ConfigConflictError(conflict);

  await restoreBackupManifest(adapter, manifest, scope, cwd);
  await deleteBackup(selected);
}

export async function restoreBackupForAgent(
  adapter: AgentAdapter,
  scope: LaunchScope,
  cwd?: string,
): Promise<boolean> {
  return withConfigOperation(async () => {
    const selected = await readBackupEntry(adapter.id, scope, cwd);
    if (!selected) return false;
    assertBackupOwnerStopped(selected.manifest);
    await restoreSelectedBackup(adapter, selected, scope, cwd);
    return true;
  });
}
