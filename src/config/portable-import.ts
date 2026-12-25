import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { PortableConfigSchema, isKnownEndpoint, type PortableConfig } from './portable-config.js';
import { DEFAULT_BASE_URLS } from './defaults.js';
import { AgentOConfigSchema, type AgentOConfig, type Provider, type Profile } from './schema.js';
import { validateProvider, validateProfile } from './validation.js';
import { mutateConfig } from './store.js';

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export async function readPortableFile(path: string) {
  if (!(await stat(path)).isFile()) throw new Error('Import requires a regular JSON file.');
  const handle = await open(path,'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > 4*1024*1024) throw new Error('Import requires a regular JSON file up to 4 MiB.');
    const bytes = await handle.readFile();
    if (bytes.length > 4*1024*1024) throw new Error('Import exceeds 4 MiB.');
    let raw:unknown;
    try { raw=JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('Invalid import JSON.'); }
    const parsed=PortableConfigSchema.safeParse(raw);
    if (!parsed.success) throw new Error('Unsupported or invalid portable config format.');
    return { document:parsed.data, fingerprint:digest(bytes) };
  } finally { await handle.close(); }
}

function unique(items: {id:string;name:string}[]) {
  return items.every(item => item.name.trim().length>0) && new Set(items.map(item=>item.id)).size===items.length &&
    new Set(items.map(item=>item.name.trim().toLowerCase())).size===items.length;
}
const modeKey = (p: Pick<Provider,'type'|'customApiModes'>) => p.type==='custom-api'
  ? [Boolean(p.customApiModes?.openai),Boolean(p.customApiModes?.anthropic),Boolean(p.customApiModes?.responses)].join(',') : '';
