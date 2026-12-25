import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIsolatedEnvironment } from '../test-utils/isolated-environment.js';

const input = (name: string) => ({
  name,
  type: 'openai-compatible' as const,
  apiKey: 'fixture-only',
  models: [{ name: 'model', capabilities: { image: false, video: false, audio: false } }],
});
let fixture: ReturnType<typeof createIsolatedEnvironment>;
beforeEach(() => {
  fixture = createIsolatedEnvironment();
  vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  fixture.dispose();
});

describe('config mutation serialization', () => {
  it('persists all eight concurrently added providers', async () => {
    const { addProvider } = await import('../providers/provider-manager.js');
    const { readConfig } = await import('./store.js');
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => addProvider(input('fixture-' + i))),
    );
    const actual = (await readConfig()).providers;
    expect(actual.map((p) => p.id).sort()).toEqual(results.map((p) => p.id).sort());
    expect(actual).toHaveLength(8);
  });

  it('rejects a second concurrent provider with the same name', async () => {
    const { addProvider } = await import('../providers/provider-manager.js');
    const { readConfig } = await import('./store.js');
    const results = await Promise.allSettled([
      addProvider(input('same')),
      addProvider(input('same')),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect((await readConfig()).providers).toHaveLength(1);
  });
});

/** The callers are genuinely different processes running the built application modules. */
function child(script: string) {
  const proc = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let err = '';
  const ready = new Promise<void>((done, reject) => {
    proc.stdout.once('data', () => done());
    proc.once('error', reject);
    proc.once('exit', () => reject(new Error('child before ready')));
  });
  proc.stderr.on('data', (chunk) => {
    err += chunk;
  });
  const exited = new Promise<void>((done, reject) => {
    const timeout = setTimeout(() => proc.kill('SIGKILL'), 10000);
    proc.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    proc.once('close', (code) => {
      clearTimeout(timeout);
      if (code === 0) done();
      else reject(new Error('fixture child exit ' + code + ': ' + err));
    });
  });
  // Attach immediately so a failed child cannot generate an unhandled rejection.
  void exited.catch(() => {});
  return { ready, exited, go: () => proc.stdin.end('go'), kill: () => proc.kill() };
}

const moduleUrl = (relative: string) => pathToFileURL(resolve('dist/src', relative)).href;

describe('cross-process and failure recovery', () => {
  it('profile and selected setting from distinct Node processes are both retained', async () => {
    const { addProvider } = await import('../providers/provider-manager.js');
    const { readConfig } = await import('./store.js');
    const provider = await addProvider(input('fixture'));
    const barrier =
      'process.stdout.write("ready"); await new Promise(r=>process.stdin.once("data",r));';
    const a = child(
      'import {addProfile} from ' +
        JSON.stringify(moduleUrl('profiles/profile-manager.js')) +
        ';' +
        barrier +
        'await addProfile(' +
        JSON.stringify({
          name: 'concurrent',
          models: [{ providerId: provider.id, model: 'model' }],
        }) +
        ');',
    );
    const b = child(
      'import {updateSettings} from ' +
        JSON.stringify(moduleUrl('config/store.js')) +
        ';' +
        barrier +
        'await updateSettings({defaultLaunchMode:"independent"});',
    );
    try {
      await Promise.all([a.ready, b.ready]);
      a.go();
      b.go();
      await Promise.all([a.exited, b.exited]);
      const state = await readConfig();
      expect(state.profiles.map((p) => p.name)).toEqual(['concurrent']);
      expect(state.settings.defaultLaunchMode).toBe('independent');
      expect(state.providers.map((p) => p.id)).toEqual([provider.id]);
    } finally {
      a.kill();
      b.kill();
      await Promise.allSettled([a.exited, b.exited]);
    }
  });

  it('releases the lock after write failure and rejects recursive entry without deadlocking', async () => {
    const atomic = await import('./atomic-write.js');
    const { addProvider } = await import('../providers/provider-manager.js');
    const { readConfig, mutateConfig, updateSettings } = await import('./store.js');
    vi.spyOn(atomic, 'writeJsonAtomic').mockRejectedValueOnce(new Error('fixture disk failure'));
    await expect(addProvider(input('failed'))).rejects.toThrow('fixture disk failure');
    await expect(addProvider(input('retry'))).resolves.toHaveProperty('name', 'retry');
    await expect(
      mutateConfig(() => updateSettings({ defaultLaunchMode: 'independent' })),
    ).rejects.toThrow('Recursive config file lock');
    await expect(updateSettings({ defaultConfigScope: 'project' })).resolves.toHaveProperty(
      'defaultConfigScope',
      'project',
    );
    expect((await readConfig()).providers.map((p) => p.name)).toEqual(['retry']);
  });
});

