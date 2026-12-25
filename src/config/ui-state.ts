/**
 * Small, non-critical UI state that should survive an agent launch.
 *
 * Kept separate from `~/.agento/config.json`: this file is a convenience cache
 * (last profile/agent/mode/scope, bounded workspace history/pins and a
 * versioned confirmation digest) and may be deleted at any time without losing
 * providers or profiles. Reads are intentionally tolerant — a corrupt cache
 * must never stop the TUI from opening.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeJsonAtomic } from './atomic-write.js';
import { withFileLock } from './file-lock.js';
import {
  AgentIdSchema,
  LaunchModeSchema,
  LaunchScopeSchema,
  type AgentId,
  type LaunchMode,
  type LaunchScope,
} from './schema.js';
import { canonicalWorkspace } from './workspace.js';

export interface LastLaunch {
  profileId: string;
  agentId: AgentId;
  mode: LaunchMode;
  scope: LaunchScope;
}

/** Versioned, non-secret public metadata of a reviewed launch (never credentials/config). */
export interface LaunchMetadata {
  workspace: string;
  profileId: string;
  profileName: string;
  agentId: AgentId;
  agentLabel: string;
  model: string;
  providerName: string;
  mode: LaunchMode;
  scope: LaunchScope;
  cwd: string;
  envOnly: boolean;
  files: Array<{ path: string; action: 'create' | 'update' }>;
  envKeys: string[];
  mergeEnabled: boolean;
}

export interface ConfirmedLaunch {
  version: 1;
  fingerprint: string;
  metadata?: LaunchMetadata;
}

export interface NamedPin extends LastLaunch { name?: string }

export interface WorkspaceLaunchEntry {
  workspace: string;
  recent: LastLaunch[];
  pins: NamedPin[];
  preferred?: LastLaunch;
  confirmed?: ConfirmedLaunch;
}

export interface WorkspaceLaunchHistory {
  version: 1;
  entries: WorkspaceLaunchEntry[];
}

export interface UiState {
  lastLaunch?: LastLaunch;
  confirmedLaunch?: ConfirmedLaunch;
  workspaceHistory?: WorkspaceLaunchHistory;
}

export const MAX_WORKSPACES = 20;
export const MAX_RECENT_PER_WORKSPACE = 8;
export const MAX_PINS_PER_WORKSPACE = 3;
const MAX_FILES = 64;
const MAX_ENV_KEYS = 128;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 4096;
const MAX_LABEL_LENGTH = 512;
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;

function uiStatePath(): string {
  return join(homedir(), '.agento', 'ui-state.json');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) return undefined;
  return value;
}

function parseLaunchRef(raw: unknown): LastLaunch | undefined {
  if (!isRecord(raw)) return undefined;
  const profileId = boundedString(raw.profileId, MAX_ID_LENGTH);
  const agent = AgentIdSchema.safeParse(raw.agentId);
  const mode = LaunchModeSchema.safeParse(raw.mode);
  const scope = LaunchScopeSchema.safeParse(raw.scope);
  if (!profileId || !agent.success || !mode.success || !scope.success) return undefined;
  return {
    profileId,
    agentId: agent.data,
    mode: mode.data,
    scope: scope.data,
  };
}

function parseLaunchRefs(raw: unknown, limit: number, equal = sameRef): LastLaunch[] {
  if (!Array.isArray(raw)) return [];
  const result: LastLaunch[] = [];
  for (const item of raw) {
    if (result.length >= limit) break;
    const parsed = parseLaunchRef(item);
    if (!parsed) continue;
    if (result.some((existing) => equal(existing, parsed))) continue;
    result.push(parsed);
  }
  return result;
}

