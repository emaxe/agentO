import React, { useState } from 'react';
import { Box, Text } from 'ink';
import { useKeyInput } from '../use-key-input.js';
import { useHelp } from '../use-help.js';
import { useTerminalSize } from '../use-terminal-size.js';
import { HelpOverlay } from '../components/HelpOverlay.js';
import type { Screen } from '../App.js';
import type { LastLaunch } from '../../config/ui-state.js';
import { VERSION } from '../../config/version.js';
import { tuiBorderStyle } from '../border-style.js';
import { useStableSelection } from '../use-stable-selection.js';

export interface QuickLaunchItemView {
  ref: LastLaunch;
  profileName: string;
  agentLabel: string;
  model?: string;
  mode: string;
  scope: string;
  pinned: boolean;
}

export interface MainMenuState {
  providers: number;
  profiles: number;
  error?: string;
  recoveryCount?: number;
  recoveryTarget?: { agentId: string; scope: 'global' | 'project' };
  lastLaunch?: {
    profileName: string;
    agentLabel: string;
    model?: string;
    mode: string;
    scope: string;
  };
  quickLaunches?: {
    workspace: string;
    pinned: QuickLaunchItemView[];
    recent: QuickLaunchItemView[];
  };
  repeatNeedsReview?: boolean;
}

function quickKey(item: QuickLaunchItemView): string {
  return `${item.ref.profileId}:${item.ref.agentId}:${item.ref.mode}:${item.ref.scope}`;
}

