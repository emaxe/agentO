import { historyModel } from '../config/session-history.js';
import type { AgentAdapter, LaunchScope } from '../adapters/base.js';
import { resolveBaseModel } from '../adapters/resolve-base-model.js';
import { restoreSelectedBackup } from '../config/backup-restore.js';
import { addToGitExclude } from '../config/git-exclude.js';
import { assertConfigFilesAvailable, withConfigOperation } from '../config/config-operation.js';
import type { Profile, Provider } from '../config/schema.js';
import {
  backupExists,
  inferBackupFileFormat,
  readBackupEntry,
  readConfig,
  writeBackup,
} from '../config/store.js';
import { isProcessAlive } from '../platform/process-alive.js';
import { getEnvCI, setEnvCI } from '../platform/env.js';
import { startAnthropicScrubberProxy } from '../proxy/anthropic-scrubber.js';
import { startOpenAIProxy } from '../proxy/openai-proxy.js';
import {
  startOpenAIParamProxy,
} from '../proxy/openai-param-proxy.js';
import { startResponsesProxy } from '../proxy/responses-proxy.js';
import { shellPathResolver } from './shell-path-resolver.js';
import { calculateLaunchMaterial, launchDigest, plannedPaths, qwenProxyUpstreams, claudeProxyKind, LaunchReviewChangedError, type QwenModelEntry, type LaunchConfirmation } from './launch-plan.js';
import { applyLaunchModel } from '../config/profile-models.js';
import { withConfigSnapshot } from '../config/store.js';
import { ConfigConflictError } from '../config/errors.js';
export { describeLaunchConnection } from './launch-plan.js';

/**
 * Request object for executing an agent after config has been patched.
 * Used by the TUI and CLI to hand off control to the external agent binary.
 */
export interface ExecRequest {
  command: string;
  args: string[];
  env: Record<string, string>;
  relaunch?: boolean;
  cleanup?: () => Promise<void>;
  /** Independent: close transient resources after a successfully started agent exits. */
  stopProxy?: () => Promise<void>;
  /** Independent: undo preparation if the process could not start. */
  rollback?: () => Promise<void>;
  agentId?: string;
  profileId?: string;
  history?: { cwd: string; model?: string; envOnly: boolean };
  /** Optional cache update only after an actual process start. */
  rememberLaunch?: () => Promise<void>;
  /** Non-fatal notices raised while preparing the launch, for the caller to print. */
  warnings?: string[];
}

export interface LaunchTransactionOptions {
  adapter: AgentAdapter;
  profile: Profile;
  providers: Provider[];
  scope: LaunchScope;
  command: string;
  args?: string[];
  cwd?: string;
  /** Owner recorded in the backup manifest. Defaults to `process.pid`; tests pass their own. */
  pid?: number;
  confirmation?: LaunchConfirmation;
  /** Liveness probe for a recorded pid. Defaults to {@link isProcessAlive}. */
  isProcessAlive?: (pid: number) => boolean;
}

export interface LaunchTransactionResult {
  execReq: ExecRequest;
  cleanup: () => Promise<void>;
  stopProxy?: () => Promise<void>;
  /** Non-fatal notices raised while preparing the launch, for the caller to print. */
  warnings: string[];
}

function cleanProcessEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/** Loopback addresses that must never be routed through an external proxy. */
const LOOPBACK_NO_PROXY = '127.0.0.1,localhost,::1';

/**
 * When any proxy env var is active, extends NO_PROXY / no_proxy to include
 * loopback addresses so that child processes (e.g. claude-code) do not route
 * requests to agento's local proxy servers through the external proxy.
 */
function withNoProxyLoopback(
  env: Record<string, string>,
  platform: NodeJS.Platform,
): Record<string, string> {
  const hasProxy =
    getEnvCI(env, 'HTTP_PROXY', platform) ??
    getEnvCI(env, 'http_proxy', platform) ??
    getEnvCI(env, 'HTTPS_PROXY', platform) ??
    getEnvCI(env, 'https_proxy', platform) ??
    getEnvCI(env, 'ALL_PROXY', platform) ??
    getEnvCI(env, 'all_proxy', platform);
  if (!hasProxy) return env;

  // Read both spellings before writing: on win32 they are one variable, and reading
  // after the first write would append the loopback list twice.
  const names = ['NO_PROXY', 'no_proxy'] as const;
  const patched = names.map((name) => {
    const existing = getEnvCI(env, name, platform);
    return [name, existing ? `${existing},${LOOPBACK_NO_PROXY}` : LOOPBACK_NO_PROXY] as const;
  });
  const result = { ...env };
  for (const [name, value] of patched) {
    setEnvCI(result, name, value, platform);
  }
  return result;
}

