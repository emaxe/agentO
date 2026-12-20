import { describe, it, expect, vi, beforeEach } from 'vitest';
import { spawnCommand } from '../platform/spawn.js';
import { errnoError, fakeChild, fakeProbe, syncResult } from '../test-utils/spawn-fakes.js';
import type { ExecutableLocation } from './shared.js';
import { createCopilotInstaller } from './copilot.js';
import { createGooseInstaller } from './goose.js';
import { createKimiInstaller } from './kimi.js';
import { createOpenCodeInstaller } from './opencode.js';
import { createClaudeCodeInstaller, claudeCodeInstaller } from './claude-code.js';
import { createCodexInstaller, codexInstaller } from './codex.js';
import { createKiloInstaller, kiloInstaller } from './kilo.js';
import { createPiInstaller, piInstaller } from './pi.js';
import { createQwenInstaller, qwenInstaller } from './qwen.js';

vi.mock('../platform/spawn.js', () => ({
  spawnCommand: vi.fn(),
  spawnCommandSync: vi.fn(),
}));

vi.mock('../launcher/shell-path-resolver.js', () => ({
  shellPathResolver: { resolve: vi.fn().mockResolvedValue('/p'), invalidate: vi.fn() },
}));

function mockCommands(
  available: string[],
  action: () => ReturnType<typeof fakeChild> = () => fakeChild(0),
): void {
  vi.mocked(spawnCommand).mockImplementation((cmd, args) => {
    if (args.length === 1 && args[0] === '--version') {
      return available.includes(cmd)
        ? fakeProbe(syncResult({ stdout: '1.0.0' }))
        : fakeProbe(syncResult({ status: null, error: errnoError('ENOENT') }));
    }
    return action();
  });
}

/** Only real actions, excluding async prerequisite probes (`--version`). */
function launched(): Array<[string, readonly string[]]> {
  return vi
    .mocked(spawnCommand)
    .mock.calls.filter(([, args]) => !(args.length === 1 && args[0] === '--version'))
    .map(([cmd, args]) => [cmd, args]);
}

function locator(location: ExecutableLocation | null) {
  return async () => location;
}

const NPM_DIR = '/usr/local/lib/node_modules';
const npmLocation = (pkg: string, bin: string): ExecutableLocation => ({
  path: `${NPM_DIR}/${pkg}/bin/${bin}`,
  realPath: `${NPM_DIR}/${pkg}/bin/${bin}`,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(spawnCommand).mockImplementation((_cmd, args) =>
    args[0] === '--version'
      ? fakeProbe(syncResult({ stdout: '1.0.0' }))
      : fakeChild(0),
  );
});

