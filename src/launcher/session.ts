import { beginHistory, recordHistory } from '../config/session-history.js';
import { AgentIdSchema } from '../config/schema.js';
import { constants } from 'node:os';
import { spawnCommand } from '../platform/spawn.js';
import { forwardSignals, type ForwardSignalsOptions } from './signal-forwarding.js';
import type { ExecRequest } from './transaction.js';

export interface ProcessOutcome {
  started: boolean;
  code: number | null;
  signal?: NodeJS.Signals;
  signalled: boolean;
  error?: unknown;
}
export interface SessionOutcome extends ProcessOutcome {
  cleanupError?: unknown;
}

/** The sole process/signal lifetime owner. A post-spawn error does not mean exit. */
export async function waitForAgent(
  request: Pick<ExecRequest, 'command' | 'args' | 'env'>,
  cwd: string,
  options: ForwardSignalsOptions = {},
): Promise<ProcessOutcome> {
  return new Promise(resolve => {
    let child: ReturnType<typeof spawnCommand>;
    try {
      child = spawnCommand(request.command, request.args, { stdio: 'inherit', cwd, env: request.env, shell: false });
    } catch (error) {
      resolve({ started: false, code: null, signalled: false, error });
      return;
    }
    const forwarding = forwardSignals(child, options);
    let started = false, settled = false;
    let processError: unknown;
    const finish = (code: number | null, signal?: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      forwarding.dispose();
      resolve({ started, code, signalled: forwarding.wasSignalled(), ...(signal ? { signal } : {}), ...(processError !== undefined ? { error: processError } : {}) });
    };
    child.on('spawn', () => { started = true; });
    child.on('error', error => {
      if (settled) return;
      processError = error;
      if (!started) finish(null);
    });
    child.on('exit', (code, signal) => { if (!settled) { started = true; finish(code, signal); } });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/** Preserve the injected numeric spawn contract used by the TUI tests. */
export type SpawnOutcome = number | null | ProcessOutcome;
const running = new WeakMap<ExecRequest, Promise<SessionOutcome>>();

/** Each prepared request is consumed once. Keep process and cleanup failures separate. */
export function runPreparedSession(
  request: ExecRequest,
  spawn: () => Promise<SpawnOutcome>,
): Promise<SessionOutcome> {
  const existing = running.get(request);
  if (existing) return existing;
  const pending = Promise.resolve().then(async () => {
    const startedAt = Date.now();
    const ticket = request.history ? await beginHistory(request.history.cwd).catch(() => undefined) : undefined;
    let outcome: ProcessOutcome;
    try {
      const result = await spawn();
      outcome = typeof result === 'object' && result !== null
        ? result : { started: true, code: result, signalled: false };
    } catch (error) {
      outcome = { started: false, code: null, signalled: false, error };
    }
    let session: SessionOutcome = outcome;
    try {
      await (request.cleanup ?? (outcome.started ? request.stopProxy : request.rollback))?.();
    } catch (cleanupError) {
      session = { ...outcome, cleanupError };
    }
    if (session.started) await request.rememberLaunch?.().catch(()=>{});
    const agentId = AgentIdSchema.safeParse(request.agentId);
    if (ticket && request.history) {
      await recordHistory(request.history.cwd, ticket, session.started && agentId.success ? {
        startedAt, durationMs: Math.max(0, Date.now() - startedAt), agentId: agentId.data,
        ...(request.profileId ? { profileId: request.profileId } : {}),
        ...(request.history.model ? { model: request.history.model } : {}),
        result: session.signalled || session.signal ? 'signal' : session.code === 0 && !session.error ? 'success' : 'failure',
        code: session.code, ...(session.signal ? { signal: session.signal } : {}),
        restore: session.cleanupError !== undefined ? 'failed' : request.history.envOnly ? 'none' : request.cleanup ? 'restored' : 'manual',
      } : undefined).catch(() => {});
    }
    return session;
  });
  running.set(request, pending);
  return pending;
}
export function sessionExitCode(outcome: SessionOutcome, signalCode = false): number {
  if (!outcome.started && outcome.error !== undefined) return (outcome.error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 127 : 1;
  if (outcome.signalled) return 1;
  const code = outcome.code ?? (signalCode && outcome.signal ? 128 + (constants.signals[outcome.signal] ?? 1) : 1);
  return code === 0 && (outcome.cleanupError !== undefined || outcome.error !== undefined) ? 1 : code;
}
