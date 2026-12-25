/** Anthropic API request shape (subset used for conversion). */
export interface AnthropicRequest {
  model: string;
  messages: Array<{ role: string; content: unknown }>;
  max_tokens: number;
  system?: string;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
  tools?: Array<Record<string, unknown>>;
  tool_choice?: Record<string, unknown>;
}

/** OpenAI Chat Completions API request shape (subset used for conversion). */
export interface OpenAIRequest {
  model: string;
  messages: Array<{
    role: string;
    content?: unknown;
    name?: string;
    tool_call_id?: string;
    tool_calls?: Array<Record<string, unknown>>;
  }>;
  max_tokens?: number;
  max_completion_tokens?: number;
  reasoning_effort?: string;
  temperature?: number;
  top_p?: number;
  stop?: string | string[];
  stream?: boolean;
  tools?: Array<Record<string, unknown>>;
  tool_choice?: unknown;
}

/** Convert an Anthropic-style request into an OpenAI-compatible request. */
export function convertRequest(req: AnthropicRequest): OpenAIRequest {
  const messages: OpenAIRequest['messages'] = [];

  if (req.system) {
    messages.push({ role: 'system', content: req.system });
  }

  for (const msg of req.messages) {
    const converted = convertMessage(msg);
    if (Array.isArray(converted)) {
      messages.push(...converted);
    } else {
      messages.push(converted);
    }
  }

  const result: OpenAIRequest = {
    model: req.model,
    messages,
    temperature: req.temperature,
    top_p: req.top_p,
    stop: req.stop_sequences,
    stream: req.stream,
    tools: req.tools ? req.tools.map(convertTool) : undefined,
    tool_choice: req.tool_choice ? convertToolChoice(req.tool_choice) : undefined,
  };

  if (requiresMaxCompletionTokens(req.model)) {
    result.max_completion_tokens = req.max_tokens;
  } else {
    result.max_tokens = req.max_tokens;
  }

  const withReasoning = withReasoningDisabledForTools(result);
  return withReasoning;
}

/** Model name without a provider prefix, trimmed and lower-cased. */
function normalizeModelName(model: string): string {
  return model
    .slice(model.lastIndexOf('/') + 1)
    .trim()
    .toLowerCase();
}

/** Major version of a `gpt-N…` model name, or `undefined` for other names. */
export function gptMajorVersion(model: string): number | undefined {
  const match = /^gpt-(\d+)/.exec(normalizeModelName(model));
  return match ? Number(match[1]) : undefined;
}

/**
 * Whether a model rejects `max_tokens` and requires `max_completion_tokens`.
 *
 * Covers the o-series (o1, o3, o4, …) and gpt-5 and newer families
 * (gpt-5.x, gpt-6, …). Older chat models (gpt-4.x, gpt-3.5) still take
 * `max_tokens`. The name is compared without a provider prefix, so
 * `openai/gpt-6.1-terra` resolves the same as `gpt-6.1-terra`.
 */
export function requiresMaxCompletionTokens(model: string): boolean {
  const name = normalizeModelName(model);
  if (/^o\d/.test(name)) return true;

  const major = gptMajorVersion(model);
  return major !== undefined && major >= 5;
}

/**
 * Whether `reasoning_effort` must be `none` for function tools to work.
 *
 * gpt-6 and newer reject function tools together with reasoning on
 * `/v1/chat/completions`: every request carrying `tools` must also disable
 * reasoning. gpt-5.x still accepts both.
 */
export function requiresReasoningDisabledForTools(model: string): boolean {
  const major = gptMajorVersion(model);
  return major !== undefined && major >= 6;
}

/**
 * Detects the upstream 400 that rejects function tools while reasoning is on.
 *
 * The model-name heuristic can lag behind new families, so the proxies use
 * this to retry once with `reasoning_effort: 'none'`.
 */
export function isToolsReasoningUnsupportedError(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return false;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== 'string') return false;
  const lower = message.toLowerCase();
  return lower.includes('function tools') && lower.includes('reasoning_effort');
}

/**
 * Detects the upstream 400 that rejects the value `none` for
 * `reasoning_effort`, which reasoning-only models (gpt-6.1-sol, gpt-6-astra)
 * answer with "does not support 'none'". Their Chat Completions endpoint
 * cannot serve function tools at all, so the proxies use this to replay the
 * request through the Responses API.
 */
export function isReasoningEffortValueUnsupportedError(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return false;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== 'string') return false;
  const lower = message.toLowerCase();
  return lower.includes('reasoning_effort') && lower.includes('does not support');
}

