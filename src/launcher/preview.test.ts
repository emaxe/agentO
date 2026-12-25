import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Profile, Provider } from '../config/schema.js';

let homeDir = '';
let projectDir = '';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => homeDir) };
});

beforeEach(async () => {
  vi.resetModules();
  const { tmpdir } = await vi.importActual<typeof import('node:os')>('node:os');
  homeDir = await mkdtemp(join(tmpdir(), 'agento-preview-home-'));
  projectDir = await mkdtemp(join(tmpdir(), 'agento-preview-project-'));
});

afterEach(async () => {
  await rm(homeDir, { recursive: true, force: true });
  await rm(projectDir, { recursive: true, force: true });
});

const provider: Provider = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Acme',
  type: 'openai-compatible',
  apiKey: 'sk-test',
  baseUrl: 'https://api.example.com/v1',
  models: [{ name: 'm1', capabilities: { image: true, video: false, audio: false } }],
};

const profile: Profile = {
  id: '00000000-0000-0000-0000-000000000002',
  name: 'work',
  models: [{ providerId: provider.id, model: 'm1' }],
};

describe('describeLaunch', () => {
  it('lists project files, git-exclude patterns and env variable names without writing', async () => {
    const { openCodeAdapter } = await import('../adapters/opencode.js');
    const { describeLaunch, describePreviewLines } = await import('./preview.js');
    await mkdir(join(projectDir, '.git'), { recursive: true });

    const preview = await describeLaunch({
      adapter: openCodeAdapter,
      agentLabel: 'OpenCode',
      profile,
      providers: [provider],
      mode: 'child',
      scope: 'project',
      cwd: projectDir,
    });

    const configPath = join(projectDir, 'opencode.json');
    expect(preview.files).toEqual([{ path: configPath, action: 'create' }]);
    expect(preview.gitExclude).toEqual(['/opencode.json']);
    expect(preview.envKeys).toEqual([]);
    expect(preview.backup.active).toBe(false);
    expect(existsSync(configPath)).toBe(false);

    const lines = describePreviewLines(preview);
    expect(lines).toContain(`Mode:     child — config is restored when the agent exits`);
    expect(lines).toContain(`  create  ${configPath}`);
  });

  it('reports env-only agents without inventing config files', async () => {
    const { copilotAdapter } = await import('../adapters/copilot.js');
    const { describeLaunch } = await import('./preview.js');

    const preview = await describeLaunch({
      adapter: copilotAdapter,
      profile,
      providers: [provider],
      mode: 'independent',
      scope: 'global',
      cwd: projectDir,
    });

    expect(preview.envOnly).toBe(true);
    expect(preview.files).toEqual([]);
    expect(preview.envKeys).toContain('COPILOT_MODEL');
    expect(preview.warnings.some((warning) => warning.includes('environment variables'))).toBe(
      true,
    );
  });

  it('reports an active backup and a stale one', async () => {
    const { openCodeAdapter } = await import('../adapters/opencode.js');
    const { describeLaunch } = await import('./preview.js');
    const { writeBackup } = await import('../config/store.js');

    await writeBackup('opencode', 'project', {
      cwd: projectDir,
      pid: process.pid,
      files: [{ path: join(projectDir, 'opencode.json'), hadFile: false, content: null }],
    });

    const preview = await describeLaunch({
      adapter: openCodeAdapter,
      profile,
      providers: [provider],
      mode: 'child',
      scope: 'project',
      cwd: projectDir,
    });

    expect(preview.backup.active).toBe(true);
    expect(preview.backup.stale).toBe(false);
    expect(preview.warnings.some((warning) => warning.includes('active backup'))).toBe(true);
  });
});

