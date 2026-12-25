import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useReducer, type SetStateAction } from 'react';
import type { Key } from 'ink';
import {
  readConfig,
  readAgentStatusCache,
  writeAgentStatusCache,
  type AgentInstallStatus,
} from '../../config/store.js';
import { restoreBackupForAgent } from '../../config/backup-restore.js';
import { listAgents } from '../../agents/registry.js';
import { canRunProfile, describeIncompatibility } from '../../agents/compatibility.js';
import { LaunchReviewChangedError } from '../../launcher/launch-plan.js';
import { ConfigConflictError, describeLocalError, localErrorAction } from '../../config/errors.js';
import { updateProfile } from '../../profiles/profile-manager.js';
import {
  getWorkspaceEntry,
  readUiState,
  writeLastLaunch,
  type ConfirmedLaunch,
  type LastLaunch,
} from '../../config/ui-state.js';
import { canonicalWorkspace } from '../../config/workspace.js';
import { resolveLaunchReference, type ResolvedLaunch } from '../quick-launch.js';
import {
  buildLaunchMetadata,
  compareLaunchPreview,
  type PreviewComparison,
} from '../preview-summary.js';
import { prepareChild } from '../../launcher/child.js';
import { launchIndependent } from '../../launcher/independent.js';
import { describeLaunchReview, type LaunchPreview } from '../../launcher/preview.js';
import type {
  AgentId,
  LaunchMode,
  LaunchScope,
  Profile,
  Provider,
  Settings,
} from '../../config/schema.js';
import type { AgentRegistryEntry } from '../../agents/registry.js';
import type { InstallCheckResult } from '../../installers/base.js';
import type { ExecRequest } from '../../launcher/independent.js';
import { applyLaunchModel, getCodexModel } from '../../config/profile-models.js';

import { wizardNavigation, initialNavigation, type Step, type RecoveryTarget, type ReviewData } from './launch-wizard-reducer.js';

interface LaunchWizardProps {
  initialProfileId?: string;
  initialLaunch?: LastLaunch;
  repeatLast?: boolean;
  forceReview?: boolean;
  dev?: boolean;
  onBack: () => void;
  onNavigate?: (target: 'providers' | 'profiles' | 'setup') => void;
  onExec?: (req: ExecRequest) => void;
  launchError?: { agentId: string; profileId?: string; error?: string };
  agentStatusCache?: Record<string, AgentInstallStatus>;
}

export interface LaunchWizardState {
  step: Step;
  query: string;
  searchOpen: boolean;
  showReasons: boolean;
  filteredProfiles: Profile[];
  profiles: Profile[];
  providers: Provider[];
  settings: Settings | null;
  selectedProfile: number;
  selectedAgent: number;
  status: string;
  error: string;
  installStatuses: Record<string, AgentInstallStatus>;
  checkProgress: Record<string, 'pending' | 'checking' | 'done'>;
  statusChecking: boolean;
  errorChoice: number;
  installAgentId: AgentId | null;
  preview: LaunchPreview | null;
  previewComparison?: PreviewComparison;
  showDetails: boolean;
  codexModelPickerOpen: boolean;
  codexModelCursor: number;
  selectedCodexModel?: string;
  codexDefaultModel?: string;
}

/** One-off launch profile: only Codex uses the picker's selected start model. */
export function effectiveLaunchProfile(
  profile: Profile,
  agentId: string,
  selectedCodexModel?: string,
): Profile {
  return agentId === 'codex' && selectedCodexModel
    ? applyLaunchModel(profile, selectedCodexModel)
    : profile;
}

/**
 * Filters the agent list down to the ones that can actually run this profile.
 *
 * Delegates to {@link canRunProfile} so the wizard and `agento launch` agree on
 * what "compatible" means. Exported for tests: this is what decides whether an
 * agent is offered to the user at all.
 */
export function getCompatibleAgents(
  agents: readonly AgentRegistryEntry[],
  profile: Profile,
  providers: Provider[],
): AgentRegistryEntry[] {
  return agents.filter((a) => canRunProfile(a.adapter, profile, providers));
}

function installRank(status?: AgentInstallStatus): number {
  if (!status) return 1;
  return status.installed ? 0 : 2;
}

/** Installed agents first, unknown in the middle, not-installed last. */
export function sortAgentsByInstall(
  agents: readonly AgentRegistryEntry[],
  statuses: Record<string, AgentInstallStatus>,
): AgentRegistryEntry[] {
  return [...agents].sort((a, b) => installRank(statuses[a.id]) - installRank(statuses[b.id]));
}

/**
 * True when a launch failed because an active backup blocks patching the config —
 * the one failure the "Restore previous config and launch" recovery actually fixes. Other
 * launch errors (permissions, unreadable configs) must not offer it.
 */
export function isBackupConflictError(message: string): boolean {
  return message.includes('Active backup already exists');
}

/** Preserve the backup owner's scope/directory when a shared-file conflict opens recovery. */
export function recoveryTargetForError(
  error: unknown,
  fallback: { agentId?: string; scope: LaunchScope; cwd?: string },
) {
  if (error instanceof ConfigConflictError) return error.conflict.target;
  const message = error instanceof Error ? error.message : String(error);
  const owner = /agento restore -a ([a-z-]+) -s (global|project)/.exec(message);
  const directory = /" in (.+) before launching again\. Backup:/.exec(message)?.[1];
  return owner
    ? { agentId: owner[1], scope: owner[2] as LaunchScope, cwd: directory ?? fallback.cwd }
    : fallback;
}

