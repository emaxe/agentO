import { describe, expect, it } from 'vitest';
import { modelCatalogWarnings } from './model-catalog.js';
import type { Provider } from './schema.js';

const provider: Provider = { id: 'fixture', name: 'Fixture', type: 'openai-compatible', apiKey: 'fake', models: [{ name: 'gpt-5', capabilities: {image: true, video: false, audio: false} }] };
const check = (model: string, p = provider) => modelCatalogWarnings([{ providerId: p.id, model }], [p]);
describe('saved catalog advice', () => {
  it('suggests a unique near match but does not rewrite', () => {
    expect(check('gppt-55')[0]).toContain('Did you mean "gpt-5"?');
  });
  it('keeps exact IDs and permits a manual colon ID', () => {
    expect(check('gpt-5')).toEqual([]);
    expect(check('qwen:7b')[0]).toContain('Custom IDs are allowed');
    expect(check('qwen:7b')[0]).not.toContain('Did you mean');
  });
  it('does not pretend an unavailable catalog proves a typo', () => {
    expect(check('gppt-55', { ...provider, models: [] })).toEqual([]);
  });
  it('does not choose between ambiguous near matches', () => {
    expect(check('gppt-55', {...provider, models: [...provider.models, {...provider.models[0]!, name: 'gppt-5'}]})[0]).not.toContain('Did you mean');
  });
});
