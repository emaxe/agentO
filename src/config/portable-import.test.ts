import { expect,it } from 'vitest';
import { AgentOConfigSchema } from './schema.js';
import { exportPortableConfig } from './portable-config.js';
import { planPortableImport,materializeImport } from './portable-import.js';
const id='00000000-0000-0000-0000-000000000011';
const pId='00000000-0000-0000-0000-000000000012';
const source=()=>AgentOConfigSchema.parse({
  providers:[{id,name:'Fixture',type:'openai-compatible',apiKey:'SOURCE_KEY',baseUrl:'http://127.0.0.1:12345/v1',models:[{name:'a'},{name:'b'}]}],
  profiles:[{id:pId,name:'Work',models:[{providerId:id,model:'a'},{providerId:id,model:'b'}],modelSettings:{version:1,defaultModel:'a',claude:{opus:'b'},codex:{defaultModel:'b'}}}],
});
const bindings=new Map([[id,{key:'NEW_KEY',url:'http://127.0.0.1:12345/v1'}]]);
it('binds a new key, preserves roles, and is idempotent',()=>{
  const src=source(),doc=exportPortableConfig(src).document,empty=AgentOConfigSchema.parse({});
  const plan=planPortableImport(doc,empty);
  expect(plan.providers[0]).toMatchObject({needsKey:true,needsUrl:true});
  const next=materializeImport(plan,empty,bindings);
  expect(next.profiles).toEqual(src.profiles);
  expect(next.providers[0]?.apiKey).toBe('NEW_KEY');
  expect(materializeImport(planPortableImport(doc,next),next,bindings)).toEqual(next);
});
it('blocks a different endpoint, stale snapshot, missing key or duplicate IDs',()=>{
  const current=source(),doc=exportPortableConfig(current).document,plan=planPortableImport(doc,current);
  expect(()=>materializeImport(plan,current,new Map([[id,{url:'https://example.test/v1'}]]))).toThrow('endpoint conflict');
  expect(()=>materializeImport(plan,{...current,settings:{...current.settings,mergeAgentConfigs:false}},bindings)).toThrow('changed');
  const empty=AgentOConfigSchema.parse({});
  expect(()=>materializeImport(planPortableImport(doc,empty),empty,new Map([[id,{url:'https://example.test/v1'}]]))).toThrow('Missing API key');
  expect(()=>planPortableImport({...doc,providers:[...doc.providers,...doc.providers]},empty)).toThrow('Duplicate');
});
it('preserves omitted local models while reporting changed assignments and provider destination',()=>{
  const current=source(),doc=exportPortableConfig(current).document;
  doc.providers[0]!.models.splice(0,1);
  doc.profiles[0]!.models.splice(0,1);
  doc.profiles[0]!.modelSettings!.defaultModel='b';
  const plan=planPortableImport(doc,current);
  const next=materializeImport(plan,current,bindings);
  expect(next.providers[0]!.models.map(m=>m.name)).toEqual(['a','b']);
  expect(next.profiles[0]!.models.map(m=>m.model)).toEqual(['a','b']);
  expect(next.profiles[0]!.modelSettings!.defaultModel).toBe('b');
  expect(JSON.stringify(plan.profiles)).toContain('defaultModel');
});
it('distinguishes different public key destinations despite identical names',()=>{
  const cfg=source(); cfg.providers[0]!.baseUrl='https://api.openai.com/v1';
  const a=exportPortableConfig(cfg).document; cfg.providers[0]!.baseUrl='https://api.deepseek.com';
  const b=exportPortableConfig(cfg).document,empty=AgentOConfigSchema.parse({});
  expect(planPortableImport(a,empty).providers).not.toEqual(planPortableImport(b,empty).providers);
});
it('rejects an incompatible legacy union instead of dropping local records',()=>{
  const current=source(); delete current.profiles[0]!.modelSettings;
  current.profiles[0]!.models[0]!.tier='base';current.profiles[0]!.models[1]!.tier='smart';
  const doc=exportPortableConfig(current).document;
  doc.profiles[0]!.models=[{providerId:id,model:'c',tier:'base'}];
  expect(()=>planPortableImport(doc,current)).toThrow('Invalid merged profile');
});
it('keeps local role assignments not present in the imported document',()=>{
  const current=source(),doc=exportPortableConfig(current).document;
  delete doc.profiles[0]!.modelSettings!.claude;
  expect(materializeImport(planPortableImport(doc,current),current,bindings).profiles[0]!.modelSettings!.claude).toEqual({opus:'b'});
});