describe('documented installer configs', () => {
  it('does not install a competing Codex CLI when the active copy belongs to Desktop', async () => {
    mockCommands(['npm', 'brew']);
    const installer = createCodexInstaller({
      platform: 'darwin',
      locate: locator({
        path: '/Users/me/.local/bin/codex',
        realPath: '/Users/me/.codex/packages/app-server-daemon/current/codex',
      }),
    });
    await expect(installer.update?.()).resolves.toMatchObject({
      success: false, error: expect.stringContaining('desktop app'),
    });
    await expect(installer.uninstall?.()).resolves.toMatchObject({
      success: false, error: expect.stringContaining('desktop app'),
    });
    expect(launched()).toEqual([]);
  });

  it('updates Qwen in its active nvm prefix, not the default npm prefix', async () => {
    mockCommands(['npm']);
    const prefix = '/Users/me/.nvm/versions/node/v22.22.2';
    const installer = createQwenInstaller({
      platform: 'darwin',
      locate: locator({
        path: prefix + '/bin/qwen',
        realPath: prefix + '/lib/node_modules/@qwen-code/qwen-code/cli.js',
      }),
    });
    await expect(installer.update?.()).resolves.toEqual({ success: true });
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '@qwen-code/qwen-code@latest', '--prefix', prefix]],
    ]);
  });

  it('OpenCode v2 uses the current docs script and @opencode/cli package', async () => {
    const openCode = createOpenCodeInstaller({ platform: 'linux' });
    expect(openCode.manualInstructions.commands).toContain(
      'curl -fsSL https://opencode.ai/v2/install | bash',
    );
    expect(openCode.manualInstructions.commands).toContain(
      'npm install -g @opencode/cli',
    );
    expect(openCode.manualInstructions.commands.join('\n')).not.toContain('opencode-ai');
    expect(openCode.manualInstructions.windows?.commands.join('\n')).toContain(
      'Windows package managers are not supported',
    );

    mockCommands(['npm']);
    await createOpenCodeInstaller({ platform: 'linux' }).install();
    expect(launched()).toEqual([['npm', ['install', '-g', '@opencode/cli']]]);
  });

  it('OpenCode refuses package-manager auto-install on Windows', async () => {
    mockCommands(['npm', 'winget', 'brew']);
    const installer = createOpenCodeInstaller({ platform: 'win32' });

    expect(await installer.checkEnvironment()).toEqual({
      ok: false,
      missing: ['manual installation'],
    });
    expect((await installer.install()).success).toBe(false);
    expect(launched()).toEqual([]);
  });

  it('OpenCode updates through its documented self-updater', async () => {
    mockCommands([]);
    const installer = createOpenCodeInstaller({
      platform: 'darwin',
      locate: locator({ path: '/Users/me/.opencode/bin/opencode', realPath: '/Users/me/.opencode/bin/opencode' }),
    });

    expect(await installer.update?.()).toEqual({ success: true });
    expect(launched()).toEqual([['opencode', ['upgrade']]]);
  });

  it('OpenCode migrates/uninstalls the legacy opencode-ai npm package correctly', async () => {
    mockCommands([]);
    const legacy = createOpenCodeInstaller({
      platform: 'linux',
      locate: locator({
        path: '/usr/local/bin/opencode',
        realPath: '/usr/local/lib/node_modules/opencode-ai/bin/opencode',
      }),
    });
    await legacy.update?.();
    await legacy.uninstall?.();
    expect(launched()).toEqual([
      ['npm', ['uninstall', '-g', 'opencode-ai', '--prefix', '/usr/local']],
      ['npm', ['install', '-g', '@opencode/cli@latest', '--prefix', '/usr/local']],
      ['npm', ['uninstall', '-g', 'opencode-ai', '--prefix', '/usr/local']],
    ]);
  });

  it('OpenCode uninstall only runs npm for npm-owned installs; curl installs fall back to manual', async () => {
    mockCommands([]);
    const npm = createOpenCodeInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@opencode/cli', 'opencode')),
    });
    expect(await npm.uninstall?.()).toEqual({ success: true });
    expect(launched()).toEqual([
      ['npm', ['uninstall', '-g', '@opencode/cli', '--prefix', '/usr/local']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const curl = createOpenCodeInstaller({
      platform: 'darwin',
      locate: locator({ path: '/Users/me/.opencode/bin/opencode', realPath: '/Users/me/.opencode/bin/opencode' }),
    });
    const result = await curl.uninstall?.();
    expect(result?.success).toBe(false);
    expect(result?.error).toContain('opencode uninstall');
    expect(launched()).toEqual([]);
  });

  it('Pi uses --ignore-scripts for npm install and updates npm installs to @latest', async () => {
    expect(piInstaller.manualInstructions.commands).toEqual([
      'npm install -g --ignore-scripts @earendil-works/pi-coding-agent',
    ]);
    mockCommands(['npm']);
    await createPiInstaller({ platform: 'linux' }).install();
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '--ignore-scripts', '@earendil-works/pi-coding-agent']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    mockCommands([]);
    const npm = createPiInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@earendil-works/pi-coding-agent', 'pi')),
    });
    await npm.update?.();
    expect(launched()).toEqual([
      [
        'npm',
        [
          'install',
          '-g',
          '--ignore-scripts',
          '@earendil-works/pi-coding-agent@latest',
          '--prefix',
          '/usr/local',
        ],
      ],
    ]);
  });

  it('Pi updates script installs with pi update, keeps Nix package-owned, and refuses non-npm uninstall', async () => {
    mockCommands([]);
    const script = createPiInstaller({
      platform: 'darwin',
      locate: locator({ path: '/Users/me/.local/bin/pi', realPath: '/Users/me/.local/bin/pi' }),
    });
    await script.update?.();
    expect(launched()).toEqual([['pi', ['update']]]);

    vi.mocked(spawnCommand).mockClear();
    const nix = createPiInstaller({
      platform: 'linux',
      locate: locator({ path: '/run/current-system/sw/bin/pi', realPath: '/nix/store/abc-pi/bin/pi' }),
    });
    const nixUpdate = await nix.update?.();
    expect(nixUpdate?.success).toBe(false);
    expect(nixUpdate?.error).toContain('nix profile upgrade pi');
    expect(launched()).toEqual([]);

    vi.mocked(spawnCommand).mockClear();
    const result = await script.uninstall?.();
    expect(result?.success).toBe(false);
    expect(result?.error).toContain('install.sh');
    expect(launched()).toEqual([]);
  });

  it('Kilo updates npm installs to @latest and uses kilo upgrade for other sources', async () => {
    expect(kiloInstaller.manualInstructions.commands).toEqual(['npm install -g @kilocode/cli']);
    mockCommands([]);
    const npm = createKiloInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@kilocode/cli', 'kilo')),
    });
    await npm.update?.();
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '@kilocode/cli@latest', '--prefix', '/usr/local']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const other = createKiloInstaller({
      platform: 'darwin',
      locate: locator({ path: '/Users/me/.local/bin/kilo', realPath: '/Users/me/.local/bin/kilo' }),
    });
    await other.update?.();
    expect(launched()).toEqual([['kilo', ['upgrade']]]);
    const uninstall = await other.uninstall?.();
    expect(uninstall?.success).toBe(false);
    expect(uninstall?.error).toContain('kilo uninstall');
  });

  it('Codex routes npm and brew updates/uninstalls and falls back to documented manual update', async () => {
    expect(codexInstaller.manualInstructions.commands).toEqual(['npm install -g @openai/codex']);
    mockCommands([]);
    const npm = createCodexInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@openai/codex', 'codex')),
    });
    await npm.update?.();
    await npm.uninstall?.();
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '@openai/codex', '--prefix', '/usr/local']],
      ['npm', ['uninstall', '-g', '@openai/codex', '--prefix', '/usr/local']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const brew = createCodexInstaller({
      platform: 'darwin',
      locate: locator({ path: '/opt/homebrew/bin/codex', realPath: '/opt/homebrew/Caskroom/codex/0.1/codex' }),
    });
    await brew.update?.();
    await brew.uninstall?.();
    expect(launched()).toEqual([
      ['brew', ['upgrade', '--cask', 'codex']],
      ['brew', ['uninstall', '--cask', 'codex']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const standalone = createCodexInstaller({
      platform: 'linux',
      locate: locator({ path: '/home/u/.local/bin/codex', realPath: '/home/u/.codex/packages/codex/bin/codex' }),
    });
    const result = await standalone.update?.();
    expect(result?.success).toBe(false);
    expect(result?.error).toContain('https://chatgpt.com/codex/install.sh');
    expect(result?.error).toContain('codex update');
    expect(launched()).toEqual([]);
  });

  it('Claude Code routes update/uninstall by installation provenance', async () => {
    expect(claudeCodeInstaller.manualInstructions.commands).toEqual([
      'npm install -g @anthropic-ai/claude-code@latest',
    ]);
    mockCommands([]);
    const npm = createClaudeCodeInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@anthropic-ai/claude-code', 'claude')),
    });
    await npm.install();
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '@anthropic-ai/claude-code@latest']],
    ]);
    await npm.update?.();
    await npm.uninstall?.();
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '@anthropic-ai/claude-code@latest']],
      [
        'npm',
        [
          'install',
          '-g',
          '@anthropic-ai/claude-code@latest',
          '--prefix',
          '/usr/local',
        ],
      ],
      [
        'npm',
        [
          'uninstall',
          '-g',
          '@anthropic-ai/claude-code',
          '--prefix',
          '/usr/local',
        ],
      ],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const native = createClaudeCodeInstaller({
      platform: 'darwin',
      locate: locator({
        path: '/Users/me/.local/bin/claude',
        realPath: '/Users/me/.local/share/claude/versions/2.1.346',
      }),
    });
    await native.update?.();
    expect(launched()).toEqual([['claude', ['update']]]);
    vi.mocked(spawnCommand).mockClear();
    const nativeUninstall = await native.uninstall?.();
    expect(nativeUninstall?.success).toBe(false);
    expect(nativeUninstall?.error).toContain('rm -rf ~/.local/share/claude');
    expect(launched()).toEqual([]);

    vi.mocked(spawnCommand).mockClear();
    const brewLatest = createClaudeCodeInstaller({
      platform: 'darwin',
      locate: locator({
        path: '/opt/homebrew/bin/claude',
        realPath: '/opt/homebrew/Caskroom/claude-code@latest/2.1/claude',
      }),
    });
    await brewLatest.update?.();
    await brewLatest.uninstall?.();
    expect(launched()).toEqual([
      ['brew', ['upgrade', 'claude-code@latest']],
      ['brew', ['uninstall', '--cask', 'claude-code@latest']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const winget = createClaudeCodeInstaller({
      platform: 'win32',
      locate: locator({
        path: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe',
        realPath: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode\\claude.exe',
      }),
    });
    await winget.update?.();
    await winget.uninstall?.();
    expect(launched()).toEqual([
      [
        'winget',
        [
          'upgrade',
          'Anthropic.ClaudeCode',
          '-e',
          '--accept-source-agreements',
          '--accept-package-agreements',
        ],
      ],
      ['winget', ['uninstall', 'Anthropic.ClaudeCode']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const unknown = createClaudeCodeInstaller({
      platform: 'linux',
      locate: locator({ path: '/usr/bin/claude', realPath: '/opt/custom/claude' }),
    });
    const refused = await unknown.update?.();
    expect(refused?.success).toBe(false);
    expect(refused?.error).toContain('/usr/bin/claude');
    expect(launched()).toEqual([]);
  });

  it('Qwen uses the current @latest package and cleans the tag on uninstall', async () => {
    expect(qwenInstaller.manualInstructions.commands).toEqual([
      'npm install -g @qwen-code/qwen-code@latest',
    ]);
    mockCommands(['npm']);
    const installer = createQwenInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@qwen-code/qwen-code', 'qwen')),
    });
    await installer.install();
    await installer.update?.();
    await installer.uninstall?.();
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '@qwen-code/qwen-code@latest']],
      [
        'npm',
        [
          'install',
          '-g',
          '@qwen-code/qwen-code@latest',
          '--prefix',
          '/usr/local',
        ],
      ],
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
    const standalone = await createQwenInstaller({
      platform: 'darwin',
      locate: locator({ path: '/Users/me/.local/bin/qwen', realPath: '/Users/me/.local/bin/qwen' }),
    }).uninstall?.();
    expect(standalone?.success).toBe(false);
    expect(standalone?.error).toContain('uninstall-qwen-standalone.sh');
  });
});

