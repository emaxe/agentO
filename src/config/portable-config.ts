import { z } from 'zod';
import { DEFAULT_BASE_URLS, PROVIDER_PRESETS } from './defaults.js';
import { ProviderTypeSchema, ModelTierSchema, LaunchModeSchema, LaunchScopeSchema, type AgentOConfig, type ProviderType } from './schema.js';

// eslint-disable-next-line no-control-regex -- portable labels must be safe to display
const safeText = z.string().min(1).max(4096).refine(value => !/[\u0000-\u001f\u007f-\u009f]/.test(value) &&
  !/(?:^|[^\p{L}\p{N}_.@+-])[/\\]|[A-Za-z]:[/\\]|[/\\]{2}/u.test(value) &&
  !value.includes('://'));
const caps = z.strictObject({ image:z.boolean(),video:z.boolean(),audio:z.boolean() });
const modes = z.strictObject({ openai:z.boolean(),anthropic:z.boolean(),responses:z.boolean() });
const assignments = z.strictObject({ haiku:safeText.optional(),sonnet:safeText.optional(),opus:safeText.optional(),fable:safeText.optional() });
const profile = z.strictObject({
  id:z.guid(),name:safeText,
  models:z.array(z.strictObject({providerId:z.guid(),model:safeText,tier:ModelTierSchema.optional(),label:safeText.optional()})).min(1),
  modelSettings:z.strictObject({version:z.literal(1),defaultModel:safeText,claude:assignments.optional(),codex:z.strictObject({defaultModel:safeText.optional()}).optional()}).optional(),
});
const provider = z.strictObject({
  id:z.guid(),name:safeText,type:ProviderTypeSchema,
  endpoint:z.enum(['default','known','manual']),
  baseUrl:z.string().url().optional(),
  models:z.array(z.strictObject({ name:safeText,capabilities:caps })).min(1),
  customApiModes:modes.optional(),
});
export const PortableConfigSchema = z.strictObject({
  format:z.literal('agento-config'), version:z.literal(1), providers:z.array(provider), profiles:z.array(profile),
  settings:z.strictObject({defaultLaunchMode:LaunchModeSchema,defaultConfigScope:LaunchScopeSchema,mergeAgentConfigs:z.boolean()}),
});
export type PortableConfig = z.infer<typeof PortableConfigSchema>;

export function isKnownEndpoint(type: ProviderType, url: string): boolean {
  return DEFAULT_BASE_URLS[type] === url || PROVIDER_PRESETS.some(preset=>preset.portable && preset.type===type && preset.baseUrl===url);
}

function containsKnownSecret(value: unknown, secrets: string[]): boolean {
  if (typeof value === 'string') return secrets.some(secret => secret.length > 0 && value.includes(secret));
  if (Array.isArray(value)) return value.some(item => containsKnownSecret(item,secrets));
  if (value && typeof value === 'object') return Object.values(value).some(item => containsKnownSecret(item,secrets));
  return false;
}
/** Project only documented public fields; never copy raw input/unknown extensions. */
export function exportPortableConfig(config: AgentOConfig): { document: PortableConfig; warnings: string[] } {
  const warnings: string[] = [];
  const document: PortableConfig = {
    format:'agento-config',version:1,
    providers:config.providers.map(p => {
      const known = p.baseUrl && isKnownEndpoint(p.type,p.baseUrl);
      const endpoint = !p.baseUrl && DEFAULT_BASE_URLS[p.type] ? 'default' : known ? 'known' : 'manual';
      if (endpoint === 'manual') warnings.push('A custom endpoint was omitted; enter its address when importing.');
      return {
        id:p.id,name:p.name,type:p.type,endpoint,
        ...(known ? {baseUrl:p.baseUrl} : {}),
        models:p.models.map(model => ({name:model.name,capabilities:{image:model.capabilities.image,video:model.capabilities.video,audio:model.capabilities.audio}})),
        ...(p.customApiModes ? {customApiModes:{openai:p.customApiModes.openai,anthropic:p.customApiModes.anthropic,responses:p.customApiModes.responses}} : {}),
      };
    }),
    profiles:config.profiles.map(p => ({
      id:p.id,name:p.name,
      models:p.models.map(model => ({providerId:model.providerId,model:model.model,...(model.tier?{tier:model.tier}:{}),...(model.label?{label:model.label}:{})})),
      ...(p.modelSettings ? {modelSettings:{
        version:1,defaultModel:p.modelSettings.defaultModel,
        ...(p.modelSettings.claude ? {claude:{haiku:p.modelSettings.claude.haiku,sonnet:p.modelSettings.claude.sonnet,opus:p.modelSettings.claude.opus,fable:p.modelSettings.claude.fable}} : {}),
        ...(p.modelSettings.codex ? {codex:{defaultModel:p.modelSettings.codex.defaultModel}} : {}),
      }} : {}),
    })),
    settings:{defaultLaunchMode:config.settings.defaultLaunchMode,defaultConfigScope:config.settings.defaultConfigScope,mergeAgentConfigs:config.settings.mergeAgentConfigs},
  };
  // Reject rather than silently break a required ID or model relationship.
  if (containsKnownSecret(document,config.providers.map(p=>p.apiKey))) throw new Error('Export stopped: a public field contains a known API key. Remove the secret from that field first.');
  const parsed = PortableConfigSchema.safeParse(document);
  if (!parsed.success) throw new Error('Export stopped: unsafe or invalid public field. Review provider and profile labels and model IDs.');
  return {document:parsed.data,warnings};
}