/**
 * Returns a copy of `req` with `reasoning_effort: 'none'` when the model needs
 * it for function tools. Requests without tools, other model families and
 * already-disabled reasoning are returned unchanged.
 */
export function withReasoningDisabledForTools<T extends OpenAIRequest>(req: T): T {
  if (!requiresReasoningDisabledForTools(req.model)) return req;
  if (!Array.isArray(req.tools) || req.tools.length === 0) return req;
  if (req.reasoning_effort === 'none') return req;
  return { ...req, reasoning_effort: 'none' };
}

/**
 * Detects the upstream 400 that flags `max_tokens` as unsupported.
 *
 * The model-name heuristic can lag behind new families, so the proxy uses this
 * to retry once with `max_completion_tokens`.
 */
export function isMaxTokensUnsupportedError(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return false;
  const message = (error as { message?: unknown }).message;
  if (typeof message !== 'string') return false;
  return message.includes('max_tokens') && message.includes('max_completion_tokens');
}

/** Returns a copy of `req` with `max_tokens` renamed to `max_completion_tokens`. */
export function withMaxCompletionTokens<T extends OpenAIRequest>(req: T): T {
  if (req.max_tokens === undefined || req.max_completion_tokens !== undefined) return req;
  const { max_tokens: maxTokens, ...rest } = req;
  return { ...rest, max_completion_tokens: maxTokens } as T;
}

/** Convert a single Anthropic message into one or more OpenAI messages. */
function convertMessage(
  msg: AnthropicRequest['messages'][number],
): OpenAIRequest['messages'][number] | OpenAIRequest['messages'] {
  const role = msg.role;
  const content = msg.content;

  if (role === 'assistant' && Array.isArray(content)) {
    const textParts: string[] = [];
    const toolCalls: Array<Record<string, unknown>> = [];
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      if (block.type === 'text') {
        textParts.push(String(block.text ?? ''));
      } else if (block.type === 'tool_use') {
        let args: string;
        try {
          args = JSON.stringify(block.input ?? {});
        } catch {
          args = '{}';
        }
        toolCalls.push({
          id: String(block.id ?? ''),
          type: 'function',
          function: {
            name: String(block.name ?? ''),
            arguments: args,
          },
        });
      }
    }
    const result: OpenAIRequest['messages'][number] = { role: 'assistant' };
    const text = textParts.join('');
    if (text) result.content = text;
    if (toolCalls.length) result.tool_calls = toolCalls;
    return result;
  }

  if (role === 'user' && Array.isArray(content)) {
    const toolResults: OpenAIRequest['messages'] = [];
    const textParts: string[] = [];
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      if (block.type === 'tool_result') {
        let stringifiedContent: string;
        try {
          stringifiedContent =
            typeof block.content === 'string'
              ? block.content
              : block.content === undefined
                ? ''
                : JSON.stringify(block.content);
        } catch {
          stringifiedContent = '';
        }
        toolResults.push({
          role: 'tool',
          tool_call_id: String(block.tool_use_id ?? ''),
          content: stringifiedContent,
        });
      } else if (block.type === 'text') {
        textParts.push(String(block.text ?? ''));
      }
    }
    if (textParts.length > 0) {
      // Text parts must come AFTER tool messages: OpenAI requires all tool role messages
      // to immediately follow the assistant message that issued the tool_calls.
      toolResults.push({ role: 'user', content: textParts.join('') });
    }
    return toolResults;
  }

  return { role, content };
}

/** Convert an Anthropic tool definition into an OpenAI tool definition. */
function convertTool(tool: Record<string, unknown>): Record<string, unknown> {
  const fn: Record<string, unknown> = {};
  if ('name' in tool) fn.name = tool.name;
  if ('description' in tool) fn.description = tool.description;
  if ('input_schema' in tool) fn.parameters = tool.input_schema;
  return { type: 'function', function: fn };
}

/** Convert an Anthropic tool_choice value into an OpenAI tool_choice value. */
function convertToolChoice(toolChoice: Record<string, unknown>): unknown {
  if (!('type' in toolChoice)) {
    return toolChoice;
  }
  // Anthropic tool_choice.type values mapped to OpenAI equivalents.
  switch (toolChoice.type) {
    case 'auto':
      return 'auto';
    case 'any':
      return 'required';
    case 'none':
      return 'none';
    case 'tool':
      return { type: 'function', function: { name: String(toolChoice.name ?? '') } };
    default:
      return toolChoice;
  }
}

/** Anthropic API response shape (subset used for conversion). */
export interface AnthropicResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  content: Array<Record<string, unknown>>;
  model: string;
  stop_reason: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' | null;
  usage: { input_tokens: number; output_tokens: number };
  [key: string]: unknown;
}

