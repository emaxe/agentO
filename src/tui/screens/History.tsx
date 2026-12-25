import React, { useEffect, useState, useRef } from 'react';
import { Box, Text } from 'ink';
import { readHistory, enableHistory, clearHistory } from '../../config/session-history.js';
import { canonicalWorkspace } from '../../config/workspace.js';
import { useKeyInput } from '../use-key-input.js';
import { SelectList } from '../components/SelectList.js';

export function History({ onBack }: { onBack: () => void }) {
  const [state, setState] = useState<Awaited<ReturnType<typeof readHistory>>>();
  const [selected,setSelected] = useState(0);
  const [confirm,setConfirm] = useState(false);
  const [error,setError] = useState('');
  const busy = useRef(false);
  const cwd = process.cwd();
  const entries = state?.workspaces.find(item => item.workspace === canonicalWorkspace(cwd))?.entries ?? [];
  useEffect(() => { void readHistory().then(setState); }, []);
  const apply = async (operation: () => Promise<void>) => {
    busy.current = true;
    try { await operation(); setState(await readHistory()); setSelected(0); }
    catch { setError('Could not update local history.'); }
    finally { busy.current = false; setConfirm(false); }
  };
  useKeyInput((input,key) => {
    if (busy.current || !state) return;
    if (confirm) {
      if (input === 'y') void apply(() => clearHistory(cwd));
      else if (key.escape || input === 'n') setConfirm(false);
      return;
    }
    if (key.escape || input === 'q') onBack();
    else if (input === 'e') void apply(() => enableHistory(!state.enabled));
    else if (input === 'c') setConfirm(true);
    else if (key.upArrow) setSelected(i => Math.max(0,i-1));
    else if (key.downArrow) setSelected(i => Math.min(entries.length-1, i+1));
  });
  return <Box flexDirection="column">
    <Text bold>Session history · {state?.enabled ? 'ON' : 'OFF'}</Text>
    <Text>Local only: time, agent, model, exit and restore. No conversations or keys.</Text>
    {confirm ? <Text color="yellow">Clear this workspace history? y confirm · n/Esc cancel</Text> :
      <SelectList items={entries} selected={selected} renderItem={(entry, _index, active) =>
        <Text color={active ? 'green' : undefined} wrap="truncate-end">{entry.agentId} · {entry.model ?? 'default'} · {entry.result} ({entry.code ?? 'signal'}) · {entry.restore} · {new Date(entry.startedAt).toISOString()}</Text>} emptyMessage="No completed sessions" />}
    <Text>e enable/disable · c clear · ↑↓ scroll · Esc back</Text>
    {error && <Text color="red">{error}</Text>}
  </Box>;
}
