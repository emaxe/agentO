import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgyCommand } from './agy.js';

const mocks = vi.hoisted(() => ({
  readAgyModels: vi.fn(),
  runAntigravitySession: vi.fn(),
}));

vi.mock('../../antigravity/catalog.js', async (original) => ({
  ...(await original<typeof import('../../antigravity/catalog.js')>()),
  readAgyModels: mocks.readAgyModels,
}));

vi.mock('../../antigravity/launcher.js', async (original) => ({
  ...(await original<typeof import('../../antigravity/launcher.js')>()),
  runAntigravitySession: mocks.runAntigravitySession,
}));

async function run(args: string[]): Promise<void> {
  await createAgyCommand().parseAsync(args, { from: 'user' });
}

describe('agento agy', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const savedExitCode = process.exitCode;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.runAntigravitySession.mockResolvedValue({ exitCode: 0, missing: false });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = savedExitCode;
  });

  it('launches native agy without requiring any AgentO profile/config', async () => {
    await run([]);

    expect(mocks.runAntigravitySession).toHaveBeenCalledWith(undefined);
    expect(process.exitCode).toBe(0);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('passes only a validated, trimmed --model ID and returns its exit code', async () => {
    mocks.runAntigravitySession.mockResolvedValue({ exitCode: 3, missing: false });
    await run(['--model', '  Gemini 4 Neon High  ']);

    expect(mocks.runAntigravitySession).toHaveBeenCalledWith('Gemini 4 Neon High');
    expect(process.exitCode).toBe(3);
  });

  it.each([['--model=-bad'], ['--model', 'model\nnext']])(
    'rejects unsafe --model %j before spawning',
    async (...args) => {
      await run(args);
      expect(mocks.runAntigravitySession).not.toHaveBeenCalled();
      expect(errorSpy.mock.calls.map((call) => String(call[0])).join(' ')).toMatch(/Error:/);
      expect(process.exitCode).toBe(1);
    },
  );

  it('lists Agent default and parsed models read-only', async () => {
    mocks.readAgyModels.mockResolvedValue({
      ok: true,
      models: [
        { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High' },
        { id: 'claude-opus-5-5' },
      ],
    });

    await run(['--list-models']);

    const output = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(output).toContain('Agent default');
    expect(output).toContain('gemini-4-neon-high — Gemini 4 Neon High');
    expect(output).toContain('claude-opus-5-5');
    expect(mocks.runAntigravitySession).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('reports catalog failures with a friendly sign-in note and no raw account text', async () => {
    mocks.readAgyModels.mockResolvedValue({ ok: false, models: [], reason: 'failed' });

    await run(['--list-models']);

    const errors = errorSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(errors).toContain('agy login');
    expect(errors).toContain('Agent default');
    expect(errors).not.toContain('@');
    expect(process.exitCode).toBe(1);
  });

  it('rejects --list-models combined with --model', async () => {
    await run(['--list-models', '--model', 'gemini-4-neon']);
    expect(mocks.readAgyModels).not.toHaveBeenCalled();
    expect(mocks.runAntigravitySession).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('reports a missing agy binary with install guidance and exit 127', async () => {
    mocks.runAntigravitySession.mockResolvedValue({ exitCode: 127, missing: true });
    await run([]);
    const errors = errorSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(errors).toContain('command not found');
    expect(errors).toContain('antigravity.google/docs/getting-started');
    expect(process.exitCode).toBe(127);
  });
});
