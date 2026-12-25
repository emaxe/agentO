import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

let testDir = '';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    homedir: vi.fn(() => testDir),
  };
});

beforeEach(async () => {
  vi.resetModules();
  // Re-acquire the actual tmpdir after resetModules
  const { tmpdir } = await vi.importActual<typeof import('node:os')>('node:os');
  testDir = await mkdtemp(join(tmpdir(), 'agento-test-'));
});

afterEach(async () => {
  await rm(testDir, { recursive: true, force: true });
});

async function getStore() {
  return await import('./store.js');
}

describe('config store', () => {
  it('allows only one concurrent backup creator', async () => {
    const { writeBackup, readBackup } = await getStore();
    const results = await Promise.allSettled(
      ['first', 'second'].map((sessionId) =>
        writeBackup('claude-code', 'global', { sessionId, files: [] }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(['first', 'second']).toContain((await readBackup('claude-code', 'global'))?.sessionId);
  });
  it('readConfig returns default config when file does not exist', async () => {
    const { readConfig } = await getStore();
    const config = await readConfig();
    expect(config.providers).toEqual([]);
    expect(config.profiles).toEqual([]);
    expect(config.settings.defaultLaunchMode).toBe('child');
    expect(config.settings.defaultConfigScope).toBe('project');
    expect(config.settings.mergeAgentConfigs).toBe(true);
  });

  it('writeConfig then readConfig returns same value', async () => {
    const { readConfig, writeConfig } = await getStore();
    const initial = await readConfig();
    initial.settings.defaultLaunchMode = 'independent';
    await writeConfig(initial);
    const read = await readConfig();
    expect(read.settings.defaultLaunchMode).toBe('independent');
  });

  it('writeBackup writes and readBackup returns a v2 manifest', async () => {
    const { writeBackup, readBackup, getBackupPath } = await getStore();
    const content = { apiKey: 'test-key', model: 'test-model' };
    await writeBackup('claude-code', 'global', {
      cwd: '/tmp/project',
      sessionId: 'session-1',
      createdAt: '2026-05-13T00:00:00.000Z',
      files: [
        {
          path: '/home/user/.claude/settings.json',
          format: 'json',
          hadFile: true,
          content,
        },
      ],
    });

    const result = await readBackup('claude-code', 'global');
    expect(result).toEqual({
      version: 2,
      sessionId: 'session-1',
      agentId: 'claude-code',
      scope: 'global',
      cwd: '/tmp/project',
      createdAt: '2026-05-13T00:00:00.000Z',
      files: [
        {
          path: '/home/user/.claude/settings.json',
          format: 'json',
          hadFile: true,
          content,
        },
      ],
    });

    const { readFile } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const raw = JSON.parse(
      await readFile(getBackupPath('claude-code', 'global'), 'utf-8'),
    ) as Record<string, unknown>;
    expect(raw.version).toBe(2);
    expect(raw.sessionId).toBe('session-1');
    expect(raw.createdAt).toBe('2026-05-13T00:00:00.000Z');
    expect(raw.agentId).toBe('claude-code');
    expect(raw.scope).toBe('global');
  });

  it('readBackup returns null when no backup exists', async () => {
    const { readBackup } = await getStore();
    const result = await readBackup('claude-code', 'global');
    expect(result).toBeNull();
  });

  it('backupExists returns false when no backup, true after writeBackup', async () => {
    const { backupExists, writeBackup } = await getStore();
    expect(backupExists('opencode', 'project')).toBe(false);
    await writeBackup('opencode', 'project', {
      files: [{ path: '/project/opencode.json', hadFile: true, content: { test: true } }],
    });
    expect(backupExists('opencode', 'project')).toBe(true);
  });

  it('deleteBackup removes backup file so backupExists returns false', async () => {
    const { writeBackup, deleteBackup, backupExists, readBackupEntry } = await getStore();
    await writeBackup('claude-code', 'global', {
      files: [{ path: '/home/user/.claude/settings.json', hadFile: true, content: { test: true } }],
    });
    expect(backupExists('claude-code', 'global')).toBe(true);
    await deleteBackup((await readBackupEntry('claude-code', 'global'))!);
    expect(backupExists('claude-code', 'global')).toBe(false);
  });

  it('deleteBackup does not throw when backup does not exist', async () => {
    const { deleteBackup, getBackupPath } = await getStore();
    await expect(deleteBackup({ path: getBackupPath('claude-code', 'global') })).resolves.toBeUndefined();
  });

  it('deletes the exact selected manifest even when repeated; legacy requires explicit selection', async () => {
    const { writeBackup, readBackupEntry, deleteBackup, getBackupPath } = await getStore();
    const { readFile } = await import('node:fs/promises');
    const cwd = join(testDir, 'project');
    await writeBackup('codex', 'project', { cwd, sessionId: 'addressed', files: [] });
    await writeBackup('codex', 'project', { sessionId: 'legacy', files: [] });
    const selected = (await readBackupEntry('codex', 'project', cwd))!;
    const legacy = getBackupPath('codex', 'project');
    const before = await readFile(legacy);
    expect(selected.manifest.sessionId).toBe('addressed');
    await deleteBackup(selected);
    await deleteBackup(selected);
    expect(await readFile(legacy)).toEqual(before);
    const fallback = (await readBackupEntry('codex', 'project', cwd))!;
    expect(fallback.path).toBe(legacy);
    expect(fallback.manifest.sessionId).toBe('legacy');
    await deleteBackup(fallback);
    expect(await readBackupEntry('codex', 'project', cwd)).toBeNull();
  });

  it('readBackup normalizes legacy raw backups to v2-like manifests', async () => {
    const { readBackup, getBackupPath } = await getStore();
    const { writeFile, mkdir } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const backupPath = getBackupPath('qwen', 'global');
    await mkdir(dirname(backupPath), { recursive: true });
    await writeFile(backupPath, JSON.stringify({ legacy: true }), 'utf-8');

    const result = await readBackup('qwen', 'global');

    expect(result).toMatchObject({
      version: 2,
      sessionId: 'legacy',
      agentId: 'qwen',
      scope: 'global',
      files: [
        {
          path: '',
          format: 'json',
          hadFile: true,
          content: { legacy: true },
        },
      ],
    });
  });

  it('writeBackup does not overwrite an existing active backup', async () => {
    const { writeBackup } = await getStore();
    await writeBackup('qwen', 'project', {
      files: [{ path: '/project/.qwen/settings.json', hadFile: true, content: { original: true } }],
    });

    await expect(
      writeBackup('qwen', 'project', {
        files: [
          { path: '/project/.qwen/settings.json', hadFile: true, content: { overwritten: true } },
        ],
      }),
    ).rejects.toThrow('agento restore -a qwen -s project');
  });

  it('writeBackup creates per-cwd nested backup for project scope', async () => {
    const { writeBackup, readBackup, backupExists, deleteBackup, readBackupEntry } = await getStore();
    const cwd = '/some/project';
    const content = { model: 'test-model' };
    await writeBackup('qwen', 'project', {
      cwd,
      files: [{ path: '/some/project/.qwen/settings.json', hadFile: true, content }],
    });

    expect(backupExists('qwen', 'project', cwd)).toBe(true);
    expect(backupExists('qwen', 'project', '/other/project')).toBe(false);

    const backup = await readBackup('qwen', 'project', cwd);
    expect(backup).toMatchObject({ agentId: 'qwen', scope: 'project', cwd });

    await deleteBackup((await readBackupEntry('qwen', 'project', cwd))!);
    expect(backupExists('qwen', 'project', cwd)).toBe(false);
  });

  it('per-cwd project backups do not conflict across directories', async () => {
    const { writeBackup } = await getStore();
    const cwdA = '/project-a';
    const cwdB = '/project-b';
    await writeBackup('qwen', 'project', {
      cwd: cwdA,
      files: [{ path: '/project-a/.qwen/settings.json', hadFile: true, content: { a: true } }],
    });
    await writeBackup('qwen', 'project', {
      cwd: cwdB,
      files: [{ path: '/project-b/.qwen/settings.json', hadFile: true, content: { b: true } }],
    });

    // Should not throw because backups are in separate directories
    expect(true).toBe(true);
  });

  it('readBackup and backupExists fall back to legacy path for project scope', async () => {
    const { readBackup, backupExists } = await getStore();
    const { writeFile, mkdir } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const legacyPath = join(testDir, '.agento', 'backups', 'qwen', 'project.bak.json');
    await mkdir(join(testDir, '.agento', 'backups', 'qwen'), { recursive: true });
    await writeFile(
      legacyPath,
      JSON.stringify({
        version: 2,
        sessionId: 'legacy',
        agentId: 'qwen',
        scope: 'project',
        createdAt: '2026-05-13T00:00:00.000Z',
        files: [],
      }),
      'utf-8',
    );

    expect(backupExists('qwen', 'project', '/any/cwd')).toBe(true);
    const backup = await readBackup('qwen', 'project', '/any/cwd');
    expect(backup).not.toBeNull();
    expect(backup!.sessionId).toBe('legacy');
  });

  it('writeConfig creates file with valid JSON content', async () => {
    const { writeConfig } = await getStore();
    const { readFile: fsReadFile } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const config = {
      providers: [],
      profiles: [],
      settings: { defaultLaunchMode: 'child', defaultConfigScope: 'project' },
    };
    await writeConfig(config as Parameters<typeof writeConfig>[0]);
    const content = JSON.parse(
      await fsReadFile(join(testDir, '.agento', 'config.json'), 'utf-8'),
    ) as unknown;
    expect(content).toMatchObject({ providers: [], profiles: [] });
  });

  it('writeConfig twice overwrites without error', async () => {
    const { readConfig, writeConfig } = await getStore();
    const initial = await readConfig();
    initial.settings.defaultLaunchMode = 'independent';
    await writeConfig(initial);
    initial.settings.defaultLaunchMode = 'child';
    await writeConfig(initial);
    const result = await readConfig();
    expect(result.settings.defaultLaunchMode).toBe('child');
  });

  it('writeConfig cleans up temp file when rename fails', async () => {
    // Skip on Windows: EISDIR behaviour differs
    if (process.platform === 'win32') return;
    const { mkdir: fsMkdir, readdir: fsReaddir } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const configDir = join(testDir, '.agento');
    const configPath = join(configDir, 'config.json');

    // Make CONFIG_PATH a directory → rename(tmp, dir) fails with EISDIR on POSIX
    await fsMkdir(configPath, { recursive: true });

    // Get a valid AgentOConfig without reading the (now-directory) config path
    const { AgentOConfigSchema } = await import('./schema.js');
    const config = AgentOConfigSchema.parse({});

    const { writeConfig } = await getStore();
    await expect(writeConfig(config)).rejects.toThrow();

    // No temp files should remain in the config dir
    const entries = await fsReaddir(configDir);
    expect(entries.filter((e) => e.includes('.tmp-'))).toHaveLength(0);
  });

  it('writeConfig sets 0o600 file mode on POSIX', async () => {
    if (process.platform === 'win32') return;
    const { writeConfig, readConfig } = await getStore();
    const config = await readConfig();
    await writeConfig(config);
    const configPath = join(testDir, '.agento', 'config.json');
    const { stat: fsStat } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const info = await fsStat(configPath);
    expect(info.mode & 0o777).toBe(0o600);
  });

  it('writeBackup sets 0o600 mode on backup file and 0o700 on backup dir (POSIX only)', async () => {
    if (process.platform === 'win32') return;
    const { writeBackup, getBackupPath } = await getStore();
    await writeBackup('claude-code', 'global', {
      files: [{ path: '/home/user/.claude/settings.json', hadFile: true, content: { key: 'val' } }],
    });
    const backupPath = getBackupPath('claude-code', 'global');
    const { stat: fsStat } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const fileInfo = await fsStat(backupPath);
    const dirInfo = await fsStat(join(testDir, '.agento', 'backups', 'claude-code'));
    expect(fileInfo.mode & 0o777).toBe(0o600);
    expect(dirInfo.mode & 0o777).toBe(0o700);
  });

  it('migrates old string[] models to ModelConfig[] on read', async () => {
    const { readConfig } = await getStore();
    // Write a config with old string[] format manually
    const { writeFile, mkdir } =
      await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await mkdir(join(testDir, '.agento'), { recursive: true });
    const oldConfig = {
      providers: [
        {
          id: '00000000-0000-0000-0000-000000000001',
          name: 'Test',
          type: 'anthropic-compatible',
          apiKey: 'key123',
          models: ['claude-3-opus', 'claude-3-sonnet'],
        },
      ],
      profiles: [],
      settings: {},
    };
    await writeFile(join(testDir, '.agento', 'config.json'), JSON.stringify(oldConfig), 'utf-8');

    const config = await readConfig();
    expect(config.providers).toHaveLength(1);
    const models = config.providers[0]!.models;
    expect(models[0]).toEqual({
      name: 'claude-3-opus',
      capabilities: { image: true, video: false, audio: false },
    });
    expect(models[1]).toEqual({
      name: 'claude-3-sonnet',
      capabilities: { image: true, video: false, audio: false },
    });
  });
});

describe('agent status cache', () => {
  it('round-trips install statuses with versions', async () => {
    const { readAgentStatusCache, writeAgentStatusCache } = await getStore();
    await writeAgentStatusCache({
      'claude-code': { installed: true, version: '1.0.7' },
      qwen: { installed: false },
    });
    expect(await readAgentStatusCache()).toEqual({
      'claude-code': { installed: true, version: '1.0.7' },
      qwen: { installed: false },
    });
  });

  it('normalizes the legacy boolean-only file', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(join(testDir, '.agento'), { recursive: true });
    await writeFile(
      join(testDir, '.agento', 'agent-status.json'),
      JSON.stringify({ 'claude-code': true, codex: false }),
      'utf-8',
    );
    const { readAgentStatusCache } = await getStore();
    expect(await readAgentStatusCache()).toEqual({
      'claude-code': { installed: true },
      codex: { installed: false },
    });
  });
});

describe('encodeCwdForBackup', () => {
  describe('POSIX (layout is frozen)', () => {
    it.each([
      ['/home/user/project', ['home', 'user', 'project']],
      ['/home/user/My Project/', ['home', 'user', 'My Project']],
      ['/srv/Case/Sensitive', ['srv', 'Case', 'Sensitive']],
      ['/tmp/a:b/c*d', ['tmp', 'a_b', 'c_d']],
      ['/opt/con/nul.', ['opt', 'con', 'nul.']],
      ['/tmp//double///slash', ['tmp', 'double', 'slash']],
      ['/tmp/back\\slash', ['tmp', 'back', 'slash']],
      ['/', []],
    ])('keeps %s → %j byte for byte', async (cwd, expected) => {
      const { encodeCwdForBackup } = await getStore();
      expect(encodeCwdForBackup(cwd, 'linux')).toEqual(expected);
      expect(encodeCwdForBackup(cwd, 'darwin')).toEqual(expected);
    });

    it('does not hash long paths', async () => {
      const { encodeCwdForBackup } = await getStore();
      const long = `/${'segment/'.repeat(60)}end`;
      const segments = encodeCwdForBackup(long, 'linux');
      expect(segments).toHaveLength(61);
      expect(segments.at(-1)).toBe('end');
    });
  });

  describe('win32', () => {
    it('is case-insensitive and drops the drive colon', async () => {
      const { encodeCwdForBackup } = await getStore();
      expect(encodeCwdForBackup('C:\\Proj', 'win32')).toEqual(['c', 'proj']);
      expect(encodeCwdForBackup('c:\\proj', 'win32')).toEqual(
        encodeCwdForBackup('C:\\Proj', 'win32'),
      );
    });

    it('treats separators and trailing slashes uniformly', async () => {
      const { encodeCwdForBackup } = await getStore();
      const expected = ['d', 'work', 'app'];
      expect(encodeCwdForBackup('D:\\Work\\App\\', 'win32')).toEqual(expected);
      expect(encodeCwdForBackup('D:/Work/App', 'win32')).toEqual(expected);
      expect(encodeCwdForBackup('D:\\Work\\.\\Other\\..\\App', 'win32')).toEqual(expected);
    });

    it('prefixes reserved device names, with or without an extension', async () => {
      const { encodeCwdForBackup } = await getStore();
      expect(encodeCwdForBackup('C:\\CON', 'win32')).toEqual(['c', '_con']);
      expect(encodeCwdForBackup('C:\\src\\Aux\\COM1\\lpt9.txt', 'win32')).toEqual([
        'c',
        'src',
        '_aux',
        '_com1',
        '_lpt9.txt',
      ]);
      // Near misses stay untouched.
      expect(encodeCwdForBackup('C:\\console\\com10\\lpt0', 'win32')).toEqual([
        'c',
        'console',
        'com10',
        'lpt0',
      ]);
    });

    it('strips trailing dots and spaces from segments', async () => {
      const { encodeCwdForBackup } = await getStore();
      expect(encodeCwdForBackup('C:\\proj. \\sub...', 'win32')).toEqual(['c', 'proj', 'sub']);
    });

    it('handles UNC and extended-length prefixes', async () => {
      const { encodeCwdForBackup } = await getStore();
      expect(encodeCwdForBackup('\\\\Server\\Share\\Dir', 'win32')).toEqual([
        'server',
        'share',
        'dir',
      ]);
      expect(encodeCwdForBackup('\\\\?\\C:\\Proj', 'win32')).toEqual(['c', 'proj']);
    });

    it('replaces the tail of an over-long path with a stable 16-char hash', async () => {
      const { encodeCwdForBackup } = await getStore();
      const deep = `C:\\${'Directory-With-A-Long-Name\\'.repeat(12)}Leaf`;
      const key = encodeCwdForBackup(deep, 'win32');

      expect(key.at(-1)).toMatch(/^[0-9a-f]{16}$/);
      expect(key.join('/').length).toBeLessThanOrEqual(200);
      expect(key.slice(0, 2)).toEqual(['c', 'directory-with-a-long-name']);
      // Same directory, different spelling → same key.
      expect(encodeCwdForBackup(deep.toUpperCase(), 'win32')).toEqual(key);
      // Different directory sharing the kept prefix → different key.
      expect(encodeCwdForBackup(`${deep}2`, 'win32')).not.toEqual(key);
    });

    it('does not hash a path that fits', async () => {
      const { encodeCwdForBackup } = await getStore();
      const key = encodeCwdForBackup('C:\\Users\\me\\project', 'win32');
      expect(key).toEqual(['c', 'users', 'me', 'project']);
    });
  });
});

describe('backup manifest owner', () => {
  const files = [{ path: '/cfg.json', format: 'json' as const, hadFile: true, content: {} }];

  it('persists pid and pidStartedAt supplied by the caller', async () => {
    const { writeBackup, readBackup } = await getStore();
    await writeBackup('claude-code', 'global', {
      files,
      pid: 4242,
      pidStartedAt: '2026-06-01T10:00:00.000Z',
    });

    const manifest = await readBackup('claude-code', 'global');
    expect(manifest?.pid).toBe(4242);
    expect(manifest?.pidStartedAt).toBe('2026-06-01T10:00:00.000Z');
  });

  it('does not invent a pid when none is supplied', async () => {
    const { writeBackup, readBackup, getBackupPath } = await getStore();
    await writeBackup('claude-code', 'global', { files });

    const manifest = await readBackup('claude-code', 'global');
    expect(manifest).not.toHaveProperty('pid');
    const { readFile } = await import('node:fs/promises');
    expect(
      JSON.parse(await readFile(getBackupPath('claude-code', 'global'), 'utf-8')),
    ).not.toHaveProperty('pid');
  });

  it('reads a pre-existing manifest without pid and ignores a malformed pid', async () => {
    const { readBackup, getBackupPath } = await getStore();
    const { mkdir, writeFile } = await import('node:fs/promises');
    const path = getBackupPath('claude-code', 'global');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        version: 2,
        sessionId: 's',
        agentId: 'claude-code',
        scope: 'global',
        createdAt: 'x',
        files: [],
      }),
    );
    expect(await readBackup('claude-code', 'global')).not.toHaveProperty('pid');

    await writeFile(
      path,
      JSON.stringify({
        version: 2,
        sessionId: 's',
        agentId: 'claude-code',
        scope: 'global',
        createdAt: 'x',
        pid: -1,
        files: [],
      }),
    );
    expect(await readBackup('claude-code', 'global')).not.toHaveProperty('pid');
  });
});
