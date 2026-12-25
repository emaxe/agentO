import React from 'react';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, cleanup } from 'ink-testing-library';

let homeDir = '';
vi.mock('../../installers/shared.js', async (original) => ({
  ...(await original<typeof import('../../installers/shared.js')>()),
  probeVersion: vi.fn(async () => ({ installed: true })),
}));

vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  homedir: () => homeDir,
}));
vi.mock('../../launcher/child.js', () => ({
  prepareChild: vi.fn(async () => ({
    execReq: { command: 'fake-agent', args: [], env: {} },
    cleanup: vi.fn(),
  })),
}));

const delay = () => new Promise((resolve) => setTimeout(resolve, 50));
async function poll(frame: () => string | undefined, text: string) {
  for (let n = 0; n < 80; n++) {
    if (frame()?.includes(text)) return frame()!;
    await delay();
  }
  throw new Error(`Missing ${text}:\n${frame()}`);
}
async function key(stdin: { write: (value: string) => void }, value: string) {
  // Ink can paint the next step before its passive input subscription refreshes.
  await delay();
  stdin.write(value);
  await delay();
}

beforeEach(async () => {
  vi.resetModules();
  homeDir = await mkdtemp(join(tmpdir(), 'agento-setup-'));
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await rm(homeDir, { recursive: true, force: true });
});

