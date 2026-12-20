import { describe, it, expect, vi, beforeEach } from 'vitest';
import { spawnCommand } from '../platform/spawn.js';
import { errnoError, fakeChild, fakeProbe, syncResult } from '../test-utils/spawn-fakes.js';
import { createHermesInstaller, hermesInstaller, hermesDesktopInstaller } from './hermes.js';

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

function launched(): Array<[string, readonly string[]]> {
  return vi
    .mocked(spawnCommand)
    .mock.calls.filter(([, args]) => !(args.length === 1 && args[0] === '--version'))
    .map(([cmd, args]) => [cmd, args]);
}

const POSIX_INSTALL =
  'curl -fsSL https://hermesagent.com/install.sh | bash -s -- --non-interactive';
const WINDOWS_INSTALL =
  '& ([scriptblock]::Create((irm https://hermesagent.com/install.ps1))) -NonInteractive';
const WINDOWS_COMMAND = `$ErrorActionPreference = 'Stop'; ${WINDOWS_INSTALL}`;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(spawnCommand).mockImplementation(() => fakeChild(0));
});

describe('Hermes installers', () => {
  it('exposes one installer per registry entry and current documented commands', () => {
    expect(hermesInstaller.agentId).toBe('hermes');
    expect(hermesDesktopInstaller.agentId).toBe('hermes-desktop');
    expect(hermesInstaller.manualInstructions.docsUrl).toBe(
      'https://github.com/NousResearch/hermes-agent',
    );
    expect(hermesInstaller.manualInstructions.commands).toEqual([POSIX_INSTALL]);
    expect(hermesInstaller.manualInstructions.windows?.commands).toEqual([WINDOWS_INSTALL]);
    expect(POSIX_INSTALL).not.toContain('--skip-setup');
    expect(WINDOWS_INSTALL).not.toContain('-SkipSetup');
    expect(POSIX_INSTALL).not.toContain('hermes-agent.nousresearch.com');
  });

  it('reads the version out of `Hermes Agent v0.20.0 (2026.8.3)`', async () => {
    vi.mocked(spawnCommand).mockReturnValue(
      fakeProbe(syncResult({ stdout: 'Hermes Agent v0.20.0 (2026.8.3)\nInstall method: git\n' })),
    );

    await expect(createHermesInstaller({ platform: 'darwin' }).checkInstalled()).resolves.toEqual({
      installed: true,
      version: '0.20.0',
    });
  });

  it('reports a missing binary as not-found', async () => {
    vi.mocked(spawnCommand).mockReturnValue(
      fakeProbe(syncResult({ status: null, error: errnoError('ENOENT') })),
    );

    await expect(createHermesInstaller({ platform: 'linux' }).checkInstalled()).resolves.toEqual({
      installed: false,
      reason: 'not-found',
    });
  });

  it('POSIX: requires bash, curl, git and tar and runs the official script non-interactively', async () => {
    mockCommands(['bash', 'curl', 'git', 'tar']);
    const installer = createHermesInstaller({ platform: 'darwin' });

    await expect(installer.checkEnvironment()).resolves.toEqual({ ok: true, missing: [] });
    await installer.install();

    expect(launched()).toEqual([
      ['bash', ['-o', 'pipefail', '-c', POSIX_INSTALL]],
    ]);
  });

  it('POSIX: lists every missing dependency', async () => {
    mockCommands(['bash']);
    const installer = createHermesInstaller({ platform: 'linux' });

    await expect(installer.checkEnvironment()).resolves.toEqual({
      ok: false,
      missing: ['curl', 'git', 'tar'],
    });
  });

  it('Windows: uses the PowerShell installer and needs PowerShell, not POSIX tooling', async () => {
    mockCommands([]);
    const windowsLocator = async (command: string) =>
      command === 'powershell.exe'
        ? { path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', realPath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' }
        : null;
    const installer = createHermesInstaller({ platform: 'win32', locate: windowsLocator });

    await expect(installer.checkEnvironment()).resolves.toEqual({ ok: true, missing: [] });
    await installer.install();

    expect(launched()).toEqual([
      [
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_COMMAND],
      ],
    ]);
  });

  it('Windows: reports missing PowerShell', async () => {
    mockCommands([]);
    const installer = createHermesInstaller({ platform: 'win32', locate: async () => null });
    await expect(installer.checkEnvironment()).resolves.toEqual({
      ok: false,
      missing: ['powershell.exe'],
    });
  });

  it('updates through the Hermes CLI with unattended flags and refuses destructive shared uninstall', async () => {
    mockCommands([]);
    const installer = createHermesInstaller({ platform: 'linux' });

    await installer.update?.();
    const uninstall = await installer.uninstall?.();

    expect(launched()).toEqual([['hermes', ['update', '--yes']]]);
    expect(uninstall?.success).toBe(false);
    expect(uninstall?.error).toContain('hermes uninstall --dry-run');
    expect(uninstall?.error).toContain('Hermes Desktop');
  });

  it('surfaces installer stderr', async () => {
    mockCommands([], () => fakeChild(1, 'curl: (22) boom'));

    await expect(createHermesInstaller({ platform: 'linux' }).install()).resolves.toEqual({
      success: false,
      error: 'curl: (22) boom',
    });
  });
});