describe('stale form snapshots', () => {
  it.each([
    ['rename after external key rotation', { name: 'renamed' }, { apiKey: 'fixture-rotated' }],
    ['conflicting name', { name: 'local' }, { name: 'external' }],
    [
      'clear URL after external URL change',
      { baseUrl: '' },
      { baseUrl: 'https://external.invalid/v1', apiKey:'fixture-external-key' },
    ],
    [
      'change URL after external key rotation',
      { baseUrl: 'https://local.invalid/v1' },
      { apiKey: 'fixture-rotated' },
    ],
    [
      'change key after external URL change',
      { apiKey: 'fixture-other' },
      { baseUrl: 'https://external.invalid/v1', apiKey:'fixture-external-key' },
    ],
  ] as const)(
    'rejects %s without writing any field',
    async (_name, draftChange, externalChange) => {
      const { addProvider, updateProvider } = await import('../providers/provider-manager.js');
      const { readConfig } = await import('./store.js');
      const snapshot = await addProvider({
        ...input('original'),
        baseUrl: 'https://original.invalid/v1',
      });
      const { id, ...draft } = snapshot;
      const external = await updateProvider(id, externalChange);
      const file = join(fixture.home, '.agento', 'config.json');
      const before = await readFile(file);
      await expect(updateProvider(id, { ...draft, ...draftChange }, snapshot)).rejects.toThrow(
        /changed.*reopen/i,
      );
      expect((await readConfig()).providers).toEqual([external]);
      expect(await readFile(file)).toEqual(before);
    },
  );

  it('allows intentional clearing and a retry based on a fresh provider snapshot', async () => {
    const { addProvider, updateProvider } = await import('../providers/provider-manager.js');
    const snapshot = await addProvider({
      ...input('original'),
      baseUrl: 'https://original.invalid/v1',
    });
    const external = await updateProvider(snapshot.id, { apiKey: 'fixture-rotated' });
    await expect(updateProvider(snapshot.id, { name: 'renamed', baseUrl: '' }, external)).rejects.toThrow('Connection changed');
    const cleared = await updateProvider(snapshot.id, { name: 'renamed', baseUrl: '', apiKey:'fixture-cleared-key' }, external);
    expect(cleared).toMatchObject({
      name: 'renamed',
      apiKey: 'fixture-cleared-key',
      baseUrl: undefined,
    });
    // The returned object can contain undefined fields omitted from persisted JSON.
    await expect(updateProvider(snapshot.id, { name: 'again' }, cleared)).resolves.toMatchObject({
      name: 'again',
      apiKey: 'fixture-cleared-key',
    });
  });

  it('does not conflict with a concurrent write to an unrelated record', async () => {
    const { addProvider, updateProvider } = await import('../providers/provider-manager.js');
    const { updateSettings } = await import('./store.js');
    const snapshot = await addProvider(input('original'));
    await addProvider(input('unrelated'));
    await updateSettings({ defaultLaunchMode: 'independent' });
    await expect(updateProvider(snapshot.id, { name: 'renamed' }, snapshot)).resolves.toMatchObject(
      {
        name: 'renamed',
      },
    );
  });

  it('rejects a form snapshot after another Node process rotates credentials', async () => {
    const { addProvider, updateProvider } = await import('../providers/provider-manager.js');
    const { readConfig } = await import('./store.js');
    const snapshot = await addProvider(input('original'));
    const writer = child(
      'import {updateProvider} from ' +
        JSON.stringify(moduleUrl('providers/provider-manager.js')) +
        ';process.stdout.write("ready");await new Promise(r=>process.stdin.once("data",r));await updateProvider(' +
        JSON.stringify(snapshot.id) +
        ',{apiKey:"fixture-external"});',
    );
    try {
      await writer.ready;
      writer.go();
      await writer.exited;
      const { id, ...form } = snapshot;
      await expect(updateProvider(id, { ...form, name: 'renamed' }, snapshot)).rejects.toThrow(
        /changed.*reopen/i,
      );
      expect((await readConfig()).providers[0]).toMatchObject({
        name: 'original',
        apiKey: 'fixture-external',
      });
    } finally {
      writer.kill();
      await Promise.allSettled([writer.exited]);
    }
  });

  it('rejects stale models, assignments and delete; a fresh edit can clear assignments', async () => {
    const { addProvider } = await import('../providers/provider-manager.js');
    const { addProfile, updateProfile, removeProfile } =
      await import('../profiles/profile-manager.js');
    const { readConfig } = await import('./store.js');
    const provider = await addProvider({
      ...input('provider'),
      models: ['model', 'other'].map((name) => ({
        name,
        capabilities: { image: false, video: false, audio: false },
      })),
    });
    const models = ['model', 'other'].map((model) => ({ model, providerId: provider.id }));
    const snapshot = await addProfile({
      name: 'work',
      models,
      modelSettings: { version: 1, defaultModel: 'model' },
    });
    const external = await updateProfile(snapshot.id, {
      models: [models[1]!],
      modelSettings: { version: 1, defaultModel: 'other', codex: { defaultModel: 'other' } },
    });
    await expect(
      updateProfile(
        snapshot.id,
        { name: 'renamed', models: snapshot.models, modelSettings: snapshot.modelSettings },
        snapshot,
      ),
    ).rejects.toThrow(/changed.*reopen/i);
    await expect(removeProfile(snapshot.id, snapshot)).rejects.toThrow(/changed.*reopen/i);
    expect((await readConfig()).profiles).toEqual([external]);
    const fresh = await updateProfile(
      external.id,
      { name: 'renamed', modelSettings: { version: 1, defaultModel: 'other' } },
      external,
    );
    expect(fresh.modelSettings?.codex).toBeUndefined();
    expect(fresh.models).toEqual(external.models);
  });
});