describe('copilot installer', () => {
  it('darwin: prefers brew cask when available', async () => {
    mockCommands(['brew']);
    const installer = createCopilotInstaller({ platform: 'darwin' });

    expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
    await installer.install();

    expect(launched()).toEqual([['brew', ['install', '--cask', 'copilot-cli']]]);
    expect(installer.manualInstructions.commands).toContain('brew install --cask copilot-cli');
  });

  it('darwin: falls back to npm when brew is missing', async () => {
    mockCommands(['npm']);
    const installer = createCopilotInstaller({ platform: 'darwin' });

    expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
    await installer.install();

    expect(launched()).toEqual([['npm', ['install', '-g', '@github/copilot']]]);
    const npmCall = vi
      .mocked(spawnCommand)
      .mock.calls.find(([cmd, args]) => cmd === 'npm' && args[0] === 'install');
    expect(npmCall?.[2]).toEqual(
      expect.objectContaining({
        env: expect.objectContaining({ npm_config_ignore_scripts: 'false' }),
      }),
    );
  });

  it('darwin: reports both brew and npm missing', async () => {
    mockCommands([]);
    const installer = createCopilotInstaller({ platform: 'darwin' });

    expect(await installer.checkEnvironment()).toEqual({ ok: false, missing: ['brew', 'npm'] });
    expect((await installer.install()).success).toBe(false);
    expect(launched()).toEqual([]);
  });

  it('routes update/uninstall to the manager that owns the active executable', async () => {
    mockCommands([]);
    const brew = createCopilotInstaller({
      platform: 'darwin',
      locate: locator({
        path: '/opt/homebrew/bin/copilot',
        realPath: '/opt/homebrew/Caskroom/copilot-cli/1.0/copilot',
      }),
    });
    await brew.update?.();
    await brew.uninstall?.();
    expect(launched()).toEqual([
      ['brew', ['upgrade', '--cask', 'copilot-cli']],
      ['brew', ['uninstall', '--cask', 'copilot-cli']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const npm = createCopilotInstaller({
      platform: 'darwin',
      locate: locator(npmLocation('@github/copilot', 'copilot')),
    });
    await npm.update?.();
    await npm.uninstall?.();
    expect(launched()).toEqual([
      ['npm', ['install', '-g', '@github/copilot', '--prefix', '/usr/local']],
      ['npm', ['uninstall', '-g', '@github/copilot', '--prefix', '/usr/local']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const winget = createCopilotInstaller({
      platform: 'win32',
      locate: locator({
        path: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\copilot.exe',
        realPath: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Packages\\GitHub.Copilot\\copilot.exe',
      }),
    });
    await winget.update?.();
    await winget.uninstall?.();
    expect(launched()).toEqual([
      [
        'winget',
        [
          'upgrade',
          '--id',
          'GitHub.Copilot',
          '-e',
          '--accept-source-agreements',
          '--accept-package-agreements',
        ],
      ],
      ['winget', ['uninstall', '--id', 'GitHub.Copilot', '-e']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const script = createCopilotInstaller({
      platform: 'darwin',
      locate: locator({ path: '/Users/me/.local/bin/copilot', realPath: '/Users/me/.local/bin/copilot' }),
    });
    await script.update?.();
    expect(launched()).toEqual([['copilot', ['update']]]);
    vi.mocked(spawnCommand).mockClear();
    const scriptUninstall = await script.uninstall?.();
    expect(scriptUninstall?.success).toBe(false);
    expect(scriptUninstall?.error).toContain('/Users/me/.local/bin/copilot');
    expect(launched()).toEqual([]);
  });

  it('win32: prefers winget', async () => {
    mockCommands(['winget', 'npm']);
    const installer = createCopilotInstaller({ platform: 'win32' });

    await installer.install();

    expect(launched()).toEqual([
      [
        'winget',
        [
          'install',
          '--id',
          'GitHub.Copilot',
          '-e',
          '--accept-source-agreements',
          '--accept-package-agreements',
        ],
      ],
    ]);
  });

  it('win32: falls back to the npm package without winget', async () => {
    mockCommands(['npm']);
    const installer = createCopilotInstaller({ platform: 'win32' });

    expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
    await installer.install();

    expect(launched()).toEqual([['npm', ['install', '-g', '@github/copilot']]]);
  });

  it('win32: neither winget nor npm → env check fails and install is refused', async () => {
    mockCommands([]);
    const installer = createCopilotInstaller({ platform: 'win32' });

    expect(await installer.checkEnvironment()).toEqual({ ok: false, missing: ['winget', 'npm'] });
    expect((await installer.install()).success).toBe(false);
    expect(launched()).toEqual([]);
  });

  it('win32: manual instructions list winget and npm', () => {
    const { commands, windows } = createCopilotInstaller({ platform: 'win32' }).manualInstructions;
    expect(commands).toEqual([
      'winget install --id GitHub.Copilot -e',
      'npm install -g @github/copilot',
    ]);
    expect(windows?.commands).toEqual(commands);
  });

  it('linux: prefers npm, falls back to brew, and never guesses an owning manager', async () => {
    mockCommands(['npm', 'brew']);
    const installer = createCopilotInstaller({ platform: 'linux' });
    await installer.install();
    expect(launched()).toEqual([['npm', ['install', '-g', '@github/copilot']]]);

    vi.mocked(spawnCommand).mockClear();
    mockCommands(['brew']);
    const brewFallback = createCopilotInstaller({ platform: 'linux' });
    await brewFallback.install();
    expect(launched()).toEqual([['brew', ['install', '--cask', 'copilot-cli']]]);
  });

  it('parses the Copilot version banner', async () => {
    vi.mocked(spawnCommand).mockReturnValue(
      fakeProbe(syncResult({ stdout: 'GitHub Copilot CLI 0.0.400\n' })),
    );
    expect(await createCopilotInstaller().checkInstalled()).toEqual({
      installed: true,
      version: '0.0.400',
    });
  });
});

describe('goose installer', () => {
  it('darwin: uses brew when available and routes updates/uninstall to brew', async () => {
    mockCommands(['brew']);
    const installer = createGooseInstaller({
      platform: 'darwin',
      locate: locator({
        path: '/opt/homebrew/bin/goose',
        realPath: '/opt/homebrew/Cellar/block-goose-cli/1.0/bin/goose',
      }),
    });

    expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
    await installer.install();
    await installer.update?.();
    await installer.uninstall?.();

    expect(launched()).toEqual([
      ['brew', ['install', 'block-goose-cli']],
      ['brew', ['upgrade', 'block-goose-cli']],
      ['brew', ['uninstall', 'block-goose-cli']],
    ]);
    expect(installer.manualInstructions.commands.join('\n')).toContain(
      'brew install block-goose-cli',
    );
  });

  it('darwin: falls back to the official script without brew', async () => {
    mockCommands(['curl', 'bash']);
    const installer = createGooseInstaller({ platform: 'darwin' });

    expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
    await installer.install();
    expect(launched()).toEqual([
      [
        'bash',
        [
          '-o',
          'pipefail',
          '-c',
          'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
        ],
      ],
    ]);
  });

  it('linux: uses the official script and updates/destroys via provenance', async () => {
    mockCommands(['bash', 'curl']);
    const scriptLocation = { path: '/home/u/.local/bin/goose', realPath: '/home/u/.local/bin/goose' };
    const installer = createGooseInstaller({
      platform: 'linux',
      locate: locator(scriptLocation),
    });

    expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
    await installer.install();
    await installer.update?.();
    expect(launched()).toEqual([
      [
        'bash',
        [
          '-o',
          'pipefail',
          '-c',
          'curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash',
        ],
      ],
      ['goose', ['update']],
    ]);
    const uninstall = await installer.uninstall?.();
    expect(uninstall?.success).toBe(false);
    expect(uninstall?.error).toContain(scriptLocation.path);
  });

  it('win32: manual only for install — nothing is spawned, documented commands are shown', async () => {
    mockCommands(['brew', 'winget', 'npm', 'bash', 'curl']);
    const installer = createGooseInstaller({
      platform: 'win32',
      locate: locator({ path: 'C:\\Users\\me\\.local\\bin\\goose.exe', realPath: 'C:\\Users\\me\\.local\\bin\\goose.exe' }),
    });

    expect((await installer.checkEnvironment()).ok).toBe(false);
    expect((await installer.install()).success).toBe(false);
    expect(launched()).toEqual([]);
    const manual = installer.manualInstructions.windows?.commands.join('\n') ?? '';
    expect(manual).toContain('download_cli.sh');
    expect(manual).toContain('download_cli.ps1');
    expect(manual).not.toContain('winget search goose');

    // Updates still use the documented self-updater for an installed Windows CLI.
    await installer.update?.();
    expect(launched()).toEqual([['goose', ['update']]]);
  });
});

describe('kimi installer (legacy adapter compatibility)', () => {
  it('uses uv for legacy kimi-cli and points users to the migration docs', async () => {
    mockCommands(['uv']);
    const installer = createKimiInstaller({ platform: 'linux', locate: async () => null });

    expect(await installer.checkEnvironment()).toEqual({ ok: true, missing: [] });
    expect(installer.manualInstructions.commands.join('\n')).toContain(
      'uv tool install --python 3.13 kimi-cli',
    );
    expect(installer.manualInstructions.docsUrl).toContain('migration');
  });

  it('reports uv missing when no Prerequisite is available', async () => {
    mockCommands([]);
    expect(await createKimiInstaller({ platform: 'linux' }).checkEnvironment()).toEqual({
      ok: false,
      missing: ['uv'],
    });
  });

  it('installs legacy kimi-cli through uv and refuses to replace any existing kimi executable', async () => {
    mockCommands([]);
    const missing = createKimiInstaller({ platform: 'linux', locate: async () => null });
    await missing.install();
    expect(launched()).toEqual([
      ['uv', ['tool', 'install', '--python', '3.13', 'kimi-cli']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const existingPath = { path: '/home/u/.local/bin/kimi', realPath: '/home/u/.local/bin/kimi' };
    const existing = createKimiInstaller({ platform: 'linux', locate: locator(existingPath) });
    const result = await existing.install();
    expect(result.success).toBe(false);
    expect(result.error).toContain('already on PATH');
    expect(launched()).toEqual([]);
  });

  it('updates and uninstalls only uv-owned legacy kimi-cli installs', async () => {
    mockCommands([]);
    const legacy = createKimiInstaller({
      platform: 'linux',
      locate: locator({
        path: '/home/u/.local/share/uv/tools/kimi-cli/bin/kimi',
        realPath: '/home/u/.local/share/uv/tools/kimi-cli/bin/kimi',
      }),
    });

    await legacy.update?.();
    await legacy.uninstall?.();
    expect(launched()).toEqual([
      ['uv', ['tool', 'upgrade', 'kimi-cli']],
      ['uv', ['tool', 'uninstall', 'kimi-cli']],
    ]);

    vi.mocked(spawnCommand).mockClear();
    const modern = createKimiInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@moonshot-ai/kimi-code', 'kimi')),
    });
    const update = await modern.update?.();
    const uninstall = await modern.uninstall?.();
    expect(update?.success).toBe(false);
    expect(uninstall?.success).toBe(false);
    expect(launched()).toEqual([]);
  });

  it('does not report a modern @moonshot-ai/kimi-code binary as the legacy adapter install', async () => {
    mockCommands([], () => fakeChild(0));
    vi.mocked(spawnCommand).mockReturnValue(fakeProbe(syncResult({ stdout: '1.0.0' })));
    const modern = createKimiInstaller({
      platform: 'linux',
      locate: locator(npmLocation('@moonshot-ai/kimi-code', 'kimi')),
    });

    await expect(modern.checkInstalled()).resolves.toEqual({
      installed: false,
      reason: 'failed',
    });
  });

  it('handles Windows uv-owned legacy paths without bash/curl', async () => {
    mockCommands([]);
    const installer = createKimiInstaller({
      platform: 'win32',
      locate: locator({
        path: 'C:\\Users\\me\\AppData\\Roaming\\uv\\tools\\kimi-cli\\Scripts\\kimi.exe',
        realPath: 'C:\\Users\\me\\AppData\\Roaming\\uv\\tools\\kimi-cli\\Scripts\\kimi.exe',
      }),
    });
    await installer.update?.();
    await installer.uninstall?.();
    expect(launched()).toEqual([
      ['uv', ['tool', 'upgrade', 'kimi-cli']],
      ['uv', ['tool', 'uninstall', 'kimi-cli']],
    ]);
    expect(launched().some(([cmd]) => cmd === 'bash' || cmd === 'curl')).toBe(false);
  });
});
