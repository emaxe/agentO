import http from 'node:http';
import { URL } from 'node:url';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';

const LOOPBACK = /^(127(?:\.(?:25[0-5]|2[0-4]\d|[01]?\d\d?)){3}|localhost|\[::1\])$/i;

/**
 * Returns an HTTP(S) agent that routes through the system proxy when one is
 * configured, or `undefined` to use the default agent.
 *
 * For loopback upstreams, always returns `undefined` to avoid routing local
 * traffic through an external proxy.
 */
export function getOutboundAgent(upstream: URL): http.Agent | undefined {
  if (LOOPBACK.test(upstream.hostname)) return undefined;

  if (upstream.protocol === 'https:') {
    const url =
      process.env.HTTPS_PROXY ??
      process.env.https_proxy ??
      process.env.HTTP_PROXY ??
      process.env.http_proxy ??
      process.env.ALL_PROXY ??
      process.env.all_proxy;
    if (url) return new HttpsProxyAgent(url);
  } else {
    const url =
      process.env.HTTP_PROXY ??
      process.env.http_proxy ??
      process.env.ALL_PROXY ??
      process.env.all_proxy;
    if (url) return new HttpProxyAgent(url);
  }

  return undefined;
}

/**
 * Strips a trailing `/v1` or `/v1/` from a URL pathname.
 *
 * When a proxy later appends its own `/v1/...` path, this prevents
 * double `/v1/v1/...` segments.
 *
 * @example
 * normalizeProxyUpstream('https://api.fireworks.ai/inference/v1')
 * // => 'https://api.fireworks.ai/inference'
 */
export function normalizeProxyUpstream(url: string): string {
  const parsed = new URL(url);
  const cleaned = parsed.pathname.replace(/\/v1\/?$/, '');
  if (cleaned !== parsed.pathname) {
    parsed.pathname = cleaned;
  }
  return parsed.toString();
}

/**
 * Build outgoing proxy headers from an incoming request.
 *
 * Strips hop-by-hop headers (`host`, `content-length`, `transfer-encoding`)
 * and Anthropic-specific headers (`anthropic-version`).
 * Converts `x-api-key` to `Authorization: Bearer`.
 * Re-sets `content-length` from the (possibly rewritten) body length.
 * Forces `accept-encoding: identity` so upstream never compresses the
 * response — the openai/responses proxies `JSON.parse` the response body to
 * translate it back to Anthropic shape, and a gzipped body silently fails
 * that parse, falling back to passing the untranslated (but auto-decompressed
 * by the client) response through unconverted.
 */
export function buildProxyHeaders(
  incomingHeaders: http.IncomingHttpHeaders,
  bodyLength?: number,
): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(incomingHeaders)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'host' || lower === 'content-length' || lower === 'transfer-encoding') continue;
    if (lower === 'anthropic-version' || lower === 'anthropic-beta') continue;
    if (lower === 'accept-encoding') continue;
    headers[key] = value;
  }
  headers['accept-encoding'] = 'identity';
  const apiKey = incomingHeaders['x-api-key'];
  if (apiKey) {
    delete headers['x-api-key'];
    headers['authorization'] = `Bearer ${Array.isArray(apiKey) ? apiKey[0] : apiKey}`;
  }
  if (bodyLength !== undefined) {
    headers['content-length'] = bodyLength;
  }
  return headers;
}

/** How long `stopServer` waits for connections to drain before giving up. */
export const PROXY_STOP_TIMEOUT_MS = 2_000;

/**
 * Stops a proxy server without letting a lingering connection block cleanup.
 *
 * `server.close()` alone waits for every keep-alive socket, and the agent's
 * HTTP client keeps one open — so on Windows especially the launch cleanup (and
 * with it the config restore) could hang until the socket idled out. Connections
 * are closed explicitly, and if the server still has not closed after
 * `timeoutMs` the promise resolves anyway.
 */
export function stopServer(
  server: http.Server,
  timeoutMs: number = PROXY_STOP_TIMEOUT_MS,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const closed = new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  return Promise.race([closed, timedOut]).finally(() => clearTimeout(timer));
}

/** Shared buffered request framing, independent of the wire translation. */
export async function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  return Buffer.concat(chunks);
}
export function isJsonRequest(req: http.IncomingMessage): boolean {
  const type = req.headers['content-type'] ?? '';
  return typeof type === 'string' && type.includes('application/json');
}

/** The socket decoder handles split UTF-8; framing handles split LF/CRLF separators. */
export function readSseBlocks(stream: http.IncomingMessage, emit: (block: string) => void, finish: () => void): void {
  stream.setEncoding('utf8');
  let pending = '';
  stream.on('data', (chunk: string) => {
    pending += chunk;
    const blocks = pending.split(/\r?\n\r?\n/);
    pending = blocks.pop() ?? '';
    for (const block of blocks) emit(block);
  });
  stream.on('end', () => {
    if (pending.trim()) emit(pending);
    pending = '';
    finish();
  });
}

/** Claude translation consumes one JSON event per block, not the bridge's multi-event form. */
export function firstSseEvent(block: string): Record<string, unknown>[] {
  for (const line of block.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trimStart();
    if (payload === '[DONE]') return [];
    try {
      const value: unknown = JSON.parse(payload);
      return value && typeof value === 'object' && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
    } catch { return []; }
  }
  return [];
}