function parseLaunchMetadata(raw: unknown): LaunchMetadata | undefined {
  if (!isRecord(raw)) return undefined;
  const workspace = boundedString(raw.workspace, MAX_PATH_LENGTH);
  const profileId = boundedString(raw.profileId, MAX_ID_LENGTH);
  const profileName = boundedString(raw.profileName, MAX_LABEL_LENGTH);
  const agent = AgentIdSchema.safeParse(raw.agentId);
  const agentLabel = boundedString(raw.agentLabel, MAX_LABEL_LENGTH);
  const model = boundedString(raw.model, MAX_LABEL_LENGTH);
  const providerName = boundedString(raw.providerName, MAX_LABEL_LENGTH);
  const mode = LaunchModeSchema.safeParse(raw.mode);
  const scope = LaunchScopeSchema.safeParse(raw.scope);
  const cwd = boundedString(raw.cwd, MAX_PATH_LENGTH);
  if (
    !workspace ||
    !profileId ||
    !profileName ||
    !agent.success ||
    !agentLabel ||
    !model ||
    !providerName ||
    !mode.success ||
    !scope.success ||
    !cwd ||
    typeof raw.envOnly !== 'boolean' ||
    typeof raw.mergeEnabled !== 'boolean' ||
    !Array.isArray(raw.files) ||
    !Array.isArray(raw.envKeys)
  ) {
    return undefined;
  }
  const files: LaunchMetadata['files'] = [];
  for (const file of raw.files) {
    if (files.length >= MAX_FILES) break;
    if (!isRecord(file)) continue;
    const path = boundedString(file.path, MAX_PATH_LENGTH);
    const action = file.action === 'create' || file.action === 'update' ? file.action : undefined;
    if (path && action) files.push({ path, action });
  }
  const envKeys: string[] = [];
  for (const key of raw.envKeys) {
    if (envKeys.length >= MAX_ENV_KEYS) break;
    const parsed = boundedString(key, MAX_ID_LENGTH);
    if (parsed) envKeys.push(parsed);
  }
  return {
    workspace,
    profileId,
    profileName,
    agentId: agent.data,
    agentLabel,
    model,
    providerName,
    mode: mode.data,
    scope: scope.data,
    cwd,
    envOnly: raw.envOnly,
    files,
    envKeys,
    mergeEnabled: raw.mergeEnabled,
  };
}

function parseConfirmedLaunch(raw: unknown): ConfirmedLaunch | undefined {
  if (!isRecord(raw) || raw.version !== 1) return undefined;
  if (typeof raw.fingerprint !== 'string' || !FINGERPRINT_PATTERN.test(raw.fingerprint)) {
    return undefined;
  }
  const metadata = parseLaunchMetadata(raw.metadata);
  return {
    version: 1,
    fingerprint: raw.fingerprint,
    ...(metadata ? { metadata } : {}),
  };
}

function parseWorkspaceHistory(raw: unknown): WorkspaceLaunchHistory | undefined {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.entries)) return undefined;
  const entries: WorkspaceLaunchEntry[] = [];
  for (const rawEntry of raw.entries) {
    if (entries.length >= MAX_WORKSPACES) break;
    if (!isRecord(rawEntry)) continue;
    const workspace = boundedString(rawEntry.workspace, MAX_PATH_LENGTH);
    if (!workspace || entries.some((entry) => entry.workspace === workspace)) continue;
    const recent = parseLaunchRefs(rawEntry.recent, MAX_RECENT_PER_WORKSPACE);
    const pins = parseLaunchRefs(rawEntry.pins, MAX_PINS_PER_WORKSPACE, sameCombination).map(ref => {
      const original = (rawEntry.pins as unknown[]).find(item => {
        const parsed = parseLaunchRef(item);
        return parsed && sameCombination(parsed, ref);
      });
      const name = isRecord(original) && typeof original.name === 'string' ? normalizePinName(original.name) : undefined;
      return { ...ref, ...(name ? { name } : {}) };
    });
    const preferred = parseLaunchRef(rawEntry.preferred);
    const confirmed = parseConfirmedLaunch(rawEntry.confirmed);
    if (recent.length === 0 && pins.length === 0 && !confirmed && !preferred) continue;
    entries.push({
      workspace,
      recent,
      pins,
      ...(preferred ? { preferred } : {}),
      ...(confirmed ? { confirmed } : {}),
    });
  }
  if (entries.length === 0) return undefined;
  return { version: 1, entries };
}

/** Parses untrusted JSON into a {@link UiState}, dropping anything unknown. */
export function parseUiState(raw: unknown): UiState {
  if (!isRecord(raw)) return {};
  const lastLaunch = parseLaunchRef(raw.lastLaunch);
  const confirmedLaunch = parseConfirmedLaunch(raw.confirmedLaunch);
  const workspaceHistory = parseWorkspaceHistory(raw.workspaceHistory);
  return {
    ...(lastLaunch ? { lastLaunch } : {}),
    ...(confirmedLaunch ? { confirmedLaunch } : {}),
    ...(workspaceHistory ? { workspaceHistory } : {}),
  };
}

