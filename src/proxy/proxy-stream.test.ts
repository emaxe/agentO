import http from 'node:http';
import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest';
import { startOpenAIProxy } from './openai-proxy.js';
import { startResponsesProxy } from './responses-proxy.js';
import { startOpenAIParamProxy } from './openai-param-proxy.js';
import { startAnthropicScrubberProxy } from './anthropic-scrubber.js';
import { stopServer } from './proxy-utils.js';

const unicode = 'Привет 🌍';
const tool = { type: 'function', function: { name: 'ping', parameters: { type: 'object' } } };
const responseError = { error: { message: "Unsupported value: 'reasoning_effort' does not support 'none' with this model." } };
const body = { model: 'gpt-6.1-sol', messages: [{ role: 'user', content: 'fixture' }], max_tokens: 10, stream: true };
type Route = 'chat' | 'responses' | 'bridge';
let upstream: http.Server;
let base: string;
let proxy: { url: string; stop: () => Promise<void> } | undefined;
beforeEach(async () => {
  upstream = http.createServer();
  await new Promise<void>(done => upstream.listen(0, '127.0.0.1', done));
  const addr = upstream.address();
  if (!addr || typeof addr === 'string') throw new Error('loopback failed');
  base = 'http://127.0.0.1:' + addr.port;
});
afterEach(async () => { await proxy?.stop(); await stopServer(upstream); proxy = undefined; });

async function writeSseChunks(res: http.ServerResponse, events: unknown[]) {
  // Force splits inside each multibyte character, every JSON frame, and CRLF separators.
  const bytes = Buffer.from(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const index = bytes.indexOf(Buffer.from('🌍'));
  const cuts = [index + 1, index + 3, bytes.length - 1].filter(i => i > 0 && i < bytes.length).sort((a,b) => a-b);
  let start = 0;
  for (const cut of cuts) {
    res.write(bytes.subarray(start, cut));
    start = cut;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  res.end(bytes.subarray(start));
}
function eventsFor(route: Route): unknown[] {
  return route === 'chat' ? [
    { id: 'chat-fixture', model: 'gpt-4', choices: [{ delta: { role: 'assistant' }, finish_reason: null }] },
    { id: 'chat-fixture', choices: [{ delta: { content: unicode }, finish_reason: null }] },
    { id: 'chat-fixture', choices: [{ delta: {}, finish_reason: 'stop' }] },
  ] : [
    { type: 'response.output_item.added', output_index: 0, item: { type: 'message', role: 'assistant' } },
    { type: 'response.output_text.delta', output_index: 0, delta: unicode },
    { type: 'response.output_item.done', output_index: 0 },
    { type: 'response.completed', response: { id: 'fixture', model: 'gpt-6.1-sol', output: [{ type: 'message', content: [{ type: 'output_text', text: unicode }] }], usage: { input_tokens: 1, output_tokens: 1 } } },
  ];
}
describe('loopback stream regression matrix', () => {
  it.each(['chat', 'responses', 'bridge'] as const)('preserves split UTF-8 and CRLF in %s', async route => {
    const paths: string[] = [];
    upstream.on('request', async (req, res) => {
      paths.push(req.url ?? '');
      for await (const chunk of req) { void chunk; }
      if (route === 'bridge' && req.url?.includes('chat/completions')) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify(responseError));
        return;
      }
      await writeSseChunks(res, eventsFor(route));
    });
    proxy = await (route === 'chat' ? startOpenAIProxy : route === 'responses' ? startResponsesProxy : startOpenAIParamProxy)({ upstreamUrl: base });
    const res = await fetch(proxy.url + (route === 'bridge' ? '/v1/chat/completions?fixture=1' : '/v1/messages?fixture=1'), {
      method: 'POST', headers: { 'content-type': 'application/json', 'authorization': 'Bearer synthetic-stream' },
      body: JSON.stringify(route === 'bridge' ? { ...body, tools: [tool] } : body),
    });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).toContain(unicode);
    expect(text).not.toContain('�');
    expect(text.split(unicode).length - 1).toBe(1);
    expect(paths).toEqual(route === 'bridge' ? ['/v1/chat/completions?fixture=1', '/v1/responses?fixture=1'] : [route === 'chat' ? '/v1/chat/completions?fixture=1' : '/v1/responses?fixture=1']);
  });

  it.each([401,429,503])('does not retry a non-400 matching error (%s)', async status => {
    let calls = 0;
    upstream.on('request', async (req, res) => {
      calls++; for await (const chunk of req) { void chunk; }
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }));
    });
    proxy = await startOpenAIProxy({ upstreamUrl: base });
    const res = await fetch(proxy.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, model: 'gpt-4' }) });
    await res.text();
    expect(res.status).toBe(status);
    expect(calls).toBe(1);
  });

  it.each([startOpenAIProxy, startResponsesProxy, startOpenAIParamProxy, startAnthropicScrubberProxy])('client cancellation before first token stops upstream (%#)', async start => {
    let observed = false, closed = false;
    upstream.on('request', async (req, res) => {
      for await (const chunk of req) { void chunk; }
      observed = true;
      res.on('close', () => { closed = true; });
      // No response until cancel. Keeps the scenario deterministic.
    });
    proxy = await start({ upstreamUrl: base, timeoutMs: 3000 });
    const ctl = new AbortController();
    const call = fetch(proxy.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(observed).toBe(true));
    ctl.abort();
    await call;
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 1000 });
  });
});

