import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { PROVIDER_PRESETS } from '../../config/defaults.js';
import { SelectList } from '../components/SelectList.js';
import { Box, Text } from 'ink';
import { DiscardChanges } from '../components/DiscardChanges.js';
import { useViewport } from '../use-terminal-size.js';
import { sanitizeFieldValue } from '../sanitize-field-value.js';
import { useKeyInput } from '../use-key-input.js';
import type { Provider, ModelConfig, ProviderType } from '../../config/schema.js';
import { capabilityMarker, PROVIDER_TYPES } from '../../config/schema.js';
import { validateProvider, validateProviderConnection } from '../../config/validation.js';
import { isOpenAICompatible } from '../provider-api.js';
import { useProviderCatalog } from '../hooks/useProviderCatalog.js';
import { ConnectionFieldValue, ConnectionTypeHint, ConnectionModes } from '../components/ProviderConnectionFields.js';
import { ProviderCatalogSelection } from '../components/ProviderCatalogSelection.js';
import { ProviderModelsEditor } from '../components/ProviderModelsEditor.js';
import { mapRussianLayout } from '../keyboard-layout.js';

/** All possible field names, including conditional API-test fields. */
type FieldName =
  | 'name'
  | 'type'
  | 'apiKey'
  | 'baseUrl'
  | 'customApiModes'
  | 'models'
  | 'apiTest'
  | 'fetchModels'
  | 'save';

/** Text-input fields that map directly to string form state keys. */
type StringField = 'name' | 'apiKey' | 'baseUrl';

/** Active screen within the provider form. */
type SubMode = 'form' | 'models' | 'model-selection' | 'presets';

export interface ProviderDraft {
  name: string;
  type: ProviderType;
  apiKey: string;
  baseUrl: string;
  customApiModes: { openai: boolean; anthropic: boolean; responses: boolean } | null;
  models: ModelConfig[];
}

const INITIAL_FORM: ProviderDraft = {
  name: '',
  type: 'openai-compatible',
  apiKey: '',
  baseUrl: '',
  customApiModes: null,
  models: [],
};

interface ProviderFormProps {
  provider?: Provider;
  connectionOnly?: boolean;
  initialDraft?: ProviderDraft;
  onDraftChange?: (draft: ProviderDraft) => void;
  providers: Provider[];
  onSubmit: (data: {
    name: string;
    type: ProviderType;
    apiKey: string;
    baseUrl?: string;
    customApiModes?: { openai: boolean; anthropic: boolean; responses: boolean };
    models: ModelConfig[];
  }) => Promise<void>;
  onCancel: () => void;
}

/** Returns the left-column label for each field. */
function labelFor(f: FieldName): string {
  switch (f) {
    case 'name':
      return 'Name:    ';
    case 'type':
      return 'Type:    ';
    case 'apiKey':
      return 'API Key: ';
    case 'baseUrl':
      return 'Base URL:';
    case 'customApiModes':
      return 'API Modes:';
    case 'models':
      return 'Models:  ';
    case 'apiTest':
      return 'API:     ';
    case 'fetchModels':
      return 'Fetch:   ';
    case 'save':
      return 'Save:    ';
  }
}