describe('guided setup and repeat', () => {
  it('loads a catalog only on Connect and retries a failed provider save without duplicate records', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'gpt-5' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const manager = await import('../../providers/provider-manager.js');
    const attempt = vi.spyOn(manager, 'addProvider').mockRejectedValueOnce(new Error('fixture write failed'));
    const { SetupWizard } = await import('./SetupWizard.js');
    const ui = render(<SetupWizard onBack={vi.fn()} onExec={vi.fn()} />);
    await poll(ui.lastFrame, 'Provider service'); await key(ui.stdin, '\r');
    await poll(ui.lastFrame, 'API key:'); await key(ui.stdin, 'fake-secret');
    expect(fetch).not.toHaveBeenCalled();
    await key(ui.stdin, '\r'); await poll(ui.lastFrame, 'gpt-5');
    expect(fetch).toHaveBeenCalledTimes(1);
    await key(ui.stdin, '\r'); await poll(ui.lastFrame, 'fixture write failed');
    await key(ui.stdin, '\r'); await poll(ui.lastFrame, 'Profile name:');
    expect(attempt).toHaveBeenCalledTimes(2);
    expect((await (await import('../../config/store.js')).readConfig()).providers).toHaveLength(1);
    attempt.mockRestore();
  });

  it('ignores a late catalog response after Escape and retains the masked key', async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(r => { resolve = r; })));
    const { SetupWizard } = await import('./SetupWizard.js');
    const ui = render(<SetupWizard onBack={vi.fn()} onExec={vi.fn()} />);
    await poll(ui.lastFrame, 'Provider service'); await key(ui.stdin, '\r');
    await poll(ui.lastFrame, 'API key:'); await key(ui.stdin, 'fake-secret'); await key(ui.stdin, '\r');
    await poll(ui.lastFrame, 'Loading model catalog'); await key(ui.stdin, '\u001b');
    resolve(new Response(JSON.stringify({ data: [{id:'stale-model'}] }), {status:200}));
    await delay();
    expect(ui.lastFrame()).toContain('Connection cancelled');
    expect(ui.lastFrame()).not.toContain('stale-model');
    expect(ui.lastFrame()).not.toContain('fake-secret');
  });

  it('recovers from an unavailable model catalog and launches through one flow, then repeats without a review', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('catalog unavailable')));
    const { listAgents } = await import('../../agents/registry.js');
    const cache = Object.fromEntries(listAgents().map((a) => [a.id, { installed: true }]));
    const { SetupWizard } = await import('./SetupWizard.js');
    const onExec = vi.fn();
    const ui = render(<SetupWizard onBack={vi.fn()} onExec={onExec} agentStatusCache={cache} />);
    await poll(ui.lastFrame, 'Provider service');
    await key(ui.stdin, '\r'); // OpenAI service
    await poll(ui.lastFrame, 'API key:');
    await key(ui.stdin, 'sk-test-secret');
    expect(ui.lastFrame()).not.toContain('sk-test-secret');
    await key(ui.stdin, '\r'); // Explicit Connect
    await poll(ui.lastFrame, 'Catalog unavailable');
    expect(ui.lastFrame()).toContain('check Base URL');
    await key(ui.stdin, 'manual-model');
    await key(ui.stdin, '\r');
    await poll(ui.lastFrame, 'Profile name:');
    expect(ui.lastFrame()).toContain('manual-model');
    await key(ui.stdin, '\r'); // Save profile
    await poll(ui.lastFrame, 'v preview');
    await key(ui.stdin, '\r');
    await poll(ui.lastFrame, 'Launch Preview');
    await poll(ui.lastFrame, 'Model:    manual-model (OpenAI)');
    expect(onExec).not.toHaveBeenCalled();
    await key(ui.stdin, '\r');
    for (let n = 0; !onExec.mock.calls.length && n < 80; n++) await delay();
    expect(onExec).toHaveBeenCalledTimes(1);
    const { readConfig } = await import('../../config/store.js');
    const config = await readConfig();
    expect(config.providers).toHaveLength(1);
    expect(config.profiles[0]?.models).toEqual([
      { providerId: config.providers[0]!.id, model: 'manual-model' },
    ]);
    const { runPreparedSession } = await import('../../launcher/session.js');
    await runPreparedSession(onExec.mock.calls[0]![0], async()=>0);
    const cacheText = await readFile(join(homeDir, '.agento', 'ui-state.json'), 'utf8');
    expect(cacheText).not.toContain('sk-test-secret');
    expect(JSON.parse(cacheText).confirmedLaunch.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    ui.unmount();

    const { LaunchAgent } = await import('../screens/LaunchAgent.js');
    const onRepeat = vi.fn();
    const repeated = render(
      <LaunchAgent repeatLast onBack={vi.fn()} onExec={onRepeat} agentStatusCache={cache} />,
    );
    for (let n = 0; !onRepeat.mock.calls.length && n < 80; n++) await delay();
    expect(onRepeat).toHaveBeenCalledTimes(1);
    expect(repeated.frames.some((f) => f.includes('Launch Preview'))).toBe(false);
    repeated.unmount();
    const { writeConfig } = await import('../../config/store.js');
    config.providers[0]!.apiKey = 'sk-replaced';
    await writeConfig(config);
    const changedExec = vi.fn();
    const changed = render(
      <LaunchAgent repeatLast onBack={vi.fn()} onExec={changedExec} agentStatusCache={cache} />,
    );
    await poll(changed.lastFrame, 'Launch Preview');
    await poll(changed.lastFrame, 'Model:    manual-model');
    expect(changedExec).not.toHaveBeenCalled();
    changed.unmount();
  }, 15000);
});

