/**
 * Root TUI component. Manages screen routing between menu and sub-screens.
 */
import React, { useEffect, useState } from 'react';
import { useApp } from 'ink';
import { SetupWizard } from './wizards/SetupWizard.js';
import { listAdapters } from '../agents/registry.js';
import { backupExists } from '../config/store.js';
import {
  MainMenu,
  type MainMenuState,
  type QuickLaunchItemView,
} from './screens/MainMenu.js';
import { LaunchAgent } from './screens/LaunchAgent.js';
import { Providers } from './screens/Providers.js';
import { Profiles } from './screens/Profiles.js';
import { Agents } from './screens/Agents.js';
import { Diagnostics } from './screens/Diagnostics.js';
import { History } from './screens/History.js';
import { Settings } from './screens/Settings.js';
import { readConfig } from '../config/store.js';
import { readUiState, setWorkspacePin, nameWorkspacePin, setWorkspacePreference, type LastLaunch } from '../config/ui-state.js';
import { canonicalWorkspace } from '../config/workspace.js';
import { buildQuickLaunchView, type ResolvedLaunch } from './quick-launch.js';
import type { ExecRequest } from '../launcher/independent.js';
import type { AgentInstallStatus } from '../config/store.js';

/** Available screens in the TUI. */
export type Screen =
  | 'main'
  | 'setup'
  | 'repeat'
  | 'quick'
  | 'launch'
  | 'providers'
  | 'profiles'
  | 'agents'
  | 'diagnostics'
  | 'history'
  | 'settings';

interface AppProps {
  outcome?: { agent: string; recovery: string };
  dev?: boolean;
  initialScreen?: Screen;
  onExec?: (req: ExecRequest) => void;
  launchError?: { agentId: string; profileId?: string; error?: string };
  agentStatusCache?: Record<string, AgentInstallStatus>;
}

function quickDisplay(item: ResolvedLaunch): QuickLaunchItemView {
  return {
    ref: item.ref,
    profileName: item.profileName,
    agentLabel: item.agentLabel,
    ...(item.model ? { model: item.model } : {}),
    providerName: item.providerName,
    mode: item.ref.mode,
    scope: item.ref.scope,
    pinned: Boolean(item.pinned),
  };
}

