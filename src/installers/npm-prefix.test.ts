import { describe, expect, it } from 'vitest';
import { npmPrefixFor } from './npm-prefix.js';

describe('npm provenance: active installation prefix', () => {
  it('binds Qwen to the nvm prefix when system npm is also installed', () => {
    const prefix = '/home/fixture/.nvm/versions/node/v22.22.2';
    expect(npmPrefixFor({
      path: prefix + '/bin/qwen',
      realPath: prefix + '/lib/node_modules/@qwen-code/qwen-code/cli-entry.js',
    }, 'darwin')).toBe(prefix);
  });
  it('follows a home-bin shim to the actual npm prefix', () => {
    expect(npmPrefixFor({
      path: '/home/fixture/.local/bin/codex',
      realPath: '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js',
    }, 'darwin')).toBe('/opt/homebrew');
  });
  it('does not claim repository-local or non-npm installations', () => {
    for (const target of [
      '/project/node_modules/qwen/dist/bin.js',
      '/home/fixture/.bun/install/global/node_modules/qwen/dist/bin.js',
      '/home/fixture/.local/share/pnpm/global/5/node_modules/.pnpm/qwen/bin.js',
    ]) expect(npmPrefixFor({ path: '/project/bin/qwen', realPath: target }, 'linux')).toBeUndefined();
  });
  it('keeps the existing Windows npm global prefix', () => {
    const prefix = 'C:\\Users\\fixture\\AppData\\Roaming\\npm';
    expect(npmPrefixFor({
      path: prefix + '\\qwen.cmd',
      realPath: prefix + '\\qwen.cmd',
    }, 'win32')).toBe(prefix);
  });
});