describe('nine provider presets: guided setup, local catalog and portable round trip',()=>{
  const presets=[
    ['DeepSeek','https://api.deepseek.com'],
    ['DashScope (Singapore)','https://dashscope-intl.aliyuncs.com/compatible-mode/v1'],
    ['DashScope (Beijing)','https://dashscope.aliyuncs.com/compatible-mode/v1'],
    ['DashScope (Virginia)','https://dashscope-us.aliyuncs.com/compatible-mode/v1'],
    ['DashScope (Hong Kong)','https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1'],
    ['Moonshot (International)','https://api.moonshot.ai/v1'],
    ['Moonshot (China)','https://api.moonshot.cn/v1'],
    ['Ollama Cloud','https://ollama.com/v1'],
    ['LM Studio (token auth)','http://localhost:1234/v1'],
  ] as const;
  it.each(presets)('%s: select, Advanced, explicit catalog, 503, manual ID, cancel, export/import and local doctor',async(name,endpoint)=>{
    const {createServer}=await import('node:http');
    const httpCalls:Array<{url:string;authorization:string|undefined}>=[];
    let fail=false;
    const server=createServer((req,res)=>{
      httpCalls.push({url:req.url??'',authorization:req.headers.authorization});
      res.setHeader('Content-Type','application/json');
      if(fail){res.statusCode=503;res.end(JSON.stringify({error:{message:'fixture failure'}}));}
      else res.end(JSON.stringify({data:[{id:'fixture-catalog-model'}]}));
    });
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const nativeFetch=globalThis.fetch;
    const fetchFixture=vi.fn(async(url:string|URL|Request,options?:RequestInit)=>{
      const actual=new URL(String(url));
      expect(actual.origin+actual.pathname).toBe(endpoint+'/models');
      expect(options?.redirect).toBe('error');
      const port=(server.address() as import('node:net').AddressInfo).port;
      return nativeFetch('http://127.0.0.1:'+port+actual.pathname,options);
    });
    vi.stubGlobal('fetch',fetchFixture);
    const {SetupWizard}=await import('./SetupWizard.js');
    const {PROVIDER_PRESETS}=await import('../../config/defaults.js');
    const ui=render(<SetupWizard onBack={vi.fn()} onExec={vi.fn()}/>);
    try {
      await poll(ui.lastFrame,'Provider service');
      const index=PROVIDER_PRESETS.findIndex(p=>p.name===name);
      expect(index).toBeGreaterThanOrEqual(0);
      for(let i=0;i<index;i++)await key(ui.stdin,'\u001b[B');
      await key(ui.stdin,'\r'); await poll(ui.lastFrame,'API key:');await poll(ui.lastFrame,endpoint);
      expect(fetchFixture).not.toHaveBeenCalled();
      await key(ui.stdin,'\t');await key(ui.stdin,'\r');await poll(ui.lastFrame,'Advanced connection');
      await key(ui.stdin,'\u001b');await poll(ui.lastFrame,'API key:');
      expect(fetchFixture).not.toHaveBeenCalled();
      // Advanced remains selected after cancellation; focus key explicitly.
      if(ui.lastFrame()?.includes('▶ Advanced'))await key(ui.stdin,'\t');
      await key(ui.stdin,'fixture-token');await key(ui.stdin,'\r');
      await poll(ui.lastFrame,'fixture-catalog-model');
      expect(httpCalls).toHaveLength(1);
      await key(ui.stdin,'\u001b');await poll(ui.lastFrame,'API key:');fail=true;
      await key(ui.stdin,'\r');await poll(ui.lastFrame,'Catalog unavailable');
      expect(httpCalls).toHaveLength(2);
      await key(ui.stdin,'manual-model');await key(ui.stdin,'\r');await poll(ui.lastFrame,'Profile name:');
      await key(ui.stdin,'\r');await poll(ui.lastFrame,'v preview');
      const config=await (await import('../../config/store.js')).readConfig();
      expect(config.providers[0]).toMatchObject({name,baseUrl:endpoint,apiKey:'fixture-token'});
      expect(config.profiles[0]!.models[0]!.model).toBe('manual-model');
      expect(httpCalls.every(call=>call.authorization==='Bearer fixture-token')).toBe(true);
      const {exportPortableConfig}=await import('../../config/portable-config.js');
      const {materializeImport,planPortableImport}=await import('../../config/portable-import.js');
      const {AgentOConfigSchema}=await import('../../config/schema.js');
      const doc=exportPortableConfig(config).document,empty=AgentOConfigSchema.parse({});
      expect(JSON.stringify(doc)).not.toContain('fixture-token');
      const imported=materializeImport(planPortableImport(doc,empty),empty,new Map([[config.providers[0]!.id,{key:'new-token',url:endpoint}]]));
      expect(imported.profiles).toEqual(config.profiles);
      expect(imported.providers[0]!.baseUrl).toBe(endpoint);
      const {inspectCompatibility}=await import('../../cli/commands/compatibility-doctor.js');
      const inspection=await inspectCompatibility(config.profiles[0]!.id,'qwen');
      expect(inspection.preview.model).toBe('manual-model');
      expect(httpCalls).toHaveLength(2);
    } finally {
      ui.unmount();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  },20000);
});
