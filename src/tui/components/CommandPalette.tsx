import React, { useState, useRef } from 'react';
import { Box, Text } from 'ink';
import { TextField } from './TextField.js';
import { SelectList } from './SelectList.js';
import { useKeyInput } from '../use-key-input.js';

export interface PaletteAction { id: string; label: string; execute: () => void }
export function searchCommands(actions: PaletteAction[], query: string): PaletteAction[] {
  const terms = query.trim().normalize('NFKC').toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return actions.filter(action => terms.every(term => action.label.normalize('NFKC').toLocaleLowerCase().includes(term)));
}
export function CommandPalette({ actions, onClose }: { actions: PaletteAction[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const results = searchCommands(actions, query);
  const [selectedId, setSelectedId] = useState<string | undefined>(actions[0]?.id);
  const selected = results.findIndex(item => item.id === selectedId);
  const acted = useRef(false);
  useKeyInput((_input, key) => {
    if (acted.current) return;
    if (key.escape) { acted.current = true; onClose(); }
    else if (key.upArrow || key.downArrow) {
      const index = Math.max(0, Math.min(results.length - 1, selected + (key.upArrow ? -1 : 1)));
      setSelectedId(results[index]?.id);
    } else if (key.return && selected >= 0) {
      const action = results[selected];
      if (!action) return;
      acted.current = true;
      onClose();
      action.execute();
    }
  }, { textInput: true });
  return <Box flexDirection="column">
    <Text bold>Command palette</Text>
    <TextField label="Search" value={query} focus onChange={value => {
      setQuery(value); setSelectedId(searchCommands(actions,value)[0]?.id);
    }} />
    <SelectList items={results} selected={Math.max(0, selected)} maxVisible={8}
      emptyMessage="No matching commands"
      renderItem={(action, _index, active) => <Text color={active && selected >= 0 ? 'green' : undefined} wrap="truncate-end">{active && selected >= 0 ? '▶ ' : '  '}{action.label}</Text>} />
    <Text>↑↓ select · Enter open · Esc cancel</Text>
  </Box>;
}
