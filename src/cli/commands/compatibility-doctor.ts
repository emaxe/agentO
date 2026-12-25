import { readConfig } from '../../config/store.js';
import { AgentIdSchema, resolveCustomApiUrl } from '../../config/schema.js';
import { resolveLaunchReference } from '../../tui/quick-launch.js';
import { describeLaunchReview } from '../../launcher/preview.js';
import { DEFAULT_BASE_URLS, DEFAULT_ANTHROPIC_BASE_URLS } from '../../config/defaults.js';
import { calculateLaunchMaterial, claudeProxyKind, qwenProxyUpstreams } from '../../launcher/launch-plan.js';
import { startOpenAIProxy } from '../../proxy/openai-proxy.js';
import { startOpenAIParamProxy } from '../../proxy/openai-param-proxy.js';
import { startResponsesProxy } from '../../proxy/responses-proxy.js';
import { startAnthropicScrubberProxy } from '../../proxy/anthropic-scrubber.js';
import { validateDiagnosticJson, validateDiagnosticSse, type ApiMode } from './diagnostic-response.js';
import { resolveBaseModel } from '../../adapters/resolve-base-model.js';

type DiagnosticRoute = { kind: 'responses' | 'openai' | 'scrubber' | 'qwen'; upstream: string };
export async function inspectCompatibility(profileRef: string, agentRef: string) {
  const config = await readConfig();
  const profile = config.profiles.find(item => item.id === profileRef || item.name.toLowerCase() === profileRef.toLowerCase());
  const agentId = AgentIdSchema.parse(agentRef);
  if (!profile) throw new Error('Profile not found. Use agento profile list.');
  const ref = { profileId: profile.id, agentId, mode: config.settings.defaultLaunchMode, scope: config.settings.defaultConfigScope };
  const resolved = resolveLaunchReference(config, ref);
  if (!resolved.ok) throw new Error(resolved.reason);
  const { agent } = resolved.launch;
  const model = agent.adapter.resolveModel?.(profile, config.providers) ?? resolveBaseModel(profile, config.providers);
  const { preview } = await describeLaunchReview({ adapter: agent.adapter, profile, providers: config.providers, mode: ref.mode, scope: ref.scope }, config.settings.mergeAgentConfigs);
  const material = calculateLaunchMaterial({adapter:agent.adapter,profile,providers:config.providers});
  let route: DiagnosticRoute | undefined;
  if (agentId === 'claude-code') {
    const kind = claudeProxyKind(model.provider,material.config);
    const upstream = (material.config.env as Record<string,unknown> | undefined)?.ANTHROPIC_BASE_URL;
    if (kind && typeof upstream==='string') route={kind,upstream};
  } else if (agentId === 'qwen') {
    const upstreams=qwenProxyUpstreams(material.config);
    const selected=(material.config.modelProviders as Record<string,Array<{id:string;baseUrl:string}>> | undefined)?.openai?.find(entry=>entry.id===model.model.model);
    if(selected && upstreams.includes(selected.baseUrl)) route={kind:'qwen',upstream:selected.baseUrl};
  }
  return { preview, model, route, secrets: config.providers.map(provider => provider.apiKey) };
}

