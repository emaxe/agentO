import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from './atomic-write.js';
import { withFileLock } from './file-lock.js';
import { canonicalWorkspace } from './workspace.js';
import { AgentIdSchema } from './schema.js';

const Entry = z.object({
  startedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  agentId: AgentIdSchema,
  profileId: z.guid().optional(),
  model: z.string().max(512).optional(),
  result: z.enum(['success','failure','signal']),
  code: z.number().int().nullable(),
  signal: z.string().regex(/^SIG[A-Z0-9]+$/).optional(),
  restore: z.enum(['restored','manual','none','failed']),
});
export type HistoryEntry = z.infer<typeof Entry>;
const State = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  generation: z.number().int().nonnegative(),
  cleared: z.array(z.object({workspace:z.string(),at:z.number().int().nonnegative()})).max(20).default([]),
  // Only live tickets authorize new completions; clearing removes matching
  // tickets instead of relying on a bounded tombstone forever.
  pending: z.array(z.object({id:z.guid(), workspace:z.string().regex(/^[a-f0-9]{64}$/)})).max(256).default([]),
  clearedBefore: z.number().int().nonnegative().default(0),
  workspaces: z.array(z.object({ workspace: z.string(), entries: z.array(Entry).max(50) })).max(20),
});
type HistoryState = z.infer<typeof State>;
const historyPath = () => join(homedir(), '.agento', 'session-history.json');

/**
 * Drops history entries whose `agentId` is no longer a known agent.
 *
 * `Entry` validates `agentId` with the strict `AgentIdSchema`, so a single
 * entry recorded by an agent that was later removed would fail the whole
 * `State.parse` and silently reset the file to "disabled". Filtering first
 * keeps every valid entry and merely forgets the unsupported ones.
 */
function dropUnknownAgents(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const state = raw as { workspaces?: unknown };
  if (!Array.isArray(state.workspaces)) return raw;
  const known = new Set<string>(AgentIdSchema.options);
  return {
    ...state,
    workspaces: state.workspaces.map((workspace) => {
      if (typeof workspace !== 'object' || workspace === null || Array.isArray(workspace)) return workspace;
      const entries = (workspace as { entries?: unknown }).entries;
      if (!Array.isArray(entries)) return workspace;
      return {
        ...workspace,
        entries: entries.filter((entry) => {
          if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return true;
          const agentId = (entry as { agentId?: unknown }).agentId;
          // Only drop a value we positively know is unsupported; leave anything
          // else to `State.parse` so a malformed file still fails closed.
          return typeof agentId !== 'string' || known.has(agentId);
        }),
      };
    }),
  };
}

export async function readHistory(): Promise<HistoryState> {
  try { return State.parse(dropUnknownAgents(JSON.parse(await readFile(historyPath(), 'utf8')))); }
  catch { return { version: 1, enabled: false, generation: 0, cleared: [], pending: [], clearedBefore: 0, workspaces: [] }; }
}
async function changeHistory(change: (state: HistoryState) => boolean) {
  await withFileLock(historyPath(), async () => {
    const state = await readHistory();
    if (change(state)) await writeJsonAtomic(historyPath(), state);
  });
}
export async function enableHistory(enabled: boolean): Promise<void> {
  await changeHistory(state => {
    if (state.enabled === enabled) return false;
    state.enabled = enabled;
    state.generation++;
    state.pending=[];
    return true;
  });
}
export async function clearHistory(cwd: string): Promise<void> {
  await changeHistory(state => {
    const workspace=canonicalWorkspace(cwd);
    state.workspaces = state.workspaces.filter(item => item.workspace !== workspace);
    const marks=[{workspace,at:Date.now()},...state.cleared.filter(item=>item.workspace!==workspace)];
    state.cleared=marks.slice(0,20);
    for(const evicted of marks.slice(20)) state.clearedBefore=Math.max(state.clearedBefore,evicted.at);
    state.pending=state.pending.filter(item=>item.workspace!==workspaceHash(workspace));
    return true;
  });
}
const workspaceHash=(workspace:string)=>createHash('sha256').update(workspace).digest('hex');
export async function beginHistory(cwd:string):Promise<string|undefined> {
  if (!(await readHistory()).enabled) return;
  let id:string|undefined;
  await changeHistory(state=>{
    if(!state.enabled)return false;
    id=randomUUID();
    state.pending=[{id,workspace:workspaceHash(canonicalWorkspace(cwd))},...state.pending].slice(0,256);
    return true;
  });
  return id;
}
export async function recordHistory(cwd: string, ticket: string|number, event?: HistoryEntry): Promise<void> {
  await changeHistory(state => {
    if (!state.enabled) return false;
    const workspace = canonicalWorkspace(cwd);
    if(typeof ticket==='string'){
      if(!state.pending.some(item=>item.id===ticket && item.workspace===workspaceHash(workspace)))return false;
      state.pending=state.pending.filter(item=>item.id!==ticket);
      if(!event)return true;
    } else {
      // Compatibility with in-flight callers of the previous internal API.
      // Once an old tombstone is evicted, fail closed for legacy timestamps.
      // Registered sessions in other workspaces are unaffected.
      if(!event || state.generation!==ticket || (state.clearedBefore>0 && event.startedAt<=state.clearedBefore) ||
        state.cleared.some(item=>item.workspace===workspace && event.startedAt<=item.at))return false;
    }
    const existing = state.workspaces.find(item => item.workspace === workspace);
    state.workspaces = [{ workspace, entries: [Entry.parse(event), ...(existing?.entries ?? [])].slice(0, 50) },
      ...state.workspaces.filter(item => item.workspace !== workspace)].slice(0, 20);
    return true;
  });
}

/** A model identifier is user text. Do not persist URLs, control codes or known credentials. */
export function historyModel(model: string | undefined, secrets: readonly string[]): string | undefined {
  if (!model || model.length > 512 || model.includes('://') || /^(?:\/|\\|[A-Za-z]:[\\/])/.test(model) || !/^[\p{L}\p{N}_.:/@+-]+$/u.test(model)) return;
  if (secrets.some(secret => secret && model.includes(secret))) return;
  return model;
}