/** Root Ink component that switches between TUI screens. */
export function App({
  dev,
  outcome,
  initialScreen = 'main',
  onExec,
  launchError,
  agentStatusCache,
}: AppProps): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [menuState, setMenuState] = useState<MainMenuState | undefined>();
  const [launchTarget, setLaunchTarget] = useState<LastLaunch | undefined>();
  const [quickForceReview, setQuickForceReview] = useState(false);
  const [menuRefresh, setMenuRefresh] = useState(0);
  const { exit } = useApp();

  useEffect(() => {
    if (screen !== 'main') return;
    let cancelled = false;
    Promise.all([readConfig(), readUiState()])
      .then(([config, ui]) => {
        if (cancelled) return;
        const workspace = canonicalWorkspace(process.cwd());
        const quick = buildQuickLaunchView(config, ui, workspace, dev);
        const recoveryTargets = listAdapters({ dev }).flatMap((adapter) =>
          (['global', 'project'] as const)
            .filter((scope) => backupExists(adapter.id, scope, process.cwd()))
            .map((scope) => ({ agentId: adapter.id, scope })),
        );
        const last = quick.last;
        setMenuState({
          recoveryTarget: recoveryTargets[0],
          recoveryCount: recoveryTargets.length,
          providers: config.providers.length,
          profiles: config.profiles.length,
          repeatNeedsReview: quick.lastNeedsReview,
          invalidReferences: quick.invalidReferences,
          ...(quick.preferred ? { preferred: quickDisplay(quick.preferred) } : {}),
          invalidPreference: quick.invalidPreference,
          ...(last
            ? {
                lastLaunch: {
                  profileName: last.profileName,
                  model: last.model,
                  providerName: last.providerName,
                  agentLabel: last.agentLabel,
                  mode: last.ref.mode,
                  scope: last.ref.scope,
                },
              }
            : {}),
          ...(quick.pinned.length > 0 || quick.recent.length > 0
            ? {
                quickLaunches: {
                  workspace,
                  pinned: quick.pinned.map(quickDisplay),
                  recent: quick.recent.map(quickDisplay),
                },
              }
            : {}),
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setMenuState({
            providers: 0,
            profiles: 0,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [screen, dev, menuRefresh]);

  const navigate = (target: Screen): void => {
    if (target !== 'quick') {
      setLaunchTarget(undefined);
      setQuickForceReview(false);
    }
    setScreen(target);
  };

  const goBack = (): void => {
    setLaunchTarget(undefined);
    setQuickForceReview(false);
    setScreen('main');
  };

  const handleExec = (req: ExecRequest): void => {
    onExec?.(req);
    exit();
  };

  const handleQuickSelect = (item: QuickLaunchItemView, forceReview = false): void => {
    setLaunchTarget(item.ref);
    setQuickForceReview(forceReview);
    setScreen('quick');
  };

  const handleTogglePin = async (item: QuickLaunchItemView): Promise<void> => {
    try {
      await setWorkspacePin(process.cwd(), item.ref, !item.pinned);
      setMenuRefresh((count) => count + 1);
    } catch (err) {
      setMenuState((previous) => ({
        ...(previous ?? { providers: 0, profiles: 0 }),
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  };

  if (screen === 'main') {
    return (
      <MainMenu
        outcome={outcome}
        state={menuState}
        loading={!menuState}
        onSelect={navigate}
        onSelectQuick={handleQuickSelect}
        onTogglePin={handleTogglePin}
        onPreference={async item => {
          try { await setWorkspacePreference(process.cwd(), item?.ref); setMenuRefresh(count => count + 1); }
          catch (error) { setMenuState(previous => ({ ...(previous ?? { providers: 0, profiles: 0 }), error: String(error) })); }
        }}
        onNamePin={async (item, name) => { await nameWorkspacePin(process.cwd(), item.ref, item.ref.name, name); setMenuRefresh(count => count + 1); }}
        onExit={exit}
      />
    );
  }

  if (screen === 'setup')
    return (
      <SetupWizard
        dev={dev}
        agentStatusCache={agentStatusCache}
        onBack={goBack}
        onExec={handleExec}
      />
    );

  if (screen === 'launch' || screen === 'repeat' || screen === 'quick') {
    const target = screen === 'quick' ? launchTarget : undefined;
    return (
      <LaunchAgent
        key={`${screen}-${target?.profileId ?? ''}-${target?.agentId ?? ''}-${target?.mode ?? ''}-${target?.scope ?? ''}`}
        repeatLast={screen === 'repeat'}
        initialLaunch={target}
        forceReview={
          screen === 'repeat'
            ? Boolean(menuState?.repeatNeedsReview)
            : screen === 'quick'
              ? quickForceReview
              : false
        }
        dev={dev}
        onBack={goBack}
        onNavigate={navigate}
        onExec={handleExec}
        launchError={launchError}
        agentStatusCache={agentStatusCache}
      />
    );
  }

  if (screen === 'providers') {
    return <Providers onBack={goBack} />;
  }

  if (screen === 'profiles') {
    return <Profiles onBack={goBack} onNavigateToProviders={() => navigate('providers')} />;
  }

  if (screen === 'agents') {
    return (
      <Agents
        agentStatusCache={agentStatusCache}
        dev={dev}
        initialTarget={menuState?.recoveryTarget}
        onBack={goBack}
      />
    );
  }

  if (screen === 'diagnostics') return <Diagnostics onBack={goBack} />;
  if (screen === 'history') return <History onBack={goBack} />;

  if (screen === 'settings') {
    return <Settings onBack={goBack} />;
  }

  return (
    <MainMenu
      onSelect={navigate}
      onSelectQuick={handleQuickSelect}
      onTogglePin={handleTogglePin}
        onPreference={async item => {
          try { await setWorkspacePreference(process.cwd(), item?.ref); setMenuRefresh(count => count + 1); }
          catch (error) { setMenuState(previous => ({ ...(previous ?? { providers: 0, profiles: 0 }), error: String(error) })); }
        }}
        onNamePin={async (item, name) => { await nameWorkspacePin(process.cwd(), item.ref, item.ref.name, name); setMenuRefresh(count => count + 1); }}
      onExit={exit}
    />
  );
}
