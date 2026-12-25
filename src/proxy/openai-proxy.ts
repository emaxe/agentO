import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import {
  convertRequest,
  convertResponse,
  convertError,
  createStreamState,
  convertStreamChunk,
  isMaxTokensUnsupportedError,
  isToolsReasoningUnsupportedError,
  withMaxCompletionTokens,
  type OpenAIRequest,
} from './openai-adapter.js';
import {
  buildProxyHeaders,
  getOutboundAgent,
  normalizeProxyUpstream,
  stopServer,
  readRequestBody,
  isJsonRequest,
  readSseBlocks,
  firstSseEvent,
} from './proxy-utils.js';

/** Options for starting the OpenAI-to-Anthropic proxy server. */
export interface OpenAIProxyOptions {
  upstreamUrl: string;
  port?: number;
  /** Milliseconds before destroying a stalled upstream request. Default: 120_000. */
  timeoutMs?: number;
  /** Diagnostic requests must not retry or replay upstream. */
  retry?: boolean;
}

/** Running proxy server handle. */
export interface ProxyServer {
  url: string;
  stop: () => Promise<void>;
}




/** Start an HTTP proxy that translates Anthropic requests to OpenAI upstream. */
export async function startOpenAIProxy(options: OpenAIProxyOptions): Promise<ProxyServer> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const upstream = new URL(normalizeProxyUpstream(options.upstreamUrl));
  const upstreamModule = upstream.protocol === 'https:' ? https : http;

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://localhost');
      const targetUrl = new URL(upstream);
      let upstreamPath = upstream.pathname.replace(/\/+$/, '');
      const reqPath = reqUrl.pathname;

      const isMessagesEndpoint = reqPath === '/v1/messages' || reqPath === '/v1/messages/';
      let resolvedPath = reqPath;
      if (isMessagesEndpoint) {
        resolvedPath = '/v1/chat/completions';
      }

      // Avoid double /v1 when upstream already ends with /v1 and resolvedPath starts with /v1/
      if (resolvedPath.startsWith('/v1/') && upstreamPath.endsWith('/v1')) {
        upstreamPath = upstreamPath.slice(0, -3);
      }

      targetUrl.pathname = upstreamPath + resolvedPath;
      targetUrl.search = reqUrl.search;

      let body: Buffer | undefined;
      let convertedRequest: OpenAIRequest | undefined;
      const shouldRewrite = req.method === 'POST' && isJsonRequest(req) && isMessagesEndpoint;

      if (shouldRewrite) {
        const raw = await readRequestBody(req);
        if (raw.length > 0) {
          try {
            const parsed = JSON.parse(raw.toString('utf-8'));
            const converted = convertRequest(parsed);
            convertedRequest = converted;
            body = Buffer.from(JSON.stringify(converted), 'utf-8');
          } catch {
            body = raw;
          }
        }
      }

      let headers = buildProxyHeaders(req.headers, body?.length);
      let retriedMaxTokens = false;
      let retriedToolsReasoning = false;
      let activeRequest: http.ClientRequest | undefined;

      const sendUpstream = (payload: Buffer | undefined): void => {
        if (res.destroyed || res.writableEnded || res.headersSent) return;
        const proxyReq = upstreamModule.request(
          targetUrl,
          { method: req.method, headers, agent: getOutboundAgent(upstream) },
          (proxyRes) => {
            const contentType = proxyRes.headers['content-type'];
            const ct = Array.isArray(contentType) ? contentType[0] : contentType;
            const isStream = typeof ct === 'string' && ct.includes('text/event-stream');
            const isJson = typeof ct === 'string' && ct.includes('application/json');

            if (
              isMessagesEndpoint &&
              (proxyRes.statusCode ?? 200) >= 200 &&
              (proxyRes.statusCode ?? 200) < 300
            ) {
              if (isStream) {
                const streamHeaders = { ...proxyRes.headers };
                delete streamHeaders['content-length'];
                delete streamHeaders['transfer-encoding'];
                res.writeHead(proxyRes.statusCode ?? 200, {
                  ...streamHeaders,
                  'content-type': 'text/event-stream',
                });
                const state = createStreamState('msg-proxy-' + Date.now(), 'unknown');
                readSseBlocks(proxyRes, block => {
                  if (res.destroyed || res.writableEnded) return;
                  for (const event of firstSseEvent(block)) {
                    for (const ev of convertStreamChunk(event, state)) {
                      res.write(`event: ${String(ev.type ?? 'unknown')}\ndata: ${JSON.stringify(ev)}\n\n`);
                    }
                  }
                }, () => { if (!res.destroyed) res.end(); });
                proxyRes.on('error', () => {
                  if (!res.headersSent) {
                    res.writeHead(502);
                  }
                  res.end();
                });
              } else if (isJson) {
                const chunks: Buffer[] = [];
                proxyRes.on('data', (chunk) => {
                  chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk);
                });
                proxyRes.on('end', () => {
                  try {
                    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
                    const converted = convertResponse(parsed);
                    const out = Buffer.from(JSON.stringify(converted), 'utf-8');
                    const responseHeaders = { ...proxyRes.headers };
                    delete responseHeaders['transfer-encoding'];
                    res.writeHead(proxyRes.statusCode ?? 200, {
                      ...responseHeaders,
                      'content-length': out.length,
                    });
                    res.end(out);
                  } catch {
                    res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
                    res.end(Buffer.concat(chunks));
                  }
                });
                proxyRes.on('error', (err) => {
                  if (!res.headersSent) {
                    res.writeHead(502, { 'content-type': 'application/json' });
                  }
                  res.end(
                    JSON.stringify(convertError(err instanceof Error ? err.message : String(err))),
                  );
                });
              } else {
                res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
                proxyRes.pipe(res);
                proxyRes.on('error', () => {
                  if (!res.headersSent) {
                    res.writeHead(502);
                  }
                  res.end();
                });
              }
            } else if (isMessagesEndpoint && isJson) {
              const chunks: Buffer[] = [];
              proxyRes.on('data', (chunk) => {
                chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk);
              });
              proxyRes.on('end', () => {
                const raw = Buffer.concat(chunks);
                let parsed: unknown;
                try {
                  parsed = JSON.parse(raw.toString('utf-8'));
                } catch {
                  parsed = undefined;
                }

                // The model-name heuristic in convertRequest can lag behind a new
                // model family, so the upstream 400 is the source of truth: retry
                // once with `max_completion_tokens`.
                if (
                  proxyRes.statusCode === 400 &&
                  options.retry !== false && !retriedMaxTokens &&
                  parsed !== undefined &&
                  convertedRequest?.max_tokens !== undefined &&
                  isMaxTokensUnsupportedError(parsed)
                ) {
                  retriedMaxTokens = true;
                  convertedRequest = withMaxCompletionTokens(convertedRequest);
                  const retryBody = Buffer.from(JSON.stringify(convertedRequest), 'utf-8');
                  headers = buildProxyHeaders(req.headers, retryBody.length);
                  sendUpstream(retryBody);
                  return;
                }

                if (
                  proxyRes.statusCode === 400 &&
                  options.retry !== false && !retriedToolsReasoning &&
                  parsed !== undefined &&
                  convertedRequest !== undefined &&
                  convertedRequest.reasoning_effort !== 'none' &&
                  isToolsReasoningUnsupportedError(parsed)
                ) {
                  retriedToolsReasoning = true;
                  convertedRequest = { ...convertedRequest, reasoning_effort: 'none' };
                  const retryBody = Buffer.from(JSON.stringify(convertedRequest), 'utf-8');
                  headers = buildProxyHeaders(req.headers, retryBody.length);
                  sendUpstream(retryBody);
                  return;
                }

                if (parsed !== undefined) {
                  try {
                    const out = Buffer.from(JSON.stringify(convertError(parsed)), 'utf-8');
                    const responseHeaders = { ...proxyRes.headers };
                    delete responseHeaders['transfer-encoding'];
                    res.writeHead(proxyRes.statusCode ?? 200, {
                      ...responseHeaders,
                      'content-length': out.length,
                    });
                    res.end(out);
                    return;
                  } catch {
                    // Fall through and pass the raw body through unchanged.
                  }
                }

                res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
                res.end(raw);
              });
              proxyRes.on('error', (err) => {
                if (!res.headersSent) {
                  res.writeHead(502, { 'content-type': 'application/json' });
                }
                res.end(
                  JSON.stringify(convertError(err instanceof Error ? err.message : String(err))),
                );
              });
            } else {
              res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
              proxyRes.pipe(res);
              proxyRes.on('error', () => {
                if (!res.headersSent) {
                  res.writeHead(502);
                }
                res.end();
              });
            }
          },
        );
        activeRequest = proxyReq;

        proxyReq.setTimeout(timeoutMs, () => {
          proxyReq.destroy(new Error('upstream timeout'));
        });

        proxyReq.on('error', (err) => {
          if (!res.headersSent) {
            res.writeHead(502, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify(
                convertError({ error: { message: err.message, type: 'bad_gateway' } }),
              ),
            );
          }
        });

        if (payload !== undefined) {
          proxyReq.end(payload);
        } else {
          req.pipe(proxyReq);
        }
      };

      res.once('close', () => { if (!res.writableEnded) activeRequest?.destroy(); });
      req.on('error', () => {
        activeRequest?.destroy();
      });

      sendUpstream(body);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify(convertError(err instanceof Error ? err.message : String(err))));
      }
    }
  });

  return new Promise<ProxyServer>((resolve, reject) => {
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to get proxy address'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        stop: () => stopServer(server),
      });
    });
    server.on('error', reject);
  });
}