export function useLaunchWizard({
  initialProfileId,
  initialLaunch,
  repeatLast,
  forceReview,
  dev,
  onBack,
  onNavigate,
  onExec,
  launchError,
  agentStatusCache,
}: LaunchWizardProps) {
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [showReasons, setShowReasons] = useState(false);
  const errorConflictRef = useRef<ConfigConflictError>();
  const [navigation, dispatch] = useReducer(wizardNavigation, initialNavigation);
  const { step, profileId, agentId, recoveryTarget, error, installAgentId, mode: launchMode,
    scope: launchScope, model: selectedCodexModel, details: showDetails, review } = navigation;
  const preview = review?.preview ?? null;
  const previewComparison = review?.comparison;
  const codexModelPickerOpen = navigation.picker.open;
  const codexModelCursor = navigation.picker.cursor;
  const reviewGeneration = useRef(0);
  const setStep = useCallback((step: Step) => { reviewGeneration.current++; dispatch({ type: 'step', step }); }, []);
  const setSelectedProfileId = useCallback((id?: string) => { reviewGeneration.current++; dispatch({ type: 'profile', id }); }, []);
  const setSelectedAgentId = useCallback((id?: string) => { reviewGeneration.current++; dispatch({ type: 'agent', id }); }, []);
  const setRecoveryTarget = useCallback((target?: RecoveryTarget) => dispatch({ type: 'recovery', target }), []);
  const setError = useCallback((message: string) => dispatch({ type: 'error', message }), []);
  const setLaunchMode = useCallback((update: SetStateAction<LaunchMode>) => { reviewGeneration.current++; dispatch({ type: 'mode', update }); }, []);
  const setLaunchScope = useCallback((update: SetStateAction<LaunchScope>) => { reviewGeneration.current++; dispatch({ type: 'scope', update }); }, []);
  const setShowDetails = useCallback((update: SetStateAction<boolean>) => dispatch({ type: 'details', update }), []);
  const setInstallAgentId = useCallback((id: AgentId | null) => dispatch({ type: 'install', id }), []);
  const setCodexModelPickerOpen = useCallback((open: boolean) => dispatch({ type: 'picker-open', open }), []);
  const setCodexModelCursor = useCallback((update: SetStateAction<number>) => dispatch({ type: 'picker-cursor', update }), []);
  const setSelectedCodexModel = useCallback((model?: string) => { reviewGeneration.current++; dispatch({ type: 'model', model }); }, []);
  const confirmedFingerprint = useRef<string>();
  const previousConfirmedRef = useRef<ConfirmedLaunch>();
  // Immediate handoff to doLaunch before React commits the review frame.
  const reviewRef = useRef<ReviewData>();
  const publishReview = useCallback((value?: ReviewData) => {
    reviewRef.current = value;
    dispatch({ type: 'review', review: value });
  }, []);
  const reviewRequiredRef = useRef(Boolean(forceReview));
  const repeatPending = useRef(Boolean(repeatLast || initialLaunch));
  const launchingRef = useRef(false);
  const requestPending = useRef(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState('');
  const [installStatuses, setInstallStatuses] = useState<Record<string, AgentInstallStatus>>(
    () => ({
      ...agentStatusCache,
    }),
  );
  const installStatusesRef = useRef(installStatuses);
  const [statusChecking, setStatusChecking] = useState(false);
  const [checkProgress, setCheckProgress] = useState<
    Record<string, 'pending' | 'checking' | 'done'>
  >({});
  const inFlightChecksRef = useRef(new Map<string, Promise<InstallCheckResult>>());
  const lastCheckResultsRef = useRef(new Map<string, InstallCheckResult>());
  const backgroundStartedRef = useRef(false);
  const mountedRef = useRef(true);
  const probeAbortRef = useRef<AbortController>();
  const persistChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastWrittenStatusesRef = useRef(installStatuses);
  const [errorChoice, setErrorChoice] = useState(0);

  const toggleMode = useCallback(
    () => setLaunchMode((m) => (m === 'child' ? 'independent' : 'child')),
    [],
  );
  const toggleScope = useCallback(
    () => setLaunchScope((s) => (s === 'project' ? 'global' : 'project')),
    [],
  );

  const filteredProfiles = useMemo(
    () =>
      profiles.filter((profile) =>
        `${profile.name} ${profile.models.map((model) => `${model.model} ${providers.find((p) => p.id === model.providerId)?.name ?? ''}`).join(' ')}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
    [profiles, providers, query],
  );
  const selectedProfile = profileId === undefined ? 0 : profiles.findIndex(item => item.id === profileId);
  const currentProfile = profiles[selectedProfile];
  const setSelectedProfile = (index: number) => setSelectedProfileId(profiles[index]?.id);
  useEffect(() => {
    if (
      query &&
      filteredProfiles.length &&
      !filteredProfiles.some((p) => p.id === currentProfile?.id)
    ) {
      setSelectedProfile(profiles.findIndex((p) => p.id === filteredProfiles[0]?.id));
    }
  }, [query, filteredProfiles, currentProfile, profiles]);
  const allAgents = useMemo(() => listAgents({ dev }), [dev]);
  const compatibleAgents = useMemo(
    () => (currentProfile ? getCompatibleAgents(allAgents, currentProfile, providers) : allAgents),
    [allAgents, currentProfile, providers],
  );
  const validSelectedCodexModel =
    selectedCodexModel && currentProfile?.models.some((model) => model.model === selectedCodexModel)
      ? selectedCodexModel
      : undefined;
  useEffect(() => {
    if (selectedCodexModel && currentProfile && !validSelectedCodexModel) {
      setSelectedCodexModel(undefined);
    }
  }, [selectedCodexModel, currentProfile, validSelectedCodexModel]);
  // Sort once when the picker opens (or the compatibility set changes), then
  // keep that order for the rest of the visit. Background status refreshes must
  // never move rows under the cursor. Selection stays tied to the agent id.
  const orderKey = `${step === 'profile' ? 'profile' : 'launch'}\0${compatibleAgents
    .map((agent) => agent.id)
    .join('\0')}`;
  const orderKeyRef = useRef(orderKey);
  const orderStatusesRef = useRef<Record<string, AgentInstallStatus>>(installStatusesRef.current);
  if (orderKeyRef.current !== orderKey) {
    orderKeyRef.current = orderKey;
    orderStatusesRef.current = installStatusesRef.current;
  }
  // Stable identity: selection effects and the preview depend on the order, not
  // on a fresh array produced by every render.
  const visibleAgents = useMemo(
    () => sortAgentsByInstall(compatibleAgents, orderStatusesRef.current),
    [compatibleAgents, orderKey],
  );
  const selectedAgent = agentId === undefined ? 0 : visibleAgents.findIndex(item => item.id === agentId);
  const setSelectedAgent = (index: number) => setSelectedAgentId(visibleAgents[index]?.id);
  const selectedAgentId = visibleAgents[selectedAgent]?.id;
  const effectiveCurrentProfile = useMemo(() => {
    if (!currentProfile) return undefined;
    return effectiveLaunchProfile(currentProfile, selectedAgentId ?? '', validSelectedCodexModel);
  }, [currentProfile, selectedAgentId, validSelectedCodexModel]);
  const profileCodexDefaultModel = currentProfile
    ? getCodexModel(currentProfile)?.model
    : undefined;
  const visibleAgentIds = new Set(visibleAgents.map((agent) => agent.id));
  const hiddenAgents = currentProfile
    ? allAgents
        .filter((agent) => !visibleAgentIds.has(agent.id))
        .map((agent) => ({
          id: agent.id,
          label: agent.label,
          reason:
            describeIncompatibility(agent.adapter, currentProfile, providers) ??
            'incompatible with this profile',
        }))
    : [];

  const setStatuses = useCallback((next: Record<string, AgentInstallStatus>) => {
    installStatusesRef.current = next;
    if (mountedRef.current) setInstallStatuses(next);
  }, []);

  const updateStatus = useCallback(
    (id: string, status: AgentInstallStatus) => {
      const previous = installStatusesRef.current[id];
      if (previous?.installed === status.installed && previous.version === status.version) return;
      setStatuses({ ...installStatusesRef.current, [id]: status });
      // Queue writes in arrival order and take the newest snapshot at write time.
      // Several probes can settle in the same React render or during a prior write.
      persistChainRef.current = persistChainRef.current
        .then(async () => {
          const snapshot = installStatusesRef.current;
          if (!mountedRef.current || lastWrittenStatusesRef.current === snapshot) return;
          await writeAgentStatusCache(snapshot);
          lastWrittenStatusesRef.current = snapshot;
        })
        .catch(() => {
          /* ignore write errors */
        });
    },
    [setStatuses],
  );

  const applyCheckResult = useCallback(
    (id: string, result: InstallCheckResult) => {
      if (result.installed) {
        updateStatus(id, {
          installed: true,
          ...(result.version ? { version: result.version } : {}),
        });
        return;
      }
      // A failed/timed-out probe says nothing about whether the CLI exists.
      // Keep the last verified state (and leave a no-cache status unknown).
      if (result.reason === 'failed' || result.reason === 'timeout') return;
      updateStatus(id, { installed: false });
    },
    [updateStatus],
  );

  const runAgentCheck = useCallback(
    (agent: AgentRegistryEntry): Promise<InstallCheckResult> => {
      const existing = inFlightChecksRef.current.get(agent.id);
      if (existing) return existing;

      const fresh = lastCheckResultsRef.current.get(agent.id);
      if (fresh) return Promise.resolve(fresh);

      if (mountedRef.current) {
        setCheckProgress((prev) => ({ ...prev, [agent.id]: 'checking' }));
        setStatusChecking(true);
      }

      const check = (async (): Promise<InstallCheckResult> => {
        let result: InstallCheckResult;
        if (!agent.installer) {
          result = { installed: true };
        } else {
          try {
            result = await agent.installer.checkInstalled(probeAbortRef.current?.signal);
          } catch {
            result = { installed: false, reason: 'failed' };
          }
        }
        lastCheckResultsRef.current.set(agent.id, result);
        applyCheckResult(agent.id, result);
        return result;
      })();

      const settled = check.finally(() => {
        inFlightChecksRef.current.delete(agent.id);
        if (mountedRef.current) {
          setCheckProgress((prev) => ({ ...prev, [agent.id]: 'done' }));
          if (inFlightChecksRef.current.size === 0) setStatusChecking(false);
        }
      });
      inFlightChecksRef.current.set(agent.id, settled);
      return settled;
    },
    [applyCheckResult],
  );

  const validateAgentForAction = useCallback(
    async (agent: AgentRegistryEntry): Promise<boolean> => {
      const known = installStatusesRef.current[agent.id];
      const check = runAgentCheck(agent);
      let result: InstallCheckResult | undefined;
      if (known?.installed === true) {
        // A previously verified installed agent is immediately usable. Give an
        // in-flight refresh a short window to report a removed CLI, but do not
        // let a slow version probe block the launch.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = await Promise.race([
          check.then((value) => {
            result = value;
            return false;
          }),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(true), 400);
          }),
        ]);
        if (timer) clearTimeout(timer);
        if (timedOut) return true;
      } else {
        result = await check;
      }

      const checked = result!;
      if (checked.installed) return true;
      if (checked.reason === 'not-found') return false;
      if (checked.reason === 'failed' || checked.reason === 'timeout') {
        // A probe error is not reliable evidence that the command is missing.
        // A real spawn still has its own ENOENT handling and cleanup.
        return true;
      }
      return false;
    },
    [runAgentCheck],
  );

  useLayoutEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    probeAbortRef.current = controller;
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    Promise.all([readConfig(), readUiState()])
      .then(([config, ui]) => {
        if (!mountedRef.current) return;
        const workspace = canonicalWorkspace(process.cwd());
        const workspaceEntry = getWorkspaceEntry(ui, workspace);
        const previous = workspaceEntry?.confirmed ?? ui.confirmedLaunch;
        previousConfirmedRef.current = previous;
        confirmedFingerprint.current = previous?.fingerprint;
        setProfiles(config.profiles);
        setProviders(config.providers);
        setSettings(config.settings);

        let workspaceLast: ReturnType<typeof resolveLaunchReference> | undefined;
        for (const ref of workspaceEntry?.recent ?? []) {
          const resolved = resolveLaunchReference(config, ref, dev);
          if (resolved.ok) {
            workspaceLast = resolved;
            break;
          }
        }
        let fallbackLast: ReturnType<typeof resolveLaunchReference> | undefined;
        if (!workspaceLast?.ok && ui.lastLaunch) {
          const resolved = resolveLaunchReference(config, ui.lastLaunch, dev);
          if (resolved.ok) fallbackLast = resolved;
        }
        const lastForPreselect =
          (workspaceLast?.ok ? workspaceLast.launch : undefined) ??
          (fallbackLast?.ok ? fallbackLast.launch : undefined);

        let explicitTarget: ResolvedLaunch | undefined;
        let unavailableReason = '';
        if (initialLaunch) {
          const resolved = resolveLaunchReference(config, initialLaunch, dev);
          if (resolved.ok) explicitTarget = resolved.launch;
          else unavailableReason = resolved.reason;
        } else if (repeatLast) {
          if (workspaceLast?.ok) {
            explicitTarget = workspaceLast.launch;
          } else if (fallbackLast?.ok) {
            explicitTarget = fallbackLast.launch;
            reviewRequiredRef.current = true;
          }
        }

        if (unavailableReason) {
          repeatPending.current = false;
          const profileIndex = config.profiles.findIndex(
            (profile) => profile.id === initialLaunch?.profileId,
          );
          setSelectedProfileId(config.profiles[profileIndex >= 0 ? profileIndex : 0]?.id);
          setLaunchMode(initialLaunch?.mode ?? config.settings.defaultLaunchMode);
          setLaunchScope(initialLaunch?.scope ?? config.settings.defaultConfigScope);
          setError(`Launch unavailable: ${unavailableReason}`);
          setStep('profile');
          return;
        }

        const wantedId = explicitTarget
          ? explicitTarget.profile.id
          : (initialProfileId ?? lastForPreselect?.profile.id);
        const profileIndex = config.profiles.findIndex((profile) => profile.id === wantedId);
        const selectedProfileObj = profileIndex >= 0 ? config.profiles[profileIndex] : undefined;
        setSelectedProfileId(config.profiles[profileIndex >= 0 ? profileIndex : 0]?.id);
        setLaunchMode(
          explicitTarget?.ref.mode ??
            lastForPreselect?.ref.mode ??
            config.settings.defaultLaunchMode,
        );
        setLaunchScope(
          explicitTarget?.ref.scope ??
            lastForPreselect?.ref.scope ??
            config.settings.defaultConfigScope,
        );

        if (explicitTarget) {
          setSelectedAgentId(explicitTarget.agent.id);
          repeatPending.current = true;
          setStep('agent');
          return;
        }

        if (selectedProfileObj) {
          const compatible = getCompatibleAgents(
            listAgents({ dev }),
            selectedProfileObj,
            config.providers,
          );
          // Remember the agent id, not its index: install-status sorting can
          // reorder the list before the user reaches the agent step.
          if (
            lastForPreselect?.agent.id &&
            compatible.some((agent) => agent.id === lastForPreselect.agent.id)
          ) {
            setSelectedAgentId(lastForPreselect.agent.id);
          }
        }
        if ((repeatLast || initialProfileId) && selectedProfileObj) {
          if (repeatLast) repeatPending.current = false;
          setStep('agent');
        }
      })
      .catch((err) => setError(describeLocalError(err, providers.map(provider => provider.apiKey))));
    readAgentStatusCache()
      .then((cache) => {
        const current = installStatusesRef.current;
        const merged = { ...current };
        let changed = false;
        for (const [id, status] of Object.entries(cache)) {
          if (!(id in merged)) {
            merged[id] = status;
            changed = true;
          }
        }
        if (changed) setStatuses(merged);
      })
      .catch(() => {
        /* ignore cache read errors */
      });
  }, []);

  const launchErrorHandled = useRef(false);

  useEffect(() => {
    if (!launchError || launchErrorHandled.current || profiles.length === 0) return;
    launchErrorHandled.current = true;
    const idx = profiles.findIndex((p) => p.id === launchError.profileId);
    if (idx >= 0) setSelectedProfile(idx);
    updateStatus(launchError.agentId, { installed: false });
    lastCheckResultsRef.current.set(launchError.agentId, { installed: false, reason: 'not-found' });
    setSelectedAgentId(launchError.agentId);
    setError(launchError.error || `Agent ${launchError.agentId} not installed`);
    setStep('agent');
  }, [profiles, launchError, updateStatus]);

  useEffect(() => {
    if (step !== 'agent') return;

    const agents = listAgents({ dev });
    if (!agentId) {
      // Entering the step by another path (launch error): anchor on the row the
      // user is looking at, then keep that agent selected across re-sorting.
      setSelectedAgentId(visibleAgents[selectedAgent]?.id ?? undefined);
    }

    if (backgroundStartedRef.current) return;
    backgroundStartedRef.current = true;

    if (agents.length === 0) {
      setStatusChecking(false);
      return;
    }
    const pending: Record<string, 'pending' | 'checking' | 'done'> = {};
    for (const agent of agents) pending[agent.id] = 'pending';
    setCheckProgress((prev) => ({ ...prev, ...pending }));
    setStatusChecking(true);
    // Revalidate every agent in the background, including cached-installed ones
    // (the CLI may have been removed or upgraded since the cache was written).
    for (const agent of agents) void runAgentCheck(agent);
  }, [step, dev, runAgentCheck]);

  // The ID is the selection, not a numeric position. An invalidated ID cannot
  // silently start the adjacent row; reset only for a fresh deliberate selection.
  useEffect(() => {
    if (step !== 'agent' && step !== 'preview') return;
    if (!agentId) { setSelectedAgentId(visibleAgents[0]?.id); return; }
    if (selectedAgent < 0) {
      repeatPending.current = false;
      reviewRequiredRef.current = true;
      publishReview(undefined);
      setSelectedAgentId(undefined);
      setStatus('Selected agent is no longer available; choose an agent again.');
      setStep('agent');
    }
  }, [step, visibleAgents, agentId, selectedAgent, publishReview, setSelectedAgentId, setStep]);

  useEffect(() => {
    if (step !== 'preview') return;
    const profile = effectiveCurrentProfile;
    const agentEntry = visibleAgents[selectedAgent];
    if (!profile || !agentEntry) return;

    let cancelled = false;
    const generation = ++reviewGeneration.current;
    publishReview(undefined);
    setError('');
    const options = {
      adapter: agentEntry.adapter,
      agentLabel: agentEntry.label,
      profile,
      providers,
      mode: launchMode,
      scope: launchScope,
      cwd: process.cwd(),
    };
    describeLaunchReview(options, settings?.mergeAgentConfigs ?? true)
      .then(({ preview: result, fingerprint }) => {
        if (cancelled || !mountedRef.current || generation !== reviewGeneration.current) return;
        const metadata = buildLaunchMetadata(options, result, settings?.mergeAgentConfigs ?? true);
        publishReview({ preview: result, fingerprint, metadata, comparison: compareLaunchPreview({ fingerprint, metadata }, previousConfirmedRef.current) });
      })
      .catch((err: unknown) => {
        if (cancelled || !mountedRef.current || generation !== reviewGeneration.current) return;
        setError(describeLocalError(err, providers.map(provider => provider.apiKey)));
        setStep('agent');
      });

    return () => {
      cancelled = true;
    };
  }, [
    step,
    launchMode,
    launchScope,
    selectedProfile,
    selectedAgent,
    profiles,
    providers,
    visibleAgents,
    settings,
    effectiveCurrentProfile,
  ]);

  useEffect(() => {
    if (agentStatusCache) {
      Object.assign(agentStatusCache, installStatuses);
    }
  }, [installStatuses, agentStatusCache]);

  const doLaunch = useCallback(() => {
    if (launchingRef.current) return;
    const profile = effectiveCurrentProfile;
    // Same list the user sees and navigates: sorting by install status must not
    // make Enter launch a different agent than the highlighted one.
    const agentEntry = visibleAgents[selectedAgent];

    if (!profile || !agentEntry || !settings) {
      setError('Invalid selection');
      return;
    }

    const confirmedReview = reviewRef.current;
    if (!confirmedReview || confirmedReview.metadata.profileId !== profile.id || confirmedReview.metadata.agentId !== agentEntry.id || confirmedReview.metadata.scope !== launchScope || confirmedReview.metadata.mode !== launchMode) {
      setStep('agent');
      setStatus('Launch selection changed. Review before launching.');
      return;
    }

    if (lastCheckResultsRef.current.get(agentEntry.id)?.reason === 'not-found') {
      setInstallAgentId(agentEntry.id);
      setStep('install');
      return;
    }

    errorConflictRef.current = undefined;
    launchingRef.current = true;
    setStep('launching');
    setError('');
    setErrorChoice(0);
    setStatus(`Launching ${agentEntry.label}...`);

    const scope = launchScope;
    const mode = launchMode;

    const cwd = process.cwd();
    const rememberLaunch = async () => {
      const metadata = confirmedReview.metadata;
      const matchingMetadata =
        !(agentEntry.id === 'codex' && validSelectedCodexModel) &&
        metadata &&
        metadata.profileId === profile.id &&
        metadata.agentId === agentEntry.id &&
        metadata.mode === mode &&
        metadata.scope === scope &&
        metadata.cwd === cwd
          ? metadata
          : undefined;
      await writeLastLaunch(
        { profileId: profile.id, agentId: agentEntry.id, mode, scope },
        confirmedReview.fingerprint,
        { cwd, ...(matchingMetadata ? { metadata: matchingMetadata } : {}) },
      ).catch(() => {});
    };

    const launchOptions = {
      adapter: agentEntry.adapter,
      profile,
      providers,
      scope,
      command: agentEntry.command,
      args: agentEntry.args,
      cwd,
      confirmation: { fingerprint: confirmedReview.fingerprint, mode, ...(agentEntry.id === 'codex' && validSelectedCodexModel ? { modelOverride: validSelectedCodexModel } : {}) },
    };
    const launchFailed = async (err: unknown) => {
      launchingRef.current = false;
      if (!mountedRef.current) return;
      if (err instanceof LaunchReviewChangedError) {
        reviewRequiredRef.current = true;
        confirmedFingerprint.current = undefined;
        publishReview(undefined);
        try {
          const config = await readConfig();
          const index = config.profiles.findIndex(item => item.id === profile.id);
          setProfiles(config.profiles);
          setProviders(config.providers);
          setSettings(config.settings);
          setSelectedProfileId(config.profiles[Math.max(0, index)]?.id);
          publishReview(undefined);
          setShowDetails(false);
          setStatus(err.message);
          setSelectedAgentId(agentEntry.id);
          const current = config.profiles[index];
          const valid = current && canRunProfile(agentEntry.adapter, current, config.providers);
          setStep(valid ? 'preview' : 'profile');
          if (!valid) setError(err.message);
        } catch (reloadError) {
          setError(describeLocalError(reloadError, providers.map(provider => provider.apiKey)));
        }
        return;
      }
      if (err instanceof ConfigConflictError) errorConflictRef.current = err;
      const action = localErrorAction(err);
      setError(describeLocalError(err, providers.map(provider => provider.apiKey)) + (action ? ' ' + action : ''));
    };

    if (mode === 'child') {
      prepareChild(launchOptions)
        .then(async ({ execReq, cleanup }) => {
          if (!mountedRef.current || !onExec) { await cleanup(); return; }
          onExec?.({ ...execReq, relaunch: true, cleanup, rememberLaunch });
        })
        .catch(launchFailed);
    } else {
      launchIndependent(launchOptions)
        .then(async (execReq) => {
          if (!mountedRef.current || !onExec) { await execReq.rollback?.(); return; }
          onExec?.({ ...execReq, rememberLaunch });
        })
        .catch(launchFailed);
    }
  }, [
    visibleAgents,
    profiles,
    providers,
    selectedProfile,
    selectedAgent,
    settings,
    launchMode,
    launchScope,
    onExec,
    effectiveCurrentProfile,
    validSelectedCodexModel,
  ]);

  const requestLaunch = useCallback(async () => {
    if (requestPending.current || !effectiveCurrentProfile || !settings) return;
    const agent = visibleAgents[selectedAgent];
    if (!agent) return;
    const profile = effectiveCurrentProfile;
    repeatPending.current = false;
    requestPending.current = true;
    setStep('launching');
    setStatus(`Checking ${agent.label}...`);
    try {
      // Validate only the highlighted agent (joining an in-flight background
      // check when there is one). Other agents keep checking in the background.
      const installed = await validateAgentForAction(agent);
      if (!mountedRef.current) return;
      if (!installed) {
        setInstallAgentId(agent.id);
        setStep('install');
        return;
      }
      setStep('launching');
      setStatus('Preparing launch review...');
      const options = {
        adapter: agent.adapter,
        agentLabel: agent.label,
        profile,
        providers,
        mode: launchMode,
        scope: launchScope,
        cwd: process.cwd(),
      };
      const { preview: result, fingerprint } = await describeLaunchReview(options, settings.mergeAgentConfigs);
      if (!mountedRef.current) return;
      const metadata = buildLaunchMetadata(options, result, settings.mergeAgentConfigs);
      publishReview({ preview: result, fingerprint, metadata, comparison: compareLaunchPreview({ fingerprint, metadata }, previousConfirmedRef.current) });
      if (
        !reviewRequiredRef.current &&
        fingerprint === confirmedFingerprint.current &&
        !result.backup.active && !result.conflict
      )
        doLaunch();
      else {
        setError('');
        setShowDetails(false);
        setStep('preview');
      }
    } catch (err) {
      setError(describeLocalError(err, providers.map(provider => provider.apiKey)));
      setStep('launching');
    } finally {
      requestPending.current = false;
    }
  }, [
    effectiveCurrentProfile,
    settings,
    visibleAgents,
    selectedAgent,
    providers,
    launchMode,
    launchScope,
    validateAgentForAction,
    doLaunch,
  ]);

  const confirmPreviewLaunch = useCallback(async () => {
    if (requestPending.current || launchingRef.current) return;
    const agent = visibleAgents[selectedAgent];
    const profile = effectiveCurrentProfile;
    if (!agent || !profile || !settings || !preview) return;
    requestPending.current = true;
    setStep('launching');
    setStatus(`Checking ${agent.label}...`);
    try {
      const installed = await validateAgentForAction(agent);
      if (!mountedRef.current) return;
      if (!installed) {
        setInstallAgentId(agent.id);
        setStep('install');
        return;
      }
      const fingerprint = reviewRef.current?.fingerprint;
      if (!fingerprint || reviewRef.current?.preview !== preview) { setStep('agent'); return; }
      confirmedFingerprint.current = fingerprint;
      doLaunch();
    } finally {
      requestPending.current = false;
    }
  }, [
    visibleAgents,
    selectedAgent,
    effectiveCurrentProfile,
    settings,
    preview,
    validateAgentForAction,
    providers,
    launchMode,
    launchScope,
    doLaunch,
  ]);

  useEffect(() => {
    if (
      repeatPending.current &&
      step === 'agent' &&
      visibleAgents[selectedAgent]?.id === agentId
    )
      void requestLaunch();
  }, [step, visibleAgents, selectedAgent, requestLaunch]);

  const overwriteAndLaunch = useCallback(() => {
    const agentEntry = visibleAgents[selectedAgent];
    if (!agentEntry || !settings) {
      setError('Invalid selection');
      return;
    }
    const scope = launchScope;
    const restoreCwd = process.cwd();
    launchingRef.current = true;
    setStatus('Restoring backup...');
    setError('');
    restoreBackupForAgent(agentEntry.adapter, scope, restoreCwd)
      .then(() => {
        launchingRef.current = false;
        doLaunch();
      })
      .catch((err) => {
        launchingRef.current = false;
        errorConflictRef.current = err instanceof ConfigConflictError ? err : undefined;
        setError(describeLocalError(err, providers.map(provider => provider.apiKey)));
      });
  }, [visibleAgents, selectedAgent, settings, launchScope, doLaunch, providers]);

  const handleKey = useCallback(
    (input: string, key: Key) => {
      if (error) {
        if (input === 'r') {
          setError('');
          setStep('agent');
          void requestLaunch();
          return;
        }
        if (input === 'a') {
          setRecoveryTarget(
            recoveryTargetForError(errorConflictRef.current ?? error, {
              agentId: visibleAgents[selectedAgent]?.id,
              scope: launchScope,
              cwd: process.cwd(),
            }),
          );
          setError('');
          setStep('recovery');
          return;
        }
        const canOverwrite = isBackupConflictError(error) && !error.includes('shared config file') && !errorConflictRef.current?.conflict.ownerLive;
        if (key.escape || input === 'q' || input === 'b') {
          setError('');
          setStep('agent');
          setErrorChoice(0);
          return;
        }
        if (!canOverwrite) return;
        if (key.upArrow) {
          setErrorChoice((c) => Math.max(0, c - 1));
          return;
        }
        if (key.downArrow) {
          setErrorChoice((c) => Math.min(1, c + 1));
          return;
        }
        if (key.return) {
          if (errorChoice === 0) {
            overwriteAndLaunch();
          } else {
            setError('');
            setStep('agent');
            setErrorChoice(0);
          }
          return;
        }
        return;
      }

      if (step === 'launching' && !error) return;
      if (step === 'profile' && settings === null) { if (key.escape) onBack(); return; }
      if (key.ctrl || (key.meta && !key.escape)) return;

      if (step === 'agent' && codexModelPickerOpen && currentProfile) {
        const models = currentProfile.models;
        if (key.escape || input === 'q' || input === 'c') {
          setCodexModelPickerOpen(false);
          return;
        }
        if (key.upArrow) {
          setCodexModelCursor((cursor) => Math.max(0, cursor - 1));
          return;
        }
        if (key.downArrow) {
          setCodexModelCursor((cursor) => Math.min(Math.max(0, models.length - 1), cursor + 1));
          return;
        }
        if (key.return) {
          const chosen = models[codexModelCursor];
          if (chosen) {
            setSelectedCodexModel(
              chosen.model === profileCodexDefaultModel ? undefined : chosen.model,
            );
          }
          setCodexModelPickerOpen(false);
          setStatus('');
        }
        return;
      }

      if (step === 'preview') {
        if (key.escape || input === 'q' || input === 'b') {
          publishReview(undefined);
          setStep('agent');
          return;
        }
        if (preview && (preview.conflict || (preview.backup.active && !preview.backup.stale)) && (key.return || input === 'a')) {
          setRecoveryTarget(preview.recoveryTarget ?? recoveryTargetForError(preview.conflict ?? '', {
            agentId: visibleAgents[selectedAgent]?.id, scope: launchScope, cwd: process.cwd(),
          }));
          setStep('recovery');
          return;
        }
        if (input === 'd') {
          setShowDetails((value) => !value);
          return;
        }
        if (
          key.return &&
          preview &&
          preview.mode === launchMode &&
          preview.scope === launchScope &&
          settings
        ) {
          if (!visibleAgents[selectedAgent] || !currentProfile) return;
          void confirmPreviewLaunch();
          return;
        }
        if (input === 'm') {
          toggleMode();
          return;
        }
        if (input === 's') {
          toggleScope();
          return;
        }
        return;
      }

      if (step === 'install') return;
      if (step === 'edit-profile' || step === 'recovery') return;

      if (step === 'agent' && showReasons && (key.escape || input === 'i')) {
        setShowReasons(false);
        return;
      }
      if (step === 'agent' && showReasons && input !== 'e') return;
      if (step === 'agent' && input === 'e') {
        setStep('edit-profile');
        return;
      }
      if (step === 'agent' && input === 'i') {
        setShowReasons((v) => !v);
        return;
      }

      if (step === 'agent' && input === 'c') {
        const agent = visibleAgents[selectedAgent];
        if (agent?.id !== 'codex' || !currentProfile) return;
        if (currentProfile.models.length < 2) {
          setStatus('Profile needs at least two models to choose a Codex start model.');
          return;
        }
        const currentModel = validSelectedCodexModel ?? profileCodexDefaultModel;
        const currentIndex = currentProfile.models.findIndex(
          (model) => model.model === currentModel,
        );
        setCodexModelCursor(currentIndex >= 0 ? currentIndex : 0);
        setCodexModelPickerOpen(true);
        setStatus('');
        return;
      }

      if (step === 'agent' && input === 'v') {
        publishReview(undefined);
        setError('');
        setShowDetails(false);
        setStep('preview');
        return;
      }

      if (step === 'profile' && searchOpen) {
        if (key.escape) {
          setSearchOpen(false);
          setQuery('');
          return;
        }
        if (key.return) {
          setSearchOpen(false);
          return;
        }
        if (key.backspace || key.delete) {
          setQuery((value) => [...value].slice(0, -1).join(''));
          return;
        }
        if (
          input &&
          !key.ctrl &&
          !key.meta &&
          [...input].every(
            (char) => (char.codePointAt(0) ?? 0) >= 32 && char.codePointAt(0) !== 127,
          )
        ) {
          setQuery((value) => value + input);
          return;
        }
        if (!key.upArrow && !key.downArrow) return;
      }
      if (step === 'profile' && input === '/') {
        setSearchOpen(true);
        return;
      }

      if (step === 'profile' && profiles.length === 0) {
        if (input === 'p') {
          onNavigate?.('providers');
          return;
        }
        if (input === 'a') {
          onNavigate?.('profiles');
          return;
        }
        if (key.return) {
          onNavigate?.('setup');
          return;
        }
      }

      if (key.escape || input === 'q') {
        if (step === 'profile') {
          onBack();
          return;
        }
        if (step === 'agent' && initialProfileId) {
          onBack();
          return;
        }
        const steps: Step[] = ['profile', 'agent'];
        const idx = steps.indexOf(step);
        if (idx > 0) setStep(steps[idx - 1] as Step);
        return;
      }

      if (step === 'profile' || step === 'agent') {
        if (input === 'm') {
          toggleMode();
          return;
        }
        if (input === 's') {
          toggleScope();
          return;
        }
      }

      const items = step === 'profile' ? filteredProfiles : visibleAgents;
      const selected =
        step === 'profile'
          ? Math.max(
              0,
              filteredProfiles.findIndex((p) => p.id === currentProfile?.id),
            )
          : selectedAgent;

      const moveSelection = (next: number): void => {
        if (step === 'profile') {
          const profile = filteredProfiles[next];
          if (profile) setSelectedProfile(profiles.findIndex((p) => p.id === profile.id));
          return;
        }
        setSelectedAgent(next);
      };

      if (key.upArrow) {
        moveSelection(Math.max(0, selected - 1));
      } else if (key.downArrow) {
        moveSelection(Math.min(items.length - 1, selected + 1));
      } else if (key.return) {
        if (step === 'profile' && filteredProfiles.length === 0) {
          setError('No profiles configured. Add one first.');
          return;
        }

        if (step === 'agent') {
          void requestLaunch();
        } else {
          // Entering the agent step: keep the last-launched agent selected when
          // it is still offered, otherwise start at the first row.
          const preferred = agentId;
          const preferredIndex = preferred
            ? visibleAgents.findIndex((agent) => agent.id === preferred)
            : -1;
          const next = preferredIndex >= 0 ? preferredIndex : 0;
          setSelectedAgent(next);
          setStep('agent');
        }
      }
    },
    [
      step,
      error,
      errorChoice,
      onBack,
      onNavigate,
      profiles,
      providers,
      visibleAgents,
      selectedProfile,
      selectedAgent,
      doLaunch,
      overwriteAndLaunch,
      initialProfileId,
      showReasons,
      requestLaunch,
      confirmPreviewLaunch,
      preview,
      currentProfile,
      settings,
      launchMode,
      launchScope,
      query,
      searchOpen,
      filteredProfiles,
      toggleMode,
      toggleScope,
      codexModelPickerOpen,
      codexModelCursor,
      profileCodexDefaultModel,
      validSelectedCodexModel,
    ],
  );

  const completeInstall = useCallback(
    (checked: InstallCheckResult) => {
      if (!installAgentId) return;
      updateStatus(installAgentId, checked);
      lastCheckResultsRef.current.set(installAgentId, checked);
      setInstallAgentId(null);
      setStep('agent');
    },
    [installAgentId, updateStatus],
  );

  const cancelInstall = useCallback(() => {
    setInstallAgentId(null);
    setStep('agent');
  }, []);

  return {
    state: {
      step,
      query,
      searchOpen,
      showReasons,
      filteredProfiles,
      profiles,
      providers,
      settings,
      selectedProfile,
      selectedAgent,
      status,
      error,
      installStatuses,
      checkProgress,
      statusChecking,
      errorChoice,
      installAgentId,
      preview,
      previewComparison,
      showDetails,
      launchMode,
      launchScope,
      codexModelPickerOpen,
      codexModelCursor,
      ...(validSelectedCodexModel ? { selectedCodexModel: validSelectedCodexModel } : {}),
      ...(profileCodexDefaultModel ? { codexDefaultModel: profileCodexDefaultModel } : {}),
    },
    actions: {
      handleKey,
      setAgentStatus: (id: string, status: AgentInstallStatus) => {
        updateStatus(id, status);
        lastCheckResultsRef.current.set(id, {
          installed: status.installed,
          ...(status.version ? { version: status.version } : {}),
        });
      },
      returnToAgent: () => {
        setError('');
        if (step !== 'edit-profile') {
          setStep('agent');
          return;
        }
        const profileId = currentProfile?.id;
        void readConfig()
          .then((config) => {
            const index = config.profiles.findIndex((p) => p.id === profileId);
            setProfiles(config.profiles);
            setProviders(config.providers);
            setSelectedProfileId(config.profiles[Math.max(0, index)]?.id);
            setStep(index < 0 ? 'profile' : 'agent');
          })
          .catch((err) => {
            setError('Could not reload configuration: ' + describeLocalError(err, providers.map(provider => provider.apiKey)));
            setStep('profile');
          });
      },
      saveProfile: async (data: {
        name: string;
        models: Profile['models'];
        modelSettings?: Profile['modelSettings'];
        _deleteProfile?: boolean;
      }) => {
        if (!currentProfile) return;
        if (data._deleteProfile) throw new Error('Return to Profiles to delete this profile.');
        const updated = await updateProfile(currentProfile.id, data, currentProfile);
        setProfiles((items) => items.map((p) => (p.id === updated.id ? updated : p)));
        setStep('agent');
      },
      setSelectedProfile,
      setSelectedAgent,
      completeInstall,
      cancelInstall,
    },
    computed: {
      recoveryTarget,
      currentProfile,
      visibleAgents,
      hiddenAgents,
      canOverwrite:
        step === 'launching' &&
        error !== '' &&
        isBackupConflictError(error) &&
        !error.includes('shared config file') && !errorConflictRef.current?.conflict.ownerLive && Boolean(visibleAgents[selectedAgent]),
    },
  };
}
