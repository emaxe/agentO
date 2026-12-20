import React from 'react';
import { Box, Text } from 'ink';
import { ScreenFrame } from '../components/ScreenFrame.js';
import { ScrollableLines } from '../components/ScrollableLines.js';
import { SelectList } from '../components/SelectList.js';
import type { AgentRegistryEntry } from '../../agents/registry.js';
import type { AgentInstallStatus } from '../../config/store.js';

interface AgentSelectProps {
  agents: readonly AgentRegistryEntry[];
  selected: number;
  installStatuses: Record<string, AgentInstallStatus>;
  checkProgress: Record<string, 'pending' | 'checking' | 'done'>;
  statusChecking: boolean;
  showReasons?: boolean;
  hiddenAgents?: readonly { label: string; reason: string }[];
  modelPickerAvailable?: boolean;
  onSelect: (index: number) => void;
  onBack: () => void;
}

export function AgentSelect({
  agents,
  selected,
  installStatuses,
  checkProgress,
  hiddenAgents = [],
  showReasons = false,
  modelPickerAvailable = false,
}: AgentSelectProps): React.JSX.Element {
  if (showReasons)
    return (
      <ScreenFrame title="Profile compatibility" actions="e: Edit profile | i/Esc: back">
        <Text dimColor>{hiddenAgents.length} agent hidden for this profile</Text>
        <ScrollableLines
          reserved={9}
          lines={hiddenAgents.map((agent) => `${agent.label}: ${agent.reason}`)}
        />
      </ScreenFrame>
    );

  return (
    <Box flexDirection="column">
      <SelectList
        items={agents}
        selected={selected}
        title="Select Agent"
        hint={`↑↓ choose | Enter launch | ${
          modelPickerAvailable ? 'c model | ' : ''
        }v preview | i reasons | e edit profile | Esc back`}
        emptyMessage="No items available"
        renderItem={(item, index, isSelected) => {
          const status = installStatuses[item.id];
          const installed = status?.installed === true;
          const missing = status?.installed === false;
          const progress = checkProgress[item.id];
          const checking = progress === 'pending' || progress === 'checking';
          return (
            <Text color={isSelected ? 'green' : undefined}>
              {isSelected ? '▶ ' : '  '}
              {item.label}
              {installed && status?.version ? <Text dimColor> v{status.version}</Text> : null}
              {missing && <Text dimColor> (not installed)</Text>}
              {!status && checking && <Text dimColor> (checking...)</Text>}
              {!status && !checking && <Text dimColor> (status unknown)</Text>}
            </Text>
          );
        }}
      />
      {hiddenAgents.length > 0 && (
        <Box paddingX={2} marginTop={1} flexDirection="column">
          <Text dimColor>
            {hiddenAgents.length} agent{hiddenAgents.length === 1 ? '' : 's'} hidden for this
            profile · i: reasons · e: Edit profile
          </Text>
        </Box>
      )}
    </Box>
  );
}
