import { constants } from 'node:os';
import { buildLaunchEnv, type ExecRequest } from '../launcher/transaction.js';
import { forwardSignals } from '../launcher/signal-forwarding.js';
import { shellPathResolver } from '../launcher/shell-path-resolver.js';
import { spawnCommand } from '../platform/spawn.js';

export const AGY_COMMAND = 'agy';
export const AGY_MODEL_ID_MAX_LENGTH = 200;

// eslint-disable-next-line no-control-regex -- rejects control characters in model IDs
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;

/**
 * Validates an explicit model ID passed to `agy --model`.
 *
 * Rejects values that could be parsed as another flag (leading `-`) and
 * control characters. Legitimate labels with internal spaces are preserved.
 */
export function validateAgyModelId(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error('Model ID is required.');
  if (value.startsWith('-')) throw new Error('Model ID must not start with "-".');
  if (CONTROL_CHARS.test(value)) {
    throw new Error('Model ID must not contain control characters.');
  }
  if (value.length > AGY_MODEL_ID_MAX_LENGTH) {
    throw new Error(`Model ID must be at most ${AGY_MODEL_ID_MAX_LENGTH} characters.`);
  }
  return value;
}

/** Builds the only documented arguments AgentO passes to agy. */
export function buildAgyArgs(model?: string): string[] {
  if (model === undefined) return [];
  return ['--model', validateAgyModelId(model)];
}

/** Full inherited environment plus the resolved user PATH. No credentials are added. */
export async function buildAgyEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  resolvedPath?: string,
): Promise<Record<string, string>> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(baseEnv)) {
    if (value !== undefined) clean[name] = value;
  }
  const path = resolvedPath ?? (await shellPathResolver.resolve());
  return buildLaunchEnv(clean, path, {});
}

export interface AntigravityRequestOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  resolvedPath?: string;
}

/**
 * Builds a native Antigravity CLI request. No AgentO API profile, config patch,
 * proxy, or settings override is involved; only `--model ID` is optional.
 */
export async function createAntigravityRequest(
  model?: string,
  options: AntigravityRequestOptions = {},
): Promise<ExecRequest> {
  const args = buildAgyArgs(model);
  const env = await buildAgyEnv(options.env, options.resolvedPath);
  return {
    command: AGY_COMMAND,
    args,
    env,
    agentId: 'agy',
    native: true,
  };
}

export interface AntigravitySessionResult {
  exitCode: number;
  missing: boolean;
}

/**
 * Runs the native interactive `agy` process for `agento agy`. Inherits the
 * terminal and current environment, forwards signals, and resolves after exit.
 */
export async function runAntigravitySession(
  model?: string,
  options: AntigravityRequestOptions = {},
): Promise<AntigravitySessionResult> {
  const request = await createAntigravityRequest(model, options);
  return new Promise<AntigravitySessionResult>((resolve) => {
    const child = spawnCommand(request.command, request.args, {
      stdio: 'inherit',
      cwd: options.cwd ?? process.cwd(),
      env: request.env,
      shell: false,
    });
    const forwarding = forwardSignals(child);
    let settled = false;
    const settle = (result: AntigravitySessionResult): void => {
      if (settled) return;
      settled = true;
      forwarding.dispose();
      resolve(result);
    };

    child.on('error', (error: NodeJS.ErrnoException) => {
      settle({ exitCode: error.code === 'ENOENT' ? 127 : 1, missing: error.code === 'ENOENT' });
    });

    child.on('exit', (code, signal) => {
      if (forwarding.wasSignalled()) {
        settle({ exitCode: 1, missing: false });
        return;
      }
      if (code !== null) {
        settle({ exitCode: code, missing: false });
        return;
      }
      const signalNumber = signal ? (constants.signals[signal] ?? 1) : 1;
      settle({ exitCode: 128 + signalNumber, missing: false });
    });
  });
}