export type DiagnosticStatus = 'ok' | 'unavailable' | 'skipped' | 'unsupported';
export interface DiagnosticCheck { check: string; status: DiagnosticStatus; detail: string }
export const LIVE_LIMIT = 4;
const MAX_BODY = 256 * 1024;
export async function liveCompatibility(selection: Awaited<ReturnType<typeof inspectCompatibility>>, signal: AbortSignal): Promise<DiagnosticCheck[]> {
  const provider = selection.model.provider;
  const model = selection.model.model.model;
  const type = provider.type;
  const codex = selection.preview.agentId === 'codex';
  const claude = selection.preview.agentId === 'claude-code';
  const upstreamMode: ApiMode = selection.route ? selection.route.kind === 'qwen' ? 'openai' : selection.route.kind === 'scrubber' ? 'anthropic' : selection.route.kind : codex || type === 'responses-compatible' || (type === 'custom-api' && claude && !provider.customApiModes?.anthropic && !provider.customApiModes?.openai && provider.customApiModes?.responses) ? 'responses'
    : type === 'anthropic-compatible' || (claude && (type === 'fireworks' || type === 'openrouter')) || (type === 'custom-api' && claude && provider.customApiModes?.anthropic) ? 'anthropic' : 'openai';
  const mode:ApiMode=selection.route && selection.route.kind!=='qwen'?'anthropic':upstreamMode;
  const base = selection.route?.upstream ?? (type === 'custom-api' ? resolveCustomApiUrl(provider, upstreamMode) ?? (upstreamMode === 'responses' ? resolveCustomApiUrl(provider, 'openai') : undefined) : provider.baseUrl ?? (upstreamMode === 'anthropic' ? DEFAULT_ANTHROPIC_BASE_URLS[type] ?? DEFAULT_BASE_URLS[type] : DEFAULT_BASE_URLS[type]));
  const results: DiagnosticCheck[] = [];
  if (!base) return [{ check: 'network', status: 'unsupported', detail: 'No documented endpoint for this route.' }];
  const parsed = new URL(base);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash)
    return [{ check: 'network', status: 'unsupported', detail: 'Unsafe endpoint; no request sent.' }];
  const root = base.replace(/\/+$/, '');
  let endpoint = mode === 'anthropic' ? root.replace(/\/v1$/, '') + '/v1/messages'
    : mode === 'responses' ? root.replace(/\/responses$/, '') + '/responses'
      : root + '/chat/completions';
  const headersFor = (protocol: ApiMode): Record<string,string> => protocol === 'anthropic'
    ? { ...(provider.type==='openrouter'?{Authorization:'Bearer '+provider.apiKey}:{'x-api-key':provider.apiKey}), 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }
    : { Authorization: 'Bearer ' + provider.apiKey, 'Content-Type': 'application/json' };
  const updateAuth = (status:number, validated=false) => {
    const auth=results.find(item=>item.check==='auth');
    if(!auth)return;
    if(status===401||status===403){auth.status='unavailable';auth.detail='Credentials rejected';}
    else if(validated && auth.status!=='unavailable'){auth.status='ok';auth.detail='Validated request accepted credentials';}
  };
  const check = async (name: string, url: string, body?: unknown, stream = false, protocol:ApiMode=mode): Promise<number> => {
    if (signal.aborted) { results.push({ check: name, status: 'skipped', detail: 'Cancelled' }); return 0; }
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 10_000);
    try {
      const res = await fetch(url, { headers:headersFor(protocol), redirect: 'error', signal: controller.signal, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
      if (!res.ok) {
        updateAuth(res.status);
        let unsupported=false;
        if (res.status===400 && (name==='tools' || name==='streaming')) {
          const reader=res.body?.getReader();
          try {
            const first=await reader?.read();
            if (first?.value && first.value.byteLength<=MAX_BODY) {
              const code=JSON.parse(new TextDecoder().decode(first.value))?.error;
              unsupported=['unsupported_parameter','unsupported_value'].includes(code?.code) && (name==='tools'?code?.param==='tools':['stream','streaming'].includes(code?.param));
            }
          } catch { /* Unknown response remains unavailable. */ }
          finally { await reader?.cancel().catch(()=>{});reader?.releaseLock(); }
        } else await res.body?.cancel();
        results.push({ check: name, status: unsupported?'unsupported':'unavailable', detail: 'HTTP ' + res.status });
        return res.status;
      }
      const reader = res.body?.getReader();
      let bytes = 0, text = '';
      const decoder = new TextDecoder();
      if (reader) try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > MAX_BODY) throw new Error('Response limit');
          text += decoder.decode(next.value, { stream: true });
        }
        text += decoder.decode();
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const validation=stream ? (validateDiagnosticSse(text,protocol)?'ok':'invalid') : validateDiagnosticJson(JSON.parse(text),protocol,name);
      if(validation==='ok')updateAuth(res.status,true);
      results.push({check:name,status:validation==='ok'?'ok':validation==='no-tool'?'skipped':'unavailable',
        detail:validation==='ok'?'Validated protocol response':validation==='no-tool'?'Response did not exercise a tool call.':'Unexpected or incomplete protocol response'});
      return res.status;
    } catch {
      results.push({ check: name, status: signal.aborted ? 'skipped' : 'unavailable', detail: signal.aborted ? 'Cancelled' : 'Request failed, timed out or malformed response' });
      return 0;
    } finally { clearTimeout(timeout); signal.removeEventListener('abort', abort); }
  };
  const catalogRoot = upstreamMode === 'responses' ? root.replace(/\/responses$/, '') : upstreamMode === 'anthropic' ? root.replace(/\/v1$/, '') + '/v1' : root;
  const catalog = await check('catalog', catalogRoot + '/models',undefined,false,upstreamMode);
  const stopAfter=(code:number)=>code===0||code===401||code===403||code===402||code===429||code>=500;
  results.push({check:'auth',status:catalog===401||catalog===403?'unavailable':results.find(item=>item.check==='catalog')?.status==='ok'?'ok':'skipped',detail:catalog===401||catalog===403?'Credentials rejected':results.find(item=>item.check==='catalog')?.status==='ok'?'Catalog accepted credentials':'Not established from catalog'});
  if (stopAfter(catalog) || signal.aborted) {
    for (const name of ['response', 'streaming', 'tools', 'translation']) results.push({ check: name, status: 'skipped', detail: 'Authorization, quota, upstream failure or cancellation' });
    return results;
  }
  let proxy: {url:string; stop:()=>Promise<void>}|undefined;
  try {
    const route=selection.route;
    if(route && !signal.aborted){
      const options={upstreamUrl:route.upstream,timeoutMs:10_000,retry:false};
      proxy=route.kind==='qwen'?await startOpenAIParamProxy(options):route.kind==='openai'?await startOpenAIProxy(options):
        route.kind==='responses'?await startResponsesProxy(options):await startAnthropicScrubberProxy(options);
      endpoint=route.kind==='qwen'?proxy.url+new URL(route.upstream).pathname.replace(/\/+$/,'')+'/chat/completions':proxy.url+'/v1/messages';
    }
  const message = { role: 'user', content: 'Reply OK.' };
  const body = mode === 'responses' ? { model, input: [message], max_output_tokens: 32 }
    : { model, messages: [message], max_tokens: 32 };
  const response = await check('response', endpoint, body);
  if (stopAfter(response) || signal.aborted) {
    for (const name of ['streaming', 'tools', 'translation']) results.push({ check: name, status: 'skipped', detail: 'Authorization, quota, upstream failure or cancellation' });
    return results;
  }
  const streamed = await check('streaming', endpoint, { ...body, stream: true }, true);
  if (stopAfter(streamed) || signal.aborted) return [...results, { check: 'tools', status: 'skipped', detail: 'Authorization, quota, upstream failure or cancellation' }, { check: 'translation', status: 'skipped', detail: 'Not exercised' }];
  const tool = { name: 'diagnostic_noop', description: 'Diagnostic only, never executed', parameters: { type: 'object', properties: {} } };
  const tools = mode === 'anthropic' ? [{ name: tool.name, description: tool.description, input_schema: tool.parameters }]
    : mode === 'responses' ? [{ type: 'function', ...tool }] : [{ type: 'function', function: tool }];
  await check('tools', endpoint, { ...body, tools });
  const translated = !!proxy && results.some(item=>item.check==='response' && item.status==='ok');
  results.push({ check:'translation',status: translated?'ok':proxy?'unavailable':'skipped',
    detail:translated?'Validated response through launch proxy':proxy?'No valid translated response':'Selected model uses direct route; no translation required.' });
  return results;
  } catch {
    for(const name of ['response','streaming','tools','translation']) if(!results.some(item=>item.check===name))
      results.push({check:name,status:'unavailable',detail:'Diagnostic route could not be established.'});
    return results;
  } finally { await proxy?.stop(); }
}
