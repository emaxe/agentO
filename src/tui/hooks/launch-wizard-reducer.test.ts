import { describe, expect, it } from 'vitest';
import { initialNavigation, wizardNavigation, type ReviewData } from './launch-wizard-reducer.js';
const review = { fingerprint: 'fixture' } as ReviewData;
describe('wizard navigation reducer', () => {
  it('changing profile clears one-off model and review as one transition', () => {
    const state = { ...initialNavigation, profileId: 'a', model: 'old', picker: { open: true, cursor: 3 }, review, details: true };
    expect(wizardNavigation(state, { type: 'profile', id: 'b' })).toMatchObject({ profileId: 'b', model: undefined, review: undefined, details: false, picker: { open: false, cursor: 0 } });
  });
  it.each([{ type: 'mode', update: 'independent' }, { type: 'scope', update: 'global' }, { type: 'agent', id: 'codex' }] as const)('invalidates review on $type', event => {
    expect(wizardNavigation({ ...initialNavigation, step: 'preview', review }, event).review).toBeUndefined();
  });
  it('Back from review closes details and returns without stale data', () => {
    expect(wizardNavigation({ ...initialNavigation, step: 'preview', review, details: true }, { type: 'step', step: 'agent' })).toMatchObject({ step: 'agent', review: undefined, details: false });
  });
});
