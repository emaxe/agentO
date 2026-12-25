import { StringDecoder } from 'node:string_decoder';
import type { Writable } from 'node:stream';
import type { ReadStream } from 'node:tty';

export interface KeyOptions {
  apiKey?: string;
  apiKeyStdin?: boolean;
  apiKeyEnv?: string;
}
const MAX_KEY_BYTES = 64 * 1024;
const PIPE_DEADLINE_MS = 30_000;

export class KeyInputCancelled extends Error {
  constructor() {
    super('API key input cancelled.');
  }
}

function normalizeKey(value: string): string {
  const key = value.replace(/\r?\n$/, '');
  if (!key.trim()) throw new Error('Provider API key is required.');
  // eslint-disable-next-line no-control-regex -- a bearer token cannot contain control bytes
  if (/[\u0000-\u001f\u007f]/.test(key))
    throw new Error('API key must be a single line without control characters.');
  if (Buffer.byteLength(key) > MAX_KEY_BYTES) throw new Error('API key is too long.');
  return key;
}

/** Own only the input listeners/raw mode we install; never echo the value. */
export function readKeyInput(
  hidden: boolean,
  input: ReadStream = process.stdin,
  output: Writable = process.stderr,
  prompt = 'API key (hidden): ',
): Promise<string> {
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let value = '';
    let settled = false;
    let rawSet = false;
    const previousRaw = input.isRaw;
    const previousFlowing = input.readableFlowing;
    let timer: NodeJS.Timeout | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.removeListener('SIGINT', cancel);
      input.removeListener('data', data);
      input.removeListener('end', end);
      input.removeListener('error', fail);
      if (previousFlowing !== true) input.pause();
      try {
        if (rawSet) input.setRawMode(previousRaw);
      } catch {
        error ??= new Error('Could not restore terminal input mode.');
      }
      if (hidden) output.write('\n');
      if (error) reject(error);
      else {
        try {
          resolve(normalizeKey(value));
        } catch (err) {
          reject(err);
        }
      }
    };
    const cancel = () => finish(new KeyInputCancelled());
    const fail = () => finish(new Error('Could not read API key input.'));
    const end = () => {
      value += decoder.end();
      finish(hidden ? new KeyInputCancelled() : undefined);
    };
    const data = (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      if (hidden) {
        for (const char of text) {
          if (char === '\u0003' || char === '\u0004' || char === '\u001b') {
            cancel();
            return;
          }
          if (char === '\r' || char === '\n') {
            finish();
            return;
          }
          if (char === '\u0008' || char === '\u007f') value = [...value].slice(0, -1).join('');
          else if (char === '\u0015') value = '';
          else value += char;
        }
      } else value += text;
      if (Buffer.byteLength(value) > MAX_KEY_BYTES) finish(new Error('API key is too long.'));
    };
    try {
      if (hidden) {
        if (!input.isTTY || typeof input.setRawMode !== 'function')
          throw new Error('Hidden input requires a terminal.');
        input.setRawMode(true);
        rawSet = true;
        output.write(prompt);
      } else if (input.isTTY)
        throw new Error(
          '--api-key-stdin requires piped input; omit the flag for hidden terminal input.',
        );
      process.once('SIGINT', cancel);
      input.on('data', data);
      input.once('end', end);
      input.once('error', fail);
      if (!hidden)
        timer = setTimeout(
          () => finish(new Error('Timed out reading API key from stdin.')),
          PIPE_DEADLINE_MS,
        );
      if (input.readableEnded || input.destroyed) end();
      else input.resume();
    } catch (error) {
      finish(error instanceof Error ? error : new Error('Could not read API key input.'));
    }
  });
}

export async function resolveProviderKey(
  options: KeyOptions,
  required: boolean,
): Promise<string | undefined> {
  const sources =
    Number(options.apiKey !== undefined) +
    Number(Boolean(options.apiKeyStdin)) +
    Number(options.apiKeyEnv !== undefined);
  if (sources > 1)
    throw new Error(
      'Choose exactly one API key source: --api-key, --api-key-stdin or --api-key-env.',
    );
  if (options.apiKey !== undefined) return normalizeKey(options.apiKey);
  if (options.apiKeyStdin) return readKeyInput(false);
  if (options.apiKeyEnv !== undefined) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.apiKeyEnv))
      throw new Error('Invalid API key environment variable name.');
    const value = process.env[options.apiKeyEnv];
    if (value === undefined) throw new Error('API key environment variable is not set.');
    return normalizeKey(value);
  }
  if (!required) return undefined;
  if (!process.stdin.isTTY)
    throw new Error('API key required: pass --api-key-stdin or --api-key-env NAME.');
  return readKeyInput(true);
}
