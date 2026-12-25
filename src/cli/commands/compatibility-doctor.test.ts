import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { liveCompatibility, type inspectCompatibility } from './compatibility-doctor.js';
import type { AddressInfo } from 'node:net';
let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); close = undefined; });
async function fixture(status = 200) {
  const requests: string[] = [];
  const server = createServer((req,res) => {
    requests.push(req.url ?? '');
    req.resume();
    req.on('end', () => {
      res.statusCode = status;
      if (req.url?.endsWith('/models')) res.end(JSON.stringify({ data: [{ id: 'model' }] }));
      else if (requests.length === 3) res.end('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      else res.end(JSON.stringify(requests.length===2?{choices:[{message:{content:'OK'}}]}:{ choices: [{ message: { tool_calls: [{ id: 'call',type:'function',function:{name:'diagnostic_noop',arguments:'{}'} }] } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  close = async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); };
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  const selection = { preview: { agentId: 'qwen', connection: 'Direct' }, model: { model: { model: 'model' }, provider: { type: 'openai-compatible', baseUrl, apiKey: 'fixture' } } } as Awaited<ReturnType<typeof inspectCompatibility>>;
  return { requests, selection };
}
it('makes at most four loopback requests and never executes tools', async () => {
  const { requests, selection } = await fixture();
  expect(requests).toEqual([]);
  const result = await liveCompatibility(selection, new AbortController().signal);
  expect(requests).toEqual(['/v1/models','/v1/chat/completions','/v1/chat/completions','/v1/chat/completions']);
  expect(result.map(item => item.status)).toEqual(['ok','ok','ok','ok','ok','skipped']);
});
it('stops after auth failure and sends nothing on pre-cancel', async () => {
  const { requests, selection } = await fixture(401);
  const aborted = new AbortController(); aborted.abort();
  await liveCompatibility(selection, aborted.signal);
  expect(requests).toEqual([]);
  const result = await liveCompatibility(selection, new AbortController().signal);
  expect(requests).toHaveLength(1);
  expect(result[0]?.status).toBe('unavailable');
  expect(result.slice(2).every(item => item.status === 'skipped')).toBe(true);
});

it.each([429,503])('stops after HTTP %s rather than creating further generation requests',async status=>{
  const {requests,selection}=await fixture(status);
  const result=await liveCompatibility(selection,new AbortController().signal);
  expect(requests).toHaveLength(1);
  expect(result[0]?.status).toBe('unavailable');
});
it('cancels while SSE is open and makes no subsequent tool request',async()=>{
  const requests:string[]=[];
  const controller=new AbortController();
  const server=createServer((req,res)=>{
    requests.push(req.url??'');
    req.resume();
    req.on('end',()=>{
      if (requests.length===1) res.end(JSON.stringify({data:[{id:'model'}]}));
      else if (requests.length===2) res.end(JSON.stringify({choices:[{message:{content:'OK'}}]}));
      else { res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: {"choices":[]}\n\n');setTimeout(()=>controller.abort(),30); }
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  close=async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));};
  const baseUrl='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/v1';
  const selection={preview:{agentId:'qwen',connection:'Direct'},model:{model:{model:'model'},provider:{type:'openai-compatible',baseUrl,apiKey:'fixture'}}} as Awaited<ReturnType<typeof inspectCompatibility>>;
  const result=await liveCompatibility(selection,controller.signal);
  expect(requests).toHaveLength(3);
  expect(result.find(check=>check.check==='streaming')?.status).toBe('skipped');
  expect(result.find(check=>check.check==='tools')?.status).toBe('skipped');
});

it.each([
  ['error event','data: {"error":{"message":"fake"}}\n\ndata: [DONE]\n\n'],
  ['empty event','data: {}\n\ndata: [DONE]\n\n'],
  ['malformed','data: {broken}\n\ndata: [DONE]\n\n'],
  ['no result','data: [DONE]\n\n'],
  ['missing finish','data: {"choices":[{"delta":{"content":"OK"}}]}\n\n'],
])('rejects %s in the SSE response',async(_label,stream)=>{
  const {selection}=await fixture();
  const {vi}=await import('vitest');
  const spy=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
    const body=options?.body?JSON.parse(String(options.body)):undefined;
    return new Response(!body?JSON.stringify({data:[{id:'model'}]}):body.stream?stream:
      JSON.stringify({choices:[{message:{content:'OK'},finish_reason:'stop'}]}));
  });
  try { const checks=await liveCompatibility(selection,new AbortController().signal);
    expect(checks.find(c=>c.check==='streaming')?.status).toBe('unavailable');
  } finally {spy.mockRestore();}
});
it('rejects a semantically invalid tool call',async()=>{
  const {selection}=await fixture();const {vi}=await import('vitest');
  const spy=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,options)=>{
    const body=options?.body?JSON.parse(String(options.body)):undefined;
    return new Response(!body?JSON.stringify({data:[{id:'model'}]}):JSON.stringify({choices:[{message:body.tools?{tool_calls:[{}]}:{content:'OK'}}]}));
  });
  try {const checks=await liveCompatibility(selection,new AbortController().signal);expect(checks.find(c=>c.check==='tools')?.status).toBe('unavailable');}
  finally {spy.mockRestore();}
});

it.each(['qwen','claude-code'] as const)('uses the real launch route for %s within four upstream requests',async agent=>{
  const calls:Array<{path:string;body:Record<string,unknown>}>=[];
  const server=createServer((req,res)=>{
    let raw='';req.on('data',chunk=>raw+=chunk);
    req.on('end',()=>{
      const body=raw?JSON.parse(raw):{};
      calls.push({path:req.url??'',body});
      res.setHeader('Content-Type','application/json');
      if(req.url?.endsWith('/models')){res.end(JSON.stringify({data:[{id:'gpt-6'}]}));return;}
      if(body.stream){res.setHeader('Content-Type','text/event-stream');
        res.end('data: {"id":"c","model":"gpt-6","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');return;}
      const message=body.tools?{role:'assistant',tool_calls:[{id:'call',type:'function',function:{name:'diagnostic_noop',arguments:'{}'}}]}:{role:'assistant',content:'OK'};
      res.end(JSON.stringify({id:'c',model:'gpt-6',choices:[{index:0,message,finish_reason:body.tools?'tool_calls':'stop'}]}));
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  close=async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));};
  const baseUrl='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/v1';
  const {vi}=await import('vitest');const store=await import('../../config/store.js');
  const {AgentOConfigSchema}=await import('../../config/schema.js');
  const config=AgentOConfigSchema.parse({providers:[{id:'00000000-0000-0000-0000-000000000001',name:'Fixture',type:'openai-compatible',baseUrl,apiKey:'fixture',models:[{name:'gpt-6'}]}],
    profiles:[{id:'00000000-0000-0000-0000-000000000002',name:'Work',models:[{providerId:'00000000-0000-0000-0000-000000000001',model:'gpt-6'}]}]});
  const mock=vi.spyOn(store,'readConfig').mockResolvedValue(config);
  try {
    const {inspectCompatibility:inspect}=await import('./compatibility-doctor.js');
    const selection=await inspect('Work',agent);
    expect(calls).toHaveLength(0);expect(selection.preview.connection).toBe('Via proxy');
    const nativeFetch=globalThis.fetch;const urls:string[]=[];
    const fetchSpy=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>{
      urls.push(String(url));return nativeFetch(url,options);
    });
    let result;
    try {result=await liveCompatibility(selection,new AbortController().signal);}
    finally {fetchSpy.mockRestore();}
    expect(urls).toHaveLength(4);
    expect(new URL(urls[1]!).port).not.toBe(String((server.address() as AddressInfo).port));
    await expect(nativeFetch(urls[1]!)).rejects.toThrow();
    expect(result.map(c=>c.status)).toEqual(['ok','ok','ok','ok','ok','ok']);
    expect(calls).toHaveLength(4);
    for(const request of calls.slice(1)){expect(request.path).toBe('/v1/chat/completions');expect(request.body.max_tokens).toBeUndefined();expect(request.body.max_completion_tokens).toBe(32);}
  } finally {mock.mockRestore();}
});
it.each(['qwen','openai'] as const)('disables retry on the %s proxy for diagnostic requests',async kind=>{
  const calls:string[]=[];
  const server=createServer((req,res)=>{
    calls.push(req.url??'');req.resume();req.on('end',()=>{
      res.setHeader('Content-Type','application/json');
      if(req.url?.endsWith('/models'))res.end(JSON.stringify({data:[{id:'model'}]}));
      else {res.statusCode=400;res.end(JSON.stringify({error:{code:'unsupported_parameter',param:'max_tokens',message:'Unsupported parameter: max_tokens. Use max_completion_tokens instead.'}}));}
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  close=async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));};
  const baseUrl='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/v1';
  const selection={preview:{agentId:kind==='qwen'?'qwen':'claude-code',connection:'Via proxy'},route:{kind,upstream:baseUrl},model:{model:{model:'model'},provider:{type:'openai-compatible',baseUrl,apiKey:'fixture'}}} as Awaited<ReturnType<typeof inspectCompatibility>>;
  await liveCompatibility(selection,new AbortController().signal);
  expect(calls.length).toBeLessThanOrEqual(4);
});
it('times out a stalled loopback response and sends no further requests',async()=>{
  const calls:string[]=[];
  const server=createServer((req,res)=>{
    calls.push(req.url??'');req.resume();
    req.on('end',()=>{if(req.url?.endsWith('/models'))res.end(JSON.stringify({data:[{id:'fixture'}]}));});
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  close=async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));};
  const baseUrl='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/v1';
  const selection={preview:{agentId:'qwen',connection:'Direct'},model:{model:{model:'fixture'},provider:{type:'openai-compatible',baseUrl,apiKey:'fixture'}}} as Awaited<ReturnType<typeof inspectCompatibility>>;
  const at=Date.now();const result=await liveCompatibility(selection,new AbortController().signal);
  expect(Date.now()-at).toBeGreaterThanOrEqual(9500);
  expect(calls).toHaveLength(2);
  expect(result.find(c=>c.check==='response')?.status).toBe('unavailable');
  expect(result.find(c=>c.check==='tools')?.status).toBe('skipped');
},16000);
