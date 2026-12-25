import { describe, expect, it } from 'vitest';
import { ConfigConflictError, describeLocalError, describeProviderFailure, diagnosticSecrets, localErrorAction } from './errors.js';
import { p } from '../test-utils/paths.js';

describe('safe actionable errors', () => {
  it.each([
    [401, {}, 'API key'], [403, {}, 'permissions'], [402, {}, 'balance'], [429, {}, 'Rate limit'],
    [429, {code:'insufficient_quota'}, 'balance'], [404, {code:'model_not_found'}, 'Model unavailable'],
    [400, {code:'unsupported_parameter',param:'tools'}, 'Tools or streaming'],
    [400, {code:'unsupported_value',param:'stream'}, 'Tools or streaming'],
    [503, {}, 'gateway unavailable'], [400, {}, 'Request rejected'],
  ] as const)('classifies HTTP %s and never echoes unknown payload', (status, error, clue) => {
    const result = describeProviderFailure(status, JSON.stringify({ error: { ...error, message:'BODY_MARKER', headers:{authorization:'HEADER_MARKER'}, url:'https://name:URL_MARKER@example.test/v1?token=QUERY_MARKER' } }));
    expect(result).toContain(clue);
    for (const marker of ['BODY_MARKER','HEADER_MARKER','URL_MARKER','QUERY_MARKER']) expect(result).not.toContain(marker);
  });

  it('cleans known env keys and nested errors before formatting', () => {
    const secrets = diagnosticSecrets({ API_KEY:'KEY_MARKER', PATH:'/usr/bin' });
    const error = new AggregateError([
      new Error('Error: proxy https://name:URL_MARKER@example.test/v1?token=QUERY_MARKER KEY_MARKER'),
      new Error('response body: BODY_MARKER; headers: Authorization: Bearer HEADER_MARKER'),
    ], 'nested RAW_MARKER');
    const text = describeLocalError(error, secrets);
    expect(text).toContain('[endpoint]');
    expect(text).toContain('[redacted]');
    for (const marker of ['KEY_MARKER','URL_MARKER','QUERY_MARKER','BODY_MARKER','HEADER_MARKER','RAW_MARKER']) expect(text).not.toContain(marker);
    expect(text).not.toContain('Error: Error:');
  });

  it('uses structured owner data instead of parsing display copy', async () => {
    const { recoveryTargetForError } = await import('../tui/hooks/useLaunchWizard.js');
    const target = { agentId:'codex', scope:'project' as const, cwd:p('other project','name with spaces') };
    const error = new ConfigConflictError({ message:'Configuration is reserved', target, ownerLive:true });
    expect(recoveryTargetForError(error, {agentId:'qwen',scope:'global'})).toEqual(target);
    expect(localErrorAction(Object.assign(new Error('missing'), {code:'ENOENT'}))).toContain('installed');
    expect(localErrorAction(Object.assign(new Error('permission'), {code:'EACCES'}))).toContain('permissions');
  });
});
