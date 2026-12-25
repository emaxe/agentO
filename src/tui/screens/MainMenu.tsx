import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';
import { Box, Text } from 'ink';
import { useKeyInput } from '../use-key-input.js';
import { useHelp } from '../use-help.js';
import { useTerminalSize } from '../use-terminal-size.js';
import { ActionHints } from '../components/ActionHints.js';
import { HelpOverlay } from '../components/HelpOverlay.js';
import type { Screen } from '../App.js';
import { CommandPalette } from '../components/CommandPalette.js';
import { TextField } from '../components/TextField.js';
import type { NamedPin } from '../../config/ui-state.js';
import { VERSION } from '../../config/version.js';
import { tuiBorderStyle } from '../border-style.js';
import { useStableSelection } from '../use-stable-selection.js';

export interface QuickLaunchItemView {
  ref: NamedPin;
  profileName: string;
  agentLabel: string;
  model?: string;
  providerName?: string;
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
  providerName?: string;
    mode: string;
    scope: string;
  };
  quickLaunches?: {
    workspace: string;
    pinned: QuickLaunchItemView[];
    recent: QuickLaunchItemView[];
  };
  repeatNeedsReview?: boolean;
  invalidReferences?: number;
  preferred?: QuickLaunchItemView;
  invalidPreference?: boolean;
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
  onNamePin,
  onPreference,
  loading = false,
}: {
  onSelect: (screen: Screen) => void;
  onExit: () => void;
  state?: MainMenuState;
  outcome?: { agent: string; recovery: string };
  onSelectQuick?: (item: QuickLaunchItemView, forceReview?: boolean) => void;
  onTogglePin?: (item: QuickLaunchItemView) => void | Promise<void>;
  onPreference?: (item?: QuickLaunchItemView) => Promise<void>;
  onNamePin?: (item: QuickLaunchItemView, name?: string) => Promise<void>;
  loading?: boolean;
}): React.JSX.Element {
  const initialSelection = (value: MainMenuState | undefined) =>
    value?.preferred || value?.invalidPreference ? -1 : value && value.profiles > 0 && !value.lastLaunch ? 1 : 0;
  const [selected, setSelected] = useState(initialSelection(state));
  const selectedPreference = useRef<string | undefined>(state?.preferred && quickKey(state.preferred));
  const didInitialize = useRef(false);
  const clearingPreference = useRef(false);
  useEffect(()=>{
    if(clearingPreference.current && state && !state.preferred && !state.invalidPreference){
      clearingPreference.current=false;
      selectedPreference.current=undefined;
      setSelected(initialSelection(state));
    }
  },[state]);
  useEffect(() => {
    if (!state || loading || didInitialize.current) return;
    didInitialize.current = true;
    setSelected(initialSelection(state));
    selectedPreference.current = state.preferred && quickKey(state.preferred);
  }, [state, loading]);
  const [palette,setPalette] = useState(false);
  const [naming, setNaming] = useState<QuickLaunchItemView>();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');
  const namingBusy = useRef(false);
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
  ];
  const pinned = state?.quickLaunches?.pinned ?? [];
  const recent = state?.quickLaunches?.recent ?? [];
  const quickItems = [...new Map([...recent, ...pinned].map(item => [quickKey(item), item])).values()]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const lostSelection = useRef(false);
  const previousQuickKey = useRef<string>();
  useLayoutEffect(() => {
    if (quickFocused && previousQuickKey.current && !quickItems.some(item => quickKey(item) === previousQuickKey.current)) {
      lostSelection.current = true;
    }
  }, [quickItems, quickFocused]);
  useStableSelection(
    quickItems.map(quickKey),
    quickSelected,
    setQuickSelected,
  );
  const isQuickFocused = quickFocused && quickItems.length > 0;
  const compact = rows < 22;
  const headerExtraRows = (outcome ? 2 : 0) + (state?.recoveryCount ? 1 : 0);
  const hasDefaultRow = !!(state?.preferred || state?.invalidPreference || selected === -1);
  const maxQuickRows = Math.max(2, Math.min(6, rows - (11 + items.length) - headerExtraRows));
  const safeQuickSelected = Math.min(quickSelected, Math.max(0, quickItems.length - 1));
  const quickStart = Math.max(
    0,
    Math.min(safeQuickSelected - Math.floor(maxQuickRows / 2), quickItems.length - maxQuickRows),
  );
  const visibleQuickItems = quickItems.slice(quickStart, quickStart + maxQuickRows);
  useLayoutEffect(() => {
    if (!lostSelection.current) previousQuickKey.current = quickItems[safeQuickSelected] ? quickKey(quickItems[safeQuickSelected]!) : undefined;
  }, [quickItems, safeQuickSelected]);
  const tabPressed = (key: { tab?: boolean }, input: string) => Boolean(key.tab) || input === '\t';

  useKeyInput((input, key) => {
    if (palette) return;
    if (naming) {
      if (key.escape && !namingBusy.current) setNaming(undefined);
      return;
    }
    if (key.ctrl && input === 'k' && !help.open && !loading) { setPalette(true); return; }
    if (key.ctrl || (key.meta && !key.escape)) return;
    if (help.handleKey(input, key)) return;
    if (loading) { if (key.escape || input === 'q') onExit(); return; }
    if (lostSelection.current) {
      if (key.return || input === 'v' || input === 'p' || input === 'n' || input === 'f') return;
      if (key.upArrow || key.downArrow || key.tab || key.escape) lostSelection.current = false;
    }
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
      } else if (input === 'f') {
        const item = quickItems[safeQuickSelected];
        if (item?.pinned) void onPreference?.(state?.preferred && quickKey(state.preferred) === quickKey(item) ? undefined : item);
      } else if (input === 'n') {
        const item = quickItems[safeQuickSelected];
        if (item?.pinned) { setNaming(item); setName(item.ref.name ?? ''); setNameError(''); }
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
    if (key.upArrow) {
      if (selected === 0 && hasDefaultRow) selectedPreference.current = state?.preferred && quickKey(state.preferred);
      setSelected((i) => Math.max(hasDefaultRow ? -1 : 0, i - 1));
    }
    else if (key.downArrow) setSelected((i) => Math.min(items.length - 1, i + 1));
    else if (key.return) {
      if (selected === -1) {
        if (state?.preferred && quickKey(state.preferred) === selectedPreference.current) onSelectQuick?.(state.preferred);
      } else onSelect(items[selected]!.screen);
    }
    else if (tabPressed(key, input) && quickItems.length > 0) {
      setQuickSelected((i) => Math.min(i, Math.max(0, quickItems.length - 1)));
      setQuickFocused(true);
    } else if (input === 'f' && state?.preferred) onSelectQuick?.(state.preferred);
    else if (input === 'x' && (state?.preferred || state?.invalidPreference)) {
      clearingPreference.current=true;
      void onPreference?.();
    }
    else if (input === 'h') onSelect('history');
    else if (input === 'd') onSelect('diagnostics');
    else if (input === 'r' && state?.lastLaunch) onSelect('repeat');
    else if (input === 'b' && state?.recoveryCount) onSelect('agents');
    else if (input === 'q' || key.escape) onExit();
    else if (/^[1-6]$/.test(input)) {
      const i = Number(input) - 1;
      setSelected(i);
      onSelect(items[i]!.screen);
    }
  });
  if (palette) return <CommandPalette onClose={() => setPalette(false)} actions={[
    ...items.map(item => ({id: item.screen, label: item.label, execute: () => onSelect(item.screen)})),
    { id:'history',label:'Session history',execute:()=>onSelect('history') },
    { id:'diagnostics',label:'Compatibility diagnostics',execute:()=>onSelect('diagnostics') },
    ...quickItems.map(item => ({ id: quickKey(item), label: `Launch ${item.ref.name ?? ''} ${item.profileName} → ${item.agentLabel}`, execute: () => onSelectQuick?.(item,true) })),
    ...(state?.preferred ? [{ id:'project-default',label:'Project default launch',execute:()=>onSelectQuick?.(state.preferred!,true)}] : []),
  ]} />;
  if (naming) return <Box flexDirection="column">
    <Text bold>Name pinned launch</Text>
    <TextField label="Name" value={name} onChange={setName} focus={!namingBusy.current} onSubmit={() => {
      if (namingBusy.current) return;
      namingBusy.current = true;
      void onNamePin?.(naming, name === '' && naming.ref.name ? undefined : name)
        .then(() => setNaming(undefined)).catch(error => setNameError(String(error.message)))
        .finally(() => { namingBusy.current = false; });
    }} />
    <Text>Command: agento run {name}</Text>
    <Text>Enter save · clear existing name to remove · Esc cancel</Text>
    {nameError && <Text color="red">{nameError}</Text>}
  </Box>;
  if (loading) return <Box flexDirection="column" padding={1}><Text bold>AgentO</Text><Text>Loading configuration...</Text><ActionHints>Esc quit</ActionHints></Box>;
  if (help.open) return <HelpOverlay topic="main" />;
  const hint = isQuickFocused
    ? '↑↓ select | Enter launch | v preview | p pin/unpin | n name | f default | Tab menu | Ctrl+K search | ? help | q quit'
    : quickItems.length > 0
      ? '↑↓/Enter | Tab quick | 1-6 jump | r repeat | Ctrl+K search | ? help | q quit'
      : '↑↓/Enter | 1-6 jump | r repeat | Ctrl+K search | ? help | q quit';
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
      {loading ? <Text dimColor>Loading configuration...</Text> : state?.error ? (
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
      {(!compact || !isQuickFocused) && <Box flexDirection="column" marginY={compact ? 0 : 1}>
        {hasDefaultRow && <Text color={selected === -1 && !isQuickFocused ? 'green' : undefined} wrap="truncate-end">
          {selected === -1 && !isQuickFocused ? '▶' : ' '} {state?.preferred && selected === -1 && selectedPreference.current !== quickKey(state.preferred) ? 'Project default changed · ↑↓ reselect' : state?.preferred ? `Project default: ${state.preferred.profileName} → ${state.preferred.agentLabel} · ${state.preferred.model ?? 'model unavailable'}` : 'Project default unavailable · x clear or choose another action'}
        </Text>}
        {items.map((item, i) => (
          <Text key={item.screen} color={i === selected && !isQuickFocused ? 'green' : undefined}>
            {i === selected && !isQuickFocused ? '▶' : i + 1} {item.label}
          </Text>
        ))}
      </Box>}
      {quickItems.length > 0 && (!compact || isQuickFocused) && (
        <>
          <Text bold wrap="truncate-middle">
            Quick launches · pinned ★ / recent ·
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
                {state?.preferred && quickKey(state.preferred) === quickKey(item) ? "[default] " : ""}{item.ref.name ? `[${item.ref.name}] ` : ''}{item.profileName} → {item.agentLabel} ({item.mode}, {item.scope}){item.model ? ` · ${item.model}` : ''}{item.providerName ? ` @ ${item.providerName}` : ''}
              </Text>
            );
          })}
        </>
      )}
      {state?.invalidReferences && !compact ? <Text color="yellow" wrap="truncate-end">Unavailable saved launches: {state.invalidReferences} · open Profiles to repair.</Text> : null}
      {state?.preferred && <Text wrap="truncate-end">f launch project default · x clear</Text>}
      {state?.invalidPreference && isQuickFocused && <Text color="yellow">Project default unavailable · x clear</Text>}
      {lostSelection.current && <Text color="yellow">Selection removed · choose another item</Text>}
      {!compact && (state?.lastLaunch ? (
        <>
          <Text wrap="truncate-end">
            Last: {state.lastLaunch.profileName} → {state.lastLaunch.agentLabel} (
            {state.lastLaunch.mode}, {state.lastLaunch.scope})
          </Text>
          <Text dimColor wrap="truncate-end">
            Model: {state.lastLaunch.model}{state.lastLaunch.providerName ? ` @ ${state.lastLaunch.providerName}` : ''}
          </Text>
        </>
      ) : (
        <Text dimColor>{state?.profiles ? 'Choose a profile and agent to start a new launch.' : 'Set up a provider and profile, then launch in one guided flow.'}</Text>
      ))}
      <ActionHints>{hint}</ActionHints>
    </Box>
  );
}
