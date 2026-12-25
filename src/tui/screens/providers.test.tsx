/**
 * Delete-confirmation flow on the Providers screen.
 *
 * The old screen confirmed on 'y' and cancelled on literally every other key,
 * so a mis-typed or Shift-pressed 'Y' silently discarded the intent and the
 * user thought the provider was still selected. Confirm is now y/Enter,
 * cancel is n/Esc, and unrelated keys are ignored.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';

let homeDir = '';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(() => homeDir) };
});

async function setupProvider(name = 'Acme') {
  const { addProvider } = await import('../../providers/provider-manager.js');
  await addProvider({
    name,
    type: 'openai-compatible',
    apiKey: 'sk-test',
    baseUrl: 'https://api.example.com/v1',
    models: [{ name: 'm1', capabilities: { image: true, video: false, audio: false } }],
  });
}

async function providerNames(): Promise<string[]> {
  const { listProviders } = await import('../../providers/provider-manager.js');
  return (await listProviders()).map((p) => p.name);
}

async function poll(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  what: string,
): Promise<string> {
  const deadline = Date.now() + 2000;
  for (;;) {
    const frame = lastFrame() ?? '';
    if (predicate(frame)) return frame;
    if (Date.now() > deadline) throw new Error(`Never matched: ${what}\n${frame}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const settle = () => new Promise((r) => setTimeout(r, 100));

async function openConfirm() {
  const { Providers } = await import('./Providers.js');
  const utils = render(<Providers onBack={() => {}} />);
  await poll(utils.lastFrame, (f) => f.includes('Acme'), 'provider list loaded');
  await settle();
  utils.stdin.write('d');
  await poll(utils.lastFrame, (f) => f.includes('Delete provider'), 'confirm shown');
  await settle();
  return utils;
}

describe('Providers delete confirmation', () => {
  beforeEach(async () => {
    vi.resetModules();
    homeDir = await mkdtemp(join(tmpdir(), 'agento-providers-del-'));
    await setupProvider();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('rejects a stale provider form and reloads on cancel before saving again', async () => {
    const { listProviders, updateProvider } = await import('../../providers/provider-manager.js');
    const { Providers } = await import('./Providers.js');
    const ui = render(<Providers onBack={() => {}} />);
    try {
      await poll(ui.lastFrame, (f) => f.includes('Acme'), 'provider list loaded');
      await settle();
      ui.stdin.write('e');
      await poll(ui.lastFrame, (f) => f.includes('API Key:'), 'provider form open');
      const original = (await listProviders())[0]!;
      await updateProvider(original.id, {
        apiKey: 'fixture-rotated',
        baseUrl: 'https://external.invalid/v1',
      });
      await settle();
      ui.stdin.write('X');
      await settle();
      for (let i = 0; i < 6; i++) {
        ui.stdin.write('\t');
        await settle();
      }
      ui.stdin.write('\r');
      await poll(
        ui.lastFrame,
        (f) => f.includes('changed') && f.includes('reopen'),
        'conflict visible',
      );
      expect((await listProviders())[0]).toMatchObject({
        name: 'Acme',
        apiKey: 'fixture-rotated',
        baseUrl: 'https://external.invalid/v1',
      });
      await settle();
      ui.stdin.write('\u001b');
      await poll(ui.lastFrame, (f) => f.includes('Discard changes'), 'discard confirmation');
      await settle();
      ui.stdin.write('\u001b[B');
      await settle();
      ui.stdin.write('\r');
      await poll(ui.lastFrame, (f) => f.includes('external.invalid'), 'refreshed provider list');
      await settle();
      ui.stdin.write('e');
      await poll(
        ui.lastFrame,
        (f) => f.includes('external.invalid') && f.includes('API Key:'),
        'fresh form',
      );
      await settle();
      ui.stdin.write('X');
      await settle();
      for (let i = 0; i < 6; i++) {
        ui.stdin.write('\t');
        await settle();
      }
      ui.stdin.write('\r');
      await poll(ui.lastFrame, (f) => f.includes('Saved'), 'fresh save');
      expect((await listProviders())[0]).toMatchObject({
        name: expect.stringContaining('X'),
        apiKey: 'fixture-rotated',
        baseUrl: 'https://external.invalid/v1',
      });
    } finally {
      ui.unmount();
    }
  }, 15000);

  it('filters the provider list with /', async () => {
    await setupProvider('Zeta');
    const { Providers } = await import('./Providers.js');
    const { stdin, lastFrame } = render(<Providers onBack={() => {}} />);
    await poll(lastFrame, (f) => f.includes('Acme') && f.includes('Zeta'), 'providers loaded');
    await settle();

    stdin.write('/');
    await settle();
    stdin.write('zeta');
    const frame = await poll(lastFrame, (f) => f.includes('Search: zeta'), 'search active');
    expect(frame).toContain('Zeta');
    expect(frame).not.toContain('Acme');
  });

  it('shows dependent profiles before deletion and keeps the rejection in the dialog', async () => {
    const { listProviders } = await import('../../providers/provider-manager.js');
    const { addProfile } = await import('../../profiles/profile-manager.js');
    const providers = await listProviders();
    await addProfile({ name: 'work', models: [{ providerId: providers[0]!.id, model: 'm1' }] });
    const ui = await openConfirm();
    expect(ui.lastFrame()).toContain('Used by profile: work');
    ui.stdin.write('y');
    const frame = await poll(
      ui.lastFrame,
      (f) => f.includes('Error:'),
      'delete error stays in dialog',
    );
    expect(frame).toContain('Delete provider');
    expect(frame).toContain('work');
    expect(await providerNames()).toContain('Acme');
    ui.unmount();
  });

  it('deletes on lowercase y', async () => {
    const { stdin } = await openConfirm();
    stdin.write('y');
    const deadline = Date.now() + 2000;
    for (;;) {
      if (!(await providerNames()).includes('Acme')) break;
      if (Date.now() > deadline) throw new Error('provider was not deleted on y');
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it('deletes on Enter', async () => {
    const { stdin } = await openConfirm();
    stdin.write('\r');
    const deadline = Date.now() + 2000;
    for (;;) {
      if (!(await providerNames()).includes('Acme')) break;
      if (Date.now() > deadline) throw new Error('provider was not deleted on Enter');
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it('deletes on uppercase Y', async () => {
    const { stdin } = await openConfirm();
    stdin.write('Y');
    const deadline = Date.now() + 2000;
    for (;;) {
      if (!(await providerNames()).includes('Acme')) break;
      if (Date.now() > deadline) throw new Error('provider was not deleted on Y');
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it('cancels on n', async () => {
    const { stdin, lastFrame } = await openConfirm();
    stdin.write('n');
    await poll(
      lastFrame,
      (f) => f.includes('Acme') && !f.includes('Delete provider'),
      'back to list',
    );
    expect(await providerNames()).toContain('Acme');
  });

  it('cancels on Escape', async () => {
    const { stdin, lastFrame } = await openConfirm();
    stdin.write('\u001B');
    await poll(
      lastFrame,
      (f) => f.includes('Acme') && !f.includes('Delete provider'),
      'back to list',
    );
    expect(await providerNames()).toContain('Acme');
  });

  it('ignores unrelated keys instead of silently cancelling', async () => {
    const { stdin, lastFrame } = await openConfirm();
    stdin.write('x');
    await settle();
    expect(lastFrame()).toContain('Delete provider');
    expect(await providerNames()).toContain('Acme');
  });
});

describe('Profiles delete confirmation', () => {
  beforeEach(async () => {
    vi.resetModules();
    homeDir = await mkdtemp(join(tmpdir(), 'agento-profiles-del-'));
    await setupProvider();
    const { addProfile } = await import('../../profiles/profile-manager.js');
    const providers = await (await import('../../providers/provider-manager.js')).listProviders();
    await addProfile({
      name: 'defaults',
      models: [{ providerId: providers[0]!.id, model: 'm1' }],
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('rejects an editor save after an external model replacement', async () => {
    const { listProviders, updateProvider } = await import('../../providers/provider-manager.js');
    const { listProfiles, updateProfile } = await import('../../profiles/profile-manager.js');
    const provider = (await listProviders())[0]!;
    await updateProvider(provider.id, {
      models: [...provider.models, { ...provider.models[0]!, name: 'm2' }],
    });
    const { Profiles } = await import('./Profiles.js');
    const ui = render(<Profiles onBack={() => {}} />);
    try {
      await poll(ui.lastFrame, (f) => f.includes('defaults'), 'profiles loaded');
      await settle();
      ui.stdin.write('\r');
      await poll(ui.lastFrame, (f) => f.includes('m1'), 'detail');
      await settle();
      ui.stdin.write('e');
      await poll(ui.lastFrame, (f) => f.includes('Edit Profile'), 'editor');
      const snapshot = (await listProfiles())[0]!;
      const updated = await updateProfile(snapshot.id, {
        models: [{ providerId: provider.id, model: 'm2' }],
        modelSettings: { version: 1, defaultModel: 'm2' },
      });
      await settle();
      ui.stdin.write('X');
      await settle();
      ui.stdin.write('\t');
      await settle();
      ui.stdin.write('s');
      await settle();
      ui.stdin.write('s');
      await poll(
        ui.lastFrame,
        (f) => f.includes('changed') && f.includes('reopen'),
        'conflict visible',
      );
      expect(await listProfiles()).toEqual([updated]);
      await settle();
      ui.stdin.write('\u001b');
      await poll(ui.lastFrame, (f) => f.includes('Discard changes'), 'discard stale draft');
      await settle();
      ui.stdin.write('\u001b[B');
      await settle();
      ui.stdin.write('\r');
      await poll(
        ui.lastFrame,
        (f) => f.includes('m2') && !f.includes('Edit Profile'),
        'reloaded detail',
      );
      expect(await listProfiles()).toEqual([updated]);
    } finally {
      ui.unmount();
    }
  }, 10000);

  it('filters the profile list with /', async () => {
    const { addProfile } = await import('../../profiles/profile-manager.js');
    const providers = await (await import('../../providers/provider-manager.js')).listProviders();
    await addProfile({
      name: 'other',
      models: [{ providerId: providers[0]!.id, model: 'm1' }],
    });

    const { Profiles } = await import('./Profiles.js');
    const { stdin, lastFrame } = render(<Profiles onBack={() => {}} />);
    await poll(lastFrame, (f) => f.includes('defaults') && f.includes('other'), 'profiles loaded');
    await settle();

    stdin.write('/');
    await settle();
    stdin.write('other');
    const frame = await poll(
      lastFrame,
      (f) => f.includes('Search: other'),
      'profile search active',
    );
    expect(frame).toContain('other');
    expect(frame).not.toContain('defaults');
  });

  it('deletes the profile on Enter', async () => {
    const { Profiles } = await import('./Profiles.js');
    const { stdin, lastFrame } = render(<Profiles onBack={() => {}} />);
    await poll(lastFrame, (f) => f.includes('defaults'), 'profile list loaded');
    await settle();
    stdin.write('d');
    await poll(lastFrame, (f) => f.includes('Delete profile'), 'confirm shown');
    await settle();
    stdin.write('\r');
    const { listProfiles } = await import('../../profiles/profile-manager.js');
    const deadline = Date.now() + 2000;
    for (;;) {
      if (!(await listProfiles()).some((p) => p.name === 'defaults')) break;
      if (Date.now() > deadline) throw new Error('profile was not deleted on Enter');
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it('confirms profile deletion via Enter when the last model was removed', async () => {
    const { Profiles } = await import('./Profiles.js');
    const { stdin, lastFrame } = render(<Profiles onBack={() => {}} />);
    await poll(lastFrame, (f) => f.includes('defaults'), 'profile list loaded');
    await settle();

    stdin.write('\r'); // open detail
    await poll(lastFrame, (f) => f.includes('m1'), 'detail shown');
    await settle();

    stdin.write('e'); // edit
    await poll(lastFrame, (f) => f.includes('Edit Profile'), 'edit shown');
    await settle();
    stdin.write('\t'); // focus -> models
    await settle();
    stdin.write('d'); // remove the only model
    await poll(
      lastFrame,
      (f) => f.includes('[+ add') && !f.includes('m1 '),
      'model removed in editor',
    );
    await settle();
    stdin.write('s'); // focus save
    await settle();
    stdin.write('s'); // save -> empty-models confirmation
    await poll(lastFrame, (f) => f.includes('Profile has no models'), 'confirmation shown');
    await settle();
    stdin.write('\r');
    const { listProfiles } = await import('../../profiles/profile-manager.js');
    const deadline = Date.now() + 2000;
    for (;;) {
      if ((await listProfiles()).length === 0) break;
      if (Date.now() > deadline) {
        throw new Error(`profile survived empty-model confirm; last frame:\n${lastFrame()}`);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  });

  it('explains why the last model cannot be removed in the detail view', async () => {
    const { Profiles } = await import('./Profiles.js');
    const { stdin, lastFrame } = render(<Profiles onBack={() => {}} />);
    await poll(lastFrame, (f) => f.includes('defaults'), 'profile list loaded');
    await settle();
    stdin.write('\r'); // open detail
    await poll(lastFrame, (f) => f.includes('m1'), 'detail shown');
    await settle();

    stdin.write('d');
    await poll(lastFrame, (f) => f.includes('last model'), 'explanatory status shown');
    const { listProfiles } = await import('../../profiles/profile-manager.js');
    expect((await listProfiles()).some((p) => p.name === 'defaults')).toBe(true);
  });
});
