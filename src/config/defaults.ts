import type { ProviderType } from './schema.js';

/**
 * Default base URLs for OpenAI-compatible providers.
 *
 * These URLs include the /v1 path segment because consuming
 * agents/SDKs (Codex, Qwen, OpenCode, Copilot, Goose) append
 * their own endpoint paths after the base URL.
 */
export const DEFAULT_BASE_URLS: Partial<Record<ProviderType, string>> = {
  'openai-compatible': 'https://api.openai.com/v1',
  'anthropic-compatible': 'https://api.anthropic.com',
  fireworks: 'https://api.fireworks.ai/inference/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};

/**
 * Default base URLs for Anthropic-compatible endpoints used by Claude Code.
 *
 * Claude Code expects these for non-Anthropic providers that speak the
 * Anthropic wire protocol.  Paths intentionally do NOT include /v1 because
 * Claude Code (or the Anthropic SDK) appends it internally.
 */
export const DEFAULT_ANTHROPIC_BASE_URLS: Partial<Record<ProviderType, string>> = {
  fireworks: 'https://api.fireworks.ai/inference',
  openrouter: 'https://openrouter.ai/api',
  'openai-compatible': 'https://api.openai.com/v1',
};

/** Explicit service/region choices, not automatic routing or discovery. */
export const PROVIDER_PRESETS: ReadonlyArray<{name:string;type:ProviderType;detail:string;baseUrl?:string;portable?:boolean}> = [
  { name:'OpenAI',type:'openai-compatible',detail:'Chat Completions API' },
  { name:'Anthropic',type:'anthropic-compatible',detail:'Messages API' },
  { name:'OpenRouter',type:'openrouter',detail:'Multiple API formats' },
  { name:'Fireworks',type:'fireworks',detail:'Hosted models' },
  { name:'Custom endpoint',type:'openai-compatible',detail:'Choose the API format in the connection form' },
  { name:'DeepSeek',type:'openai-compatible',baseUrl:'https://api.deepseek.com',detail:'API key',portable:true },
  { name:'DashScope (Singapore)',type:'openai-compatible',baseUrl:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',detail:'Singapore key',portable:true },
  { name:'DashScope (Beijing)',type:'openai-compatible',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',detail:'Beijing key',portable:true },
  { name:'DashScope (Virginia)',type:'openai-compatible',baseUrl:'https://dashscope-us.aliyuncs.com/compatible-mode/v1',detail:'US key',portable:true },
  { name:'DashScope (Hong Kong)',type:'openai-compatible',baseUrl:'https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1',detail:'Hong Kong key',portable:true },
  { name:'Moonshot (International)',type:'openai-compatible',baseUrl:'https://api.moonshot.ai/v1',detail:'International key',portable:true },
  { name:'Moonshot (China)',type:'openai-compatible',baseUrl:'https://api.moonshot.cn/v1',detail:'China key',portable:true },
  { name:'Ollama Cloud',type:'openai-compatible',baseUrl:'https://ollama.com/v1',detail:'Ollama API key',portable:true },
  { name:'LM Studio (token auth)',type:'openai-compatible',baseUrl:'http://localhost:1234/v1',detail:'Enable server token authentication first' },
];

export function providerConnectionChanged(
  previous:{type:string;baseUrl?:string;customApiModes?:{openai:boolean;anthropic:boolean;responses:boolean}},
  next:{type:string;baseUrl?:string;customApiModes?:{openai:boolean;anthropic:boolean;responses:boolean}},
):boolean {
  const endpoint=(item:typeof previous)=>(item.baseUrl || DEFAULT_BASE_URLS[item.type as ProviderType] || '').replace(/\/+$/,'');
  const modes=(item:typeof previous)=>item.type==='custom-api'?[item.customApiModes?.openai,item.customApiModes?.anthropic,item.customApiModes?.responses].join(','):'';
  return previous.type!==next.type || endpoint(previous)!==endpoint(next) || modes(previous)!==modes(next);
}
