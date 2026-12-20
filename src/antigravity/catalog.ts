import { spawnCommand } from '../platform/spawn.js';
import { setEnvCI } from '../platform/env.js';
import {
  AGY_MODEL_ID_MAX_LENGTH,
  buildAgyEnv,
  validateAgyModelId,
} from './launcher.js';

export interface AgyModel {
  id: string;
  label?: string;
}

export type AgyCatalogFailureReason = 'not-installed' | 'timeout' | 'failed' | 'aborted';

export type AgyCatalogResult =
  | { ok: true; models: AgyModel[] }
  | { ok: false; models: AgyModel[]; reason: AgyCatalogFailureReason };

export const DEFAULT_AGY_CATALOG_TIMEOUT_MS = 5_000;
const MAX_CATALOG_OUTPUT_BYTES = 1024 * 1024;
const MAX_MODELS = 100;
const MAX_LABEL_LENGTH = 120;
// eslint-disable-next-line no-control-regex -- strips ANSI escape sequences from CLI output.
const ANSI_ESCAPE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g;
// eslint-disable-next-line no-control-regex -- rejects control characters in CLI output
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;
const ID_LIKE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const BULLET_PREFIX = /^\s*(?:[-*•>]|\d+[.)])\s+/;

export const AGY_CATALOG_FAILURE_NOTE =
  'Could not read the agy model catalog. Check that agy is installed and signed in (`agy login`), or use Agent default / enter a model ID manually.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripFormatting(raw: string): string {
  return raw
    .replace(ANSI_ESCAPE, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[│┃┆┇┊┋║]/g, '|')
    .replace(/[─━┄┅┈┉═]/g, '-');
}

function cleanLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-–—:|•*]\s*/, '')
    .replace(/\s*\((?:default|current)\)\s*$/i, '')
    .trim();
  if (!value || value.length > MAX_LABEL_LENGTH) return undefined;
  if (CONTROL_CHARS.test(value) || value.includes('@')) return undefined;
  return value;
}

function canonicalId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim().replace(/^["'`]+|["'`,;]+$/g, '');
  if (!value || value.includes('@')) return undefined;
  try {
    const validated = validateAgyModelId(value);
    if (validated.length > AGY_MODEL_ID_MAX_LENGTH) return undefined;
    return validated;
  } catch {
    return undefined;
  }
}

function modelFromJson(value: unknown): AgyModel | undefined {
  if (typeof value === 'string') {
    const id = canonicalId(value);
    return id ? { id } : undefined;
  }
  if (!isRecord(value)) return undefined;

  const idKeys = ['id', 'model', 'modelId', 'model_id', 'value', 'slug', 'name'];
  let id: string | undefined;
  for (const key of idKeys) {
    id = canonicalId(value[key]);
    if (id) break;
  }
  if (!id) return undefined;

  const labelKeys = ['label', 'displayName', 'display_name', 'title', 'name'];
  let label: string | undefined;
  for (const key of labelKeys) {
    label = cleanLabel(value[key]);
    if (label) break;
  }
  if (label === id) label = undefined;
  return { id, ...(label ? { label } : {}) };
}

function collectJsonEntries(root: unknown): unknown[] {
  if (Array.isArray(root)) return root;
  if (!isRecord(root)) return [];
  for (const key of ['models', 'data', 'items', 'availableModels', 'available_models']) {
    const value = root[key];
    if (Array.isArray(value)) return value;
    if (isRecord(value)) {
      return Object.entries(value).map(([id, entry]) =>
        isRecord(entry) ? { id, ...entry } : entry,
      );
    }
  }
  return [];
}

function parseJsonCatalog(text: string): AgyModel[] | undefined {
  const candidates: string[] = [text];
  const bracketed = /^[^{[]*([\s\S]*[}\]])\s*$/.exec(text)?.[1];
  if (bracketed && bracketed !== text) candidates.push(bracketed);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      return collectJsonEntries(parsed)
        .map(modelFromJson)
        .filter((entry): entry is AgyModel => Boolean(entry));
    } catch {
      /* try next candidate */
    }
  }

  // Tolerate newline-delimited JSON objects if a future CLI emits them.
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length > 0 && lines.every((line) => line.startsWith('{') || line.startsWith('['))) {
    const parsedLines: AgyModel[] = [];
    let allParsed = true;
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as unknown;
        for (const item of collectJsonEntries(parsed)) {
          const model = modelFromJson(item);
          if (model) parsedLines.push(model);
        }
      } catch {
        allParsed = false;
        break;
      }
    }
    if (allParsed && parsedLines.length > 0) return parsedLines;
  }

  return undefined;
}

function looksLikeId(token: string): boolean {
  const id = canonicalId(token);
  if (!id || id !== token || !ID_LIKE.test(id)) return false;
  if (id.length < 2 || id.length > 128) return false;
  if (!/[a-z0-9]/.test(id)) return false;
  // Headings and prose words generally have no separator; model ids do.
  return id.includes('-') || id.includes('_') || id.includes('/') || id.includes('.') || /\d/.test(id);
}

