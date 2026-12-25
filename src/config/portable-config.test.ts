import { expect,it } from 'vitest';
import { AgentOConfigSchema } from './schema.js';
import { exportPortableConfig,PortableConfigSchema } from './portable-config.js';
const pid='00000000-0000-0000-0000-000000000001';
const profileId='00000000-0000-0000-0000-000000000002';
const fixture = () => AgentOConfigSchema.parse({
  providers:[{id:pid,name:'Fixture',type:'openai-compatible',apiKey:'SECRET_KEY_123',baseUrl:'https://user:URL_MARKER@example.test/private?key=QUERY_MARKER',models:[{name:'fixture-model',headers:{key:'HEADER_MARKER'}}]}],
  profiles:[{id:profileId,name:'Profile',models:[{providerId:pid,model:'fixture-model',tier:'base'}],modelSettings:{version:1,defaultModel:'fixture-model',claude:{sonnet:'fixture-model'},codex:{defaultModel:'fixture-model'}}}],
});
it('exports explicit allowlist without credentials, custom endpoint or private fields', () => {
  const config=fixture(),before=JSON.stringify(config);
  const result=exportPortableConfig(config);
  expect(result.warnings).toHaveLength(1);
  const text=JSON.stringify(result);
  for (const secret of ['SECRET_KEY_123','URL_MARKER','QUERY_MARKER','HEADER_MARKER','example.test','apiKey']) expect(text).not.toContain(secret);
  expect(result.document.providers[0]?.endpoint).toBe('manual');
  expect(result.document.profiles).toEqual(config.profiles);
  expect(PortableConfigSchema.parse(result.document)).toEqual(result.document);
  expect(JSON.stringify(config)).toBe(before);
});
it('refuses a known key embedded in public model labels without returning a document', () => {
  const config=fixture();config.profiles[0]!.models[0]!.label='hidden SECRET_KEY_123';
  expect(()=>exportPortableConfig(config)).toThrow('known API key');
});
it.each(['Client /Users/PRIVATE_MARKER/source','prefix(/PRIVATE_MARKER)','path=/PRIVATE_MARKER/data','Client C:\\PRIVATE_MARKER\\docs','prefix[C:/PRIVATE_MARKER/docs]','Client \\\\server\\PRIVATE_MARKER','prefix(//server/PRIVATE_MARKER)'])('rejects embedded absolute paths: %s', value=>{
  const config=fixture();config.profiles[0]!.name=value;
  expect(()=>exportPortableConfig(config)).toThrow('unsafe or invalid public field');
  config.profiles[0]!.name='Profile';config.profiles[0]!.models[0]!.label=value;
  expect(()=>exportPortableConfig(config)).toThrow('unsafe or invalid public field');
  config.profiles[0]!.models[0]!.label=undefined;config.providers[0]!.models[0]!.name=value;
  expect(()=>exportPortableConfig(config)).toThrow('unsafe or invalid public field');
});
it('allows ordinary vendor/model IDs and nested public IDs',()=>{
  const config=fixture(); config.providers[0]!.models[0]!.name='accounts/vendor/models/model-v1';
  expect(exportPortableConfig(config).document.providers[0]!.models[0]!.name).toBe('accounts/vendor/models/model-v1');
});