/**
 * Builds the environment the agent process starts with: the current env, the
 * resolved PATH, then the adapter's variables (which may override either), with
 * loopback excluded from any external proxy. On win32 `Path`/`PATH` and other
 * case variants collapse into a single key.
 */
export function buildLaunchEnv(
  baseEnv: Record<string, string>,
  resolvedPath: string,
  adapterEnv: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env = { ...baseEnv };
  setEnvCI(env, 'PATH', resolvedPath, platform);
  for (const [name, value] of Object.entries(adapterEnv)) {
    setEnvCI(env, name, value, platform);
  }
  return withNoProxyLoopback(env, platform);
}

function buildExecRequest(
  options: LaunchTransactionOptions & { args: string[] },
  resolvedPath: string,
  adapterEnv: Record<string, string>,
): ExecRequest {
  const { adapter, profile, command, args } = options;
  let model: string | undefined;
  try { model = (adapter.resolveModel?.(profile, options.providers) ?? resolveBaseModel(profile, options.providers)).model.model; } catch { /* history is optional */ }

  return {
    command,
    args,
    env: buildLaunchEnv(cleanProcessEnv(), resolvedPath, adapterEnv),
    agentId: adapter.id,
    profileId: profile.id,
    history: { cwd: options.cwd ?? process.cwd(), envOnly: Boolean(adapter.envOnly),
      model: historyModel(model, options.providers.map(provider => provider.apiKey)) },
  };
}

/**
 * Whether a process with this pid exists. `kill(pid, 0)` sends nothing; it only
 * reports whether the pid could be signalled, on Windows too. `EPERM` means the
 * process exists but belongs to someone else — still alive. Anything other than
 * a definite `ESRCH` is treated as alive: the cost of a wrong "dead" is a restore
 * under a running agent, the cost of a wrong "alive" is one manual `agento restore`.
 */
export { isProcessAlive } from '../platform/process-alive.js';
/**
 * Restores an active backup left behind by an agento process that no longer exists
 * (hard-killed, power loss, window closed on Windows), so the next launch does not
 * have to stop at "Active backup already exists".
 *
 * Only a backup whose manifest records a pid that is demonstrably gone is touched.
 * A live pid — which may be a pid reused by an unrelated process, hence the "dead
 * only" rule — or a manifest without a pid (written before this field existed)
 * leaves the backup alone, and `writeBackup` then refuses as before.
 */