function extractIdToken(text: string): string | undefined {
  const cleaned = text
    .replace(/[()[\]{}<>"'`,;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length === 0) return undefined;
  const first = tokens[0];
  if (first && looksLikeId(first)) return first;
  // Labels with spaces sometimes come first, with the id in parentheses or at the end.
  for (let i = tokens.length - 1; i > 0; i -= 1) {
    const token = tokens[i];
    if (token && looksLikeId(token)) return token;
  }
  return undefined;
}

function modelFromTextLine(line: string): AgyModel | undefined {
  const trimmed = line.trim();
  if (!trimmed || trimmed.includes('@')) return undefined;
  if (/^[-+|:= ]+$/.test(trimmed)) return undefined;
  if (trimmed.endsWith(':')) return undefined;

  if (trimmed.includes('|')) {
    const cells = trimmed
      .split('|')
      .map((cell) => cell.trim())
      .filter(Boolean);
    if (cells.length === 0) return undefined;
    const first = cells[0] as string;
    const second = cells[1];
    const firstId = canonicalId(first);
    if (firstId && ID_LIKE.test(firstId) && looksLikeId(firstId)) {
      const label = second && canonicalId(second) !== firstId ? cleanLabel(second) : undefined;
      return { id: firstId, ...(label ? { label } : {}) };
    }
    if (second) {
      const secondId = canonicalId(second);
      if (secondId && ID_LIKE.test(secondId) && looksLikeId(secondId)) {
        const label = cleanLabel(first);
        return { id: secondId, ...(label ? { label } : {}) };
      }
    }
  }

  const withoutBullet = trimmed.replace(BULLET_PREFIX, '').trim();
  const explicit = /^(?:id|model)\s*:\s*(.+)$/i.exec(withoutBullet);
  if (explicit?.[1]) {
    const id = extractIdToken(explicit[1]);
    return id ? { id } : undefined;
  }

  // Standard table-ish row: `id   Label`.
  const columns = /^(\S+)(?:\s{2,}|\t+)(.+)$/.exec(withoutBullet);
  if (columns?.[1]) {
    const firstId = canonicalId(columns[1]);
    if (firstId && looksLikeId(firstId)) {
      const label = cleanLabel(columns[2]);
      return { id: firstId, ...(label && label !== firstId ? { label } : {}) };
    }
  }

  if (withoutBullet === trimmed) {
    const single = canonicalId(trimmed);
    if (single && looksLikeId(single)) return { id: single };
  }

  const id = extractIdToken(withoutBullet);
  if (!id) return undefined;
  const label = cleanLabel(withoutBullet.replace(id, '').replace(BULLET_PREFIX, ''));
  return { id, ...(label && label !== id ? { label } : {}) };
}

function dedupeModels(models: AgyModel[]): AgyModel[] {
  const seen = new Set<string>();
  const out: AgyModel[] = [];
  for (const model of models) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

/** Conservative parser: JSON shapes (including tolerated wrappers) first, then common text rows. */
export function parseAgyModels(raw: string): AgyModel[] {
  const clean = stripFormatting(raw).trim();
  if (!clean) return [];
  const json = parseJsonCatalog(clean);
  if (json) return dedupeModels(json);
  return dedupeModels(
    clean
      .split('\n')
      .map(modelFromTextLine)
      .filter((entry): entry is AgyModel => Boolean(entry)),
  );
}

export interface ReadAgyModelsOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  resolvedPath?: string;
}

/**
 * Runs `agy models` read-only in the background, suppresses stdout until the
 * process closes, and returns parsed ids/labels. Raw stdout/stderr (which may
 * contain account details) are never returned or displayed.
 */
export async function readAgyModels(
  options: ReadAgyModelsOptions = {},
): Promise<AgyCatalogResult> {
  if (options.signal?.aborted) return { ok: false, models: [], reason: 'aborted' };
  const timeoutMs = options.timeoutMs ?? DEFAULT_AGY_CATALOG_TIMEOUT_MS;

  let env: Record<string, string>;
  try {
    env = await buildAgyEnv(options.env, options.resolvedPath);
    // Catalog refresh must not trigger agy's background self-updater.
    setEnvCI(env, 'AGY_CLI_DISABLE_AUTO_UPDATE', 'true');
  } catch {
    return { ok: false, models: [], reason: 'failed' };
  }
  if (options.signal?.aborted) return { ok: false, models: [], reason: 'aborted' };

  return new Promise<AgyCatalogResult>((resolve) => {
    let settled = false;
    let output = '';
    let bytes = 0;

    const child = spawnCommand('agy', ['models'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      shell: false,
    });

    const finish = (result: AgyCatalogResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const stop = (reason: AgyCatalogFailureReason): void => {
      finish({ ok: false, models: [], reason });
      try {
        child.kill('SIGKILL');
      } catch {
        /* process may already be gone */
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
    };

    const onAbort = (): void => stop('aborted');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => stop('timeout'), timeoutMs);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_CATALOG_OUTPUT_BYTES) {
        stop('failed');
        return;
      }
      output += chunk.toString();
    });
    // Suppress stderr entirely: it may contain account/email details from failures.
    child.stderr?.on('data', () => undefined);

    child.once('error', (error: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        models: [],
        reason: error.code === 'ENOENT' ? 'not-installed' : 'failed',
      });
    });

    child.once('close', (code, signal) => {
      if (settled) return;
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        finish({ ok: false, models: [], reason: 'timeout' });
        return;
      }
      if (code !== 0) {
        finish({ ok: false, models: [], reason: 'failed' });
        return;
      }
      finish({ ok: true, models: parseAgyModels(output) });
    });
  });
}

export function formatAgyModel(model: AgyModel): string {
  return model.label && model.label !== model.id ? `${model.id} — ${model.label}` : model.id;
}

export function agyCatalogFailureMessage(reason: AgyCatalogFailureReason): string {
  if (reason === 'not-installed') {
    return 'Could not run "agy models": command not found. Install Google Antigravity CLI (https://antigravity.google/docs/getting-started/) and sign in with "agy login", or use Agent default / enter a model ID manually.';
  }
  return AGY_CATALOG_FAILURE_NOTE;
}
