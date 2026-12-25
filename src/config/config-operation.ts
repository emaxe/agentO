import { mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import type { WriteBackupFile } from './store.js';
import { ConfigConflictError, type ConfigConflict } from './errors.js';
import { isProcessAlive } from '../platform/process-alive.js';

/** Serialize preparation and restore; manifests reserve files between operations. */
export async function withConfigOperation<T>(operation: () => Promise<T>): Promise<T> {
  const directory = path.join(homedir(), '.agento', 'backups');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(directory, {
    stale: 10_000,
    update: 2_000,
    retries: { retries: 50, minTimeout: 250, maxTimeout: 250, factor: 1 },
  });
  try {
    return await operation();
  } finally {
    await release();
  }
}

/** Resolve existing parents too, since generated config files may not exist yet. */
export async function canonicalConfigPath(
  file: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  let current = path.resolve(file);
  const tail: string[] = [];
  for (;;) {
    try {
      current = path.join(await realpath(current), ...tail);
      return platform === 'win32' ? current.toLowerCase() : current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** Read-only reservation scan; the write path must repeat it under the operation lock. */
export async function findConfigConflict(
  files: Pick<WriteBackupFile, 'path'>[],
  agentId: string,
  recoverableBackup?: string,
): Promise<ConfigConflict | undefined> {
  const requested = new Set(
    await Promise.all(
      files.filter((file) => file.path).map((file) => canonicalConfigPath(file.path)),
    ),
  );
  const root = path.join(homedir(), '.agento', 'backups');
  const ignored = recoverableBackup ? await canonicalConfigPath(recoverableBackup) : undefined;
  async function visit(directory: string): Promise<ConfigConflict | undefined> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (directory === root && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const location = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.endsWith('.lock')) {
          const conflict = await visit(location);
          if (conflict) return conflict;
        }
      } else if (entry.name.endsWith('.bak.json')) {
        if (ignored && await canonicalConfigPath(location) === ignored) continue;
        // Fail closed on malformed manifests rather than risking their original files.
        const manifest = JSON.parse(await readFile(location, 'utf8'));
        if (manifest?.version !== 2) {
          // Legacy backups have no file list: conservatively reserve this agent.
          if (path.relative(root, location).split(path.sep)[0] === agentId) {
            return { message: `Active backup already exists for ${agentId}: restore ${location} before launching again.`, target: { agentId, scope: entry.name.startsWith('global') ? 'global' : 'project' } };
          }
          continue;
        }
        if (!Array.isArray(manifest.files) || typeof manifest.agentId !== 'string' || (manifest.scope !== 'global' && manifest.scope !== 'project')) throw new Error(`Invalid backup manifest: ${location}`);
        for (const file of manifest.files) {
          if (typeof file?.path !== 'string')
            throw new Error(`Invalid backup manifest: ${location}`);
          if (
            (!file.path && manifest.agentId === agentId) ||
            (file.path && requested.has(await canonicalConfigPath(file.path)))
          ) {
            const ownerLive = Number.isInteger(manifest.pid) && manifest.pid > 0 &&
              manifest.pid !== process.pid && isProcessAlive(manifest.pid);
            const owner = manifest.cwd ? ` in ${manifest.cwd}` : '';
            const action = ownerLive
              ? `Backup owner PID ${manifest.pid} is still running${owner}. Stop the agent before restoring; no files changed.`
              : `Run "agento restore -a ${manifest.agentId} -s ${manifest.scope}"${owner} before launching again.`;
            return {
              message: `Active backup already exists for ${manifest.agentId} (${manifest.scope}): shared config file ${file.path}. ${action} Backup: ${location}`,
              target: { agentId: manifest.agentId, scope: manifest.scope, ...(typeof manifest.cwd === 'string' ? { cwd: manifest.cwd } : {}) },
              ownerLive,
            };
          }
        }
      }
    }
  }
  return visit(root);
}

export async function findConfigFileConflict(files: Pick<WriteBackupFile, 'path'>[], agentId: string, recoverableBackup?: string): Promise<string | undefined> {
  return (await findConfigConflict(files, agentId, recoverableBackup))?.message;
}

/** Must run under withConfigOperation, immediately before writing. */
export async function assertConfigFilesAvailable(files: WriteBackupFile[], agentId: string): Promise<void> {
  const conflict = await findConfigConflict(files, agentId);
  if (conflict) throw new ConfigConflictError(conflict);
}
