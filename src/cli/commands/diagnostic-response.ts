// Validate only the small, non-sensitive diagnostic response contract.
// Nothing from the upstream response is rendered or executed.
export type ApiMode = 'openai' | 'anthropic' | 'responses';
type Obj = Record<string, unknown>;
const record = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const objects = (value: unknown): Obj[] => Array.isArray(value) && value.every(record) ? value : [];
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const argsObject = (value: unknown): boolean => {
  try { return typeof value === 'string' && record(JSON.parse(value)); } catch { return false; }
};
const toolName = (value: unknown) => value === 'diagnostic_noop';
const openaiTool = (tool: Obj) => nonempty(tool.id) && tool.type === 'function' &&
  record(tool.function) && toolName(tool.function.name) && argsObject(tool.function.arguments);
const anthropicTool = (tool: Obj) => nonempty(tool.id) && toolName(tool.name) && record(tool.input);
const responsesTool = (tool: Obj) => nonempty(tool.call_id) && toolName(tool.name) && argsObject(tool.arguments);
const isError = (value: Obj) => value.error != null || value.type === 'error' ||
  ['response.failed','response.incomplete','response.error'].includes(String(value.type));

export function validateDiagnosticJson(value: unknown, mode: ApiMode, check: string): 'ok'|'invalid'|'no-tool' {
  if (!record(value) || isError(value)) return 'invalid';
  if (check === 'catalog') return Array.isArray(value.data) && value.data.every(item => record(item) && nonempty(item.id)) ? 'ok' : 'invalid';
  let text = false, calls: Obj[] = [], callsValid = false, malformedCalls = false;
  if (mode === 'openai') {
    const choices = objects(value.choices);
    if (!choices.length || choices.some(choice => !record(choice.message))) return 'invalid';
    const messages = choices.map(choice => choice.message as Obj);
    text = messages.some(message => nonempty(message.content));
    malformedCalls = messages.some(message => message.tool_calls != null &&
      (!Array.isArray(message.tool_calls) || !message.tool_calls.every(record)));
    calls = messages.flatMap(message => objects(message.tool_calls));
    callsValid = calls.length > 0 && calls.every(openaiTool);
  } else if (mode === 'anthropic') {
    const blocks = objects(value.content);
    text = blocks.some(block => block.type === 'text' && nonempty(block.text));
    calls = blocks.filter(block => block.type === 'tool_use');
    callsValid = calls.length > 0 && calls.every(anthropicTool);
  } else {
    if (value.status != null && value.status !== 'completed') return 'invalid';
    const output = objects(value.output);
    text = output.some(item => item.type === 'message' && objects(item.content).some(block => block.type === 'output_text' && nonempty(block.text)));
    calls = output.filter(item => item.type === 'function_call');
    callsValid = calls.length > 0 && calls.every(responsesTool);
  }
  if (malformedCalls || (calls.length > 0 && !callsValid)) return 'invalid';
  if (check === 'tools') return callsValid ? 'ok' : text ? 'no-tool' : 'invalid';
  return text || callsValid ? 'ok' : 'invalid';
}

export function validateDiagnosticSse(raw: string, mode: ApiMode): boolean {
  // SSE events may have multiple data lines and comments. Never consider
  // a terminator alone (or an error followed by one) a successful stream.
  let payload = false, terminal = false, started = false, finished = false;
  const openBlocks = new Set<number>();
  const closedBlocks = new Set<number>();
  const normalized = raw.replace(/\r\n/g,'\n').replace(/\r/g,'\n');
  if (!normalized.endsWith('\n\n')) return false;
  for (const block of normalized.split('\n\n')) {
    const lines=block.split('\n');
    const eventName=lines.find(line=>line.startsWith('event:'))?.slice(6).trim();
    if(eventName==='error' || eventName==='response.failed' || eventName==='response.incomplete')return false;
    const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /,'')).join('\n');
    if (!data) continue;
    if (terminal) return false;
    if (data === '[DONE]') {
      if (mode !== 'openai' || !finished) return false;
      terminal = true; continue;
    }
    let event: unknown;
    try { event = JSON.parse(data); } catch { return false; }
    if (!record(event) || isError(event)) return false;
    if(mode!=='openai' && eventName && eventName!==event.type)return false;
    if (mode === 'openai') {
      if (!Array.isArray(event.choices) || !event.choices.every(record)) return false;
      if (!event.choices.length && !record(event.usage)) return false;
      if (finished && event.choices.length) return false;
      for (const choice of objects(event.choices)) {
        if (!record(choice.delta)) return false;
        if (nonempty(choice.delta.content)) payload = true;
        if (choice.finish_reason === 'stop' || choice.finish_reason === 'length' || choice.finish_reason === 'tool_calls') finished = true;
      }
    } else if (mode === 'anthropic') {
      switch (event.type) {
        case 'message_start': if (started || !record(event.message)) return false; started = true; break;
        case 'content_block_start':
          if (!started || !record(event.content_block) || typeof event.index!=='number' || !Number.isInteger(event.index) || event.index<0 ||
            openBlocks.has(event.index) || closedBlocks.has(event.index)) return false;
          openBlocks.add(event.index);
          if (event.content_block.type === 'text' && nonempty(event.content_block.text)) payload = true; break;
        case 'content_block_delta':
          if (!started || !record(event.delta) || typeof event.index!=='number' || !openBlocks.has(event.index)) return false;
          if (event.delta.type === 'text_delta' && nonempty(event.delta.text)) payload = true; break;
        case 'content_block_stop':
          if(typeof event.index!=='number' || !openBlocks.delete(event.index))return false;
          closedBlocks.add(event.index);break;
        case 'message_delta': if (!started || openBlocks.size) return false; break;
        case 'ping': break;
        case 'message_stop': if (!started || openBlocks.size) return false; terminal = true; break;
        default: return false;
      }
    } else {
      if (event.type === 'response.completed') {
        if (validateDiagnosticJson(event.response,mode,'response') !== 'ok') return false;
        payload = true; terminal = true;
      } else if (event.type === 'response.output_text.delta') {
        if (typeof event.delta !== 'string') return false;
        if (nonempty(event.delta)) payload = true;
      } else if (typeof event.type !== 'string' || !/^response\.(?:created|in_progress|output_item\.|content_part\.|output_text\.|function_call_arguments\.|reasoning)/.test(event.type)) return false;
    }
  }
  return payload && terminal;
}
