import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import {
  convertRequest,
  convertResponse,
  convertError,
  createStreamState,
  convertStreamChunk,
} from './responses-adapter.js';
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

/** Options for starting the Responses-API-to-Anthropic proxy server. */
export interface ResponsesProxyOptions {
  upstreamUrl: string;
  port?: number;
  /** Milliseconds before destroying a stalled upstream request. Default: 120_000. */
  timeoutMs?: number;
}

/** Running proxy server handle. */
export interface ProxyServer {
  url: string;
  stop: () => Promise<void>;
}

/**
 * Read the full body of an incoming message into a Buffer.
 */

/**
 * Determine whether the incoming request has a JSON content type.
 */


/**
 * Start an HTTP proxy that translates Anthropic /v1/messages requests to Responses API upstream.
 */
export async function startResponsesProxy(options: ResponsesProxyOptions): Promise<ProxyServer> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const upstream = new URL(normalizeProxyUpstream(options.upstreamUrl));
  const upstreamModule = upstream.protocol === 'https:' ? https : http;

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://localhost');
      let upstreamPath = upstream.pathname.replace(/\/+$/, '');
      const reqPath = reqUrl.pathname;

      const isMessagesEndpoint = reqPath === '/v1/messages' || reqPath === '/v1/messages/';
      let resolvedPath = reqPath;
      if (isMessagesEndpoint) {
        resolvedPath = '/v1/responses';
      }

      // Avoid double /v1 when upstream already ends with /v1 and resolvedPath starts with /v1/
      if (resolvedPath.startsWith('/v1/') && upstreamPath.endsWith('/v1')) {
        upstreamPath = upstreamPath.slice(0, -3);
      }

      const targetUrl = new URL(upstream);
      targetUrl.pathname = upstreamPath + resolvedPath;
      targetUrl.search = reqUrl.search;

      let body: Buffer | undefined;
      const shouldRewrite = req.method === 'POST' && isJsonRequest(req) && isMessagesEndpoint;

      if (shouldRewrite) {
        const raw = await readRequestBody(req);
        if (raw.length > 0) {
          try {
            const parsed = JSON.parse(raw.toString('utf-8'));
            const converted = convertRequest(parsed);
            body = Buffer.from(JSON.stringify(converted), 'utf-8');
          } catch {
            body = raw;
          }
        }
      }

      const headers = buildProxyHeaders(req.headers, body?.length);

      if (res.destroyed || res.writableEnded) return;
      const proxyReq = upstreamModule.request(
        targetUrl,
        { method: req.method, headers, agent: getOutboundAgent(upstream) },
        (proxyRes) => {
          const contentType = proxyRes.headers['content-type'];
          const ct = Array.isArray(contentType) ? contentType[0] : contentType;
          const isStream = typeof ct === 'string' && ct.includes('text/event-stream');
          const isJson = typeof ct === 'string' && ct.includes('application/json');
          const statusOk =
            (proxyRes.statusCode ?? 200) >= 200 && (proxyRes.statusCode ?? 200) < 300;

          if (isMessagesEndpoint && statusOk) {
            if (isStream) {
              const streamHeaders = { ...proxyRes.headers };
              delete streamHeaders['content-length'];
              delete streamHeaders['transfer-encoding'];
              res.writeHead(proxyRes.statusCode ?? 200, {
                ...streamHeaders,
                'content-type': 'text/event-stream',
              });
              const state = createStreamState('resp-proxy-' + Date.now(), 'unknown');
              readSseBlocks(proxyRes, block => {
                  if (res.destroyed || res.writableEnded) return;
                  for (const event of firstSseEvent(block)) {
                    for (const ev of convertStreamChunk(event, state)) {
                      res.write(`event: ${String(ev.type ?? 'unknown')}\ndata: ${JSON.stringify(ev)}\n\n`);
                    }
                  }
                }, () => { if (!res.destroyed) res.end(); });
              proxyRes.on('error', () => {
                if (!res.headersSent) res.writeHead(502);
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
                if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
                res.end(
                  JSON.stringify(convertError(err instanceof Error ? err.message : String(err))),
                );
              });
            } else {
              res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
              proxyRes.pipe(res);
              proxyRes.on('error', () => {
                if (!res.headersSent) res.writeHead(502);
                res.end();
              });
            }
          } else if (isMessagesEndpoint && isJson) {
            const chunks: Buffer[] = [];
            proxyRes.on('data', (chunk) => {
              chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk);
            });
            proxyRes.on('end', () => {
              try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
                const out = Buffer.from(JSON.stringify(convertError(parsed)), 'utf-8');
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
              if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
              res.end(
                JSON.stringify(convertError(err instanceof Error ? err.message : String(err))),
              );
            });
          } else {
            res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
            proxyRes.pipe(res);
            proxyRes.on('error', () => {
              if (!res.headersSent) res.writeHead(502);
              res.end();
            });
          }
        },
      );

      res.once('close', () => { if (!res.writableEnded) proxyReq.destroy(); });
      proxyReq.setTimeout(timeoutMs, () => {
        proxyReq.destroy(new Error('upstream timeout'));
      });

      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify(convertError({ error: { message: err.message, type: 'bad_gateway' } })),
          );
        }
      });

      req.on('error', () => {
        proxyReq.destroy();
      });

      if (body !== undefined) {
        proxyReq.end(body);
      } else {
        req.pipe(proxyReq);
      }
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
