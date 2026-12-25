import type { AgentId, LaunchMode, LaunchScope } from '../../config/schema.js';
import type { LaunchMetadata } from '../../config/ui-state.js';
import type { LaunchPreview } from '../../launcher/preview.js';
import type { PreviewComparison } from '../preview-summary.js';

export type Step = 'profile' | 'agent' | 'preview' | 'install' | 'edit-profile' | 'recovery' | 'launching';
export type RecoveryTarget = { agentId?: string; scope: LaunchScope; cwd?: string };
export interface ReviewData {
  preview: LaunchPreview;
  comparison: PreviewComparison;
  metadata: LaunchMetadata;
  fingerprint: string;
}
export interface WizardNavigation {
  step: Step;
  profileId?: string;
  agentId?: string;
  model?: string;
  picker: { open: boolean; cursor: number };
  mode: LaunchMode;
  scope: LaunchScope;
  review?: ReviewData;
  details: boolean;
  installAgentId: AgentId | null;
  error: string;
  recoveryTarget?: RecoveryTarget;
}
export const initialNavigation: WizardNavigation = {
  step: 'profile', picker: { open: false, cursor: 0 }, mode: 'child', scope: 'project',
  details: false, installAgentId: null, error: '',
};
type Update<T> = T | ((current: T) => T);
export type WizardEvent =
  | { type: 'step'; step: Step }
  | { type: 'profile'; id?: string }
  | { type: 'agent'; id?: string }
  | { type: 'model'; model?: string }
  | { type: 'picker-open'; open: boolean }
  | { type: 'picker-cursor'; update: Update<number> }
  | { type: 'mode'; update: Update<LaunchMode> }
  | { type: 'scope'; update: Update<LaunchScope> }
  | { type: 'review'; review?: ReviewData }
  | { type: 'details'; update: Update<boolean> }
  | { type: 'install'; id: AgentId | null }
  | { type: 'error'; message: string }
  | { type: 'recovery'; target?: RecoveryTarget };
function next<T>(update: Update<T>, current: T): T {
  return typeof update === 'function' ? (update as (value: T) => T)(current) : update;
}
export function wizardNavigation(state: WizardNavigation, event: WizardEvent): WizardNavigation {
  switch (event.type) {
    case 'step':
      if (state.step === event.step) return state;
      return { ...state, step: event.step, picker: { ...state.picker, open: false },
        ...(event.step === 'preview' ? {} : { review: undefined, details: false }),
        ...(event.step === 'recovery' ? {} : { recoveryTarget: undefined }) };
    case 'profile':
      return state.profileId === event.id ? state : { ...state, profileId: event.id, model: undefined,
        picker: { open: false, cursor: 0 }, review: undefined, details: false };
    case 'agent':
      return state.agentId === event.id ? state : { ...state, agentId: event.id, picker: { ...state.picker, open: false }, review: undefined, details: false };
    case 'model': return { ...state, model: event.model, review: undefined };
    case 'picker-open': return { ...state, picker: { ...state.picker, open: event.open } };
    case 'picker-cursor': return { ...state, picker: { ...state.picker, cursor: next(event.update, state.picker.cursor) } };
    case 'mode': return { ...state, mode: next(event.update, state.mode), review: undefined };
    case 'scope': return { ...state, scope: next(event.update, state.scope), review: undefined };
    case 'review': return { ...state, review: event.review };
    case 'details': return { ...state, details: next(event.update, state.details) };
    case 'install': return { ...state, installAgentId: event.id };
    case 'error': return { ...state, error: event.message };
    case 'recovery': return { ...state, recoveryTarget: event.target };
  }
}
