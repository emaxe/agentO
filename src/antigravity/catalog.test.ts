import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAgyModels, readAgyModels } from './catalog.js';

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('../platform/spawn.js', () => ({ spawnCommand: spawnMock }));

type FakeChild = EventEmitter & {
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
};

function fakeChild(): FakeChild {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });
}

function close(child: FakeChild, code: number, signal: NodeJS.Signals | null = null): void {
  setImmediate(() => {
    child.stdout.end();
    child.stderr.end();
    child.emit('close', code, signal);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseAgyModels', () => {
  it('parses conservative JSON shapes and ignores non-model fields', () => {
    expect(
      parseAgyModels(
        JSON.stringify({
          account: 'someone@example.com',
          models: [
            { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' },
            { model: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
            'gemini-4-hydrogen-high',
          ],
        }),
      ),
    ).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'gemini-4-hydrogen-high' },
    ]);
  });

  it('tolerates JSON arrays and object-keyed model maps', () => {
    expect(parseAgyModels('[{"id":"gpt-5.5"}]')).toEqual([{ id: 'gpt-5.5' }]);
    expect(parseAgyModels('{"models":{"gemini-4-carbon":{"name":"Gemini 4 Carbon"}}}')).toEqual([
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    ]);
  });

  it('parses common textual rows, tables and bullets with ANSI stripped', () => {
    const text = [
      '\u001b[1mAvailable models:\u001b[0m',
      '  gemini-4-neon-high           Gemini 4 Neon (High)',
      '* gemini-4-carbon-high — Gemini 4 Carbon',
      'ID | Model',
      'gemini-4-hydrogen-high | Gemini 4 Hydrogen',
      '  claude-opus-5-5',
      'warning: signed in as someone@example.com',
    ].join('\n');

    const models = parseAgyModels(text);
    expect(models.map((model) => model.id)).toEqual([
      'gemini-4-neon-high',
      'gemini-4-carbon-high',
      'gemini-4-hydrogen-high',
      'claude-opus-5-5',
    ]);
    expect(models[0]).toEqual({ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' });
    expect(models[2]).toEqual({ id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen' });
    expect(JSON.stringify(models)).not.toContain('someone@example.com');
  });

  it('deduplicates ids and leaves non-model headings alone', () => {
    expect(parseAgyModels('Available models:\n- gemini-4-neon\n- gemini-4-neon\n')).toEqual([
      { id: 'gemini-4-neon' },
    ]);
  });
});

describe('readAgyModels', () => {
  it('runs `agy models` read-only with inherited env and resolved PATH', async () => {
    const child = fakeChild();
    spawnMock.mockReturnValue(child);
    const promise = readAgyModels({
      resolvedPath: '/resolved/bin',
      env: { HOME: '/home/u', GEMINI_API_KEY: 'secret-value', AGY_ADC_AUTH: 'true' },
    });
    child.stdout.write('gemini-4-neon-high\n');
    close(child, 0);

    const result = await promise;
    expect(result).toEqual({ ok: true, models: [{ id: 'gemini-4-neon-high' }] });
    expect(spawnMock).toHaveBeenCalledWith(
      'agy',
      ['models'],
      expect.objectContaining({
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        env: expect.objectContaining({
          HOME: '/home/u',
          GEMINI_API_KEY: 'secret-value',
          AGY_ADC_AUTH: 'true',
          PATH: '/resolved/bin',
        }),
      }),
    );
    expect(JSON.stringify(spawnMock.mock.calls[0]?.[1])).not.toContain('secret-value');
  });

  it('times out the background subprocess and kills it', async () => {
    const child = fakeChild();
    spawnMock.mockReturnValue(child);

    const result = await readAgyModels({ resolvedPath: '/bin', timeoutMs: 20 });

    expect(result).toEqual({ ok: false, models: [], reason: 'timeout' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('returns friendly failure reasons without exposing stderr/account text', async () => {
    const child = fakeChild();
    spawnMock.mockReturnValue(child);
    const promise = readAgyModels({ resolvedPath: '/bin' });
    child.stdout.write('{\n');
    child.stderr.write('Account someone@example.com is not signed in');
    close(child, 1);

    const result = await promise;
    expect(result).toEqual({ ok: false, models: [], reason: 'failed' });
    expect(JSON.stringify(result)).not.toContain('someone@example.com');

    const missing = fakeChild();
    spawnMock.mockReturnValue(missing);
    const missingPromise = readAgyModels({ resolvedPath: '/bin' });
    setImmediate(() =>
      missing.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
    );
    await expect(missingPromise).resolves.toEqual({
      ok: false,
      models: [],
      reason: 'not-installed',
    });
  });

  it('honors pre-aborted signals without spawning', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await readAgyModels({ resolvedPath: '/bin', signal: controller.signal });
    expect(result).toEqual({ ok: false, models: [], reason: 'aborted' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('aborts a running catalog process when cancelled', async () => {
    const child = fakeChild();
    spawnMock.mockReturnValue(child);
    const controller = new AbortController();
    const promise = readAgyModels({ resolvedPath: '/bin', signal: controller.signal });
    await waitFor(() => spawnMock.mock.calls.length === 1);
    controller.abort();
    await expect(promise).resolves.toEqual({ ok: false, models: [], reason: 'aborted' });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
