import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readHistory, enableHistory, clearHistory, recordHistory, historyModel } from './session-history.js';
let home: string;
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), homedir: () => home }));
beforeEach(async () => { home = await mkdtemp(join(tmpdir(),'agento-history-')); });
afterEach(async () => { await rm(home,{ recursive:true,force:true }); });
const event = { startedAt: 1, durationMs: 2, agentId: 'codex' as const, result: 'failure' as const, code: 7, restore: 'restored' as const };
it('defaults off and retains concurrent events with bounded workspace history', async () => {
  await recordHistory(home,0,event);
  expect((await readHistory()).workspaces).toEqual([]);
  await enableHistory(true);
  const generation = (await readHistory()).generation;
  await Promise.all(Array.from({length:53},(_,i) => recordHistory(home,generation,{ ...event, startedAt:i })));
  const entries = (await readHistory()).workspaces[0]?.entries ?? [];
  expect(entries).toHaveLength(50);
  expect(new Set(entries.map(entry=>entry.startedAt)).size).toBe(50);
  await clearHistory(home);
  await recordHistory(home,generation,event);
  expect((await readHistory()).workspaces).toEqual([]);
});
it('prevents writes after disabling, and rejects credential-like model values', async () => {
  await enableHistory(true);
  const generation = (await readHistory()).generation;
  await enableHistory(false);
  await recordHistory(home,generation,event);
  expect((await readHistory()).workspaces).toEqual([]);
  expect(historyModel('a-secret-b',['secret'])).toBeUndefined();
  expect(historyModel('https://host/token',[])).toBeUndefined();
});
it('keeps the file readable when it holds entries from an agent that no longer exists', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { canonicalWorkspace } = await import('./workspace.js');
  await enableHistory(true);
  const generation = (await readHistory()).generation;
  await recordHistory(home,generation,event);
  const file = join(home,'.agento','session-history.json');
  const state = JSON.parse(await (await import('node:fs/promises')).readFile(file,'utf8'));
  // Simulate a file written by 0.15.x, which also recorded the removed `agy` agent.
  state.workspaces[0].entries.unshift({ ...event, agentId: 'agy', startedAt: 99 });
  await mkdir(join(home,'.agento'),{ recursive:true });
  await writeFile(file, JSON.stringify(state));
  const history = await readHistory();
  expect(history.enabled).toBe(true);
  expect(history.workspaces[0]?.entries.map(entry => entry.agentId)).toEqual(['codex']);
  expect(canonicalWorkspace(home)).toBe(history.workspaces[0]?.workspace);
});
it('records a prepared session exactly once and separates restore failure from exit code', async () => {
  const { runPreparedSession } = await import('../launcher/session.js');
  await enableHistory(true);
  const request = {
    command:'fake', args:[], env:{}, agentId:'codex', history:{cwd:home,envOnly:false,model:'fixture'},
    cleanup: async () => { throw new Error('fixture'); },
  };
  const one = runPreparedSession(request, async () => 7);
  const two = runPreparedSession(request, async () => 0);
  expect(one).toBe(two);
  expect((await one).code).toBe(7);
  await runPreparedSession({ ...request }, async () => ({ started:false,code:null,signalled:false,error:new Error('ENOENT') }));
  const entries = (await readHistory()).workspaces[0]?.entries;
  expect(entries).toHaveLength(1);
  expect(entries?.[0]).toMatchObject({ code:7,result:'failure',restore:'failed',model:'fixture' });
});
it('clearing one workspace does not discard another active session or record failed starts as last launch', async () => {
  const { runPreparedSession } = await import('../launcher/session.js');
  await enableHistory(true);
  const generation=(await readHistory()).generation;
  await clearHistory(join(home,'A'));
  await recordHistory(join(home,'B'),generation,event);
  expect((await readHistory()).workspaces[0]?.entries).toHaveLength(1);
  const rememberLaunch=vi.fn().mockResolvedValue(undefined);
  const request={command:'fake',args:[],env:{},rememberLaunch};
  await runPreparedSession(request,async()=>({started:false,code:null,signalled:false,error:new Error('ENOENT')}));
  expect(rememberLaunch).not.toHaveBeenCalled();
  await runPreparedSession({...request},async()=>7);
  expect(rememberLaunch).toHaveBeenCalledTimes(1);
});
it('never resurrects a cleared workspace even after 20 other clears evict its tombstone',async()=>{
  await enableHistory(true);
  const generation=(await readHistory()).generation;
  const a=join(home,'A'),b=join(home,'B');
  await clearHistory(a);
  await recordHistory(b,generation,event);
  for(let i=0;i<20;i++)await clearHistory(join(home,'Other'+i));
  await recordHistory(a,generation,event);
  expect((await readHistory()).workspaces).toHaveLength(1);
  expect((await readHistory()).workspaces[0]?.workspace).toContain('B');
});
it('keeps an unrelated live ticket beyond tombstone eviction and rejects the cleared ticket',async()=>{
  const {beginHistory}=await import('./session-history.js');
  await enableHistory(true);
  const a=join(home,'A'),b=join(home,'B');
  const ticketA=(await beginHistory(a))!,ticketB=(await beginHistory(b))!;
  await clearHistory(a);
  for(let i=0;i<20;i++)await clearHistory(join(home,'Other'+i));
  await Promise.all([recordHistory(a,ticketA,event),recordHistory(b,ticketB,event)]);
  expect((await readHistory()).workspaces).toHaveLength(1);
  expect((await readHistory()).workspaces[0]?.workspace).toContain('B');
  expect((await readHistory()).pending).toEqual([]);
  await recordHistory(b,ticketB,event);
  expect((await readHistory()).workspaces[0]?.entries).toHaveLength(1);
});
it('invalidates live tickets on disable/enable and discards unstarted sessions',async()=>{
  const {beginHistory}=await import('./session-history.js');
  await enableHistory(true);
  const old=(await beginHistory(home))!;
  await enableHistory(false);await enableHistory(true);
  await recordHistory(home,old,event);
  const fresh=(await beginHistory(home))!;
  await recordHistory(home,fresh);
  expect((await readHistory()).pending).toEqual([]);
  expect((await readHistory()).workspaces).toEqual([]);
});
it('suppresses only the cleared delayed prepared session after 20 other clears',async()=>{
  const {runPreparedSession}=await import('../launcher/session.js');
  await enableHistory(true);
  const a=join(home,'A'),b=join(home,'B');
  let startedA!:()=>void,startedB!:()=>void,finishA!: (code:number)=>void,finishB!: (code:number)=>void;
  const readyA=new Promise<void>(resolve=>startedA=resolve),readyB=new Promise<void>(resolve=>startedB=resolve);
  const request=(cwd:string)=>({command:'fake',args:[],env:{},agentId:'codex',history:{cwd,envOnly:true,model:'fixture'}});
  const one=runPreparedSession(request(a),()=>new Promise<number>(resolve=>{finishA=resolve;startedA();}));
  const two=runPreparedSession(request(b),()=>new Promise<number>(resolve=>{finishB=resolve;startedB();}));
  await Promise.all([readyA,readyB]);await clearHistory(a);
  for(let i=0;i<20;i++)await clearHistory(join(home,'Other'+i));
  finishA(7);finishB(0);expect((await one).code).toBe(7);expect((await two).code).toBe(0);
  expect((await readHistory()).workspaces.map(w=>w.entries.map(e=>e.code))).toEqual([[0]]);
});
it('history completion write failure does not replace process or cleanup results',async()=>{
  const {runPreparedSession}=await import('../launcher/session.js');
  const writes=await import('./atomic-write.js');
  await enableHistory(true);
  const cleanup=vi.fn().mockResolvedValue(undefined);
  let spy:ReturnType<typeof vi.spyOn>|undefined;
  try {
    const result=await runPreparedSession({command:'fake',args:[],env:{},agentId:'codex',history:{cwd:home,envOnly:false,model:'fixture'},cleanup},async()=>{
      spy=vi.spyOn(writes,'writeJsonAtomic').mockRejectedValueOnce(new Error('fixture disk write failure'));
      return 7;
    });
    expect(result.code).toBe(7);expect(result.cleanupError).toBeUndefined();expect(cleanup).toHaveBeenCalledOnce();
    expect((await readHistory()).workspaces).toEqual([]);
  } finally {spy?.mockRestore();}
});
