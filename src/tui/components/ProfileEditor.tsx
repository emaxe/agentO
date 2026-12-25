import React, { useCallback, useRef, useState } from 'react';
import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import { sanitizeFieldValue } from '../sanitize-field-value.js';
import { useKeyInput } from '../use-key-input.js';
import { useTerminalSize } from '../use-terminal-size.js';
import { DiscardChanges } from './DiscardChanges.js';
import { SelectList } from './SelectList.js';
import type {
  ClaudeModelAssignments,
  Profile,
  ProfileModel,
  ProfileModelSettings,
  Provider,
} from '../../config/schema.js';
import { capabilityMarker } from '../../config/schema.js';
import { modelCatalogWarnings } from '../../config/model-catalog.js';
import { validateProfile } from '../../config/validation.js';
import {
  CLAUDE_MODEL_ROLES,
  modelSettingsAssignmentLabels,
  normalizeProfileForEditing,
  type ClaudeModelRole,
} from '../../config/profile-models.js';

export interface ProfileEditorResult {
  name: string;
  models: ProfileModel[];
  modelSettings?: ProfileModelSettings;
  _deleteProfile?: boolean;
}

interface ProfileEditorProps {
  mode: 'create' | 'edit';
  initialProfile?: Profile;
  providers: Provider[];
  profiles: Profile[];
  onSave: (result: ProfileEditorResult) => Promise<void>;
  onCancel: () => void;
  startAddingModel?: boolean;
}

type Focus = 'name' | 'models' | 'assignments' | 'save';
type ModelTarget =
  | { kind: 'add' }
  | { kind: 'replace'; index: number }
  | { kind: 'default' }
  | { kind: 'claude'; role: ClaudeModelRole }
  | { kind: 'codex' };
type AssignmentRow =
  | { kind: 'default'; label: string }
  | { kind: 'claude'; role: ClaudeModelRole; label: string }
  | { kind: 'codex'; label: string };

const FOCUS_ORDER: Focus[] = ['name', 'models', 'assignments', 'save'];
const ASSIGNMENT_ROWS: AssignmentRow[] = [
  { kind: 'default', label: 'Default' },
  ...CLAUDE_MODEL_ROLES.map(
    (role): AssignmentRow => ({
      kind: 'claude',
      role,
      label: `Claude ${role}`,
    }),
  ),
  { kind: 'codex', label: 'Codex start default' },
];

interface DraftState {
  name: string;
  models: ProfileModel[];
  defaultModel: string | null;
  claude: ClaudeModelAssignments;
  codexDefault: string | undefined;
}

function initialDraft(mode: 'create' | 'edit', profile?: Profile): DraftState {
  if (mode === 'edit' && profile) {
    const normalized = normalizeProfileForEditing(profile);
    const claude: ClaudeModelAssignments = {};
    for (const role of CLAUDE_MODEL_ROLES) {
      const value = normalized.modelSettings.claude?.[role];
      if (value) claude[role] = value;
    }
    return {
      name: profile.name,
      models: normalized.models,
      defaultModel: normalized.modelSettings.defaultModel,
      claude,
      codexDefault: normalized.modelSettings.codex?.defaultModel,
    };
  }
  return {
    name: '',
    models: [],
    defaultModel: null,
    claude: {},
    codexDefault: undefined,
  };
}

function modelDisplay(model: ProfileModel | string): string {
  if (typeof model === 'string') return model;
  return model.label ? `${model.label} (${model.model})` : model.model;
}

function draftSignature(draft: DraftState): string {
  return JSON.stringify({
    name: draft.name,
    models: draft.models,
    defaultModel: draft.defaultModel,
    claude: CLAUDE_MODEL_ROLES.reduce<Record<string, string>>((acc, role) => {
      const value = draft.claude[role];
      if (value) acc[role] = value;
      return acc;
    }, {}),
    codexDefault: draft.codexDefault ?? null,
  });
}