async function recoverStaleBackup(
  adapter: AgentAdapter,
  scope: LaunchScope,
  cwd: string | undefined,
  probe: (pid: number) => boolean,
): Promise<string[]> {
  if (!backupExists(adapter.id, scope, cwd)) return [];

  const selected = await readBackupEntry(adapter.id, scope, cwd);
  const pid = selected?.manifest.pid;
  if (!selected || pid === undefined || !Number.isInteger(pid) || pid <= 0 || probe(pid)) {
    return [];
  }

  // A newer foreign reservation may have appeared after preview. Even stale
  // recovery is a write: check both old restoration paths and new launch paths.
  const paths = await plannedPaths(adapter, scope, cwd ?? process.cwd());
  try {
    await restoreSelectedBackup(adapter, selected, scope, cwd, paths);
  } catch (error) {
    if (error instanceof ConfigConflictError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not recover config from a previous crashed session (${reason}). Run "agento restore -a ${adapter.id} -s ${scope}" manually.`,
    );
  }
  return ['Recovered config from a previous crashed session'];
}

/** Backs up every config file the launch is about to touch, returning their paths. */
async function backupCurrentConfig(
  adapter: AgentAdapter,
  scope: LaunchScope,
  cwd: string | undefined,
  pid: number,
): Promise<{ paths: string[]; sessionId: string }> {
  const files = adapter.snapshotConfigFiles
    ? await adapter.snapshotConfigFiles(scope, cwd)
    : await snapshotPrimaryConfigFile(adapter, scope, cwd);

  await assertConfigFilesAvailable(files, adapter.id);

  const sessionId = await writeBackup(adapter.id, scope, {
    cwd,
    pid,
    pidStartedAt: processStartedAt(pid),
    files: files.map((file) => ({
      ...file,
      format: file.format ?? inferBackupFileFormat(file.path),
    })),
  });

  return { paths: files.map((file) => file.path).filter(Boolean), sessionId };
}

/**
 * Keeps project-scope agent configs out of git.
 *
 * Several adapters embed the provider API key in the config they generate, and
 * in `project` scope that config lands inside the user's repository — often at a
 * path that is conventionally committed. Excluding it locally turns a silent
 * secret leak into a no-op. Paths outside the repo are ignored by
 * {@link addToGitExclude}, so passing the whole snapshot list is safe.
 */
async function excludeProjectConfigsFromGit(
  paths: string[],
  scope: LaunchScope,
  cwd: string | undefined,
): Promise<string[]> {
  if (scope !== 'project' || !cwd || paths.length === 0) return [];

  const { added, error } = await addToGitExclude(cwd, paths);
  if (error) {
    return [
      `Could not update .git/info/exclude (${error}). The generated agent config may contain your API key — do not commit it.`,
    ];
  }
  if (added.length === 0) return [];

  return [
    `Generated agent config may contain your API key; added to .git/info/exclude so it is not committed: ${added.join(', ')}`,
  ];
}

/** Start time of our own process; unknown (and omitted) for a pid supplied from outside. */
function processStartedAt(pid: number): string | undefined {
  return pid === process.pid
    ? new Date(Date.now() - process.uptime() * 1000).toISOString()
    : undefined;
}

async function snapshotPrimaryConfigFile(adapter: AgentAdapter, scope: LaunchScope, cwd?: string) {
  const currentConfig = await adapter.readConfig(scope, cwd);
  const configPath = adapter.configPaths(cwd)[scope];

  return [
    {
      path: configPath,
      format: inferBackupFileFormat(configPath),
      hadFile: currentConfig !== null,
      content: currentConfig,
    },
  ];
}

/**
 * Starts one parameter proxy per distinct Qwen upstream that needs it and
 * rewrites the qualifying entries' `baseUrl` to point at the local proxy.
 *
 * Qwen CLI hardcodes `max_tokens`, which newer OpenAI models reject; the
 * param proxy swaps the parameter on the wire. Only `baseUrl` is rewritten:
 * `envKey` (which names the env var holding the real API key), `id`, `name`
 * and `generationConfig` stay untouched, as does every other config key.
 * Returns a cleanup that stops every started proxy, or `undefined` when no
 * entry qualifies. A proxy that fails to start fails the launch.
 */
async function startQwenParamProxies(
  adapter: AgentAdapter,
  scope: LaunchScope,
  cwd: string | undefined,
  writtenConfig: Record<string, unknown>,
  stops: Array<() => Promise<void>>,
): Promise<void> {
  const modelProviders = writtenConfig.modelProviders;
  if (
    typeof modelProviders !== 'object' ||
    modelProviders === null ||
    Array.isArray(modelProviders)
  ) {
    return;
  }
  const groups = modelProviders as Record<string, unknown>;

  const upstreams = qwenProxyUpstreams(writtenConfig);
  if (upstreams.length === 0) return;

  const proxyUrls = new Map<string, string>();
  for (const upstream of upstreams) {
    const proxy = await startOpenAIParamProxy({ upstreamUrl: upstream });
    stops.push(() => proxy.stop());
    proxyUrls.set(upstream, proxy.url);
  }

  // Deep-copy only modelProviders (entries and their arrays); every other
  // top-level key is passed through by reference.
  const patched: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(groups)) {
    if (!Array.isArray(value)) {
      patched[key] = value;
      continue;
    }
    patched[key] = value.map((rawEntry) => {
      if (typeof rawEntry !== 'object' || rawEntry === null) return rawEntry;
      const entry: QwenModelEntry = { ...(rawEntry as QwenModelEntry) };
      const baseUrl = String(entry.baseUrl ?? '');
      const proxyUrl = proxyUrls.get(baseUrl);
      // Keep the upstream path (e.g. /api/v1): the proxy forwards the
      // incoming path verbatim, so a custom path must survive the rewrite.
      if (proxyUrl !== undefined) {
        entry.baseUrl = proxyUrl + new URL(baseUrl).pathname.replace(/\/+$/, '');
      }
      return entry;
    });
  }

  await adapter.writeConfig({ ...writtenConfig, modelProviders: patched }, scope, cwd, false);
}

/**
 * Starts a local proxy when the provider requires protocol translation.
 * For openai-compatible providers, starts the OpenAI→Anthropic bidirectional proxy.
 * For fireworks/openrouter/custom-api (anthropic mode), starts the anthropic scrubber proxy.
 * For Qwen, starts the max_tokens→max_completion_tokens parameter proxy.
 */
async function maybeStartProxy(
  adapter: AgentAdapter,
  profile: Profile,
  providers: Provider[],
  scope: LaunchScope,
  cwd: string | undefined,
  writtenConfig: Record<string, unknown>,
  stops: Array<() => Promise<void>>,
): Promise<void> {
  if (adapter.id === 'qwen') {
    return startQwenParamProxies(adapter, scope, cwd, writtenConfig, stops);
  }
  if (adapter.id !== 'claude-code') return;

  const { provider } = resolveBaseModel(profile, providers);
  if (provider.type === 'anthropic-compatible') return;

  const rawEnv = writtenConfig.env;
  const env =
    typeof rawEnv === 'object' && rawEnv !== null && !Array.isArray(rawEnv)
      ? (rawEnv as Record<string, unknown>)
      : undefined;
  const upstream = env?.['ANTHROPIC_BASE_URL'];
  if (!upstream || typeof upstream !== 'string') return;

  const kind = claudeProxyKind(provider, writtenConfig);
  if (!kind) return;
  const proxy = kind === 'responses'
    ? await startResponsesProxy({ upstreamUrl: upstream })
    : kind === 'openai'
      ? await startOpenAIProxy({ upstreamUrl: upstream })
      : await startAnthropicScrubberProxy({ upstreamUrl: upstream });

  stops.push(() => proxy.stop());
  const newConfig = { ...writtenConfig, env: { ...env, ANTHROPIC_BASE_URL: proxy.url } };
  await adapter.writeConfig(newConfig, scope, cwd, false);
}

/** Caller owns the config-operation lock. Never reenter it during rollback. */
async function restoreOwnedBackup(
  adapter: AgentAdapter,
  scope: LaunchScope,
  sessionId: string,
  cwd?: string,
): Promise<void> {
  const selected = await readBackupEntry(adapter.id, scope, cwd);
  if (!selected || selected.manifest.sessionId !== sessionId) return;
  await restoreSelectedBackup(adapter, selected, scope, cwd);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function combineErrors(primary: unknown, others: unknown[], label: string): unknown {
  return others.length
    ? new AggregateError(
        [primary, ...others],
        label + ': ' + [primary, ...others].map(message).join('; '),
      )
    : primary;
}

function createProxyStop(stops: Array<() => Promise<void>>) {
  let pending: Promise<void> | undefined;
  return () =>
    (pending ??= (async () => {
      const results = await Promise.allSettled(stops.map((stop) => Promise.resolve().then(stop)));
      const errors = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      );
      if (errors.length) throw combineErrors(errors[0], errors.slice(1), 'Proxy stop failed');
    })());
}

async function cleanupResources(
  stop: () => Promise<void>,
  restore: () => Promise<void>,
): Promise<void> {
  const errors: unknown[] = [];
  try {
    await stop();
  } catch (error) {
    errors.push(error);
  }
  try {
    await restore();
  } catch (error) {
    errors.push(error);
  }
  if (errors.length) throw combineErrors(errors[0], errors.slice(1), 'Cleanup failed');
}

/**
 * Prepares an agent config launch transaction.
 *
 * The active backup is written before the new config. If backup creation fails
 * (for example because an active backup already exists), the agent config is
 * left untouched.
 *
 * The `mergeAgentConfigs` setting from AgentO config is passed to the adapter
 * so JSON-based configs can be merged conservatively rather than overwritten.
 */
export async function prepareLaunchTransaction(
  options: LaunchTransactionOptions,
): Promise<LaunchTransactionResult> {
  if (options.adapter.envOnly) return prepareLaunchTransactionUnlocked(options);
  return withConfigOperation(() => prepareLaunchTransactionUnlocked(options));
}

async function prepareLaunchTransactionUnlocked(
  options: LaunchTransactionOptions,
): Promise<LaunchTransactionResult> {
  const { adapter, scope, cwd } = options;
  // Resolve shell PATH before document lock. The lock order is operation → config;
  // config mutation never acquires the operation lock.
  const resolvedPath = await shellPathResolver.resolve();
  let reservation: { sessionId: string; paths: string[] } | undefined;
  const stops: Array<() => Promise<void>> = [];
  const stopProxy = createProxyStop(stops);
  try {
    const prepare = async (agentoConfig: Awaited<ReturnType<typeof readConfig>>) => {
      let { profile, providers } = options;
      if (options.confirmation) {
        const current = agentoConfig.profiles.find(item => item.id === profile.id);
        if (!current) throw new LaunchReviewChangedError();
        try {
          profile = applyLaunchModel(current, options.confirmation.modelOverride);
          providers = agentoConfig.providers;
        } catch {
          throw new LaunchReviewChangedError();
        }
      }
      let material;
      try {
        material = calculateLaunchMaterial({ adapter, profile, providers });
      } catch (error) {
        if (options.confirmation) throw new LaunchReviewChangedError();
        throw error;
      }
      if (options.confirmation) {
        const paths = await plannedPaths(adapter, scope, cwd ?? process.cwd());
        if (launchDigest({ adapter, profile, providers, scope, cwd, mode: options.confirmation.mode },
          paths, agentoConfig.settings.mergeAgentConfigs, material) !== options.confirmation.fingerprint)
          throw new LaunchReviewChangedError();
      }
      const execReq = buildExecRequest(
        { ...options, profile, providers, args: [...(options.args ?? []), ...(material.args ?? [])] },
        resolvedPath, material.env ?? {},
      );
      if (adapter.envOnly) return { profile, providers, material, execReq, recovered: [] as string[] };
      const recovered = await recoverStaleBackup(adapter, scope, cwd, options.isProcessAlive ?? isProcessAlive);
      reservation = await backupCurrentConfig(adapter, scope, cwd, options.pid ?? process.pid);
      await adapter.writeConfig(material.config, scope, cwd, agentoConfig.settings.mergeAgentConfigs);
      return { profile, providers, material, execReq, recovered };
    };
    // Hold the config document lock only through validation + backup + write.
    // No waiting for user input, proxy start, or agent lifetime under this lock.
    const prepared = options.confirmation
      ? await withConfigSnapshot(prepare)
      : await prepare(await readConfig());
    if (!reservation) return { execReq: prepared.execReq, cleanup: async () => {}, warnings: [] };
    const { sessionId, paths } = reservation;
    const warnings = [
      ...prepared.recovered,
      ...(await excludeProjectConfigsFromGit(paths, scope, cwd)),
    ];
    await maybeStartProxy(adapter, prepared.profile, prepared.providers, scope, cwd, prepared.material.config, stops);
    let cleanupPromise: Promise<void> | undefined;
    const cleanup = () => (cleanupPromise ??= cleanupResources(stopProxy, () =>
      withConfigOperation(() => restoreOwnedBackup(adapter, scope, sessionId, cwd)),
    ));
    return { execReq: { ...prepared.execReq, warnings }, cleanup, warnings, ...(stops.length ? { stopProxy } : {}) };
  } catch (primary) {
    if (reservation) {
      const { sessionId } = reservation;
      try {
        await cleanupResources(stopProxy, () => restoreOwnedBackup(adapter, scope, sessionId, cwd));
      } catch (rollback) {
        throw combineErrors(primary, [rollback], 'Launch preparation and rollback failed');
      }
    }
    throw primary;
  }
}