/** Convert an OpenAI chat completion response into an Anthropic-compatible response. */
export function convertResponse(res: unknown): AnthropicResponse {
  if (typeof res !== 'object' || res === null) {
    throw new Error('Invalid OpenAI response');
  }
  const r = res;
  const choices = isRecord(r) ? r.choices : undefined;
  const choice =
    Array.isArray(choices) && choices.length > 0 && isRecord(choices[0]) ? choices[0] : {};
  const message = isRecord(choice.message) ? choice.message : {};
  const finishReason = String(choice.finish_reason ?? 'stop');

  const content: Array<Record<string, unknown>> = [];

  if (typeof message.content === 'string' && message.content) {
    content.push({ type: 'text', text: message.content });
  }

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : undefined;
  if (toolCalls) {
    for (const tc of toolCalls) {
      if (!isRecord(tc)) continue;
      if (!isRecord(tc.function)) continue;
      const fn = tc.function;
      let input: unknown = {};
      try {
        input = JSON.parse(String(fn.arguments ?? '{}'));
      } catch {
        input = {};
      }
      content.push({
        type: 'tool_use',
        id: String(tc.id ?? ''),
        name: String(fn.name ?? ''),
        input,
      });
    }
  }

  const rawUsage = isRecord(r) && isRecord(r.usage) ? r.usage : undefined;
  const inputTokens = typeof rawUsage?.prompt_tokens === 'number' ? rawUsage.prompt_tokens : 0;
  const outputTokens =
    typeof rawUsage?.completion_tokens === 'number' ? rawUsage.completion_tokens : 0;

  return {
    id: String(isRecord(r) ? (r.id ?? '') : ''),
    type: 'message',
    role: 'assistant',
    content,
    model: String(isRecord(r) ? (r.model ?? '') : ''),
    stop_reason: mapFinishReason(finishReason),
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
    },
  };
}

/** Map an OpenAI finish_reason string to the Anthropic stop_reason equivalent. */
function mapFinishReason(fr: string): AnthropicResponse['stop_reason'] {
  switch (fr) {
    case 'stop':
      return 'end_turn';
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
      return 'tool_use';
    default:
      return 'end_turn';
  }
}

/** Type guard for plain objects. */
function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null;
}

/** Convert an OpenAI-style error into an Anthropic-style error record. */
export function convertError(err: unknown): Record<string, unknown> {
  if (typeof err === 'string') {
    return { type: 'error', error: { type: 'api_error', message: err } };
  }
  if (!isRecord(err)) {
    return { type: 'error', error: { type: 'api_error', message: String(err) } };
  }
  if (isRecord(err.error)) {
    const inner = err.error;
    return {
      type: 'error',
      error: {
        type: String(inner.type ?? 'api_error'),
        message: String(inner.message ?? 'Unknown error'),
      },
    };
  }
  return {
    type: 'error',
    error: { type: 'api_error', message: String(err.message ?? 'Unknown error') },
  };
}

/** Mutable state accumulated while streaming an OpenAI chat completion into Anthropic SSE events. */
export interface StreamState {
  id: string;
  model: string;
  initialized: boolean;
  currentBlockType: 'text' | 'tool_use' | null;
  currentBlockIndex: number | null;
  finished: boolean;
  pendingText: string;
  toolCalls: Map<
    number,
    { id: string; name: string; arguments: string; blockIndex: number | null }
  >;
  nextBlockIndex: number;
  /** Output token count: real value when provider includes usage in SSE, otherwise chunk count approximation. */
  outputTokens: number;
  /** Input token count from provider usage data; 0 until received. */
  inputTokens: number;
}

/** Create a fresh {@link StreamState} for a single streaming session. */
export function createStreamState(id: string, model: string): StreamState {
  return {
    id,
    model,
    initialized: false,
    currentBlockType: null,
    currentBlockIndex: null,
    finished: false,
    pendingText: '',
    toolCalls: new Map(),
    nextBlockIndex: 0,
    outputTokens: 0,
    inputTokens: 0,
  };
}

/**
 * Convert a single OpenAI streaming chunk into zero or more Anthropic SSE events.
 *
 * Mutates `state` to keep track of block indexes, initialization, and output tokens.
 */
