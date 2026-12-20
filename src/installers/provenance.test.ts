import { describe, expect, it } from 'vitest';
import {
  isBrewInstall,
  isNixInstall,
  isNpmInstall,
  isWingetInstall,
  locateExecutable,
  manualActionError,
} from './provenance.js';

describe('locateExecutable', () => {
  it('finds the first executable on POSIX PATH', async () => {
    const existing = new Set(['/usr/local/bin/claude']);
    const result = await locateExecutable('claude', {
      platform: 'linux',
      env: { PATH: '/opt/bin:/usr/local/bin:/usr/bin' },
      exists: (file) => existing.has(file),
      realpath: (file) => `/real${file}`,
    });
    expect(result).toEqual({
      path: '/usr/local/bin/claude',
      realPath: '/real/usr/local/bin/claude',
    });
  });

  it('uses Windows PATH/PATHEXT and resolves .cmd shims', async () => {
    const existing = new Set(['c:\\users\\me\\appdata\\roaming\\npm\\claude.cmd']);
    const result = await locateExecutable('claude', {
      platform: 'win32',
      env: {
        Path: 'C:\\Windows;C:\\Users\\me\\AppData\\Roaming\\npm',
        PATHEXT: '.COM;.EXE;.CMD',
      },
      exists: (file) => existing.has(file.toLowerCase()),
      realpath: (file) => file,
    });
    expect(result?.path).toBe('C:\\Users\\me\\AppData\\Roaming\\npm\\claude.CMD');
    expect(isNpmInstall(result!)).toBe(true);
  });

  it('returns null when the executable is absent', async () => {
    await expect(
      locateExecutable('missing', {
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        exists: () => false,
      }),
    ).resolves.toBeNull();
  });

  it('keeps the PATH entry when realpath fails', async () => {
    await expect(
      locateExecutable('tool', {
        platform: 'linux',
        env: { PATH: '/bin' },
        exists: () => true,
        realpath: () => {
          throw new Error('broken symlink');
        },
      }),
    ).resolves.toEqual({ path: '/bin/tool', realPath: '/bin/tool' });
  });
});

describe('installation source classification', () => {
  it('recognizes npm symlinks and node_modules targets', () => {
    expect(
      isNpmInstall({ path: '/usr/local/bin/qwen', realPath: '/usr/local/lib/node_modules/@qwen-code/qwen-code/cli.js' }),
    ).toBe(true);
    expect(
      isNpmInstall({ path: 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd', realPath: 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd' }),
    ).toBe(true);
    expect(
      isNpmInstall({ path: '/Users/me/.local/bin/claude', realPath: '/Users/me/.local/share/claude/versions/2.1.346' }),
    ).toBe(false);
  });

  it('recognizes Homebrew Cellar/Caskroom targets', () => {
    expect(
      isBrewInstall({ path: '/opt/homebrew/bin/goose', realPath: '/opt/homebrew/Cellar/block-goose-cli/1.0/bin/goose' }),
    ).toBe(true);
    expect(
      isBrewInstall({ path: '/opt/homebrew/bin/claude', realPath: '/opt/homebrew/Caskroom/claude-code/2.1/claude' }),
    ).toBe(true);
    expect(isBrewInstall({ path: '/usr/local/bin/claude', realPath: '/usr/local/bin/claude' })).toBe(false);
  });

  it('recognizes WinGet and Nix installations', () => {
    expect(
      isWingetInstall({
        path: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe',
        realPath: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe',
      }),
    ).toBe(true);
    expect(
      isNixInstall({ path: '/run/current-system/sw/bin/pi', realPath: '/nix/store/abc-pi/bin/pi' }),
    ).toBe(true);
  });
});

describe('manualActionError', () => {
  it('reports not installed without suggesting destructive actions', () => {
    const result = manualActionError('update', 'Tool', null, ['tool update'], 'https://docs.test');
    expect(result.success).toBe(false);
    expect(result.error).toContain('not installed');
    expect(result.error).toContain('https://docs.test');
  });

  it('names the unrecognized path and documented fallback commands', () => {
    const result = manualActionError(
      'uninstall',
      'Tool',
      { path: '/usr/bin/tool', realPath: '/usr/bin/tool' },
      ['tool uninstall'],
      'https://docs.test',
    );
    expect(result.error).toContain('Cannot safely uninstall Tool');
    expect(result.error).toContain('/usr/bin/tool');
    expect(result.error).toContain('tool uninstall');
    expect(result.error).toContain('https://docs.test');
  });
});
