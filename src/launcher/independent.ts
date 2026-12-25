import type { AgentAdapter, LaunchScope } from '../adapters/base.js';
import type { Profile, Provider } from '../config/schema.js';
import { prepareLaunchTransaction, type ExecRequest } from './transaction.js';
import { runPreparedSession, sessionExitCode, waitForAgent } from './session.js';
import { describeLocalError, diagnosticSecrets, localErrorAction } from '../config/errors.js';

export type { ExecRequest } from './transaction.js';

export interface IndependentLaunchOptions {
  adapter: AgentAdapter;
  profile: Profile;
  providers: Provider[];
  scope: LaunchScope;
  command: string;
  args?: string[];
  cwd?: string;
  confirmation?: import('./launch-plan.js').LaunchConfirmation;
}

/**
 * Prepares the agent configuration for an independent launch.
 *
 * Workflow:
 * 1. Backup the current agent config.
 * 2. Generate and write the new agent config from the selected profile.
 * 3. Resolve the full user PATH (via login shell) so the agent binary is discoverable.
 * 4. Return an {@link ExecRequest} with the resolved environment.
 *
 * In this mode the user is responsible for restoring the original config
 * (e.g. via `agento restore`).
 */
export async function launchIndependent(options: IndependentLaunchOptions): Promise<ExecRequest> {
  const { execReq, cleanup, stopProxy } = await prepareLaunchTransaction(options);
  const warnings = [...(execReq.warnings ?? [])];
  if (stopProxy)
    warnings.push(
      'The temporary proxy stops when the agent exits. Config stays patched; run agento restore -a ' +
        options.adapter.id +
        ' -s ' +
        options.scope +
        (options.scope === 'project' ? ' from the same project directory.' : '.'),
    );
  return { ...execReq, warnings, rollback: cleanup, ...(stopProxy ? { stopProxy } : {}) };
}

/** Wait asynchronously so the in-process proxy can serve the running agent. */
export async function executeIndependent(request: ExecRequest, cwd: string): Promise<number> {
  const outcome = await runPreparedSession(request, () => waitForAgent(request, cwd));
  const secrets = diagnosticSecrets(request.env);
  if (outcome.error !== undefined) {
    console.error('Error: failed to start "' + request.command + '": ' +
      (describeLocalError(outcome.error, secrets)));
    const action = localErrorAction(outcome.error);
    if (action) console.error(action);
  }
  if (outcome.cleanupError !== undefined) console.error('Error: launch cleanup failed:', describeLocalError(outcome.cleanupError, secrets), 'Use agento restore if a backup remains.');
  return sessionExitCode(outcome);
}
