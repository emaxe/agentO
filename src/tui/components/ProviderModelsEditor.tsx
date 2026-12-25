import React from 'react';
import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import type { ModelConfig } from '../../config/schema.js';
import { capabilityMarker } from '../../config/schema.js';
import { sanitizeFieldValue } from '../sanitize-field-value.js';

/** Presentation only. Parent owns draft and active keyboard layer. */
export function ProviderModelsEditor({
  models, modelsEditingIndex, modelsAddingNew, modelsListIndex, modelDraft, modelsNewValue,
  setModelDraft, setModelsEditingIndex, setModelsAddingNew, setModelsNewValue, updateModels, viewport: MODEL_EDIT_VIEWPORT,
}: {
  models: ModelConfig[];
  modelsEditingIndex: number | null;
  modelsAddingNew: boolean;
  modelsListIndex: number;
  modelDraft: string;
  modelsNewValue: string;
  setModelDraft: (value: string) => void;
  setModelsEditingIndex: (value: number | null) => void;
  setModelsAddingNew: (value: boolean) => void;
  setModelsNewValue: (value: string) => void;
  updateModels: (update: (models: ModelConfig[]) => ModelConfig[]) => void;
  viewport: number;
}) {
    const inEdit = modelsEditingIndex !== null || modelsAddingNew;
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>Edit Models</Text>
        <Text dimColor>[iva]: image / video / audio; - means disabled</Text>
        <Text dimColor>
          {inEdit
            ? 'Enter: save  Esc: cancel'
            : '↑↓: navigate  Enter: edit/add  i/v/a: toggle caps  d: delete  Esc: back'}
        </Text>
        <Box flexDirection="column" marginTop={1} paddingLeft={2}>
          {models.length === 0 && !modelsAddingNew && <Text dimColor>(no models)</Text>}
          {(() => {
            const anchor = Math.min(modelsListIndex, Math.max(0, models.length - 1));
            const start = Math.max(
              0,
              Math.min(
                anchor - Math.floor(MODEL_EDIT_VIEWPORT / 2),
                models.length - MODEL_EDIT_VIEWPORT,
              ),
            );
            const end = Math.min(models.length, start + MODEL_EDIT_VIEWPORT);
            return (
              <>
                {start > 0 && <Text dimColor> ↑ {start} more</Text>}
                {models.slice(start, end).map((model, rel) => {
                  const idx = start + rel;
                  return (
                    <Box key={idx}>
                      <Text color="cyan">{modelsListIndex === idx && !inEdit ? '▶ ' : '  '}</Text>
                      {modelsEditingIndex === idx ? (
                        <TextInput
                          value={modelDraft}
                          focus
                          onChange={(v) => setModelDraft(sanitizeFieldValue(v))}
                          onSubmit={() => {
                            if (!modelDraft.trim()) return;
                            updateModels(items => items.map((m, j) =>
                              j === idx ? { ...m, name: modelDraft.trim() } : m));
                            setModelsEditingIndex(null);
                          }}
                        />
                      ) : (
                        <Text>
                          <Text color="gray">{capabilityMarker(model.capabilities)} </Text>
                          {model.name}
                        </Text>
                      )}
                    </Box>
                  );
                })}
                {end < models.length && (
                  <Text dimColor> ↓ {models.length - end} more</Text>
                )}
              </>
            );
          })()}
          {modelsAddingNew && (
            <Box>
              <Text color="green">+ </Text>
              <TextInput
                value={modelsNewValue}
                focus
                onChange={(v) => setModelsNewValue(sanitizeFieldValue(v))}
                onSubmit={() => {
                  const trimmed = modelsNewValue.trim();
                  if (trimmed)
                    updateModels(items => [...items,
                      { name: trimmed, capabilities: { image: true, video: false, audio: false } }]);
                  setModelsAddingNew(false);
                  setModelsNewValue('');
                }}
              />
            </Box>
          )}
          {!modelsAddingNew && (
            <Text
              color={modelsListIndex === models.length ? 'green' : 'cyan'}
              dimColor={modelsListIndex !== models.length}
            >
              {modelsListIndex === models.length ? '▶ ' : '  '}[+ add model]
            </Text>
          )}
        </Box>
      </Box>
    );
}