export function checkedUrl(raw:string) {
  let url:URL;
  try { url=new URL(raw); } catch { throw new Error('Enter a valid endpoint URL.'); }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('Endpoint must be HTTP(S) without embedded credentials, query or fragment.');
  return raw.replace(/\/+$/, '');
}
function knownAddress(p:PortableConfig['providers'][number]) {
  if (p.endpoint==='manual') {
    if (p.baseUrl!==undefined) throw new Error('Manual endpoints must not include an address in the portable file.');
    return undefined;
  }
  if (p.endpoint==='known') {
    if (!p.baseUrl || !isKnownEndpoint(p.type,p.baseUrl)) throw new Error('Unrecognized public endpoint. Use manual binding.');
    return p.baseUrl;
  }
  if (p.baseUrl!==undefined || !DEFAULT_BASE_URLS[p.type]) throw new Error('Invalid default endpoint.');
  return DEFAULT_BASE_URLS[p.type];
}
// Known public endpoints can be shown in full. For manually entered addresses
// only the origin is shown; path segments may themselves contain credentials.
export function describeImportEndpoint(raw: string, manual: boolean): string {
  const address = checkedUrl(raw);
  return manual ? new URL(address).origin + ' (path hidden)' : address;
}
function mergeRecords<T>(local: T[], incoming: T[], key: (item: T) => string): T[] {
  if (new Set(local.map(key)).size !== local.length || new Set(incoming.map(key)).size !== incoming.length)
    throw new Error('Duplicate model records; resolve conflicts first.');
  const remaining = new Map(incoming.map(item => [key(item), item]));
  const merged = local.map(item => {
    const replacement = remaining.get(key(item));
    remaining.delete(key(item));
    return replacement ?? item;
  });
  return [...merged, ...remaining.values()];
}
function mergeProfile(local: Profile | undefined, incoming: Profile): Profile {
  if (!local) return incoming;
  if (local.models[0]?.providerId !== incoming.models[0]?.providerId)
    throw new Error('Profile identity conflict: provider changed.');
  if (Boolean(local.modelSettings) !== Boolean(incoming.modelSettings))
    throw new Error('Profile identity conflict: explicit and legacy assignments differ.');
  const models = mergeRecords(local.models, incoming.models, m => m.model);
  const old = local.modelSettings, fresh = incoming.modelSettings;
  const merged = {...incoming, models};
  if (old && fresh) merged.modelSettings = {
    ...old, ...fresh,
    ...(old.claude || fresh.claude ? {claude: {...old.claude, ...fresh.claude}} : {}),
    ...(old.codex || fresh.codex ? {codex: {...old.codex, ...fresh.codex}} : {}),
  };
  return merged;
}
function modelChanges<T>(local: T[], incoming: T[], key: (item: T) => string): string[] {
  return incoming.flatMap(item => {
    const old = local.find(entry => key(entry) === key(item));
    return !old ? ['add ' + key(item)] : JSON.stringify(old) !== JSON.stringify(item) ? ['update ' + key(item)] : [];
  });
}
function assignmentChanges(local: Profile | undefined, next: Profile): string[] {
  const read = (profile: Profile | undefined) => {
    const m = profile?.modelSettings;
    return {defaultModel:m?.defaultModel, 'Claude haiku':m?.claude?.haiku, 'Claude sonnet':m?.claude?.sonnet,
      'Claude opus':m?.claude?.opus, 'Claude fable':m?.claude?.fable, 'Codex defaultModel':m?.codex?.defaultModel};
  };
  const before = read(local);
  return Object.entries(read(next)).flatMap(([key,value]) => before[key as keyof typeof before] !== value
    ? [key + ': ' + (value ?? '(unset)')] : []);
}
export interface ImportBinding { key?: string; url?: string }
export interface ImportPlan {
  document:PortableConfig;
  localFingerprint:string;
  providers:Array<{id:string;name:string;needsKey:boolean;needsUrl:boolean;existing:boolean;type:Provider['type'];apiModes:string;destination:string;changes:string[]}>;
  profiles:Array<{id:string;name:string;existing:boolean;changes:string[]}>;
  applySettings:boolean;
}
export function planPortableImport(document:PortableConfig,current:AgentOConfig):ImportPlan {
  if (!unique(document.providers)||!unique(document.profiles)||!unique(current.providers)||!unique(current.profiles))
    throw new Error('Duplicate provider or profile IDs/names; resolve conflicts first.');
  // Validate all role references before collecting any secret.
  for (const profile of document.profiles) {
    try { validateProfile(profile,document.profiles,document.providers,profile.id); }
    catch { throw new Error('Invalid imported profile references or model assignments.'); }
    if (!document.providers.some(p=>p.id===profile.models[0]?.providerId)) throw new Error('Unknown imported provider.');
    const local=current.profiles.find(p=>p.id===profile.id);
    if (current.profiles.some(p=>p.id!==profile.id && p.name.trim().toLowerCase()===profile.name.trim().toLowerCase()) || (local && local.name!==profile.name))
      throw new Error('Profile identity conflict. Resolve IDs and names first.');
  }
  const providers=document.providers.map(p=>{
    const local=current.providers.find(entry=>entry.id===p.id);
    const address=knownAddress(p);
    if (p.type==='custom-api' && !Object.values(p.customApiModes??{}).some(Boolean)) throw new Error('Custom endpoint requires an API mode.');
    if (current.providers.some(entry=>entry.id!==p.id && entry.name.trim().toLowerCase()===p.name.trim().toLowerCase()) ||
      (local && (local.name!==p.name || local.type!==p.type || modeKey(local)!==modeKey(p))))
      throw new Error('Provider identity or protocol conflict. Existing credentials will not be transferred.');
    if (local && address!==undefined && checkedUrl(local.baseUrl??DEFAULT_BASE_URLS[local.type]??'')!==checkedUrl(address))
      throw new Error('Provider endpoint conflict. Existing credentials will not be transferred.');
    const merged = mergeRecords(local?.models ?? [], p.models, m => m.name);
    return {id:p.id,name:p.name,needsKey:!local,needsUrl:address===undefined,existing:!!local,
      type:p.type,apiModes:p.type==='custom-api' ? Object.entries(p.customApiModes??{}).filter(([,enabled])=>enabled).map(([mode])=>mode).join(', ') :
        ({'openai-compatible':'Chat Completions','anthropic-compatible':'Messages','responses-compatible':'Responses',
          fireworks:'Chat Completions / Messages',openrouter:'Chat Completions / Messages / Responses'} as const)[p.type],
      destination:address===undefined?'manual endpoint (not bound yet)':describeImportEndpoint(address,false),
      changes:modelChanges(local?.models??[],merged,m=>m.name)};
  });
  return {document,localFingerprint:digest(JSON.stringify(current)),providers,
    profiles:document.profiles.map(p=>{
      const local=current.profiles.find(entry=>entry.id===p.id);
      const merged=mergeProfile(local,p);
      try { validateProfile(merged,document.profiles,document.providers,p.id); }
      catch { throw new Error('Invalid merged profile assignments. Resolve model conflicts first.'); }
      return {id:p.id,name:p.name,existing:!!local,changes:[
        ...modelChanges(local?.models??[],merged.models,m=>m.model),
        ...assignmentChanges(local,merged),
      ]};
    }),
    applySettings:!current.providers.length&&!current.profiles.length&&JSON.stringify(current.settings)===JSON.stringify(AgentOConfigSchema.parse({}).settings)};
}
export function materializeImport(plan:ImportPlan,current:AgentOConfig,bindings:Map<string,ImportBinding>):AgentOConfig {
  if (digest(JSON.stringify(current))!==plan.localFingerprint) throw new Error('Local config changed. Review the import again.');
  const next=structuredClone(current);
  for (const p of plan.document.providers) {
    const local=next.providers.find(entry=>entry.id===p.id);
    const bound=bindings.get(p.id);
    const address=knownAddress(p)??checkedUrl(bound?.url??'');
    if (local && checkedUrl(local.baseUrl??DEFAULT_BASE_URLS[local.type]??'')!==checkedUrl(address))
      throw new Error('Provider endpoint conflict. Existing credentials will not be transferred.');
    const apiKey=local?.apiKey??bound?.key;
    if (!apiKey) throw new Error('Missing API key. Import not applied.');
    const provider:Provider={id:p.id,name:p.name,type:p.type,apiKey,models:mergeRecords(local?.models??[],p.models,m=>m.name),
      ...(local ? (local.baseUrl ? {baseUrl:local.baseUrl}: {}) : p.endpoint==='default'?{}:{baseUrl:address}),
      ...(p.customApiModes?{customApiModes:p.customApiModes}:{})};
    try { validateProvider(provider,next.providers,provider.id); }
    catch { throw new Error('Invalid provider connection or credentials.'); }
    next.providers=local?next.providers.map(entry=>entry.id===p.id?provider:entry):[...next.providers,provider];
  }
  for (const incoming of plan.document.profiles) {
    const p=mergeProfile(next.profiles.find(entry=>entry.id===incoming.id),incoming);
    try { validateProfile(p,next.profiles,next.providers,p.id); }
    catch { throw new Error('Invalid profile references or assignments.'); }
    next.profiles=next.profiles.some(entry=>entry.id===p.id)?next.profiles.map(entry=>entry.id===p.id?p:entry):[...next.profiles,p];
  }
  if (plan.applySettings) next.settings=plan.document.settings;
  return AgentOConfigSchema.parse(next);
}
export async function applyPortableImport(path:string,fingerprint:string,plan:ImportPlan,bindings:Map<string,ImportBinding>) {
  return mutateConfig(async current=>{
    if ((await readPortableFile(path)).fingerprint!==fingerprint) throw new Error('Import file changed. Review it again.');
    const next=materializeImport(plan,current,bindings);
    if (JSON.stringify(next)===JSON.stringify(current)) return false;
    Object.assign(current,next);
    return true;
  });
}
