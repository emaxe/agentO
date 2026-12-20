import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import { sanitizeFieldValue } from '../sanitize-field-value.js';
import { useViewport } from '../use-terminal-size.js';
import { useKeyInput } from '../use-key-input.js';
import { ScreenFrame } from '../components/ScreenFrame.js';
import { StatusLine } from '../components/StatusLine.js';
import {
  AGY_CATALOG_FAILURE_NOTE,
  formatAgyModel,
  readAgyModels,
  type AgyModel,
} from '../../antigravity/catalog.js';
import { createAntigravityRequest, validateAgyModelId } from '../../antigravity/launcher.js';
import type { ExecRequest } from '../../launcher/transaction.js';

interface AntigravityProps {
  onBack: () => void;
  onExec?: (req: ExecRequest) => void;
  launchError?: { agentId: string; profileId?: string; error?: string };
}

type CatalogState =
  | { status: 'loading' }
  | { status: 'ready'; models: AgyModel[] }
  | { status: 'empty' }
  | { status: 'unavailable' };

/**
 * Native Google Antigravity CLI launcher.
 *
 * No AgentO profile/API key is needed. The model catalog is loaded read-only
 * from `agy models` in the background; Agent default and manual model ID are
 * available immediately even when the catalog is loading or unavailable.
 */
export function Antigravity({
  onBack,
  onExec,
  launchError,
}: AntigravityProps): React.JSX.Element {
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState<'list' | 'manual'>('list');
  const [manualId, setManualId] = useState('');
  const [manualError, setManualError] = useState('');
  const [catalog, setCatalog] = useState<CatalogState>({ status: 'loading' });
  const [launching, setLaunching] = useState(false);
  const [launchErrorState, setLaunchErrorState] = useState(
    launchError?.agentId === 'agy' ? launchError.error : undefined,
  );

  useEffect(() => {
    const controller = new AbortController();
    readAgyModels({ signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (!result.ok) {
          setCatalog({ status: 'unavailable' });
        } else if (result.models.length === 0) {
          setCatalog({ status: 'empty' });
        } else {
          setCatalog({ status: 'ready', models: result.models });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalog({ status: 'unavailable' });
      });
    return () => controller.abort();
  }, []);

  const maxVisibleModels = useViewport(13, 10);
  const models = catalog.status === 'ready' ? catalog.models : [];
  const itemCount = 2 + models.length;
  const clampedSelected = Math.max(0, Math.min(selected, itemCount - 1));

  const startLaunch = async (model?: string): Promise<void> => {
    if (launching) return;
    setLaunching(true);
    setManualError('');
    try {
      const request = await createAntigravityRequest(model);
      onExec?.({ ...request, relaunch: true });
    } catch (err) {
      setLaunching(false);
      setLaunchErrorState(err instanceof Error ? err.message : String(err));
    }
  };

  useKeyInput(
    (input, key) => {
      if (launching) return;
      if (mode === 'manual') {
        if (key.escape) {
          setMode('list');
          setManualError('');
          return;
        }

        return;
      }

      if (key.escape || input === 'q') {
        onBack();
        return;
      }
      if (key.upArrow) {
        setSelected((value) => Math.max(0, value - 1));
        return;
      }
      if (key.downArrow) {
        setSelected((value) => Math.min(itemCount - 1, value + 1));
        return;
      }
      if (!key.return) return;
      if (clampedSelected === 0) {
        void startLaunch();
      } else if (clampedSelected === 1) {
        setMode('manual');
        setManualError('');
      } else {
        const model = models[clampedSelected - 2];
        if (model) void startLaunch(model.id);
      }
    },
  );

  if (mode === 'manual') {
    return (
      <ScreenFrame
        title="Antigravity CLI"
        actions="Type model ID | Enter launch | Esc back"
      >
        <Text dimColor>Native Google sign-in · uses agy's existing auth and settings.</Text>
        <Text dimColor>AgentO passes only `agy --model ID`; settings and permissions stay native.</Text>
        <Box marginTop={1}>
          <Text color="green">Model ID: </Text>
          <TextInput
            value={manualId}
            onChange={(value) => setManualId(sanitizeFieldValue(value))}
            focus={!launching}
            showCursor
            onSubmit={(value) => {
              try {
                void startLaunch(validateAgyModelId(value));
              } catch (err) {
                setManualError('Error: ' + (err instanceof Error ? err.message : String(err)));
              }
            }}
          />
        </Box>
        <StatusLine message={manualError} />
        {launchErrorState && <Text color="red">{launchErrorState}</Text>}
      </ScreenFrame>
    );
  }

  const selectedModelIndex = clampedSelected - 2;
  const windowStart =
    models.length > maxVisibleModels
      ? Math.max(
          0,
          Math.min(
            Math.max(0, selectedModelIndex) - Math.floor(maxVisibleModels / 2),
            models.length - maxVisibleModels,
          ),
        )
      : 0;
  const visibleModels = models.slice(windowStart, windowStart + maxVisibleModels);

  return (
    <ScreenFrame
      title="Antigravity CLI"
      actions="↑↓ choose | Enter launch | Esc back"
      status={manualError}
    >
      <Text dimColor wrap="truncate-middle">
        Directory: {process.cwd()}
      </Text>
      <Text dimColor>Native Google sign-in · no AgentO profile or API key required.</Text>
      <Text dimColor>AgentO does not modify agy auth, settings, or permissions files.</Text>
      {launchErrorState && <Text color="red">{launchErrorState}</Text>}
      <Box flexDirection="column" marginTop={1}>
        <Text color={clampedSelected === 0 ? 'green' : undefined}>
          {clampedSelected === 0 ? '▶ ' : '  '}Agent default — use agy's current model and settings
        </Text>
        <Text color={clampedSelected === 1 ? 'green' : undefined}>
          {clampedSelected === 1 ? '▶ ' : '  '}Enter model ID manually...
        </Text>
        {windowStart > 0 && <Text dimColor> ↑ {windowStart} more</Text>}
        {visibleModels.map((model, offset) => {
          const index = windowStart + offset;
          const itemIndex = index + 2;
          return (
            <Text key={model.id} color={clampedSelected === itemIndex ? 'green' : undefined} wrap="truncate-end">
              {clampedSelected === itemIndex ? '▶ ' : '  '}
              {formatAgyModel(model)}
            </Text>
          );
        })}
        {windowStart + maxVisibleModels < models.length && (
          <Text dimColor> ↓ {models.length - (windowStart + maxVisibleModels)} more</Text>
        )}
      </Box>
      {catalog.status === 'loading' && (
        <Text dimColor>Loading model catalog from `agy models`...</Text>
      )}
      {catalog.status === 'unavailable' && (
        <Text color="yellow" wrap="truncate-end">
          {AGY_CATALOG_FAILURE_NOTE}
        </Text>
      )}
      {catalog.status === 'empty' && (
        <Text color="yellow" wrap="truncate-end">
          `agy models` returned no entries. Use Agent default or enter a model ID manually.
        </Text>
      )}
    </ScreenFrame>
  );
}