/** Reads the UI cache; a missing or malformed file is an empty state, not an error. */
export async function readUiState(): Promise<UiState> {
  const path = uiStatePath();
  if (!existsSync(path)) return {};
  try {
    return parseUiState(JSON.parse(await readFile(path, 'utf-8')) as unknown);
  } catch {
    return {};
  }
}

async function writeUiState(state: UiState): Promise<void> {
  await mkdir(join(homedir(), '.agento'), { recursive: true, mode: 0o700 });
  await writeJsonAtomic(uiStatePath(), parseUiState(state));
}

function sameRef(a: LastLaunch, b: LastLaunch): boolean {
  return (
    a.profileId === b.profileId &&
    a.agentId === b.agentId &&
    a.mode === b.mode &&
    a.scope === b.scope
  );
}

function sameCombination(a: LastLaunch, b: LastLaunch): boolean {
  return a.profileId === b.profileId && a.agentId === b.agentId;
}

export function normalizePinName(value: string): string | undefined {
  // eslint-disable-next-line no-control-regex -- do not accept names with terminal controls
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return undefined;
  const name = value.trim().toLowerCase();
  return name.length <= 64 && /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name) ? name : undefined;
}

function boundedWorkspaces(entries: WorkspaceLaunchEntry[]): WorkspaceLaunchEntry[] {
  const protectedEntries = entries.filter(entry => entry.preferred || entry.pins.some(pin => pin.name));
  const others = entries.filter(entry => !protectedEntries.includes(entry));
  return [...protectedEntries, ...others.slice(0, Math.max(0, MAX_WORKSPACES - protectedEntries.length))];
}

export function getWorkspaceEntry(
  state: UiState,
  workspace: string,
): WorkspaceLaunchEntry | undefined {
  return state.workspaceHistory?.entries.find((entry) => entry.workspace === workspace);
}

export function previousConfirmationForWorkspace(
  state: UiState,
  workspace: string,
): ConfirmedLaunch | undefined {
  return getWorkspaceEntry(state, workspace)?.confirmed ?? state.confirmedLaunch;
}

export interface WriteLastLaunchOptions {
  cwd?: string;
  metadata?: LaunchMetadata;
}

/**
 * Records a successfully prepared launch, preserving other UI state.
 *
 * Passing `options` also updates the bounded workspace history for the
 * canonical workspace. Confirmation metadata is public, non-secret launch
 * metadata only; credentials and generated configs never enter this file.
 */
export async function writeLastLaunch(
  lastLaunch: LastLaunch,
  fingerprint?: string,
  options?: WriteLastLaunchOptions,
): Promise<void> {
  return withFileLock(uiStatePath(), async () => {
    const current = await readUiState();
    const metadata = options?.metadata;
    const confirmed: ConfirmedLaunch | undefined = fingerprint
      ? {
          version: 1,
          fingerprint,
          ...(metadata ? { metadata } : {}),
        }
      : current.confirmedLaunch;
    let next: UiState = {
      ...current,
      lastLaunch,
      ...(fingerprint ? { confirmedLaunch: confirmed } : {}),
    };

    if (options && (metadata || options.cwd)) {
      const cwd = options.cwd ?? metadata?.cwd ?? process.cwd();
      const workspace = metadata?.workspace ?? canonicalWorkspace(cwd);
      const existing = getWorkspaceEntry(current, workspace);
      const recent = [
        lastLaunch,
        ...(existing?.recent ?? []).filter((item) => !sameRef(item, lastLaunch)),
      ].slice(0, MAX_RECENT_PER_WORKSPACE);
      const workspaceConfirmed = fingerprint
        ? {
            version: 1 as const,
            fingerprint,
            ...(metadata ? { metadata } : {}),
          }
        : existing?.confirmed;
      const entry: WorkspaceLaunchEntry = {
        workspace,
        recent,
        pins: existing?.pins ?? [],
        ...(existing?.preferred ? { preferred: existing.preferred } : {}),
        ...(workspaceConfirmed ? { confirmed: workspaceConfirmed } : {}),
      };
      const entries = boundedWorkspaces([entry, ...(current.workspaceHistory?.entries ?? []).filter(item => item.workspace !== workspace)]);
      next = {
        ...next,
        workspaceHistory: { version: 1, entries },
      };
    }

    await writeUiState(next);
  });
}

