import { describe, it, expect, vi, beforeEach } from 'vitest';
import { spawnCommand } from '../platform/spawn.js';
import { shellPathResolver } from '../launcher/shell-path-resolver.js';
import { createNpmInstaller, runNpm } from './npm.js';
import { errnoError, failingChild, fakeChild, fakeProbe, syncResult } from '../test-utils/spawn-fakes.js';

vi.mock('../platform/spawn.js', () => ({
  spawnCommand: vi.fn(),
  spawnCommandSync: vi.fn(),
}));

vi.mock('../launcher/shell-path-resolver.js', () => ({
  shellPathResolver: { resolve: vi.fn(), invalidate: vi.fn() },
}));

const config = {
  agentId: 'claude-code',
  command: 'claude',
  packageName: '@anthropic-ai/claude-code',
  docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/setup',
  displayName: 'Claude Code',
} as const;

const RESOLVED_PATH = '/resolved/bin';
const NPM_LOCATION = {
  path: '/home/u/.npm-global/bin/claude',
  realPath: '/home/u/.npm-global/lib/node_modules/@anthropic-ai/claude-code/cli.js',
};
const NATIVE_LOCATION = {
  path: '/home/u/.local/bin/claude',
  realPath: '/home/u/.local/share/claude/versions/2.1.346',
};

function npmInstaller(location = NPM_LOCATION) {
  return createNpmInstaller(config, {
    platform: 'linux',
    locate: async () => location,
  });
}

function mockProbes(available: string[], action = () => fakeChild(0)) {
  vi.mocked(spawnCommand).mockImplementation((cmd, args) => {
    if (args.length === 1 && args[0] === '--version') {
      return available.includes(cmd)
        ? fakeProbe(syncResult({ stdout: '1.0.0' }))
        : fakeProbe(syncResult({ status: null, error: errnoError('ENOENT') }));
    }
    return action();
  });
}

function launches(): Array<[string, readonly string[]]> {
  return vi
    .mocked(spawnCommand)
    .mock.calls.filter(([, args]) => !(args.length === 1 && args[0] === '--version'))
    .map(([cmd, args]) => [cmd, args]);
}

