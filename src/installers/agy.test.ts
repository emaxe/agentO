import { describe, expect, it, vi } from 'vitest';
import { spawnCommand } from '../platform/spawn.js';
import { fakeProbe, syncResult } from '../test-utils/spawn-fakes.js';
import { agyInstaller } from './agy.js';

vi.mock('../platform/spawn.js', () => ({
  spawnCommand: vi.fn(),
  spawnCommandSync: vi.fn(),
}));

vi.mock('../launcher/shell-path-resolver.js', () => ({
  shellPathResolver: { resolve: vi.fn().mockResolvedValue('/p'), invalidate: vi.fn() },
}));

describe('Antigravity CLI installer', () => {
  it('is manual-only and exposes the official guide', async () => {
    expect(agyInstaller.manualOnly).toBe(true);
    expect(agyInstaller.manualInstructions.docsUrl).toBe(
      'https://antigravity.google/docs/getting-started/',
    );
    expect(agyInstaller.manualInstructions.commands[0]).toContain(
      'https://antigravity.google/cli/install.sh',
    );
    expect(agyInstaller.manualInstructions.windows?.commands.join('\n')).toContain(
      'antigravity.google/docs/getting-started',
    );
    expect((await agyInstaller.checkEnvironment()).ok).toBe(false);
    expect((await agyInstaller.install()).success).toBe(false);
    expect(agyInstaller.update).toBeTypeOf('function');
    expect(agyInstaller.uninstall).toBeUndefined();
    expect(spawnCommand).not.toHaveBeenCalled();
  });

  it('updates only through the explicit native command', async () => {
    vi.mocked(spawnCommand).mockReturnValue(fakeProbe(syncResult({})));
    await expect(agyInstaller.update?.()).resolves.toEqual({ success: true });
    expect(spawnCommand).toHaveBeenLastCalledWith('agy', ['update'], expect.anything());
  });

  it('detects the installed agy version via --version', async () => {
    vi.mocked(spawnCommand).mockReturnValue(
      fakeProbe(syncResult({ stdout: '1.5.32\n' })),
    );
    await expect(agyInstaller.checkInstalled()).resolves.toEqual({
      installed: true,
      version: '1.5.32',
    });
    expect(spawnCommand).toHaveBeenLastCalledWith(
      'agy', ['--version'],
      expect.objectContaining({ env: expect.objectContaining({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }) }),
    );
  });
});