export function ProfileEditor({
  mode,
  initialProfile,
  providers,
  profiles,
  onSave,
  onCancel,
  startAddingModel = false,
}: ProfileEditorProps): React.JSX.Element {
  const [initial] = useState<DraftState>(() => initialDraft(mode, initialProfile));
  const initialSignature = useRef(draftSignature(initial));
  const [editName, setEditName] = useState(initial.name);
  const [editModels, setEditModels] = useState<ProfileModel[]>(initial.models);
  const [defaultModel, setDefaultModel] = useState<string | null>(initial.defaultModel);
  const [claude, setClaude] = useState<ClaudeModelAssignments>(initial.claude);
  const [codexDefault, setCodexDefault] = useState<string | undefined>(initial.codexDefault);
  const [focus, setFocus] = useState<Focus>(startAddingModel ? 'models' : 'name');
  const [modelCursor, setModelCursor] = useState(
    startAddingModel ? initial.models.length : 0,
  );
  const [assignmentRowCursor, setAssignmentRowCursor] = useState(0);
  const [assignmentOptionCursor, setAssignmentOptionCursor] = useState(0);
  const [providerCursor, setProviderCursor] = useState(0);
  const [providerStage, setProviderStage] = useState(
    startAddingModel && initial.models.length === 0,
  );
  const [picker, setPicker] = useState<{
    target: ModelTarget;
    providerId: string;
  } | null>(
    startAddingModel && initial.models.length > 0
      ? { target: { kind: 'add' }, providerId: initial.models[0]!.providerId }
      : null,
  );
  const [modelSearch, setModelSearch] = useState('');
  const [pickerCursor, setPickerCursor] = useState(0);
  const [assignmentPicker, setAssignmentPicker] = useState<
    | { kind: 'default' }
    | { kind: 'claude'; role: ClaudeModelRole }
    | { kind: 'codex' }
    | null
  >(null);
  const [labelEditor, setLabelEditor] = useState<{ index: number; value: string } | null>(null);
  const [status, setStatus] = useState('');
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmEmptyModels, setConfirmEmptyModels] = useState(false);
  const { rows } = useTerminalSize();
  const compact = rows <= 27;
  const viewport = Math.max(2, Math.min(12, rows - (compact ? 16 : 21)));
  const pickerViewport = Math.max(2, Math.min(12, rows - 10));

  const currentDraft: DraftState = {
    name: editName,
    models: editModels,
    defaultModel,
    claude,
    codexDefault,
  };
  const dirty = draftSignature(currentDraft) !== initialSignature.current;
  const firstProviderId = editModels[0]?.providerId;
  const availableProviders = firstProviderId
    ? providers.filter((provider) => provider.id === firstProviderId)
    : providers;
  const pickerProvider = picker
    ? providers.find((provider) => provider.id === picker.providerId)
    : undefined;
  const filteredCatalog = pickerProvider
    ? pickerProvider.models.filter((model) =>
        model.name.toLowerCase().includes(modelSearch.trim().toLowerCase()),
      )
    : [];

  const cleanClaude = useCallback((input: ClaudeModelAssignments): ClaudeModelAssignments => {
    const result: ClaudeModelAssignments = {};
    for (const role of CLAUDE_MODEL_ROLES) {
      const value = input[role];
      if (value) result[role] = value;
    }
    return result;
  }, []);

  const setClaudeRole = useCallback(
    (role: ClaudeModelRole, value: string | undefined) => {
      setClaude((previous) => {
        const next: ClaudeModelAssignments = { ...previous };
        if (value) next[role] = value;
        else delete next[role];
        return next;
      });
    },
    [],
  );

  const openAddModel = useCallback(() => {
    setStatus('');
    if (editModels.length > 0) {
      setProviderStage(false);
      setPicker({ target: { kind: 'add' }, providerId: editModels[0]!.providerId });
      setModelSearch('');
      setPickerCursor(0);
      return;
    }
    setProviderCursor(0);
    setProviderStage(true);
  }, [editModels]);

  const openReplaceModel = useCallback(() => {
    if (modelCursor >= editModels.length) {
      setStatus('Select a model to replace.');
      return;
    }
    const target = editModels[modelCursor]!;
    setStatus('');
    setPicker({ target: { kind: 'replace', index: modelCursor }, providerId: target.providerId });
    setModelSearch('');
    setPickerCursor(0);
  }, [editModels, modelCursor]);

  const applyModelChoice = useCallback(
    (chosenModel: string) => {
      if (!picker) return;
      if (picker.target.kind === 'add') {
        if (editModels.some((model) => model.model === chosenModel)) {
          setStatus(`Model "${chosenModel}" is already in the profile.`);
          return;
        }
        const next = [
          ...editModels,
          { providerId: picker.providerId, model: chosenModel },
        ];
        setEditModels(next);
        if (!defaultModel || !next.some((model) => model.model === defaultModel)) {
          setDefaultModel(chosenModel);
        }
        setModelCursor(editModels.length);
        setFocus('models');
        setPicker(null);
        setModelSearch('');
        setStatus('');
        return;
      }
      if (picker.target.kind === 'replace') {
        const index = picker.target.index;
        const previous = editModels[index];
        if (!previous) {
          setPicker(null);
          return;
        }
        if (previous.model === chosenModel) {
          setPicker(null);
          setStatus('');
          return;
        }
        if (editModels.some((model, i) => i !== index && model.model === chosenModel)) {
          setStatus(`Model "${chosenModel}" is already in the profile.`);
          return;
        }
        setEditModels((models) =>
          models.map((model, i) =>
            i === index
              ? {
                  providerId: picker.providerId,
                  model: chosenModel,
                  ...(model.label ? { label: model.label } : {}),
                }
              : model,
          ),
        );
        if (defaultModel === previous.model) setDefaultModel(chosenModel);
        setClaude((previousClaude) => {
          const next: ClaudeModelAssignments = {};
          for (const role of CLAUDE_MODEL_ROLES) {
            const value = previousClaude[role];
            if (!value) continue;
            next[role] = value === previous.model ? chosenModel : value;
          }
          return next;
        });
        if (codexDefault === previous.model) setCodexDefault(chosenModel);
        setPicker(null);
        setModelSearch('');
        setModelCursor(index);
        setFocus('models');
        setStatus('');
      }
    },
    [claude, codexDefault, defaultModel, editModels, picker],
  );

  const removeSelectedModel = useCallback(() => {
    const target = editModels[modelCursor];
    if (!target) return;
    if (editModels.length === 1) {
      if (mode === 'edit') {
        setEditModels([]);
        setDefaultModel(null);
        setClaude({});
        setCodexDefault(undefined);
        setModelCursor(0);
        setStatus('');
        return;
      }
      setEditModels([]);
      setDefaultModel(null);
      setClaude({});
      setCodexDefault(undefined);
      setModelCursor(0);
      setStatus('');
      return;
    }
    const settings: ProfileModelSettings = {
      version: 1,
      defaultModel: defaultModel ?? target.model,
      ...(Object.keys(cleanClaude(claude)).length > 0 ? { claude: cleanClaude(claude) } : {}),
      ...(codexDefault ? { codex: { defaultModel: codexDefault } } : {}),
    };
    const labels = modelSettingsAssignmentLabels(settings, target.model);
    if (labels.length > 0) {
      setStatus(
        `Cannot remove "${target.model}": assigned to ${labels.join(', ')}. Reassign or clear these assignments first.`,
      );
      return;
    }
    const next = editModels.filter((_, index) => index !== modelCursor);
    setEditModels(next);
    if (!defaultModel || defaultModel === target.model) {
      setDefaultModel(next[0]?.model ?? null);
    }
    setModelCursor(Math.max(0, modelCursor - 1));
    setStatus('');
  }, [cleanClaude, claude, codexDefault, defaultModel, editModels, mode, modelCursor]);

  const assignmentOptions = useCallback(
    (
      pickerValue:
        | { kind: 'default' }
        | { kind: 'claude'; role: ClaudeModelRole }
        | { kind: 'codex' },
    ): Array<{ modelId?: string; label: string }> => {
      if (pickerValue.kind === 'default') {
        return editModels.map((model) => ({
          modelId: model.model,
          label: modelDisplay(model),
        }));
      }
      if (pickerValue.kind === 'claude') {
        const noneLabel =
          pickerValue.role === 'fable'
            ? '(unset — leave ANTHROPIC_DEFAULT_FABLE_MODEL unset)'
            : `(use default: ${defaultModel ?? 'none'})`;
        return [
          { label: noneLabel },
          ...editModels.map((model) => ({
            modelId: model.model,
            label: modelDisplay(model),
          })),
        ];
      }
      return [
        { label: `(use profile default: ${defaultModel ?? 'none'})` },
        ...editModels.map((model) => ({
          modelId: model.model,
          label: modelDisplay(model),
        })),
      ];
    },
    [defaultModel, editModels],
  );

  const openAssignment = useCallback(
    (row: AssignmentRow) => {
      if (row.kind === 'default' && editModels.length === 0) {
        setStatus('Add a model before choosing a default.');
        return;
      }
      const target =
        row.kind === 'claude'
          ? ({ kind: 'claude', role: row.role } as const)
          : ({ kind: row.kind } as const);
      const options = assignmentOptions(target);
      let initialIndex = 0;
      if (row.kind === 'default') {
        initialIndex = Math.max(
          0,
          editModels.findIndex((model) => model.model === defaultModel),
        );
      } else if (row.kind === 'claude') {
        const current = claude[row.role];
        initialIndex = current
          ? Math.max(1, options.findIndex((option) => option.modelId === current))
          : 0;
      } else {
        initialIndex = codexDefault
          ? Math.max(1, options.findIndex((option) => option.modelId === codexDefault))
          : 0;
      }
      setStatus('');
      setAssignmentOptionCursor(initialIndex);
      setAssignmentPicker(target);
    },
    [assignmentOptions, claude, codexDefault, defaultModel, editModels],
  );

  const applyAssignmentChoice = useCallback(
    (
      pickerValue:
        | { kind: 'default' }
        | { kind: 'claude'; role: ClaudeModelRole }
        | { kind: 'codex' },
      chosen: { modelId?: string } | undefined,
    ) => {
      if (!chosen) {
        setAssignmentPicker(null);
        return;
      }
      if (pickerValue.kind === 'default' && chosen.modelId) {
        setDefaultModel(chosen.modelId);
      } else if (pickerValue.kind === 'claude') {
        setClaudeRole(pickerValue.role, chosen.modelId);
      } else if (pickerValue.kind === 'codex') {
        setCodexDefault(chosen.modelId);
      }
      setAssignmentPicker(null);
      setFocus('assignments');
      setStatus('');
    },
    [setClaudeRole],
  );

  const buildSaveResult = useCallback((): ProfileEditorResult | null => {
    if (!defaultModel || !editModels.some((model) => model.model === defaultModel)) {
      setStatus('Choose a default model.');
      return null;
    }
    const cleanClaudeMap = cleanClaude(claude);
    const modelSettings: ProfileModelSettings = {
      version: 1,
      defaultModel,
      ...(Object.keys(cleanClaudeMap).length > 0 ? { claude: cleanClaudeMap } : {}),
      ...(codexDefault ? { codex: { defaultModel: codexDefault } } : {}),
    };
    return {
      name: editName.trim(),
      models: editModels.map((model) => ({ ...model })),
      modelSettings,
    };
  }, [cleanClaude, claude, codexDefault, defaultModel, editModels, editName]);

  const doSave = useCallback(async () => {
    if (savingRef.current) return;
    if (editModels.length === 0) {
      if (mode === 'edit') {
        setConfirmEmptyModels(true);
      } else {
        setStatus('Add at least one model.');
      }
      return;
    }
    const result = buildSaveResult();
    if (!result) return;
    try {
      validateProfile(
        {
          name: result.name,
          models: result.models,
          ...(result.modelSettings ? { modelSettings: result.modelSettings } : {}),
        },
        profiles,
        providers,
        initialProfile?.id,
      );
      savingRef.current = true;
      setSaving(true);
      setStatus('Saving...');
      await onSave(result);
      setStatus('Saved');
    } catch (err) {
      setStatus(`Error: ${String(err)}`);
      if (/name/i.test(String(err))) setFocus('name');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [buildSaveResult, editModels.length, initialProfile?.id, mode, onSave, profiles, providers]);

  useKeyInput((input, key) => {
    if (savingRef.current || confirmDiscard) return;

    if (confirmEmptyModels) {
      const lower = input.toLowerCase();
      if (key.return || lower === 'y') {
        setConfirmEmptyModels(false);
        savingRef.current = true;
        setSaving(true);
        setStatus('Deleting...');
        Promise.resolve()
          .then(() =>
            onSave({
              name: editName.trim(),
              models: [],
              _deleteProfile: true,
            }),
          )
          .catch((err) => {
            setStatus(`Error: ${String(err)}`);
            setConfirmEmptyModels(true);
          })
          .finally(() => {
            savingRef.current = false;
            setSaving(false);
          });
        return;
      }
      if (lower === 'n' || key.escape) setConfirmEmptyModels(false);
      return;
    }

    if (labelEditor) {
      if (key.escape) {
        setLabelEditor(null);
        setStatus('');
        return;
      }
      if (key.return) {
        const trimmed = labelEditor.value.trim();
        setEditModels((models) =>
          models.map((model, index) =>
            index === labelEditor.index
              ? {
                  providerId: model.providerId,
                  model: model.model,
                  ...(trimmed ? { label: trimmed } : {}),
                }
              : model,
          ),
        );
        setLabelEditor(null);
        setStatus('');
      }
      return;
    }

    if (providerStage) {
      if (key.escape) {
        setProviderStage(false);
        return;
      }
      if (key.upArrow) {
        setProviderCursor((index) => Math.max(0, index - 1));
        return;
      }
      if (key.downArrow) {
        setProviderCursor((index) => Math.min(availableProviders.length - 1, index + 1));
        return;
      }
      if (key.return && availableProviders[providerCursor]) {
        setPicker({
          target: { kind: 'add' },
          providerId: availableProviders[providerCursor]!.id,
        });
        setModelSearch('');
        setPickerCursor(0);
        setProviderStage(false);
      }
      return;
    }

    if (picker) {
      const total = filteredCatalog.length + 1;
      if (key.escape) {
        setPicker(null);
        if (editModels.length === 0 && picker.target.kind === 'add') {
          setProviderStage(true);
        }
        setStatus('');
        return;
      }
      if (key.upArrow) {
        setPickerCursor((index) => Math.max(0, index - 1));
        return;
      }
      if (key.downArrow) {
        setPickerCursor((index) => Math.min(total - 1, index + 1));
        return;
      }
      if (key.return) {
        const chosen =
          pickerCursor < filteredCatalog.length
            ? filteredCatalog[pickerCursor]?.name
            : modelSearch.trim();
        if (!chosen) {
          setStatus('Enter or choose a model ID.');
          return;
        }
        applyModelChoice(chosen);
      }
      return;
    }

    if (assignmentPicker) {
      const options = assignmentOptions(assignmentPicker);
      if (key.escape) {
        setAssignmentPicker(null);
        setStatus('');
        return;
      }
      if (key.upArrow) {
        setAssignmentOptionCursor((index) => Math.max(0, index - 1));
        return;
      }
      if (key.downArrow) {
        setAssignmentOptionCursor((index) => Math.min(options.length - 1, index + 1));
        return;
      }
      if (key.return) {
        applyAssignmentChoice(assignmentPicker, options[assignmentOptionCursor]);
      }
      return;
    }

    if (key.escape) {
      if (dirty) setConfirmDiscard(true);
      else onCancel();
      return;
    }
    if (key.tab) {
      const currentIndex = FOCUS_ORDER.indexOf(focus);
      const step = key.shift ? -1 : 1;
      const nextFocus =
        FOCUS_ORDER[(currentIndex + step + FOCUS_ORDER.length) % FOCUS_ORDER.length]!;
      setFocus(nextFocus);
      setStatus('');
      return;
    }
    if (input === 's' && focus !== 'name') {
      if (focus === 'save') {
        void doSave();
        return;
      }
      setFocus('save');
      return;
    }
    if (key.return && focus === 'save') {
      void doSave();
      return;
    }

    if (focus === 'name') {
      if (key.return) {
        setFocus('models');
        setStatus('');
      }
      return;
    }

    if (focus === 'models') {
      const total = editModels.length + 1;
      if (key.pageDown) {
        setModelCursor((index) => Math.min(total - 1, index + viewport));
        return;
      }
      if (key.pageUp) {
        setModelCursor((index) => Math.max(0, index - viewport));
        return;
      }
      if (key.upArrow && !key.shift) {
        setModelCursor((index) => Math.max(0, index - 1));
        return;
      }
      if (key.downArrow && !key.shift) {
        setModelCursor((index) => Math.min(total - 1, index + 1));
        return;
      }
      if (key.shift && key.upArrow && modelCursor > 0 && modelCursor < editModels.length) {
        setEditModels((models) => {
          const next = [...models];
          [next[modelCursor - 1], next[modelCursor]] = [
            next[modelCursor]!,
            next[modelCursor - 1]!,
          ];
          return next;
        });
        setModelCursor((index) => index - 1);
        return;
      }
      if (
        key.shift &&
        key.downArrow &&
        modelCursor < editModels.length - 1
      ) {
        setEditModels((models) => {
          const next = [...models];
          [next[modelCursor], next[modelCursor + 1]] = [
            next[modelCursor + 1]!,
            next[modelCursor]!,
          ];
          return next;
        });
        setModelCursor((index) => index + 1);
        return;
      }
      if (input === 'a') {
        openAddModel();
        return;
      }
      if (input === 'r') {
        openReplaceModel();
        return;
      }
      if (input === 'l' && modelCursor < editModels.length) {
        const model = editModels[modelCursor]!;
        setLabelEditor({ index: modelCursor, value: model.label ?? '' });
        setStatus('');
        return;
      }
      if (input === 'd') {
        removeSelectedModel();
        return;
      }
      if (key.return && modelCursor === editModels.length) {
        openAddModel();
      }
      return;
    }

    if (focus === 'assignments') {
      if (key.upArrow) {
        setAssignmentRowCursor((index) => Math.max(0, index - 1));
        return;
      }
      if (key.downArrow) {
        setAssignmentRowCursor((index) => Math.min(ASSIGNMENT_ROWS.length - 1, index + 1));
        return;
      }
      if (key.return) {
        const row = ASSIGNMENT_ROWS[assignmentRowCursor];
        if (row) openAssignment(row);
      }
    }
  });

  if (confirmDiscard) {
    return <DiscardChanges onKeep={() => setConfirmDiscard(false)} onDiscard={onCancel} />;
  }

  if (confirmEmptyModels) {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold color="yellow">
          ⚠ Profile has no models
        </Text>
        <Box marginTop={1}>
          <Text dimColor>Cannot save profile without at least one model.</Text>
        </Box>
        <Box marginTop={1}>
          <Text>Delete this profile permanently? y/Enter: confirm | n/Esc: cancel</Text>
        </Box>
        {status && (
          <Box marginTop={1}>
            <Text color="yellow">{status}</Text>
          </Box>
        )}
      </Box>
    );
  }

  const title = mode === 'create' ? 'Add Profile' : 'Edit Profile';

  if (labelEditor) {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>{title} — Model label</Text>
        <Text dimColor>Enter: save | Esc: cancel | Leave empty to clear the label</Text>
        <Text>
          Model: <Text color="cyan">{editModels[labelEditor.index]?.model}</Text>
        </Text>
        <Box>
          <Text>Label: </Text>
          <TextInput
            value={labelEditor.value}
            onChange={(value) =>
              setLabelEditor((current) =>
                current ? { ...current, value: sanitizeFieldValue(value) } : current,
              )
            }
            focus
            showCursor
            placeholder="optional display label"
          />
        </Box>
      </Box>
    );
  }

  if (providerStage) {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>{title} — Select provider</Text>
        <Text dimColor>↑↓: navigate | Enter: select | Esc: back</Text>
        <SelectList
          items={availableProviders}
          selected={providerCursor}
          title="Select provider:"
          renderItem={(provider, _index, isSelected) => (
            <Text color={isSelected ? 'green' : undefined}>
              {isSelected ? '▶ ' : '  '}
              {provider.name} ({provider.type}, {provider.models.length} models)
            </Text>
          )}
        />
        {status && <Text color="yellow">{status}</Text>}
      </Box>
    );
  }

  if (picker && pickerProvider) {
    const total = filteredCatalog.length + 1;
    const start = Math.max(
      0,
      Math.min(pickerCursor - Math.floor(pickerViewport / 2), total - pickerViewport),
    );
    const end = Math.min(total, start + pickerViewport);
    const action = picker.target.kind === 'replace' ? 'Replace model' : 'Add model';
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>
          {title} — {action}
        </Text>
        <Text dimColor>
          Type to search existing models | ↑↓: navigate | Enter: choose or use manual ID | Esc: back
        </Text>
        <Text>
          Provider: <Text color="cyan">{pickerProvider.name}</Text>
        </Text>
        <Box>
          <Text>Search / model ID: </Text>
          <TextInput
            value={modelSearch}
            onChange={(value) => {
              setModelSearch(sanitizeFieldValue(value));
              setPickerCursor(0);
            }}
            focus={!saving}
            showCursor
            placeholder="model-id or filter"
          />
        </Box>
        <Box flexDirection="column" marginTop={1}>
          {start > 0 && <Text dimColor> ↑ {start} more</Text>}
          {filteredCatalog.slice(start, Math.min(end, filteredCatalog.length)).map((model, rel) => {
            const index = start + rel;
            const selected = index === pickerCursor;
            return (
              <Text key={model.name} color={selected ? 'green' : undefined} wrap="truncate-end">
                {selected ? '▶ ' : '  '}
                <Text color="gray">{capabilityMarker(model.capabilities)} </Text>
                {model.name}
              </Text>
            );
          })}
          {pickerCursor >= filteredCatalog.length && (
            <Text color="green">
              ▶ [manual ID]: {modelSearch.trim() || 'type a model ID'}
            </Text>
          )}
          {pickerCursor < filteredCatalog.length && (
            <Text dimColor>[manual ID]: {modelSearch.trim() || 'type a model ID'}</Text>
          )}
          {end < total && <Text dimColor> ↓ {total - end} more</Text>}
        </Box>
        {status && <Text color="yellow">{status}</Text>}
      </Box>
    );
  }

  if (assignmentPicker) {
    const options = assignmentOptions(assignmentPicker);
    const optionLabel =
      assignmentPicker.kind === 'default'
        ? 'default'
        : assignmentPicker.kind === 'claude'
          ? `Claude ${assignmentPicker.role}`
          : 'Codex start default';
    const start = Math.max(
      0,
      Math.min(assignmentOptionCursor - Math.floor(pickerViewport / 2), options.length - pickerViewport),
    );
    const end = Math.min(options.length, start + pickerViewport);
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold>
          {title} — Assign {optionLabel}
        </Text>
        <Text dimColor>↑↓: navigate | Enter: confirm | Esc: back</Text>
        <Box flexDirection="column" marginTop={1}>
          {start > 0 && <Text dimColor> ↑ {start} more</Text>}
          {options.slice(start, end).map((option, rel) => {
            const index = start + rel;
            return (
              <Text key={`${option.modelId ?? 'none'}-${index}`} color={index === assignmentOptionCursor ? 'green' : undefined}>
                {index === assignmentOptionCursor ? '▶ ' : '  '}
                {option.label}
              </Text>
            );
          })}
          {end < options.length && <Text dimColor> ↓ {options.length - end} more</Text>}
        </Box>
        {assignmentPicker.kind === 'claude' && (
          <Text dimColor>
            Unassigned haiku/sonnet/opus use the profile default; unassigned Fable stays unset.
          </Text>
        )}
        {status && <Text color="yellow">{status}</Text>}
      </Box>
    );
  }

  const settingsForDisplay: ProfileModelSettings = {
    version: 1,
    defaultModel: defaultModel ?? '',
    ...(Object.keys(cleanClaude(claude)).length > 0 ? { claude: cleanClaude(claude) } : {}),
    ...(codexDefault ? { codex: { defaultModel: codexDefault } } : {}),
  };
  const assignmentValue = (row: AssignmentRow): string => {
    if (row.kind === 'default') return defaultModel ?? '(none)';
    if (row.kind === 'claude') {
      const value = claude[row.role];
      if (value) return value;
      return row.role === 'fable'
        ? '(unset)'
        : `(default: ${defaultModel ?? 'none'})`;
    }
    return codexDefault
      ? `${codexDefault}${codexDefault === defaultModel ? ' (profile default)' : ''}`
      : `(profile default: ${defaultModel ?? 'none'})`;
  };
  const visibleAssignmentStart = Math.max(
    0,
    Math.min(assignmentRowCursor - 2, ASSIGNMENT_ROWS.length - 6),
  );
  const visibleAssignmentRows =
    compact && focus !== 'assignments'
      ? []
      : ASSIGNMENT_ROWS.slice(visibleAssignmentStart, visibleAssignmentStart + 6);

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>{title}</Text>
      <Text dimColor wrap="truncate-end">
        Tab: navigate (now: {focus}) | Esc: cancel | Name: {editName || '(empty)'}
      </Text>
      <Box>
        <Text color={focus === 'name' ? 'green' : undefined}>
          {focus === 'name' ? '▶ ' : '  '}Name:{' '}
        </Text>
        <TextInput
          value={editName}
          onChange={(value) => setEditName(sanitizeFieldValue(value))}
          focus={focus === 'name' && !saving}
          showCursor={focus === 'name'}
        />
      </Box>
      <Text bold wrap="truncate-end">Default: {defaultModel ?? '(none)'} · edit in Assignments</Text>
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor wrap="truncate-end">
          Models ({editModels.length}) — ↑↓ select | a add | r replace | l label | d remove |
          Shift+↑↓ reorder | Enter on [+]:
        </Text>
        {(!compact || focus !== 'assignments') && (() => {
          const anchor = Math.min(modelCursor, Math.max(0, editModels.length - 1));
          const start = Math.max(
            0,
            Math.min(anchor - Math.floor(viewport / 2), editModels.length - viewport),
          );
          const end = Math.min(editModels.length, start + viewport);
          return (
            <>
              {start > 0 && <Text dimColor> ↑ {start} more</Text>}
              {editModels.slice(start, end).map((model, rel) => {
                const index = start + rel;
                const provider = providers.find((item) => item.id === model.providerId);
                const focused = focus === 'models' && index === modelCursor;
                const badges =
                  defaultModel !== null
                    ? modelSettingsAssignmentLabels(settingsForDisplay, model.model)
                    : [];
                return (
                  <Text key={`${model.providerId}-${model.model}`} color={focused ? 'green' : undefined} wrap="truncate-end">
                    {focused ? '▶ ' : '  '}
                    {modelDisplay(model)}
                    {badges.length > 0 ? ` [${badges.join(', ')}]` : ''} (provider:{' '}
                    {provider?.name ?? model.providerId.slice(0, 8) + '...'})
                  </Text>
                );
              })}
              {end < editModels.length && <Text dimColor> ↓ {editModels.length - end} more</Text>}
            </>
          );
        })()}
        <Text
          color={
            focus === 'models' && modelCursor === editModels.length ? 'green' : 'cyan'
          }
          dimColor={!(focus === 'models' && modelCursor === editModels.length)}
        >
          {focus === 'models' && modelCursor === editModels.length ? '▶ ' : '  '}[+ add
          model]
        </Text>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>
          Assignments — {compact && focus !== 'assignments'
            ? 'Tab to edit default and agent-specific assignments'
            : `${focus === 'assignments' ? '↑↓ select | Enter edit | ' : ''}default / Claude roles / Codex start`}
        </Text>
        {visibleAssignmentRows.map((row, rel) => {
          const index = visibleAssignmentStart + rel;
          const focused = focus === 'assignments' && index === assignmentRowCursor;
          return (
            <Text key={row.label} color={focused ? 'green' : undefined} wrap="truncate-end">
              {focused ? '▶ ' : '  '}
              {row.label}: {assignmentValue(row)}
            </Text>
          );
        })}
      </Box>
      {modelCatalogWarnings(editModels, providers).slice(0, 1).map(warning => <Text key={warning} color="yellow" wrap="truncate-end">Warning: {warning}</Text>)}
      <Box marginTop={1}>
        <Text color="cyan" bold={focus === 'save'}>
          {focus === 'save' ? '▶ ' : '  '}[S] Save Profile
        </Text>
      </Box>
      {status && <Text color="yellow">{status}</Text>}
    </Box>
  );
}
