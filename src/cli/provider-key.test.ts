import { PassThrough } from 'node:stream';
import type { ReadStream } from 'node:tty';
import { describe, expect, it, vi } from 'vitest';
import { KeyInputCancelled, readKeyInput } from './provider-key.js';

function terminal() {
  const input = new PassThrough() as unknown as ReadStream;
  Object.defineProperty(input, 'isTTY', { value: true });
  Object.defineProperty(input, 'isRaw', { value: false, writable: true });
  input.setRawMode = vi.fn((mode: boolean) => {
    input.isRaw = mode;
    return input;
  });
  const output = new PassThrough();
  let printed = '';
  output.on('data', (chunk) => (printed += chunk));
  return { input, output, printed: () => printed };
}
describe('hidden API key input', () => {
  it('restores raw mode and SIGINT listener; no typed character is echoed', async () => {
    const t = terminal();
    const count = process.listenerCount('SIGINT');
    const result = readKeyInput(true, t.input, t.output);
    t.input.push(Buffer.from(' SECRET-07x\u007f \r'));
    expect(await result).toBe(' SECRET-07 ');
    expect(t.input.setRawMode).toHaveBeenNthCalledWith(1, true);
    expect(t.input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(t.printed()).not.toContain('SECRET-07');
    expect(process.listenerCount('SIGINT')).toBe(count);
  });
  it('Ctrl+C cancels without returning partial input and restores terminal', async () => {
    const t = terminal();
    const result = readKeyInput(true, t.input, t.output);
    t.input.push(Buffer.from('SECRET-07\u0003'));
    await expect(result).rejects.toBeInstanceOf(KeyInputCancelled);
    expect(t.input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(t.printed()).not.toContain('SECRET-07');
  });
  it('cancels hidden input if the terminal stream ends before Enter', async () => {
    const t = terminal();
    const result = readKeyInput(true, t.input, t.output);
    t.input.push(Buffer.from('PARTIAL_SECRET'));
    t.input.push(null);
    await expect(result).rejects.toBeInstanceOf(KeyInputCancelled);
    expect(t.input.setRawMode).toHaveBeenLastCalledWith(false);
    expect(t.printed()).not.toContain('PARTIAL_SECRET');
  });
});