export function convertStreamChunk(
  chunk: unknown,
  state: StreamState,
): Array<Record<string, unknown>> {
  if (!isRecord(chunk)) return [];
  const choices = chunk.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    // Capture usage data that some providers send in a trailing chunk after message_stop.
    const lateUsage = isRecord(chunk.usage) ? chunk.usage : undefined;
    if (lateUsage) {
      if (typeof lateUsage.prompt_tokens === 'number') state.inputTokens = lateUsage.prompt_tokens;
      if (typeof lateUsage.completion_tokens === 'number')
        state.outputTokens = lateUsage.completion_tokens;
    }
    return [];
  }
  if (state.finished) return [];
  const choice = isRecord(choices[0]) ? choices[0] : {};
  const delta = isRecord(choice.delta) ? choice.delta : {};
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : null;

  const events: Array<Record<string, unknown>> = [];

  if (!state.initialized) {
    state.initialized = true;
    events.push({
      type: 'message_start',
      message: {
        id: state.id,
        type: 'message',
        role: 'assistant',
        model: state.model,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }

  const content = delta.content;
  if (typeof content === 'string' && content !== '' && state.currentBlockType === 'tool_use') {
    state.pendingText += content;
    state.outputTokens += 1;
  } else if (typeof content === 'string' && content !== '') {
    if (state.currentBlockType !== 'text') {
      if (state.currentBlockType !== null && state.currentBlockIndex !== null) {
        events.push({ type: 'content_block_stop', index: state.currentBlockIndex });
      }
      const idx = state.nextBlockIndex++;
      state.currentBlockType = 'text';
      state.currentBlockIndex = idx;
      events.push({
        type: 'content_block_start',
        index: idx,
        content_block: { type: 'text', text: '' },
      });
    }
    const idx = state.currentBlockIndex;
    if (idx !== null) {
      events.push({
        type: 'content_block_delta',
        index: idx,
        delta: { type: 'text_delta', text: content },
      });
    }
    state.outputTokens += 1;
  }

  const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : undefined;
  if (toolCalls) {
    for (const tc of toolCalls) {
      if (!isRecord(tc)) continue;
      const idx = typeof tc.index === 'number' ? tc.index : 0;
      let call = state.toolCalls.get(idx);
      if (!call) {
        const fn = isRecord(tc.function) ? tc.function : {};
        call = {
          id: typeof tc.id === 'string' ? tc.id : '',
          name: typeof fn.name === 'string' ? fn.name : '',
          arguments: '',
          blockIndex: null,
        };
        state.toolCalls.set(idx, call);
      }
      // Anthropic blocks must finish in sequence. Keep the first tool live and
      // buffer interleaved secondary tools until the finish frame.
      if (call.blockIndex === null && state.currentBlockType !== 'tool_use') {
        if (state.currentBlockType !== null && state.currentBlockIndex !== null) {
          events.push({ type: 'content_block_stop', index: state.currentBlockIndex });
        }
        const bIdx = state.nextBlockIndex++;
        state.currentBlockType = 'tool_use';
        state.currentBlockIndex = bIdx;
        call.blockIndex = bIdx;
        events.push({
          type: 'content_block_start',
          index: bIdx,
          content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} },
        });
      }
      const fn = isRecord(tc.function) ? tc.function : {};
      const argDelta = typeof fn.arguments === 'string' ? fn.arguments : undefined;
      if (argDelta !== undefined && argDelta !== '') {
        call.arguments += argDelta;
        if (call.blockIndex !== null) events.push({
          type: 'content_block_delta',
          index: call.blockIndex,
          delta: { type: 'input_json_delta', partial_json: argDelta },
        });
        state.outputTokens += 1;
      }
    }
  }

  if (finishReason !== null) {
    // Some providers (Groq, OpenRouter) include usage in the finish chunk itself.
    const finishUsage = isRecord(chunk.usage) ? chunk.usage : undefined;
    if (finishUsage) {
      if (typeof finishUsage.prompt_tokens === 'number')
        state.inputTokens = finishUsage.prompt_tokens;
      if (typeof finishUsage.completion_tokens === 'number')
        state.outputTokens = finishUsage.completion_tokens;
    }

    if (state.currentBlockType !== null && state.currentBlockIndex !== null) {
      events.push({ type: 'content_block_stop', index: state.currentBlockIndex });
      state.currentBlockType = null;
      state.currentBlockIndex = null;
    }
    for (const call of state.toolCalls.values()) {
      if (call.blockIndex !== null) continue;
      const index = state.nextBlockIndex++;
      call.blockIndex = index;
      events.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } });
      if (call.arguments) events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: call.arguments } });
      events.push({ type: 'content_block_stop', index });
    }
    if (state.pendingText) {
      const index = state.nextBlockIndex++;
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index, delta: { type: 'text_delta', text: state.pendingText } },
        { type: 'content_block_stop', index });
      state.pendingText = '';
    }
    state.finished = true;
    const stopReason = mapFinishReason(finishReason);
    events.push({
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: state.outputTokens },
    });
    events.push({ type: 'message_stop' });
  }

  return events;
}
