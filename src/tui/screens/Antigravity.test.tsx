import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from 'ink-testing-library';
import { Antigravity } from './Antigravity.js';
import type { AgyCatalogResult } from '../../antigravity/catalog.js';
import type { ExecRequest } from '../../launcher/transaction.js';

const mocks = vi.hoisted(() => ({
  readAgyModels: vi.fn(),
  createAntigravityRequest: vi.fn(),
}));

vi.mock('../../antigravity/catalog.js', async (original) => ({
  ...(await original<typeof import('../../antigravity/catalog.js')>()),
  readAgyModels: mocks.readAgyModels,
}));

vi.mock('../../antigravity/launcher.js', async (original) => ({
  ...(await original<typeof import('../../antigravity/launcher.js')>()),
  createAntigravityRequest: mocks.createAntigravityRequest,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

async function typeText(stdin: { write: (value: string) => void }, text: string): Promise<void> {
  for (const char of text) {
    stdin.write(char);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function poll(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  what: string,
  timeoutMs = 2000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = lastFrame() ?? '';
    if (predicate(frame)) return frame;
    if (Date.now() > deadline) throw new Error(`Never matched: ${what}\n${frame}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function nativeRequest(model?: string): ExecRequest {
  return {
    command: 'agy',
    args: model ? ['--model', model] : [],
    env: {},
    agentId: 'agy',
    native: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readAgyModels.mockResolvedValue({ ok: true, models: [] });
  mocks.createAntigravityRequest.mockImplementation(async (model?: string) => nativeRequest(model));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Antigravity native launcher screen', () => {
  it('immediately renders Agent default, manual ID and loading before the catalog resolves', async () => {
    const pending = deferred<AgyCatalogResult>();
    mocks.readAgyModels.mockReturnValue(pending.promise);
    const { lastFrame } = render(<Antigravity onBack={() => {}} onExec={vi.fn()} />);

    const initial = lastFrame() ?? '';
    expect(initial).toContain('Antigravity CLI');
    expect(initial).toContain('▶ Agent default');
    expect(initial).toContain('Enter model ID manually');
    expect(initial).toContain('Loading model catalog');
    expect(initial).toContain('Native Google sign-in');

    pending.resolve({
      ok: true,
      models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High' }],
    });
    const loaded = await poll(
      lastFrame,
      (frame) => frame.includes('gemini-4-neon-high — Gemini 4 Neon High'),
      'catalog list rendered',
    );
    expect(loaded).not.toContain('Loading model catalog');
  });

  it('launches Agent default with no --model flag', async () => {
    const onExec = vi.fn();
    const { stdin, lastFrame } = render(<Antigravity onBack={() => {}} onExec={onExec} />);
    await poll(lastFrame, (frame) => frame.includes('returned no entries'), 'empty catalog note');
    await settle();
    stdin.write('\r');

    await poll(lastFrame, () => onExec.mock.calls.length > 0, 'default launched');
    expect(mocks.createAntigravityRequest).toHaveBeenCalledWith(undefined);
    expect(onExec).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'agy',
        args: [],
        native: true,
        relaunch: true,
      }),
    );
  });

  it('selects a catalog model with arrow keys and Enter', async () => {
    mocks.readAgyModels.mockResolvedValue({
      ok: true,
      models: [
        { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon High' },
        { id: 'claude-opus-5-5' },
      ],
    });
    const onExec = vi.fn();
    const { stdin, lastFrame } = render(<Antigravity onBack={() => {}} onExec={onExec} />);
    await poll(lastFrame, (frame) => frame.includes('gemini-4-neon-high'), 'models loaded');
    await settle();
    stdin.write('\u001B[B');
    await settle();
    stdin.write('\u001B[B');
    await settle();
    expect(lastFrame()).toContain('▶ gemini-4-neon-high');
    stdin.write('\r');

    await poll(lastFrame, () => onExec.mock.calls.length > 0, 'catalog model launched');
    expect(mocks.createAntigravityRequest).toHaveBeenCalledWith('gemini-4-neon-high');
    expect(onExec).toHaveBeenCalledWith(
      expect.objectContaining({ args: ['--model', 'gemini-4-neon-high'], relaunch: true }),
    );
  });

  it('accepts a manual model ID with spaces and rejects unsafe IDs first', async () => {
    const onExec = vi.fn();
    const { stdin, lastFrame } = render(<Antigravity onBack={() => {}} onExec={onExec} />);
    await settle();
    stdin.write('\u001B[B');
    await settle();
    stdin.write('\r');
    await poll(lastFrame, (frame) => frame.includes('Model ID:'), 'manual input opened');
    await settle();

    await typeText(stdin, '-bad');
    await poll(lastFrame, (frame) => frame.includes('Model ID: -bad'), 'typed unsafe ID');
    stdin.write('\r');
    await poll(
      lastFrame,
      (frame) => frame.includes('Error: Model ID must not start with "-".'),
      'unsafe ID rejected',
    );
    expect(mocks.createAntigravityRequest).not.toHaveBeenCalled();

    for (let i = 0; i < 4; i += 1) {
      await settle();
      stdin.write('\x7f');
    }
    await settle();
    await typeText(stdin, 'Gemini 4 Neon High');
    await poll(lastFrame, (frame) => frame.includes('Gemini 4 Neon High'), 'typed manual ID');
    stdin.write('\r');
    await poll(lastFrame, () => onExec.mock.calls.length > 0, 'manual model launched');
    expect(mocks.createAntigravityRequest).toHaveBeenCalledWith('Gemini 4 Neon High');
  });

  it('shows a friendly sign-in note on catalog failure without leaking account text', async () => {
    mocks.readAgyModels.mockResolvedValue({ ok: false, models: [], reason: 'failed' });
    const { stdin, lastFrame } = render(<Antigravity onBack={() => {}} onExec={vi.fn()} />);
    const frame = await poll(
      lastFrame,
      (value) => value.includes('Could not read the agy model catalog'),
      'catalog failure note',
    );
    expect(frame).toContain('agy login');
    expect(frame).toContain('Agent default');
    expect(frame).toContain('Enter model ID manually');
    expect(frame).not.toContain('@');
    await settle();
    expect(() => stdin.write('\r')).not.toThrow();
  });

  it('returns with Esc', async () => {
    const onBack = vi.fn();
    const { stdin, lastFrame } = render(<Antigravity onBack={onBack} onExec={vi.fn()} />);
    await settle();
    stdin.write('\u001B');
    await poll(lastFrame, () => onBack.mock.calls.length > 0, 'back called');
  });
});
