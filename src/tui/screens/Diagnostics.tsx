import React, { useEffect, useState, useRef } from 'react';
import { Box, Text } from 'ink';
import { readConfig } from '../../config/store.js';
import { listAgents } from '../../agents/registry.js';
import { inspectCompatibility, liveCompatibility, LIVE_LIMIT, type DiagnosticCheck } from '../../cli/commands/compatibility-doctor.js';
import { describePreviewLines } from '../../launcher/preview.js';
import { SelectList } from '../components/SelectList.js';
import { useKeyInput } from '../use-key-input.js';
import type { Profile } from '../../config/schema.js';
export function Diagnostics({ onBack }: { onBack: () => void }) {
  const [profiles,setProfiles] = useState<Profile[]>([]);
  const [profile,setProfile] = useState<Profile>();
  const [selected,setSelected] = useState(0);
  const [selection,setSelection] = useState<Awaited<ReturnType<typeof inspectCompatibility>>>();
  const [lineIndex,setLineIndex] = useState(0);
  const [checks,setChecks] = useState<DiagnosticCheck[]>([]);
  const [error,setError] = useState('');
  const [confirm,setConfirm] = useState(false);
  const [busy,setBusy] = useState(false);
  const pending = useRef(false);
  const controller = useRef<AbortController>();
  const agents = listAgents({dev: true});
  useEffect(() => { void readConfig().then(config => setProfiles(config.profiles)).catch(() => setError('Could not read profiles.')); return () => controller.current?.abort(); }, []);
  useKeyInput((input,key) => {
    if (pending.current) { if (key.escape) controller.current?.abort(); return; }
    if (confirm) {
      if (key.escape || input === 'n') setConfirm(false);
      else if (input === 'y' && selection) {
        setConfirm(false); pending.current = true; setBusy(true);
        const abort = new AbortController(); controller.current = abort;
        void liveCompatibility(selection,abort.signal).then(setChecks).catch(() => setError('Live check failed.')).finally(() => { pending.current = false; setBusy(false); });
      }
      return;
    }
    if (key.escape || input === 'q') { onBack(); return; }
    if (selection) {
      if (input === 'l') setConfirm(true);
      else if (key.upArrow) setLineIndex(i=>Math.max(0,i-1));
      else if (key.downArrow) setLineIndex(i=>Math.min(lines.length+checks.length-1,i+1));
      return;
    }
    const count = profile ? agents.length : profiles.length;
    if (key.upArrow) setSelected(i => Math.max(i-1,0));
    else if (key.downArrow) setSelected(i => Math.max(0,Math.min(count-1,i+1)));
    else if (key.return && !profile && profiles[selected]) { setProfile(profiles[selected]); setSelected(0); }
    else if (key.return && profile && agents[selected]) {
      pending.current = true; setBusy(true);
      void inspectCompatibility(profile.id,agents[selected]!.id).then(setSelection).catch(() => setError('Incompatible or unavailable profile/agent. Esc to return.')).finally(() => { pending.current = false; setBusy(false); });
    }
  });
  const lines = selection ? describePreviewLines(selection.preview).concat(selection.preview.warnings) : [];
  return <Box flexDirection="column">
    <Text bold>Compatibility diagnostics</Text>
    {!profile ? <SelectList items={profiles} selected={selected} renderItem={(p,_i,active) => <Text color={active?'green':undefined}>{p.name}</Text>} /> :
      !selection ? <SelectList items={agents} selected={selected} renderItem={(a,_i,active) => <Text color={active?'green':undefined}>{a.label}</Text>} /> :
        <><Text>{selection.preview.agentLabel} · {selection.preview.model} · {selection.preview.connection}</Text>
          <SelectList items={[...checks.map(check => check.check+': '+check.status+' — '+check.detail), ...lines]} selected={lineIndex} maxVisible={7} renderItem={line => <Text wrap="truncate-end">{line}</Text>} /></>}
    {busy && <Text>Checking… Esc cancels network request</Text>}
    {confirm && <Text color="yellow">Send up to {LIVE_LIMIT} requests to {selection?.preview.providerName}? May incur charges. y confirm · n/Esc cancel</Text>}
    {selection && !busy && !confirm && <Text>l live checks (requires confirmation) · Esc back</Text>}
    {error && <Text color="red">{error}</Text>}
  </Box>;
}