describe('shared reservations in preview', () => {
  it('finds another Codex project owner without touching its backup or creating config', async () => {
    const { codexAdapter } = await import('../adapters/codex.js');
    const { describeLaunch } = await import('./preview.js');
    const { writeBackup, readBackup } = await import('../config/store.js');
    const owner = join(homeDir, 'owner');
    const files = await codexAdapter.snapshotConfigFiles!('project', owner);
    const options = { adapter: codexAdapter, profile, providers: [provider], mode: 'child' as const, scope: 'project' as const, cwd: projectDir };
    expect((await describeLaunch(options)).conflict).toBeUndefined();
    await writeBackup('codex', 'project', { cwd: owner, pid: process.pid, files });
    const before = await readBackup('codex', 'project', owner);
    const preview = await describeLaunch(options);
    expect(preview.conflict).toContain(owner);
    expect(preview.conflict).toContain('shared config file');
    expect(preview.recoveryTarget).toEqual({agentId:'codex',scope:'project',cwd:owner});
    expect(await readBackup('codex', 'project', owner)).toEqual(before);
    expect(preview.files.every(file => !existsSync(file.path))).toBe(true);
    const { assertConfigFilesAvailable } = await import('../config/config-operation.js');
    await expect(assertConfigFilesAvailable(await codexAdapter.snapshotConfigFiles!('project', projectDir), 'codex')).rejects.toThrow('shared config file');
  });
});

describe('connection descriptions', () => {
  it('uses the actual Qwen proxy selection and independent lifetime without opening ports', async () => {
    const { qwenAdapter } = await import('../adapters/qwen.js');
    const { describeLaunch } = await import('./preview.js');
    const endpoint = {...provider, baseUrl: 'https://api.openai.com/v1'};
    const opts = {adapter:qwenAdapter, providers:[endpoint], mode:'independent' as const, scope:'project' as const, cwd:projectDir};
    const direct = await describeLaunch({...opts, profile:{...profile, models:[{providerId:provider.id,model:'gpt-4.1'}]}});
    const proxy = await describeLaunch({...opts, profile:{...profile, models:[{providerId:provider.id,model:'gpt-5'}]}});
    expect(direct.connection).toBe('Direct');
    expect(proxy.connection).toBe('Via proxy');
    expect(proxy.warnings.join(' ')).toContain('Proxy stops when the agent exits');
    expect(proxy.files.every(file => !existsSync(file.path))).toBe(true);
  });
});

describe('cross-adapter and stale reservation preview', () => {
  it('shows Hermes CLI/Desktop conflict and does not block env-only', async () => {
    const { hermesAdapter, hermesDesktopAdapter } = await import('../adapters/hermes.js');
    const { copilotAdapter } = await import('../adapters/copilot.js');
    const { describeLaunch } = await import('./preview.js');
    const { writeBackup } = await import('../config/store.js');
    const path = hermesAdapter.configPaths(projectDir).global;
    await writeBackup('hermes', 'global', {cwd: projectDir, pid:process.pid, files:[{path,hadFile:false,content:null}]});
    const opts = {profile,providers:[provider],scope:'global' as const,mode:'child' as const,cwd:projectDir};
    expect((await describeLaunch({...opts,adapter:hermesDesktopAdapter})).conflict).toContain('hermes');
    expect((await describeLaunch({...opts,adapter:copilotAdapter})).conflict).toBeUndefined();
  });
  it('keeps a foreign stale shared-file reservation until the owner scope is recovered', async () => {
    const { codexAdapter } = await import('../adapters/codex.js');
    const { writeBackup, readBackup } = await import('../config/store.js');
    const { describeLaunch } = await import('./preview.js');
    const owner = join(homeDir,'previous-project');
    const files = await codexAdapter.snapshotConfigFiles!('project',owner);
    await writeBackup('codex','project',{cwd:owner,pid:2147483647,files});
    const before = await readBackup('codex','project',owner);
    const result = await describeLaunch({adapter:codexAdapter,profile,providers:[provider],mode:'child',scope:'project',cwd:projectDir});
    expect(result.conflict).toContain(owner);
    expect(await readBackup('codex','project',owner)).toEqual(before);
  });
  it('does not block own stale backup and does not restore it during preview', async () => {
    const { openCodeAdapter } = await import('../adapters/opencode.js');
    const { describeLaunch } = await import('./preview.js');
    const { writeBackup, readBackup } = await import('../config/store.js');
    const file = openCodeAdapter.configPaths(projectDir).project;
    await writeBackup('opencode','project',{cwd:projectDir,pid:2147483647,files:[{path:file,hadFile:false,content:null}]});
    const before = await readBackup('opencode','project',projectDir);
    const preview = await describeLaunch({adapter:openCodeAdapter,profile,providers:[provider],mode:'child',scope:'project',cwd:projectDir});
    expect(preview.backup.stale).toBe(true);
    expect(preview.conflict).toBeUndefined();
    expect(await readBackup('opencode','project',projectDir)).toEqual(before);
  });
});
