import type { ExecRequest } from '../launcher/independent.js';
import { getAgent } from '../agents/registry.js';
import type { StartTuiOptions } from './start.js';
import { runPreparedSession, type SpawnOutcome } from '../launcher/session.js';
import { describeLocalError, diagnosticSecrets } from '../config/errors.js';

/** Spawns the agent and resolves once it exits. Rejects if it could not start. */
export type SpawnAgent = (
  command: string,
  args: string[],
  env: Record<string, string>,
) => Promise<SpawnOutcome>;

/** Renders the TUI and resolves with a launch request, or `null` when the user quits. */
export type StartTui = (options: StartTuiOptions) => Promise<ExecRequest | null>;

export interface RunTuiLoopDeps {
  startTui: StartTui;
  spawnAgent: SpawnAgent;
  /** Called before handing the terminal to the agent. */
  beforeSpawn?: () => void;
  /** Checked after each agent run (and its cleanup): `true` ends the loop instead of reopening the TUI. */
  shouldStop?: () => boolean;
  /** Where launch warnings are printed — outside Ink's render loop. */
  warn?: (message: string) => void;
  /** Where the post-launch summary is printed — also outside Ink. */
  notice?: (message: string) => void;
}

/** True for an ENOENT from spawn — the agent binary is not on PATH. */
export function isEnoent(err: unknown): boolean {
  return err instanceof Error && 'code' in err && (err as { code: unknown }).code === 'ENOENT';
}

/**
 * Drives the TUI ⇄ agent cycle: show the UI, run whatever the user picked,
 * restore the config, repeat while a relaunch was requested.
 *
 * Extracted from `bin/agento.ts` so the failure paths are testable — the reason
 * the missing `cleanup()` below went unnoticed is that nothing exercised them.
 */
export async function runTuiLoop(
  {
    startTui,
    spawnAgent,
    beforeSpawn,
    shouldStop,
    warn = (message) => console.warn(message),
    notice = (message) => console.log(message),
  }: RunTuiLoopDeps,
  options: StartTuiOptions = {},
): Promise<void> {
  let execReq = await startTui(options);

  while (execReq) {
    beforeSpawn?.();
    // Printed here rather than inside the TUI: writing to stdout while Ink
    // renders would corrupt the frame.
    for (const warning of execReq.warnings ?? []) {
      warn(`Warning: ${warning}`);
    }

    const request = execReq;
    const session = await runPreparedSession(request, () => spawnAgent(request.command, request.args, request.env));
    const secrets = diagnosticSecrets(request.env);
    const cleanupError = session.cleanupError === undefined ? '' : describeLocalError(session.cleanupError, secrets);
    const startFailed = !session.started;
    const missingCommand = startFailed && isEnoent(session.error);
    const exitCode = session.code;
    if (session.error !== undefined && !missingCommand) {
      if (session.cleanupError !== undefined) {
        throw new Error(describeLocalError(session.error, secrets) + (session.started ? `; agent exited (code ${session.code})` : '') + '; cleanup failed: ' + cleanupError);
      }
      throw new Error(describeLocalError(session.error, secrets));
    }

    const label = execReq.agentId
      ? (getAgent(execReq.agentId, { dev: true })?.label ?? execReq.command)
      : execReq.command;
    const outcome = missingCommand
      ? 'could not start (command not found)'
      : exitCode === null
        ? 'exited (signal)'
        : `exited (code ${exitCode})`;
    const recovery = cleanupError
      ? execReq.cleanup || startFailed
        ? `Error: config restoration failed: ${cleanupError}. Open Agents & recovery to retry.`
        : `Error: proxy shutdown failed: ${cleanupError}. Config left patched (independent mode).`
      : execReq.cleanup || (startFailed && execReq.rollback)
        ? 'Config restored.'
        : 'Config left patched (independent mode).';
    const result = { agent: `${label} ${outcome}.`, recovery };
    notice(`${result.agent} ${result.recovery}`);

    // agento was told to terminate (SIGTERM, window closed): the config is restored, so leave.
    if (shouldStop?.()) break;

    if (missingCommand) {
      execReq = await startTui({
        ...options,
        initialScreen: 'launch',
        launchError: {
          agentId: execReq.agentId ?? execReq.command,
          profileId: execReq.profileId,
          error: `Command "${execReq.command}" not found` + (cleanupError ? `; restoration failed: ${cleanupError}. Open recovery.` : ''),
        },
      });
      continue;
    }

    if (!execReq.relaunch && !cleanupError) break;
    execReq = await startTui({ ...options, initialScreen: 'main', outcome: result });
  }
}