export function ProviderForm({
  provider,
  connectionOnly = false,
  initialDraft,
  onDraftChange,
  providers,
  onSubmit,
  onCancel,
}: ProviderFormProps): React.JSX.Element {
  const [form, setForm] = useState<ProviderDraft>(
    initialDraft ??
      (provider
        ? {
            name: provider.name,
            type: provider.type,
            apiKey: provider.apiKey,
            baseUrl: provider.baseUrl ?? '',
            customApiModes: provider.customApiModes
              ? { ...provider.customApiModes }
              : provider.type === 'custom-api'
                ? { openai: false, anthropic: false, responses: false }
                : null,
            models: provider.models.map((m) => ({ ...m, capabilities: { ...m.capabilities } })),
          }
        : INITIAL_FORM),
  );
  const MODEL_VIEWPORT = useViewport(10);
  const MODEL_EDIT_VIEWPORT = useViewport(10);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [showKey, setShowKey] = useState(false);
  const [modelDraft, setModelDraft] = useState('');
  const [fieldError, setFieldError] = useState<FieldName | null>(null);
  useEffect(() => {
    onDraftChange?.(form);
  }, [form, onDraftChange]);
  const [activeFieldIndex, setActiveFieldIndex] = useState(0);
  const [presetIndex,setPresetIndex] = useState(0);
  const [subMode, setSubMode] = useState<SubMode>('form');
  const [modelsListIndex, setModelsListIndex] = useState(0);
  const [modelsEditingIndex, setModelsEditingIndex] = useState<number | null>(null);
  const [modelsAddingNew, setModelsAddingNew] = useState(false);
  const [modelsNewValue, setModelsNewValue] = useState('');
  const [status, setStatus] = useState('');

  const { status: apiTestStatus, error: apiTestError, models: cachedModels, load: doTest, invalidate: invalidateCatalog } =
    useProviderCatalog(form.type, form.baseUrl, form.apiKey, form.customApiModes);

  // --- Model-selection sub-mode state ---
  const [modelSelectionCursor, setModelSelectionCursor] = useState(0);
  const [modelSelectionSelected, setModelSelectionSelected] = useState<Set<string>>(new Set());
  const [modelFilter, setModelFilter] = useState('');

  /** The fetched list narrowed by the typing filter; what the selection UI shows. */
  const filteredModels = useMemo(
    () => cachedModels.filter((m) => m.toLowerCase().includes(modelFilter.toLowerCase())),
    [cachedModels, modelFilter],
  );

  /** Snapshot of the form as it was when opened; used to detect unsaved edits. */
  const initialSnapshot = useRef(JSON.stringify(form));
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Sync customApiModes when type switches to custom-api.
  useEffect(() => {
    if (form.type === 'custom-api' && !form.customApiModes) {
      setForm((f) => ({
        ...f,
        customApiModes: { openai: false, anthropic: false, responses: false },
      }));
    }
  }, [form.type]);

  /**
   * Dynamically computed field list.
   * - `customApiModes` shown only for custom-api type.
   * - `apiTest` shown for all OpenAI-compatible types.
   * - `fetchModels` shown only after a successful API test.
   */
  const fields: FieldName[] = useMemo(() => {
    const f: FieldName[] = ['name', 'type', 'apiKey', 'baseUrl'];
    if (form.type === 'custom-api') f.push('customApiModes');
    if (connectionOnly) return [...f, 'save'];
    f.push('models');
    if (isOpenAICompatible(form.type)) {
      f.push('apiTest');
      if (apiTestStatus === 'success') f.push('fetchModels');
    }
    f.push('save');
    return f;
  }, [form.type, apiTestStatus, connectionOnly]);

  // Clamp cursor to valid range whenever the fields array shrinks.
  useEffect(() => {
    setActiveFieldIndex((i) => Math.min(i, fields.length - 1));
  }, [fields.length]);

  const activeField: FieldName = fields[activeFieldIndex] ?? 'name';

  /**
   * Writes a text field through the shared sanitizer.
   *
   * API keys are ASCII bearer tokens, so a Cyrillic character there is always the
   * Russian layout leaking into the terminal — mapping it to the QWERTY key is what
   * the user meant, and it keeps the value usable in an `Authorization` header.
   */
  const updateTextField = useCallback((field: StringField, value: string) => {
    if (field !== 'name') invalidateCatalog();
    const normalized = field === 'apiKey' ? mapRussianLayout(value) : value;
    setForm((f) => {
      const sanitized=sanitizeFieldValue(normalized);
      return {...f,[field]:sanitized,...(field==='baseUrl' && sanitized!==f.baseUrl?{apiKey:''}:{})};
    });
  }, [invalidateCatalog]);

  const isDirty = useCallback(
    (): boolean => JSON.stringify(form) !== initialSnapshot.current,
    [form],
  );

  const doSubmit = useCallback(async () => {
    if (savingRef.current) return;
    const models = form.models.map((m) => ({ ...m, name: m.name.trim() })).filter((m) => m.name);
    try {
      (connectionOnly ? validateProviderConnection : validateProvider)(
        {
          name: form.name,
          type: form.type,
          apiKey: form.apiKey,
          baseUrl: form.baseUrl,
          models,
          customApiModes: form.customApiModes ?? undefined,
        },
        providers,
        provider?.id,
      );
      savingRef.current = true;
      setSaving(true);
      setFieldError(null);
      setStatus('Saving...');
      await onSubmit({
        ...form,
        models,
        customApiModes: form.customApiModes ?? undefined,
      });
      setStatus('Saved');
      initialSnapshot.current = JSON.stringify(form);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const field: FieldName = /API key/i.test(message)
        ? 'apiKey'
        : /baseUrl/i.test(message)
          ? 'baseUrl'
          : /API mode/i.test(message)
            ? 'customApiModes'
            : /model/i.test(message)
              ? 'models'
              : 'name';
      if (!savingRef.current) {
        setFieldError(field);
        setActiveFieldIndex(Math.max(0, fields.indexOf(field)));
      }
      setStatus(`Error: ${message}`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [fields, form, providers, provider, onSubmit, connectionOnly]);

  useKeyInput(
    (input, key) => {
      if (savingRef.current || confirmDiscard) return;
      if (subMode==='presets') {
        if (key.escape) setSubMode('form');
        else if (key.upArrow) setPresetIndex(i=>Math.max(0,i-1));
        else if (key.downArrow) setPresetIndex(i=>Math.min(PROVIDER_PRESETS.length-1,i+1));
        else if (key.return) {
          const preset=PROVIDER_PRESETS[presetIndex]!;
          invalidateCatalog();
          setForm(f=>({...f,name:preset.name==='Custom endpoint'?f.name:preset.name,type:preset.type,baseUrl:preset.baseUrl??'',apiKey:'',customApiModes:null}));
          setShowKey(false);setActiveFieldIndex(2);setSubMode('form');
        }
        return;
      }
      if (subMode==='form' && activeField==='type' && key.ctrl && input==='p') { setPresetIndex(0);setSubMode('presets');return; }
      if (activeField === 'apiKey' && key.ctrl && input === 'r') {
        setShowKey((v) => !v);
        return;
      }
      // --- model-selection sub-mode ---
      if (subMode === 'model-selection') {
        if (key.escape) {
          setSubMode('form');
          return;
        }
        if (key.pageDown) {
          setModelSelectionCursor((i) => Math.min(filteredModels.length - 1, i + MODEL_VIEWPORT));
          return;
        }
        if (key.pageUp) {
          setModelSelectionCursor((i) => Math.max(0, i - MODEL_VIEWPORT));
          return;
        }
        // Terminals report the Backspace key as either 0x7f (delete) or Ctrl+H.
        if (key.backspace || key.delete) {
          setModelFilter((f) => [...f].slice(0, -1).join(''));
          setModelSelectionCursor(0);
          return;
        }
        if (input === ' ') {
          const modelId = filteredModels[modelSelectionCursor];
          if (modelId !== undefined) {
            setModelSelectionSelected((prev) => {
              const next = new Set(prev);
              if (next.has(modelId)) next.delete(modelId);
              else next.add(modelId);
              return next;
            });
          }
          return;
        }
        if (
          input.length > 0 &&
          !key.ctrl &&
          !key.meta &&
          !key.upArrow &&
          !key.downArrow &&
          [...input].every(
            (char) => (char.codePointAt(0) ?? 0) >= 32 && char.codePointAt(0) !== 127,
          )
        ) {
          setModelFilter((f) => f + input);
          setModelSelectionCursor(0);
          return;
        }
        if (key.upArrow) {
          setModelSelectionCursor((i) => Math.max(0, i - 1));
          return;
        }
        if (key.downArrow) {
          setModelSelectionCursor((i) => Math.min(filteredModels.length - 1, i + 1));
          return;
        }
        if (key.return) {
          const existingNames = new Set(form.models.map((m) => m.name));
          const toAdd = [...modelSelectionSelected]
            .filter((id) => !existingNames.has(id))
            .map((id): ModelConfig => ({
              name: id,
              capabilities: { image: true, video: false, audio: false },
            }));
          if (toAdd.length > 0) {
            setForm((f) => ({ ...f, models: [...f.models, ...toAdd] }));
          }
          setSubMode('form');
          return;
        }
        return;
      }

      // --- models sub-mode ---
      if (subMode === 'models') {
        if (key.escape) {
          if (modelsEditingIndex !== null) {
            setModelsEditingIndex(null);
            return;
          }
          if (modelsAddingNew) {
            setModelsAddingNew(false);
            return;
          }
          setSubMode('form');
          return;
        }

        if (modelsEditingIndex !== null || modelsAddingNew) {
          return;
        }

        if (key.pageDown) {
          setModelsListIndex((i) => Math.min(form.models.length, i + MODEL_EDIT_VIEWPORT));
          return;
        }
        if (key.pageUp) {
          setModelsListIndex((i) => Math.max(0, i - MODEL_EDIT_VIEWPORT));
          return;
        }

        if (key.upArrow) {
          setModelsListIndex((i) => Math.max(0, i - 1));
          return;
        }
        if (key.downArrow) {
          setModelsListIndex((i) => Math.min(form.models.length, i + 1));
          return;
        }

        if (modelsListIndex < form.models.length) {
          if (input === 'i') {
            setForm((f) => ({
              ...f,
              models: f.models.map((m, j) =>
                j === modelsListIndex
                  ? { ...m, capabilities: { ...m.capabilities, image: !m.capabilities.image } }
                  : m,
              ),
            }));
            return;
          }
          if (input === 'v') {
            setForm((f) => ({
              ...f,
              models: f.models.map((m, j) =>
                j === modelsListIndex
                  ? { ...m, capabilities: { ...m.capabilities, video: !m.capabilities.video } }
                  : m,
              ),
            }));
            return;
          }
          if (input === 'a') {
            setForm((f) => ({
              ...f,
              models: f.models.map((m, j) =>
                j === modelsListIndex
                  ? { ...m, capabilities: { ...m.capabilities, audio: !m.capabilities.audio } }
                  : m,
              ),
            }));
            return;
          }
        }

        if (input === 'd' && form.models.length > 0 && modelsListIndex < form.models.length) {
          setForm((f) => ({ ...f, models: f.models.filter((_, idx) => idx !== modelsListIndex) }));
          setModelsListIndex((i) => Math.max(0, i - 1));
          return;
        }

        if (key.return || input === 'e') {
          if (modelsListIndex < form.models.length) {
            setModelDraft(form.models[modelsListIndex]!.name);
            setModelsEditingIndex(modelsListIndex);
          } else {
            setModelsAddingNew(true);
            setModelsNewValue('');
          }
          return;
        }

        return;
      }

      if (key.escape) {
        if (isDirty()) {
          setConfirmDiscard(true);
          return;
        }
        onCancel();
        return;
      }

      if (activeField === 'models' && key.return) {
        setStatus('');
        setSubMode('models');
        setModelsListIndex(0);
        setModelsEditingIndex(null);
        setModelsAddingNew(false);
        return;
      }

      if (activeField === 'apiTest' && key.return) {
        if (apiTestStatus !== 'testing') void doTest();
        return;
      }

      if (activeField === 'fetchModels' && key.return) {
        setModelSelectionCursor(0);
        setModelSelectionSelected(new Set());
        setModelFilter('');
        setSubMode('model-selection');
        return;
      }

      if (activeField === 'customApiModes' && form.customApiModes) {
        if (input === 'o') {
          setForm((f) =>
            f.customApiModes
              ? { ...f, apiKey:'', customApiModes: { ...f.customApiModes, openai: !f.customApiModes.openai } }
              : f,
          );
          return;
        }
        if (input === 'a') {
          setForm((f) =>
            f.customApiModes
              ? {
                  ...f,
                  apiKey:'',
                  customApiModes: { ...f.customApiModes, anthropic: !f.customApiModes.anthropic },
                }
              : f,
          );
          return;
        }
        if (input === 'r') {
          setForm((f) =>
            f.customApiModes
              ? {
                  ...f,
                  apiKey:'',
                  customApiModes: { ...f.customApiModes, responses: !f.customApiModes.responses },
                }
              : f,
          );
          return;
        }
      }

      if ((key.tab && key.shift) || key.upArrow) {
        setActiveFieldIndex((i) => (i - 1 + fields.length) % fields.length);
        return;
      }
      if ((key.tab && !key.shift) || key.downArrow) {
        setActiveFieldIndex((i) => (i + 1) % fields.length);
        return;
      }

      if (activeField === 'type') {
        if (key.return || input === ' ' || key.leftArrow || key.rightArrow) {
          const currentIndex = PROVIDER_TYPES.indexOf(form.type);
          const nextIndex = key.leftArrow
            ? (currentIndex - 1 + PROVIDER_TYPES.length) % PROVIDER_TYPES.length
            : (currentIndex + 1) % PROVIDER_TYPES.length;
          invalidateCatalog();
          setForm((f) => ({ ...f, apiKey:'', type: PROVIDER_TYPES[nextIndex]! }));
          return;
        }
      }

      if (activeField === 'save' && key.return) {
        void doSubmit();
        return;
      }
    },
    { textInput: subMode === 'model-selection' },
  );

  // --- discard-confirmation dialog ---
  if (confirmDiscard) {
    return <DiscardChanges onKeep={() => setConfirmDiscard(false)} onDiscard={onCancel} />;
  }

  if (subMode === 'presets') return <SelectList title="Service / region" items={PROVIDER_PRESETS} selected={presetIndex}
    renderItem={(preset,_i,active)=><Text color={active?'green':undefined} wrap="truncate-end">{active?'▶ ':'  '}{preset.name} · {preset.detail}</Text>}
    hint="Enter choose (clears API key) · Esc cancel" />;
  if (subMode === 'model-selection') return <ProviderCatalogSelection
    models={form.models} cachedModels={cachedModels} filteredModels={filteredModels}
    modelSelectionCursor={modelSelectionCursor} modelSelectionSelected={modelSelectionSelected}
    modelFilter={modelFilter} viewport={MODEL_VIEWPORT} />;

  if (subMode === 'models') return <ProviderModelsEditor
    models={form.models} modelsEditingIndex={modelsEditingIndex} modelsAddingNew={modelsAddingNew}
    modelsListIndex={modelsListIndex} modelDraft={modelDraft} modelsNewValue={modelsNewValue}
    setModelDraft={setModelDraft} setModelsEditingIndex={setModelsEditingIndex}
    setModelsAddingNew={setModelsAddingNew} setModelsNewValue={setModelsNewValue}
    updateModels={update => setForm(f => ({ ...f, models: update(f.models) }))}
    viewport={MODEL_EDIT_VIEWPORT} />;

  // --- form sub-mode render ---
  const hint =
    activeField === 'models'
      ? 'Enter: edit models  Tab: next field  Esc: cancel'
      : activeField === 'save'
        ? connectionOnly ? 'Enter: apply connection | Esc: cancel | Tab: navigate' : 'Enter: save provider  Esc: cancel  Tab: navigate'
        : activeField === 'customApiModes'
          ? 'o/a/r: toggle modes  Tab: navigate  Esc: cancel'
          : activeField === 'apiTest'
            ? 'Enter: load models  Tab: next field'
            : activeField === 'fetchModels'
              ? 'Enter: fetch model list  Tab: next field'
              : 'Tab/↑↓: navigate  Space/←→: toggle type  Esc: cancel';

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>{connectionOnly ? 'Advanced connection' : provider ? 'Edit Provider' : 'Add Provider'}</Text>
      {status && !fieldError && (
        <Text
          color={status.startsWith('Error') ? 'red' : status === 'Saving...' ? 'cyan' : 'yellow'}
        >
          {status}
        </Text>
      )}
      <Text dimColor>{hint} · Type: Ctrl+P presets</Text>
      <Box flexDirection="column" marginTop={1}>
        {fields.map((field, i) => {
          const focused = i === activeFieldIndex;
          const labelColor = focused ? 'green' : 'white';
          return (
            <Box key={field} flexDirection="column">
              <Box>
                <Text color={labelColor}>
                  {focused ? '▶ ' : '  '}
                  {labelFor(field)}{' '}
                </Text>
                {field === 'type' && <ConnectionFieldValue field="type" type={form.type} focused={focused} saving={saving} showKey={showKey} />}
                {field === 'save' && (
                  <Text color={focused ? 'green' : 'gray'} bold={focused}>
                    {focused ? '[ Save ]' : '  Save  '}
                  </Text>
                )}
                {field === 'apiTest' && (
                  <Box>
                    <Text
                      color={
                        apiTestStatus === 'success'
                          ? 'green'
                          : apiTestStatus === 'error'
                            ? 'red'
                            : focused
                              ? 'green'
                              : 'gray'
                      }
                      bold={focused}
                    >
                      {focused ? '[ Load models ]' : ' Load models '}
                    </Text>
                    {apiTestStatus === 'testing' && <Text color="cyan"> Loading...</Text>}
                    {apiTestStatus === 'success' && (
                      <Text color="green"> ✓ OK — {cachedModels.length} models</Text>
                    )}
                    {apiTestStatus === 'error' && (
                      <Text color="red"> ✗ {apiTestError} · Retry or enter a model in Models.</Text>
                    )}
                  </Box>
                )}
                {field === 'fetchModels' && (
                  <Text color={focused ? 'green' : 'gray'} bold={focused}>
                    {focused ? '[ Choose loaded models ]' : '  Choose loaded models  '}
                  </Text>
                )}
                {(field === 'name' || field === 'apiKey' || field === 'baseUrl') &&
                  <ConnectionFieldValue field={field} type={form.type} focused={focused} saving={saving}
                    showKey={showKey} value={form[field]} onChange={value => updateTextField(field, value)} />}
              </Box>
              {field === 'type' && focused && <ConnectionTypeHint type={form.type} />}
              {fieldError === field && <Text color="red">{status}</Text>}
              {field === 'apiKey' && focused && <Text dimColor>Ctrl+R: {showKey ? 'hide' : 'reveal'} API key</Text>}
              {field === 'customApiModes' && form.customApiModes &&
                <ConnectionModes modes={form.customApiModes} focused={focused} />}
              {field === 'models' && (
                <Box flexDirection="column" paddingLeft={4}>
                  {form.models.length === 0 && <Text dimColor>(no models)</Text>}
                  {form.models.slice(0, 2).map((model, idx) => (
                    <Box key={idx}>
                      <Text dimColor={!focused}>
                        <Text color="gray">{capabilityMarker(model.capabilities)} </Text>
                        {model.name}
                      </Text>
                    </Box>
                  ))}
                  {form.models.length > 2 && (
                    <Text dimColor>{form.models.length - 2} more · Enter to edit</Text>
                  )}
                  <Text
                    color={focused && modelsListIndex === form.models.length ? 'green' : 'cyan'}
                    dimColor={!(focused && modelsListIndex === form.models.length)}
                  >
                    {focused && modelsListIndex === form.models.length ? '▶ ' : '  '}[+ add model]
                  </Text>
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
