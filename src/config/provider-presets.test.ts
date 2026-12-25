import { expect,it } from 'vitest';
import { PROVIDER_PRESETS,providerConnectionChanged } from './defaults.js';
import { resolveModelsBaseUrl } from '../tui/provider-api.js';
import { isKnownEndpoint } from './portable-config.js';
it('uses explicit distinct service/region URLs and does not double /v1',()=>{
  for (const preset of PROVIDER_PRESETS.filter(p=>p.baseUrl)) {
    expect(resolveModelsBaseUrl(preset.type,preset.baseUrl!)).toBe(preset.baseUrl);
    expect(preset.baseUrl).not.toContain('/v1/v1');
    expect(isKnownEndpoint(preset.type,preset.baseUrl!)).toBe(Boolean(preset.portable));
  }
  expect(PROVIDER_PRESETS.filter(p=>p.name.startsWith('DashScope'))).toHaveLength(4);
  expect(PROVIDER_PRESETS.some(p=>p.name==='Ollama local')).toBe(false);
});
it('detects endpoint changes without treating explicit default as a change',()=>{
  const initial={type:'openai-compatible'};
  expect(providerConnectionChanged(initial,{...initial,baseUrl:'https://api.openai.com/v1'})).toBe(false);
  expect(providerConnectionChanged(initial,{...initial,baseUrl:'https://ollama.com/v1'})).toBe(true);
});
