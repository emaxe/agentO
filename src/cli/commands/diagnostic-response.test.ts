import { expect,it } from 'vitest';
import { validateDiagnosticJson as json, validateDiagnosticSse as sse } from './diagnostic-response.js';
it.each(['openai','anthropic','responses'] as const)('rejects empty and HTTP-200 error envelopes for %s',mode=>{
  expect(json({},mode,'response')).toBe('invalid');
  expect(json({error:{message:'hidden'},choices:[{message:{content:'OK'}}]},mode,'response')).toBe('invalid');
});
it('validates anthropic and responses text and tool shapes',()=>{
  expect(json({content:[{type:'text',text:'OK'}]},'anthropic','response')).toBe('ok');
  expect(json({content:[{type:'tool_use',id:'call',name:'diagnostic_noop',input:{}}]},'anthropic','tools')).toBe('ok');
  expect(json({content:[{type:'tool_use'}]},'anthropic','tools')).toBe('invalid');
  expect(json({output:[{type:'message',content:[{type:'output_text',text:'OK'}]}]},'responses','response')).toBe('ok');
  expect(json({output:[{type:'function_call',call_id:'call',name:'diagnostic_noop',arguments:'{}'}]},'responses','tools')).toBe('ok');
  expect(json({output:[{type:'function_call',call_id:'call',name:'diagnostic_noop',arguments:'not JSON'}]},'responses','tools')).toBe('invalid');
});
it('requires message start, content and stop in Anthropic SSE and a complete Responses output',()=>{
  const anthropic='data: {"type":"message_start","message":{}}\n\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\ndata: {"type":"content_block_stop","index":0}\n\ndata: {"type":"message_stop"}\n\n';
  expect(sse(anthropic,'anthropic')).toBe(true);
  expect(sse('data: {"type":"message_stop"}\n\n','anthropic')).toBe(false);
  expect(sse('data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n','responses')).toBe(true);
  expect(sse('data: {"type":"response.completed","response":{"output":[]}}\n\n','responses')).toBe(false);
});

it('rejects SSE error labels and orphan Anthropic content deltas',()=>{
  const error='event: error\ndata: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  expect(sse(error,'openai')).toBe(false);
  const orphan='data: {"type":"message_start","message":{}}\n\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\ndata: {"type":"message_stop"}\n\n';
  expect(sse(orphan,'anthropic')).toBe(false);
});