describe('createNpmInstaller', () => {
  const installer = createNpmInstaller(config, { platform: 'linux' });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(shellPathResolver.resolve).mockResolvedValue(RESOLVED_PATH);
  });

  describe('install', () => {
    it('calls npm install -g with the resolved PATH and invalidates it on success', async () => {
      mockProbes([], () => fakeChild(0));

      const result = await installer.install();

      expect(result.success).toBe(true);
      expect(spawnCommand).toHaveBeenCalledWith(
        'npm',
        ['install', '-g', '@anthropic-ai/claude-code'],
        expect.objectContaining({
          stdio: ['ignore', 'inherit', 'pipe'],
          shell: false,
          env: expect.objectContaining({ PATH: RESOLVED_PATH }),
        }),
      );
      expect(shellPathResolver.invalidate).toHaveBeenCalledTimes(1);
    });

    it('supports install flags such as --ignore-scripts', async () => {
      const flagged = createNpmInstaller(
        { ...config, installFlags: ['--ignore-scripts'] },
        { platform: 'linux' },
      );
      mockProbes([], () => fakeChild(0));

      await flagged.install();

      expect(launches()).toEqual([['npm', ['install', '-g', '--ignore-scripts', '@anthropic-ai/claude-code']]]);
    });

    it('does not invalidate the PATH when npm fails', async () => {
      mockProbes([], () => fakeChild(1, 'boom'));

      const result = await installer.install();

      expect(result).toEqual({ success: false, error: 'boom' });
      expect(shellPathResolver.invalidate).not.toHaveBeenCalled();
    });

    it('reports a spawn error', async () => {
      vi.mocked(spawnCommand).mockReturnValue(failingChild(new Error('spawn npm ENOENT')));

      expect(await installer.install()).toEqual({ success: false, error: 'spawn npm ENOENT' });
    });

    it('falls back to a generic message when npm prints nothing', async () => {
      mockProbes([], () => fakeChild(2));

      expect((await installer.install()).error).toBe('npm exited with code 2');
    });
  });

  describe('update', () => {
    it('installs the latest package for an npm-owned executable', async () => {
      mockProbes([], () => fakeChild(0));

      const result = await npmInstaller().update();

      expect(result.success).toBe(true);
      expect(launches()).toEqual([
        [
          'npm',
          [
            'install',
            '-g',
            '@anthropic-ai/claude-code@latest',
            '--prefix',
            '/home/u/.npm-global',
          ],
        ],
      ]);
      expect(shellPathResolver.invalidate).toHaveBeenCalled();
    });

    it('strips the version tag before appending @latest and targets the active npm prefix', async () => {
      mockProbes([], () => fakeChild(0));
      const tagged = createNpmInstaller(
        { ...config, packageName: '@qwen-code/qwen-code@latest' },
        {
          platform: 'linux',
          locate: async () => ({
            path: '/usr/local/lib/node_modules/@qwen-code/qwen-code/cli.js',
            realPath: '/usr/local/lib/node_modules/@qwen-code/qwen-code/cli.js',
          }),
        },
      );

      await tagged.update();

      expect(launches()).toEqual([
        [
          'npm',
          ['install', '-g', '@qwen-code/qwen-code@latest', '--prefix', '/usr/local'],
        ],
      ]);
    });

    it('resolves failure on non-zero exit', async () => {
      mockProbes([], () => fakeChild(1, 'npm err'));

      const result = await npmInstaller().update();
      expect(result.success).toBe(false);
      expect(result.error).toContain('npm err');
    });

    it('refuses guessed package-manager updates for a non-npm executable', async () => {
      mockProbes([]);

      const result = await npmInstaller(NATIVE_LOCATION).update();

      expect(result.success).toBe(false);
      expect(result.error).toContain(NATIVE_LOCATION.path);
      expect(result.error).toContain(config.docsUrl);
      expect(launches()).toEqual([]);
    });

  });

  describe('update (missing executable)', () => {
    it('reports not installed without running npm', async () => {
      mockProbes([]);
      const missing = createNpmInstaller(config, {
        platform: 'linux',
        locate: async () => null,
      });

      const result = await missing.update();

      expect(result.success).toBe(false);
      expect(result.error).toContain('not installed');
      expect(launches()).toEqual([]);
    });
  });

  describe('uninstall', () => {
    it('removes the clean package name for an npm-owned executable', async () => {
      mockProbes([], () => fakeChild(0));
      const tagged = createNpmInstaller(
        { ...config, packageName: '@qwen-code/qwen-code@latest' },
        {
          platform: 'linux',
          locate: async () => ({
            path: '/usr/local/lib/node_modules/@qwen-code/qwen-code/cli.js',
            realPath: '/usr/local/lib/node_modules/@qwen-code/qwen-code/cli.js',
          }),
        },
      );

      const result = await tagged.uninstall();

      expect(result.success).toBe(true);
      expect(launches()).toEqual([
        [
          'npm',
          [
            'uninstall',
            '-g',
            '@qwen-code/qwen-code',
            '--prefix',
            '/usr/local',
          ],
        ],
      ]);
      expect(shellPathResolver.invalidate).toHaveBeenCalled();
    });

    it('resolves failure on non-zero exit', async () => {
      mockProbes([], () => fakeChild(1, 'npm err'));

      const result = await npmInstaller().uninstall();
      expect(result.success).toBe(false);
      expect(result.error).toContain('npm err');
    });

    it('does not run npm uninstall against a foreign installation', async () => {
      mockProbes([]);

      const result = await npmInstaller(NATIVE_LOCATION).uninstall();

      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot safely uninstall');
      expect(result.error).toContain(config.docsUrl);
      expect(launches()).toEqual([]);
    });
  });

  describe('permission errors', () => {
    const stderr = 'npm error code EACCES\nnpm error syscall mkdir';

    it('suggests a user-writable prefix on POSIX without recommending sudo', async () => {
      mockProbes([], () => fakeChild(243, stderr));

      const result = await runNpm(['install', '-g', 'x'], { platform: 'linux' });

      expect(result.error).toContain('EACCES');
      expect(result.error).toContain('npm config set prefix ~/.npm-global');
      expect(result.error).not.toContain('sudo');
    });

    it('suggests the %APPDATA%\\npm prefix on Windows', async () => {
      mockProbes([], () => fakeChild(243, 'npm error code EPERM'));

      const result = await runNpm(['install', '-g', 'x'], { platform: 'win32' });

      expect(result.error).toContain('npm config set prefix %APPDATA%\\npm');
    });

    it('adds no hint for unrelated failures', async () => {
      mockProbes([], () => fakeChild(1, 'npm error 404 Not Found'));

      const result = await runNpm(['install', '-g', 'x'], { platform: 'win32' });

      expect(result.error).toBe('npm error 404 Not Found');
    });
  });

  describe('checkInstalled', () => {
    it('probes --version with a timeout and the resolved PATH', async () => {
      vi.mocked(spawnCommand).mockReturnValue(
        fakeProbe(syncResult({ stdout: 'claude 1.2.3 (Claude)\n' })),
      );

      const result = await installer.checkInstalled();

      expect(result).toEqual({ installed: true, version: '1.2.3' });
      expect(spawnCommand).toHaveBeenCalledWith(
        'claude',
        ['--version'],
        expect.objectContaining({
          stdio: ['ignore', 'pipe', 'pipe'],
          env: expect.objectContaining({ PATH: RESOLVED_PATH }),
        }),
      );
    });

    it('reports installed without a version when the output has none', async () => {
      vi.mocked(spawnCommand).mockReturnValue(fakeProbe(syncResult({ stdout: 'ok' })));

      expect(await installer.checkInstalled()).toEqual({ installed: true });
    });

    it('reports reason not-found on ENOENT', async () => {
      vi.mocked(spawnCommand).mockReturnValue(
        fakeProbe(syncResult({ status: null, error: errnoError('ENOENT') })),
      );

      expect(await installer.checkInstalled()).toEqual({ installed: false, reason: 'not-found' });
    });

    it('times out without blocking the event loop', async () => {
      vi.useFakeTimers();
      try {
        const process = fakeProbe();
        const kill = vi.spyOn(process, 'kill');
        vi.mocked(spawnCommand).mockReturnValue(process);
        const result = installer.checkInstalled();
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(result).resolves.toEqual({ installed: false, reason: 'timeout' });
        expect(kill).toHaveBeenCalledWith('SIGKILL');
      } finally {
        vi.useRealTimers();
      }
    });

    it('reports reason timeout when only SIGTERM is visible', async () => {
      vi.mocked(spawnCommand).mockReturnValue(fakeProbe(syncResult({ status: null, signal: 'SIGTERM' })));

      expect(await installer.checkInstalled()).toEqual({ installed: false, reason: 'timeout' });
    });

    it('reports reason failed on a non-zero exit', async () => {
      vi.mocked(spawnCommand).mockReturnValue(fakeProbe(syncResult({ status: 1 })));

      expect(await installer.checkInstalled()).toEqual({ installed: false, reason: 'failed' });
    });

    it('reports reason failed on other spawn errors', async () => {
      vi.mocked(spawnCommand).mockReturnValue(
        fakeProbe(syncResult({ status: null, error: errnoError('EACCES') })),
      );

      expect(await installer.checkInstalled()).toEqual({ installed: false, reason: 'failed' });
    });
  });

  describe('checkEnvironment', () => {
    it('is ok when npm --version succeeds, probed with the resolved PATH', async () => {
      mockProbes(['npm']);

      expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
      expect(spawnCommand).toHaveBeenCalledWith(
        'npm',
        ['--version'],
        expect.objectContaining({ env: expect.objectContaining({ PATH: RESOLVED_PATH }) }),
      );
    });

    it('reports npm missing', async () => {
      mockProbes([]);

      expect(await installer.checkEnvironment()).toEqual({ ok: false, missing: ['npm'] });
    });
  });

  it('exposes the npm command as manual instructions', () => {
    expect(installer.manualInstructions).toEqual({
      commands: ['npm install -g @anthropic-ai/claude-code'],
      docsUrl: config.docsUrl,
    });
  });
});
