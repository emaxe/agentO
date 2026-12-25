import type { LaunchScope } from './schema.js';
import { redactSecretText } from './mask.js';

export interface RecoveryTarget {
  agentId: string;
  scope: LaunchScope;
  cwd?: string;
}
export interface ConfigConflict {
  message: string;
  target: RecoveryTarget;
  ownerLive?: boolean;
}
export class ConfigConflictError extends Error {
  constructor(readonly conflict: ConfigConflict) {
    super(conflict.message);
    this.name = 'ConfigConflictError';
  }
}

/** AgentO diagnostics only; agent-owned terminal output is outside this boundary. */
export function diagnosticSecrets(env: Record<string, string | undefined>): string[] {
  return Object.entries(env).filter(([key]) => /key|secret|token|auth|pass|proxy|url/i.test(key))
    .flatMap(([, value]) => value ? [value] : []);
}
function safeText(text: string, secrets: readonly string[]): string {
  for (const secret of [...new Set(secrets)].sort((a,b) => b.length - a.length)) {
    if (!secret) continue;
    // Very short fixture/legacy keys must not erase natural language (e.g.
    // "unknown model"). Match those as standalone tokens; headers/URLs are
    // removed separately regardless of key length.
    if (secret.length <= 3) {
      const escaped = [...secret].map(char => '\\u{' + char.codePointAt(0)!.toString(16) + '}').join('');
      text = text.replace(new RegExp('(?<![A-Za-z0-9])' + escaped + '(?![A-Za-z0-9])', 'gu'), '[redacted]');
    } else text = redactSecretText(text, secret);
  }
  // Do not leak arbitrary credentials from a URL, request/response payload or headers.
  if (/\b(?:headers?|(?:request|response) body|payload)\s*[:=]/i.test(text) || /["'](?:authorization|api[_-]?key|token|password|headers)["']\s*:/i.test(text))
    return 'Request details hidden. Check the provider configuration and retry.';
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, '[endpoint]')
    .replace(/\b(?:authorization|x-api-key|api[_-]?key|token|password)\s*[:=]\s*(?:Bearer\s+)?[^\s,;]+/gi, '[redacted credential]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    // eslint-disable-next-line no-control-regex -- terminal controls must never reach diagnostic output
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u001f\u007f]/g, ' ')
    .replace(/^\s*(?:Error:\s*)+/i, '').trim();
  return text || 'Operation failed. Check configuration and retry.';
}
export function describeLocalError(error: unknown, secrets: readonly string[] = []): string {
  if (error instanceof AggregateError) return error.errors.map(item => describeLocalError(item, secrets)).join('; ');
  if (error instanceof SyntaxError || (error instanceof Error && error.name === 'ZodError'))
    return 'Configuration is unreadable or invalid. Check the configuration file.';
  return safeText(error instanceof Error ? error.message : String(error), secrets);
}
export function localErrorAction(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === 'ENOENT') return 'Check that the agent is installed and available on PATH.';
  if (code === 'EACCES' || code === 'EPERM') return 'Check file or executable permissions; no forced overwrite.';
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT') return 'Check the proxy or upstream connection before retrying.';
  return undefined;
}

/** Classify untrusted HTTP bodies without rendering any of their values. */
export function describeProviderFailure(status: number, body: string): string {
  let code: unknown, param: unknown;
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown; param?: unknown } };
    code = parsed?.error?.code; param = parsed?.error?.param;
  } catch { /* unknown/opaque body */ }
  const prefix = 'HTTP ' + status + ': ';
  if (status === 401) return prefix + 'Invalid API key — edit the provider credentials and retry.';
  if (status === 403) return prefix + 'Access denied — check provider permissions and API key.';
  if (status === 402 || code === 'insufficient_quota' || code === 'insufficient_balance')
    return prefix + 'Insufficient quota or balance — check provider billing and limits.';
  if (status === 429) return prefix + 'Rate limit — wait before retrying; check provider limits.';
  if (code === 'model_not_found') return prefix + 'Model unavailable — check the model ID and provider.';
  if ((code === 'unsupported_parameter' || code === 'unsupported_value') &&
    (param === 'tools' || param === 'stream' || param === 'streaming'))
    return prefix + 'Tools or streaming not supported — check the model and API format.';
  if (status === 404) return prefix + 'Endpoint not found — check Base URL and API format.';
  if (status >= 500) return prefix + 'Provider or gateway unavailable — check the connection and retry later.';
  return prefix + 'Request rejected — check Base URL and API format.';
}

export function describeNetworkFailure(error: unknown): string {
  if (error instanceof Error && error.message === 'Provider response exceeds the 4 MiB limit.') return error.message;
  const candidate = error instanceof Error ? error : undefined;
  const cause = candidate?.cause instanceof Error ? candidate.cause : undefined;
  const code = [candidate, cause].map(item => item && 'code' in item ? item.code : undefined).find(
    item => typeof item === 'string' && /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH)$/.test(item),
  ) ?? [candidate?.message,cause?.message].join(' ').match(/\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH)\b/)?.[0];
  return 'fetch failed' + (code ? ' (' + code + ')' : '') + ' — check Base URL and network/proxy connection.';
}
