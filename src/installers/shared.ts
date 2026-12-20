import type { InstallCheckResult, InstallResult } from './base.js';
import { setEnvCI } from '../platform/env.js';
import { killTree } from '../platform/kill-tree.js';
import { spawnCommand } from '../platform/spawn.js';
import { shellPathResolver } from '../launcher/shell-path-resolver.js';

export interface ExecutableLocation {
  /** First executable found on PATH. */
  path: string;
  /** Symlink target when it can be resolved; otherwise `path`. */
  realPath: string;
}

export interface InstallerOptions {
  /** Defaults to `process.platform`; injectable so every platform branch is testable. */
  platform?: NodeJS.Platform;
  /** Test seam for locating the executable currently found on PATH. */
  locate?: (command: string) => Promise<ExecutableLocation | null>;
}

export const VERSION_PROBE_TIMEOUT_MS = 10_000;
export const COMMAND_TIMEOUT_MS = 10 * 60_000;
const MAX_PROBE_OUTPUT_BYTES = 1024 * 1024;
const MAX_COMMAND_STDERR_BYTES = 256 * 1024;
export const defaultVersionRegex = /(\d+\.\d+\.\d+[^\s]*)/;

/** `process.env` with the user's real (resolved) PATH, as agents are launched with. */
export async function resolvedEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  setEnvCI(env, 'PATH', await shellPathResolver.resolve());
  return env;
}

type ProbeOutcome =
  | { kind: 'ok'; output: string }
  | { kind: 'not-found' | 'failed' | 'timeout' };

function toBuffer(chunk: unknown): Buffer {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
}

function runProbe(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<ProbeOutcome> {
  if (signal?.aborted) return Promise.resolve({ kind: 'failed' });

  return new Promise<ProbeOutcome>((resolve) => {
    let child: ReturnType<typeof spawnCommand>;
    try {
      child = spawnCommand(command, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
        killSignal: 'SIGKILL',
      });
    } catch {
      resolve({ kind: 'failed' });
      return;
    }

    const output: Buffer[] = [];
    const errorOutput: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const finish = (outcome: ProbeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const stop = (kind: 'timeout' | 'failed') => {
      if (settled) return;
      finish({ kind });
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already gone.
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const timer = setTimeout(() => stop('timeout'), VERSION_PROBE_TIMEOUT_MS);
    const collect = (destination: Buffer[]) => (chunk: unknown) => {
      if (settled) return;
      const buffer = toBuffer(chunk);
      bytes += buffer.length;
      if (bytes > MAX_PROBE_OUTPUT_BYTES) {
        stop('failed');
        return;
      }
      destination.push(buffer);
    };
    child.stdout?.on('data', collect(output));
    child.stderr?.on('data', collect(errorOutput));
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ABORT_ERR') {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }
      finish({
        kind: error.code === 'ENOENT' ? 'not-found' : 'failed',
      });
    });
    child.once('close', (code, closeSignal) => {
      if (closeSignal === 'SIGTERM') {
        finish({ kind: 'timeout' });
      } else if (code !== 0) {
        finish({ kind: 'failed' });
      } else {
        const text =
          Buffer.concat(output).toString('utf8') + Buffer.concat(errorOutput).toString('utf8');
        finish({ kind: 'ok', output: text });
      }
    });
  });
}

/** Runs `<command> --version` and classifies the outcome. */
export async function probeVersion(
  command: string,
  versionRegex: RegExp = defaultVersionRegex,
  signal?: AbortSignal,
  envOverrides: Record<string, string> = {},
): Promise<InstallCheckResult> {
  const env = await resolvedEnv();
  for (const [key, value] of Object.entries(envOverrides)) setEnvCI(env, key, value);
  const outcome = await runProbe(command, ['--version'], env, signal);
  if (outcome.kind === 'ok') {
    const version = outcome.output.match(versionRegex)?.[1];
    return { installed: true, ...(version !== undefined ? { version } : {}) };
  }
  return { installed: false, reason: outcome.kind };
}

/** True when `<command> --version` exits 0 (used for prerequisite checks). */
export async function commandAvailable(command: string): Promise<boolean> {
  const env = await resolvedEnv();
  const outcome = await runProbe(command, ['--version'], env);
  return outcome.kind === 'ok';
}

export interface RunCommandOptions {
  /** Appended to the error text when the failure looks like a permissions problem. */
  permissionHint?: string;
  /** Test seam / callers with long-running installers can override the default deadline. */
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  /** Extra environment values merged over the resolved environment. */
  extraEnv?: Record<string, string>;
}

const PERMISSION_ERROR = /\b(EPERM|EACCES)\b/;

function spawnErrorMessage(command: string, error: NodeJS.ErrnoException): string {
  if (error.code === 'ENOENT') {
    return `${error.message}: ${command} is not installed or not on PATH`;
  }
  return error.message;
}

/**
 * Runs an installer command, streaming stdout to the terminal and collecting stderr.
 * Resolves only after stderr has closed (not on `exit`), settles once on error/close,
 * and terminates the process tree when the command exceeds its deadline.
 * A successful run invalidates the cached PATH so a freshly installed agent is found.
 */
export async function runCommand(
  command: string,
  args: string[],
  options: RunCommandOptions = {},
): Promise<InstallResult> {
  const env = await resolvedEnv();
  for (const [key, value] of Object.entries(options.extraEnv ?? {})) {
    setEnvCI(env, key, value);
  }
  const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;
  return new Promise<InstallResult>((resolve) => {
    let child: ReturnType<typeof spawnCommand>;
    try {
      child = spawnCommand(command, args, {
        stdio: ['ignore', 'inherit', 'pipe'],
        shell: false,
        env,
      });
    } catch (error) {
      resolve({ success: false, error: spawnErrorMessage(command, error as NodeJS.ErrnoException) });
      return;
    }

    let stderr = '';
    let settled = false;
    const finish = (result: InstallResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stderr?.on('data', (chunk: unknown) => {
      stderr += toBuffer(chunk).toString('utf8');
      if (stderr.length > MAX_COMMAND_STDERR_BYTES) {
        stderr = stderr.slice(stderr.length - MAX_COMMAND_STDERR_BYTES);
      }
    });

    const timer = setTimeout(() => {
      if (settled) return;
      finish({
        success: false,
        error: `${command} timed out after ${Math.round(timeoutMs / 1000)}s`,
      });
      try {
        killTree(child, 'force', options.platform);
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already gone.
        }
      }
      child.stderr?.destroy();
    }, timeoutMs);

    child.once('error', (error: NodeJS.ErrnoException) => {
      finish({ success: false, error: spawnErrorMessage(command, error) });
    });

    child.once('close', (code, signal) => {
      if (settled) return;
      if (code === 0) {
        shellPathResolver.invalidate();
        finish({ success: true });
        return;
      }
      let error =
        stderr.trim() ||
        (signal ? `${command} terminated by ${signal}` : `${command} exited with code ${code}`);
      if (options.permissionHint && PERMISSION_ERROR.test(error)) {
        error += `\n${options.permissionHint}`;
      }
      finish({ success: false, error });
    });
  });
}
