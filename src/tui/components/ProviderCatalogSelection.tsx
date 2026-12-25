import React from 'react';
import { Box, Text } from 'ink';
import type { ModelConfig } from '../../config/schema.js';

export function ProviderCatalogSelection({ models, cachedModels, filteredModels, modelSelectionCursor, modelSelectionSelected, modelFilter, viewport: MODEL_VIEWPORT }: {
  models: ModelConfig[];
  cachedModels: string[];
  filteredModels: string[];
  modelSelectionCursor: number;
  modelSelectionSelected: Set<string>;
  modelFilter: string;
  viewport: number;
}) {
    const cursor = Math.min(modelSelectionCursor, Math.max(0, filteredModels.length - 1));
    const total = filteredModels.length;
    const viewStart = Math.max(
      0,
      Math.min(cursor - Math.floor(MODEL_VIEWPORT / 2), total - MODEL_VIEWPORT),
    );
    const viewEnd = Math.min(total, viewStart + MODEL_VIEWPORT);
    const visibleModels = filteredModels.slice(viewStart, viewEnd);

    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>Select Models</Text>
        <Text dimColor>
          type: filter | Backspace: edit | ↑↓: navigate Space: toggle Enter: add Esc: back
        </Text>
        <Text dimColor>
          Selected: {modelSelectionSelected.size} [{cursor + 1}/{total}]
          {modelFilter ? `  Filter: "${modelFilter}" of ${cachedModels.length}` : ''}
        </Text>
        <Box flexDirection="column" marginTop={1} paddingLeft={2}>
          {total === 0 && <Text dimColor>(no models match the filter)</Text>}
          {viewStart > 0 && <Text dimColor> ↑ {viewStart} more</Text>}
          {visibleModels.map((modelId, relIdx) => {
            const idx = viewStart + relIdx;
            const isCursor = idx === cursor;
            const isChecked = modelSelectionSelected.has(modelId);
            const alreadyAdded = models.some((m) => m.name === modelId);
            return (
              <Box key={modelId}>
                <Text color={isCursor ? 'cyan' : undefined}>{isCursor ? '▶ ' : '  '}</Text>
                <Text dimColor={alreadyAdded}>
                  [{isChecked ? 'x' : ' '}] {modelId}
                  {alreadyAdded ? ' (already added)' : ''}
                </Text>
              </Box>
            );
          })}
          {viewEnd < total && <Text dimColor> ↓ {total - viewEnd} more</Text>}
        </Box>
      </Box>
    );
}