describe('parallel bridge calls, failure and timeout', () => {
  it('forwards two concurrent tool calls with large split arguments and one terminal chunk', async () => {
    const paths: string[] = [];
    const authorization: boolean[] = [];
    const big = '🌍'.repeat(8192);
    const completed = { type: 'response.completed', response: { output: [
      { type: 'function_call', call_id: 'a', name: 'alpha', arguments: JSON.stringify({ value: big }) },
      { type: 'function_call', call_id: 'b', name: 'beta', arguments: '{"other":7}' },
    ] } };
    upstream.on('request', async (req,res) => {
      paths.push(req.url ?? '');
      authorization.push(req.headers.authorization === 'Bearer synthetic-bridge');
      for await (const chunk of req) { void chunk; }
      if (req.url?.includes('chat/completions')) {
        res.writeHead(400, { 'content-type':'application/json' });
        res.end(JSON.stringify({ error: { message: 'Function tools with reasoning_effort are not supported.' } }));
        return;
      }
      await writeSseChunks(res, [
        { type: 'response.output_item.added', output_index: 0, item: { type:'function_call', call_id:'a', name:'alpha' } },
        { type: 'response.output_item.added', output_index: 1, item: { type:'function_call', call_id:'b', name:'beta' } },
        { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"value":"' },
        { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"other":7}' },
        { type: 'response.function_call_arguments.delta', output_index: 0, delta: big + '"}' },
        completed, completed,
      ]);
    });
    proxy = await startOpenAIParamProxy({ upstreamUrl: base });
    const res = await fetch(proxy.url + '/api/v1/chat/completions?fixture=1', {
      method:'POST', headers:{'content-type':'application/json', authorization:'Bearer synthetic-bridge'},
      body: JSON.stringify({...body, tools:[tool]}),
    });
    const text = await res.text();
    const chunks = text.split('\n').filter(line => line.startsWith('data: {')).map(line => JSON.parse(line.slice(6)));
    const args = new Map<number,string>();
    const ids: string[] = [];
    for (const chunk of chunks) {
      for (const call of chunk.choices?.[0]?.delta?.tool_calls ?? []) {
        if (call.id) ids.push(call.id);
        args.set(call.index, (args.get(call.index) ?? '') + (call.function?.arguments ?? ''));
      }
    }
    expect(ids).toEqual(['a','b']);
    expect(JSON.parse(args.get(0)!)).toEqual({value:big});
    expect(JSON.parse(args.get(1)!)).toEqual({other:7});
    expect(chunks.filter(c => c.choices?.[0]?.finish_reason === 'tool_calls')).toHaveLength(1);
    expect(text.split('data: [DONE]').length - 1).toBe(1);
    expect(paths).toEqual(['/api/v1/chat/completions?fixture=1','/api/v1/responses?fixture=1']);
    expect(authorization).toEqual([true,true]);
  });

  it.each(['', '{broken'])('bridge malformed JSON returns failure instead of empty success', async invalid => {
    upstream.on('request', async (req,res) => {
      for await (const chunk of req) { void chunk; }
      if (req.url?.includes('chat/completions')) {
        res.writeHead(400, { 'content-type':'application/json' }); res.end(JSON.stringify(responseError)); return;
      }
      res.writeHead(200, { 'content-type':'application/json' }); res.end(invalid);
    });
    proxy = await startOpenAIParamProxy({ upstreamUrl: base });
    const res = await fetch(proxy.url + '/v1/chat/completions', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({...body,stream:false,tools:[tool]}),
    });
    expect(res.status).toBe(502);
    expect(await res.text()).toContain('invalid body');
  });

  it('param proxy times out before first token with exactly one request', async () => {
    let calls = 0;
    upstream.on('request', async req => { calls++; for await (const chunk of req) { void chunk; } });
    proxy = await startOpenAIParamProxy({ upstreamUrl:base, timeoutMs:50 });
    const res = await fetch(proxy.url + '/v1/chat/completions', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
    expect(res.status).toBe(502);
    expect(await res.text()).toContain('timeout');
    expect(calls).toBe(1);
  });
});