/** Pins or unpins an agent+profile launch combination for a workspace. */
export async function setWorkspacePin(
  cwd: string,
  launch: LastLaunch,
  pinned: boolean,
): Promise<UiState> {
  return withFileLock(uiStatePath(), async () => {
    const current = await readUiState();
    const workspace = canonicalWorkspace(cwd);
    const entries = current.workspaceHistory?.entries ?? [];
    const existing = entries.find((entry) => entry.workspace === workspace);
    const base: WorkspaceLaunchEntry = existing ?? { workspace, recent: [], pins: [] };
    const previous = base.pins.find(item => sameCombination(item, launch));
    if (previous?.name && pinned && !sameRef(previous,launch)) throw new Error('Remove the name before replacing its launch parameters.');
    if (previous?.name && !pinned) throw new Error('Remove the launch name before unpinning.');
    const pins = pinned
      ? [{ ...launch, ...(previous?.name ? { name: previous.name } : {}) }, ...base.pins.filter(item => !sameCombination(item, launch))]
      : base.pins.filter(item => !sameCombination(item, launch));
    if (pins.length > MAX_PINS_PER_WORKSPACE) {
      const removable = pins.map((pin, index) => ({ pin, index })).reverse().find(({ pin, index }) => index > 0 && !pin.name && !(base.preferred && sameRef(base.preferred, pin)));
      if (!removable) throw new Error('All pins are named. Remove a name or unpin explicitly first.');
      pins.splice(removable.index, 1);
    }
    const changed: WorkspaceLaunchEntry = { ...base, pins };
    if (base.preferred && !pins.some(pin => sameRef(pin, base.preferred!))) delete changed.preferred;
    const hasData =
      changed.recent.length > 0 || changed.pins.length > 0 || Boolean(changed.confirmed);
    const nextEntries = existing
      ? entries.map((entry) => (entry.workspace === workspace ? changed : entry))
      : hasData
        ? boundedWorkspaces([changed, ...entries])
        : entries;
    if (pinned && !nextEntries.some(entry => entry.workspace === workspace)) throw new Error('Workspace cache is full of named launches. Remove an existing name first.');
    const next: UiState = {
      ...current,
      ...(nextEntries.length > 0 ? { workspaceHistory: { version: 1, entries: nextEntries } } : {}),
    };
    await writeUiState(next);
    return parseUiState(next);
  });
}

/** Rename only the selected pin; stale UI edits cannot replace the current name. */
export async function nameWorkspacePin(cwd: string, ref: LastLaunch, oldName: string | undefined, value: string | undefined): Promise<void> {
  await withFileLock(uiStatePath(), async () => {
    const state = await readUiState();
    const entry = getWorkspaceEntry(state, canonicalWorkspace(cwd));
    const pin = entry?.pins.find(item => sameRef(item, ref));
    if (!entry || !pin || pin.name !== oldName) throw new Error('Pin changed. Reopen the menu.');
    const name = value === undefined ? undefined : normalizePinName(value);
    if (value !== undefined && !name) throw new Error('Use 1–64 letters, digits, dots, underscores or hyphens, starting with a letter, digit or underscore.');
    if (name && entry.pins.some(item => item !== pin && item.name === name)) throw new Error('Launch name already exists in this workspace.');
    if (name) pin.name = name;
    else delete pin.name;
    await writeUiState(state);
  });
}

export async function setWorkspacePreference(cwd: string, ref?: LastLaunch): Promise<void> {
  await withFileLock(uiStatePath(), async () => {
    const state = await readUiState();
    const entry = getWorkspaceEntry(state, canonicalWorkspace(cwd));
    if (!entry) return;
    if (ref) {
      const pin = entry.pins.find(pin => sameRef(pin, ref));
      if (!pin) throw new Error('Pin no longer exists. Select a current pin.');
      entry.preferred = parseLaunchRef(pin);
    } else delete entry.preferred;
    await writeUiState(state);
  });
}
