import type { AgentAdapter, LaunchScope } from '../adapters/base.js';
import type { Profile, Provider } from '../config/schema.js';
import { runPreparedSession, sessionExitCode, waitForAgent } from './session.js';
import { describeLocalError, diagnosticSecrets, localErrorAction } from '../config/errors.js';
import { prepareLaunchTransaction, type ExecRequest } from './transaction.js';

export interface ChildLaunchOptions {
  adapter: AgentAdapter;
  profile: Profile;
  providers: Provider[];
  scope: LaunchScope;
  command: string;
  args?: string[];
  cwd?: string;
  confirmation?: import('./launch-plan.js').LaunchConfirmation;
  /** Signal-handling flavour; defaults to `process.platform`. Exists for tests. */
  platform?: NodeJS.Platform;
  /** Clock for the Windows double-interrupt window; defaults to `Date.now`. Exists for tests. */
  now?: () => number;
}

export interface ChildPrepareResult {
  execReq: ExecRequest;
  cleanup: () => Promise<void>;
  /** Non-fatal notices raised while preparing the launch, for the caller to print. */
  warnings: string[];
}

/**
 * Готовит конфиг для запуска агента из TUI (child mode).
 * Делает backup и записывает новый конфиг, но не запускает процесс.
 * Возвращает ExecRequest и cleanup-функцию для последующего вызова из agento.ts.
 */
export async function prepareChild(options: ChildLaunchOptions): Promise<ChildPrepareResult> {
  return prepareLaunchTransaction(options);
}

/**
 * Запускает агент как дочерний процесс.
 * Перед запуском: backup → patch config.
 * После завершения: restore config.
 * Сигналы: см. `forwardSignals`; конфиг восстанавливается после выхода агента.
 */
export async function launchChild(options: ChildLaunchOptions): Promise<number> {
  const { execReq, cleanup, warnings } = await prepareChild(options);
  for (const warning of warnings) {
    console.warn(`Warning: ${warning}`);
  }

  const request = { ...execReq, cleanup };
  const outcome = await runPreparedSession(request, () => waitForAgent(request, options.cwd ?? process.cwd(), {
    platform: options.platform, now: options.now,
  }));
  const secrets = diagnosticSecrets(request.env);
  if (outcome.error !== undefined) {
    console.error('Failed to launch ' + execReq.command + ':', describeLocalError(outcome.error, secrets));
    const action = localErrorAction(outcome.error);
    if (action) console.error(action);
  }
  if (outcome.cleanupError !== undefined) console.error('Error: launch cleanup failed:', describeLocalError(outcome.cleanupError, secrets), 'Use agento restore if a backup remains.');
  if (outcome.signalled) process.exit(1);
  return sessionExitCode(outcome, true);
}
