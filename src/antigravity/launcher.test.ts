import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAgyArgs,
  createAntigravityRequest,
  runAntigravitySession,
  validateAgyModelId,
} from './launcher.js';

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('../platform/spawn.js', () => ({ spawnCommand: spawnMock }));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('Antigravity model argument validation', () => {
  it('preserves legitimate labels with spaces and trims edges', () => {
    expect(validateAgyModelId('  Gemini 4 Neon High  ')).toBe('Gemini 4 Neon High');
    expect(buildAgyArgs()).toEqual([]);
    expect(buildAgyArgs('gemini-4-neon-high')).toEqual(['--model', 'gemini-4-neon-high']);
    expect(buildAgyArgs('Gemini 4 Neon High')).toEqual(['--model', 'Gemini 4 Neon High']);
  });

  it.each([
    ['', /required/i],
    ['   ', /required/i],
    ['--help', /start with "-"/i],
    ['-p', /start with "-"/i],
    ['model\n--help', /control/i],
    ['model\u001b[31m', /control/i],
    ['x'.repeat(201), /at most/i],
  ])('rejects unsafe explicit ID %j', (value, expected) => {
    expect(() => validateAgyModelId(value)).toThrow(expected);
  });
});

describe('createAntigravityRequest', () => {
  it('preserves current env/auth without putting secrets in argv or settings flags', async () => {
    const request = await createAntigravityRequest('gemini-4-neon-high', {
      resolvedPath: '/resolved/bin',
      env: {
        HOME: '/home/u',
        GEMINI_API_KEY: 'user-native-key',
        AGY_ADC_AUTH: 'true',
      },
    });

    expect(request).toEqual({
      command: 'agy',
      args: ['--model', 'gemini-4-neon-high'],
      env: expect.objectContaining({
        HOME: '/home/u',
        GEMINI_API_KEY: 'user-native-key',
        AGY_ADC_AUTH: 'true',
        PATH: '/resolved/bin',
      }),
      agentId: 'agy',
      native: true,
    });
    expect(request.args).toEqual(['--model', 'gemini-4-neon-high']);
    expect(JSON.stringify(request.args)).not.toContain('user-native-key');
    expect(request.args).not.toContain('--settings');
    expect(request.args).not.toContain('--dangerously-skip-permissions');
    expect(request.cleanup).toBeUndefined();
  });

  it('uses only the native default by default', async () => {
    const request = await createAntigravityRequest(undefined, {
      resolvedPath: '/bin',
      env: { PATH: '/usr/bin' },
    });
    expect(request.args).toEqual([]);
    expect(request.native).toBe(true);
  });
});

describe('runAntigravitySession', () => {
  it('spawns agy directly with inherited stdio and returns its exit code', async () => {
    const child = Object.assign(new EventEmitter(), { stdio: 'inherit' });
    spawnMock.mockReturnValue(child);
    const promise = runAntigravitySession('gemini-4-neon-high', {
      resolvedPath: '/bin',
      env: { HOME: '/h', GEMINI_API_KEY: 'secret' },
      cwd: '/project',
    });
    await waitFor(() => spawnMock.mock.calls.length === 1);
    child.emit('exit', 7, null);

    await expect(promise).resolves.toEqual({ exitCode: 7, missing: false });
    expect(spawnMock).toHaveBeenCalledWith(
      'agy',
      ['--model', 'gemini-4-neon-high'],
      expect.objectContaining({
        stdio: 'inherit',
        cwd: '/project',
        shell: false,
        env: expect.objectContaining({ HOME: '/h', GEMINI_API_KEY: 'secret', PATH: '/bin' }),
      }),
    );
  });

  it('reports a missing agy binary as exit 127', async () => {
    const child = new EventEmitter();
    spawnMock.mockReturnValue(child);
    const promise = runAntigravitySession(undefined, { resolvedPath: '/bin', env: {} });
    await waitFor(() => spawnMock.mock.calls.length === 1);
    child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    await expect(promise).resolves.toEqual({ exitCode: 127, missing: true });
  });
});
