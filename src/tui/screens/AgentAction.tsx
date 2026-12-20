import React, { useState, useEffect } from 'react';
import { Box, Text } from 'ink';
import { useKeyInput } from '../use-key-input.js';
import { getAgent } from '../../agents/registry.js';
import type { AgentId } from '../../config/schema.js';
import type { InstallResult } from '../../installers/base.js';

type SubScreen = 'confirm' | 'running' | 'success' | 'error';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

interface AgentActionProps {
  agentId: AgentId;
  mode: 'update' | 'uninstall';
  onBack: () => void;
  onDone: (result: InstallResult) => void;
}

export function AgentAction({
  agentId,
  mode,
  onBack,
  onDone,
}: AgentActionProps): React.JSX.Element {
  const [subScreen, setSubScreen] = useState<SubScreen>('confirm');
  const [selectedChoice, setSelectedChoice] = useState(0);
  const [spinnerFrame, setSpinnerFrame] = useState(0);
  const [actionError, setActionError] = useState('');

  const agent = getAgent(agentId, { dev: true });
  const agentLabel = agent?.label ?? agentId;
  const installer = agent?.installer;

  const actionVerb = mode === 'update' ? 'Update' : 'Uninstall';
  const runningText = mode === 'update' ? 'Updating...' : 'Uninstalling...';
  const successText = mode === 'update' ? 'updated successfully' : 'uninstalled successfully';

  useEffect(() => {
    if (subScreen === 'running') {
      const id = setInterval(() => setSpinnerFrame((f) => (f + 1) % SPINNER_FRAMES.length), 80);
      return () => clearInterval(id);
    }
  }, [subScreen]);

  const runAction = (): void => {
    if (!installer) {
      setActionError('Installer not found');
      setSubScreen('error');
      return;
    }
    const action = mode === 'update' ? installer.update : installer.uninstall;
    if (!action) {
      setActionError(
        `${mode === 'update' ? 'Update' : 'Uninstall'} is not supported for ${agentLabel}`,
      );
      setSubScreen('error');
      return;
    }

    setSubScreen('running');
    Promise.resolve()
      .then(() => action.call(installer))
      .then(async (result) => {
        if (!result.success) {
          setActionError(result.error ?? 'Unknown error');
          setSubScreen('error');
          return;
        }
        // Do not trust a zero exit code alone: confirm the action actually changed what
        // PATH resolves to, so a shadowed install or wrong-prefix command is not a false success.
        if (typeof installer.checkInstalled === 'function') {
          const checked = await installer.checkInstalled();
          if (mode === 'update' && !checked.installed) {
            setActionError(
              `Update command finished, but ${agentLabel} was not found on PATH.`,
            );
            setSubScreen('error');
            return;
          }
          if (mode === 'uninstall' && checked.installed) {
            setActionError(
              `Uninstall command finished, but ${agentLabel} is still installed${checked.version ? ` (version ${checked.version})` : ''}. Check PATH or remove the other installation manually.`,
            );
            setSubScreen('error');
            return;
          }
        }
        setSubScreen('success');
      })
      .catch((err: unknown) => {
        setActionError(String(err));
        setSubScreen('error');
      });
  };

  useKeyInput((input, key) => {
    if (subScreen === 'running') return;

    if (key.escape || input === 'q') {
      onBack();
      return;
    }

    if (subScreen === 'confirm') {
      if (key.upArrow) setSelectedChoice((s) => Math.max(0, s - 1));
      if (key.downArrow) setSelectedChoice((s) => Math.min(1, s + 1));
      if (key.return) {
        if (selectedChoice === 0) {
          runAction();
        } else {
          onBack();
        }
      }
    }

    if (subScreen === 'success' && key.return) {
      onDone({ success: true });
    }

    if (subScreen === 'error') {
      if (key.upArrow) setSelectedChoice((s) => Math.max(0, s - 1));
      if (key.downArrow) setSelectedChoice((s) => Math.min(1, s + 1));
      if (key.return) {
        if (selectedChoice === 0) {
          setSelectedChoice(0);
          runAction();
        } else {
          onDone({ success: false, error: actionError });
        }
      }
    }
  });

  const spinner = SPINNER_FRAMES[spinnerFrame];

  if (subScreen === 'confirm') {
    const choices = ['Yes', 'No'];
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>
          {actionVerb} {agentLabel}?
        </Text>
        <Box flexDirection="column" marginTop={1}>
          {choices.map((c, i) => (
            <Text key={i} color={i === selectedChoice ? 'green' : undefined}>
              {i === selectedChoice ? '▶ ' : '  '}
              {c}
            </Text>
          ))}
        </Box>
        <Box marginTop={1}>
          <Text dimColor>↑↓ navigate, Enter select, Esc cancel</Text>
        </Box>
      </Box>
    );
  }

  if (subScreen === 'running') {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>
          {actionVerb} {agentLabel}
        </Text>
        <Text>
          {spinner} {runningText}
        </Text>
      </Box>
    );
  }

  if (subScreen === 'success') {
    return (
      <Box flexDirection="column" padding={1}>
        <Text color="green">
          ✓ {agentLabel} {successText}
        </Text>
        <Box marginTop={1}>
          <Text dimColor>[Enter] Continue</Text>
        </Box>
      </Box>
    );
  }

  if (subScreen === 'error') {
    const choices = ['Retry', 'Back'];
    return (
      <Box flexDirection="column" padding={1}>
        <Text color="red">✗ Error</Text>
        <Text dimColor>{actionError}</Text>
        <Box flexDirection="column" marginTop={1}>
          {choices.map((c, i) => (
            <Text key={i} color={i === selectedChoice ? 'green' : undefined}>
              {i === selectedChoice ? '▶ ' : '  '}
              {c}
            </Text>
          ))}
        </Box>
      </Box>
    );
  }

  return <Box />;
}