export function MainMenu({
  onSelect,
  onExit,
  state,
  outcome,
  onSelectQuick,
  onTogglePin,
}: {
  onSelect: (screen: Screen) => void;
  onExit: () => void;
  state?: MainMenuState;
  outcome?: { agent: string; recovery: string };
  onSelectQuick?: (item: QuickLaunchItemView, forceReview?: boolean) => void;
  onTogglePin?: (item: QuickLaunchItemView) => void | Promise<void>;
}): React.JSX.Element {
  const [selected, setSelected] = useState(0);
  const [quickFocused, setQuickFocused] = useState(false);
  const [quickSelected, setQuickSelected] = useState(0);
  const help = useHelp();
  const { columns, rows } = useTerminalSize();
  const items: { label: string; screen: Screen }[] = [
    state?.lastLaunch
      ? {
          label: `Launch last (r${state.repeatNeedsReview ? ' · review' : ''})`,
          screen: 'repeat',
        }
      : { label: 'Set up AgentO', screen: 'setup' },
    { label: 'New launch', screen: 'launch' },
    { label: 'Profiles', screen: 'profiles' },
    { label: 'Providers', screen: 'providers' },
    { label: 'Agents & recovery', screen: 'agents' },
    { label: 'Settings', screen: 'settings' },
    { label: 'Antigravity CLI (agy) — native sign-in', screen: 'antigravity' },
  ];
  const pinned = state?.quickLaunches?.pinned ?? [];
  const recent = state?.quickLaunches?.recent ?? [];
  const quickItems = [...pinned, ...recent];
  useStableSelection(
    quickItems.map(quickKey),
    quickSelected,
    setQuickSelected,
  );
  const isQuickFocused = quickFocused && quickItems.length > 0;
  const headerExtraRows = (outcome ? 2 : 0) + (state?.recoveryCount ? 1 : 0);
  const maxQuickRows = Math.max(2, Math.min(6, rows - (11 + items.length) - headerExtraRows));
  const safeQuickSelected = Math.min(quickSelected, Math.max(0, quickItems.length - 1));
  const quickStart = Math.max(
    0,
    Math.min(safeQuickSelected - Math.floor(maxQuickRows / 2), quickItems.length - maxQuickRows),
  );
  const visibleQuickItems = quickItems.slice(quickStart, quickStart + maxQuickRows);
  const tabPressed = (key: { tab?: boolean }, input: string) => Boolean(key.tab) || input === '\t';

  useKeyInput((input, key) => {
    if (help.handleKey(input, key)) return;
    if (isQuickFocused) {
      if (key.upArrow) setQuickSelected((i) => Math.max(0, Math.min(safeQuickSelected, i) - 1));
      else if (key.downArrow)
        setQuickSelected((i) =>
          Math.min(quickItems.length - 1, Math.max(safeQuickSelected, i) + 1),
        );
      else if (key.return) {
        const item = quickItems[safeQuickSelected];
        if (item) onSelectQuick?.(item);
      } else if (input === 'v') {
        const item = quickItems[safeQuickSelected];
        if (item) onSelectQuick?.(item, true);
      } else if (input === 'p') {
        const item = quickItems[safeQuickSelected];
        if (item) void onTogglePin?.(item);
      } else if (tabPressed(key, input)) {
        setQuickFocused(false);
      } else if (key.escape) {
        setQuickFocused(false);
      } else if (input === 'q') {
        onExit();
      }
      return;
    }
    if (key.upArrow) setSelected((i) => Math.max(0, i - 1));
    else if (key.downArrow) setSelected((i) => Math.min(items.length - 1, i + 1));
    else if (key.return) onSelect(items[selected]!.screen);
    else if (tabPressed(key, input) && quickItems.length > 0) {
      setQuickSelected((i) => Math.min(i, Math.max(0, quickItems.length - 1)));
      setQuickFocused(true);
    } else if (input === 'r' && state?.lastLaunch) onSelect('repeat');
    else if (input === 'b' && state?.recoveryCount) onSelect('agents');
    else if (input === 'q' || key.escape) onExit();
    else if (/^[1-7]$/.test(input)) {
      const i = Number(input) - 1;
      setSelected(i);
      onSelect(items[i]!.screen);
    }
  });
  if (help.open) return <HelpOverlay topic="main" />;
  const hint = isQuickFocused
    ? '↑↓ select | Enter launch | v preview | p pin/unpin | Tab menu | ? help | q quit'
    : quickItems.length > 0
      ? '↑↓/Enter | Tab quick | 1-7 jump | r repeat | ? help | q quit'
      : '↑↓/Enter | 1-7 jump | r repeat | ? help | q quit';
  return (
    <Box
      flexDirection="column"
      borderStyle={tuiBorderStyle()}
      paddingX={1}
      width={Math.min(100, columns)}
    >
      <Box justifyContent="space-between">
        <Text bold>AgentO</Text>
        <Text dimColor>v{VERSION}</Text>
      </Box>
      <Text dimColor wrap="truncate-middle">
        Directory: {process.cwd()}
      </Text>
      {state?.error ? (
        <Text color="red">Config error: {state.error}</Text>
      ) : (
        <Text dimColor>
          Providers: {state?.providers ?? 0} · Profiles: {state?.profiles ?? 0}
        </Text>
      )}
      {outcome && (
        <>
          <Text>{outcome.agent}</Text>
          <Text color={outcome.recovery.startsWith('Error') ? 'red' : 'green'}>
            {outcome.recovery}
          </Text>
        </>
      )}
      {!!state?.recoveryCount && (
        <Text color="yellow">
          {state.recoveryCount} config backup(s) need attention · b: open recovery
        </Text>
      )}
      <Box flexDirection="column" marginY={1}>
        {items.map((item, i) => (
          <Text key={item.screen} color={i === selected && !isQuickFocused ? 'green' : undefined}>
            {i === selected && !isQuickFocused ? '▶' : i + 1} {item.label}
          </Text>
        ))}
      </Box>
      {quickItems.length > 0 && (
        <>
          <Text bold wrap="truncate-middle">
            Quick launches · {state?.quickLaunches?.workspace}
          </Text>
          {visibleQuickItems.map((item, index) => {
            const itemIndex = quickStart + index;
            const isSelected = isQuickFocused && itemIndex === safeQuickSelected;
            return (
              <Text
                key={quickKey(item)}
                color={isSelected ? 'green' : undefined}
                wrap="truncate-end"
              >
                {isSelected ? (item.pinned ? '▶★' : '▶·') : item.pinned ? '★' : '·'}{' '}
                {item.profileName} → {item.agentLabel} ({item.mode}, {item.scope})
              </Text>
            );
          })}
        </>
      )}
      {state?.lastLaunch ? (
        <>
          <Text wrap="truncate-end">
            Last: {state.lastLaunch.profileName} → {state.lastLaunch.agentLabel} (
            {state.lastLaunch.mode}, {state.lastLaunch.scope})
          </Text>
          <Text dimColor wrap="truncate-end">
            Model: {state.lastLaunch.model}
          </Text>
        </>
      ) : (
        <Text dimColor>Set up a provider and profile, then launch in one guided flow.</Text>
      )}
      <Text dimColor wrap="truncate-end">
        {hint}
      </Text>
    </Box>
  );
}
