import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import { ProfileWizard } from './ProfileWizard.js';
import { ProfileEdit } from '../screens/ProfileEdit.js';
import type { Profile, Provider } from '../../config/schema.js';

const modelNames = ['haiku', 'sonnet', 'opus', 'fable', 'extra-1', 'extra-2', 'extra-3'];

const provider: Provider = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Acme',
  type: 'openai-compatible',
  apiKey: 'sk-test',
  baseUrl: 'https://api.example.com/v1',
  models: modelNames.map((name) => ({
    name,
    capabilities: { image: true, video: false, audio: false },
  })),
};

async function poll(
  lastFrame: () => string | undefined,
  predicate: (frame: string) => boolean,
  what: string,
  timeoutMs = 4000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = lastFrame() ?? '';
    if (predicate(frame)) return frame;
    if (Date.now() > deadline) throw new Error(`Never matched: ${what}\n${frame}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

async function key(stdin: { write: (input: string) => void }, value: string): Promise<void> {
  stdin.write(value);
  await settle();
}

async function pressDown(stdin: { write: (input: string) => void }, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) await key(stdin, '\u001B[B');
}

describe('ProfileEditor create flow', () => {
  it('creates a seven-model profile with all four Claude aliases and assignments', async () => {
    const onDone = vi.fn(async () => {});
    const { stdin, lastFrame } = render(
      <ProfileWizard providers={[provider]} profiles={[]} onDone={onDone} onCancel={() => {}} />,
    );
    await settle();
    await key(stdin, 'claude');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('now: models'), 'models focus');

    for (const modelIndex of [0, 1, 2, 3, 4, 5, 6]) {
      await key(stdin, 'a');
      if (modelIndex === 0) {
        const providerFrame = await poll(
          lastFrame,
          (frame) => frame.includes('Select provider'),
          'provider step',
        );
        expect(providerFrame).toContain('Acme');
        await key(stdin, '\r');
      }
      await poll(lastFrame, (frame) => frame.includes('Add model'), 'model picker');
      await pressDown(stdin, modelIndex);
      await key(stdin, '\r');
      await poll(
        lastFrame,
        (frame) => frame.includes(`Models (${modelIndex + 1})`),
        `model ${modelIndex + 1} added`,
      );
    }

    const sevenFrame = lastFrame() ?? '';
    for (const name of modelNames) expect(sevenFrame).toContain(name);

    await key(stdin, '\t');
    await poll(lastFrame, (frame) => frame.includes('now: assignments'), 'assignments focus');

    // Default -> sonnet
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Assign default'), 'default picker');
    await pressDown(stdin, 1);
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Default: sonnet'), 'default set');

    // Claude haiku -> haiku
    await key(stdin, '\u001B[B');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Assign Claude haiku'), 'haiku picker');
    await pressDown(stdin, 1);
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Claude haiku: haiku'), 'haiku set');

    // Claude sonnet -> sonnet
    await key(stdin, '\u001B[B');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Assign Claude sonnet'), 'sonnet picker');
    await pressDown(stdin, 2);
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Claude sonnet: sonnet'), 'sonnet set');

    // Claude opus -> opus
    await key(stdin, '\u001B[B');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Assign Claude opus'), 'opus picker');
    await pressDown(stdin, 3);
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Claude opus: opus'), 'opus set');

    // Claude fable -> fable
    await key(stdin, '\u001B[B');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Assign Claude fable'), 'fable picker');
    await pressDown(stdin, 4);
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Claude fable: fable'), 'fable set');

    // Codex start default -> extra-1 (option 0 is profile default)
    await key(stdin, '\u001B[B');
    await key(stdin, '\r');
    await poll(
      lastFrame,
      (frame) => frame.includes('Assign Codex start default'),
      'codex picker',
    );
    await pressDown(stdin, 5);
    await key(stdin, '\r');
    await poll(
      lastFrame,
      (frame) => frame.includes('Codex start default: extra-1'),
      'codex start set',
    );

    await key(stdin, 's');
    await poll(lastFrame, (frame) => frame.includes('now: save'), 'save focus');
    await key(stdin, 's');
    const deadline = Date.now() + 2000;
    while (onDone.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(onDone).toHaveBeenCalledWith({
      name: 'claude',
      models: modelNames.map((model) => ({ providerId: provider.id, model })),
      modelSettings: {
        version: 1,
        defaultModel: 'sonnet',
        claude: { haiku: 'haiku', sonnet: 'sonnet', opus: 'opus', fable: 'fable' },
        codex: { defaultModel: 'extra-1' },
      },
    });
  }, 20_000);

  it('accepts a manual model ID without splitting colons', async () => {
    const onDone = vi.fn(async () => {});
    const { stdin, lastFrame } = render(
      <ProfileWizard providers={[provider]} profiles={[]} onDone={onDone} onCancel={() => {}} />,
    );
    await settle();
    await key(stdin, 'manual');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('now: models'), 'models focus');
    await key(stdin, 'a');
    await poll(lastFrame, (frame) => frame.includes('Select provider'), 'provider step');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Add model'), 'model picker');
    await key(stdin, 'vendor:model-1');
    const pickerFrame = await poll(
      lastFrame,
      (frame) => frame.includes('vendor:model-1'),
      'manual ID visible in search',
    );
    expect(pickerFrame).toContain('Search / model ID: vendor:model-1');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Models (1)'), 'manual model added');
    await key(stdin, 's');
    await poll(lastFrame, (frame) => frame.includes('now: save'), 'save focus');
    await key(stdin, 's');
    const deadline = Date.now() + 2000;
    while (onDone.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(onDone).toHaveBeenCalledWith({
      name: 'manual',
      models: [{ providerId: provider.id, model: 'vendor:model-1' }],
      modelSettings: { version: 1, defaultModel: 'vendor:model-1' },
    });
  });
});

describe('ProfileEditor edit flow', () => {
  const explicitProfile: Profile = {
    id: '00000000-0000-0000-0000-000000000002',
    name: 'work',
    models: [
      { providerId: provider.id, model: 'haiku' },
      { providerId: provider.id, model: 'sonnet' },
    ],
    modelSettings: {
      version: 1,
      defaultModel: 'haiku',
      claude: { haiku: 'haiku', sonnet: 'sonnet' },
      codex: { defaultModel: 'haiku' },
    },
  };

  it('blocks deleting an assigned model until its roles are reassigned or cleared', async () => {
    const onSave = vi.fn(async () => {});
    const { stdin, lastFrame } = render(
      <ProfileEdit
        profile={explicitProfile}
        providers={[provider]}
        profiles={[explicitProfile]}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    await settle();
    await key(stdin, '\t');
    await poll(lastFrame, (frame) => frame.includes('now: models'), 'models focus');
    await key(stdin, 'd');
    const blocked = await poll(
      lastFrame,
      (frame) => frame.includes('Cannot remove "haiku"'),
      'assigned model blocked',
    );
    expect(blocked).toContain('default');
    expect(blocked).toContain('Claude haiku');
    expect(blocked).toContain('Codex start default');
    expect(blocked).toContain('haiku');
    expect(onSave).not.toHaveBeenCalled();

    await key(stdin, '\t');
    await poll(lastFrame, (frame) => frame.includes('now: assignments'), 'assignments focus');

    // Default -> sonnet
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Assign default'), 'default picker');
    await key(stdin, '\u001B[B');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Default: sonnet'), 'default reassigned');

    // Claude haiku -> unset
    await key(stdin, '\u001B[B');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Assign Claude haiku'), 'haiku picker');
    await key(stdin, '\u001B[A');
    await key(stdin, '\r');
    await poll(
      lastFrame,
      (frame) => frame.includes('Claude haiku: (default: sonnet)'),
      'haiku cleared',
    );

    // Codex start default -> use profile default
    await pressDown(stdin, 4);
    await key(stdin, '\r');
    await poll(
      lastFrame,
      (frame) => frame.includes('Assign Codex start default'),
      'codex picker',
    );
    await key(stdin, '\u001B[A');
    await key(stdin, '\r');
    await poll(
      lastFrame,
      (frame) => frame.includes('Codex start default: (profile default: sonnet)'),
      'codex cleared',
    );

    for (let i = 0; i < 3; i += 1) await key(stdin, '\t');
    await poll(lastFrame, (frame) => frame.includes('now: models'), 'back to models');
    await key(stdin, 'd');
    await poll(
      lastFrame,
      (frame) => !frame.includes('•') && frame.includes('Models (1)'),
      'model removed',
    );
    await key(stdin, 's');
    await poll(lastFrame, (frame) => frame.includes('now: save'), 'save focus');
    await key(stdin, 's');
    const deadline = Date.now() + 2000;
    while (onSave.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(onSave).toHaveBeenCalledWith({
      name: 'work',
      models: [{ providerId: provider.id, model: 'sonnet' }],
      modelSettings: {
        version: 1,
        defaultModel: 'sonnet',
        claude: { sonnet: 'sonnet' },
      },
    });
  }, 20_000);

  it('edits an optional model display label', async () => {
    const labelProfile: Profile = {
      id: '00000000-0000-0000-0000-000000000004',
      name: 'labels',
      models: [{ providerId: provider.id, model: 'haiku' }],
      modelSettings: { version: 1, defaultModel: 'haiku' },
    };
    const onSave = vi.fn(async () => {});
    const { stdin, lastFrame } = render(
      <ProfileEdit
        profile={labelProfile}
        providers={[provider]}
        profiles={[labelProfile]}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    await settle();
    await key(stdin, '\t');
    await poll(lastFrame, (frame) => frame.includes('now: models'), 'models focus');
    await key(stdin, 'l');
    await poll(lastFrame, (frame) => frame.includes('Model label'), 'label editor');
    await key(stdin, 'Haiku Fast');
    await key(stdin, '\r');
    await poll(lastFrame, (frame) => frame.includes('Haiku Fast (haiku)'), 'label applied');
    await key(stdin, 's');
    await poll(lastFrame, (frame) => frame.includes('now: save'), 'save focus');
    await key(stdin, 's');
    const deadline = Date.now() + 2000;
    while (onSave.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(onSave).toHaveBeenCalledWith({
      name: 'labels',
      models: [{ providerId: provider.id, model: 'haiku', label: 'Haiku Fast' }],
      modelSettings: { version: 1, defaultModel: 'haiku' },
    });
  });

  it('converts a legacy profile to compatible explicit assignments on save', async () => {
    const legacy: Profile = {
      id: '00000000-0000-0000-0000-000000000003',
      name: 'legacy',
      models: [
        { providerId: provider.id, model: 'haiku', tier: 'small' },
        { providerId: provider.id, model: 'sonnet', tier: 'base' },
        { providerId: provider.id, model: 'opus', tier: 'smart' },
      ],
    };
    const onSave = vi.fn(async () => {});
    const { stdin, lastFrame } = render(
      <ProfileEdit
        profile={legacy}
        providers={[provider]}
        profiles={[legacy]}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    await settle();
    expect(lastFrame()).toContain('haiku [Claude haiku]');
    expect(lastFrame()).toContain('sonnet [default, Claude sonnet, Codex start default]');
    await key(stdin, '\t');
    await poll(lastFrame, (frame) => frame.includes('now: models'), 'models focus');
    await key(stdin, '\t');
    const assignments = await poll(
      lastFrame,
      (frame) => frame.includes('now: assignments'),
      'assignments focus',
    );
    expect(assignments).toContain('Default: sonnet');
    expect(assignments).toContain('Claude fable: (unset)');
    await key(stdin, 's');
    await poll(lastFrame, (frame) => frame.includes('now: save'), 'save focus');
    await key(stdin, 's');
    const deadline = Date.now() + 2000;
    while (onSave.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(onSave).toHaveBeenCalledWith({
      name: 'legacy',
      models: [
        { providerId: provider.id, model: 'haiku' },
        { providerId: provider.id, model: 'sonnet' },
        { providerId: provider.id, model: 'opus' },
      ],
      modelSettings: {
        version: 1,
        defaultModel: 'sonnet',
        claude: { haiku: 'haiku', sonnet: 'sonnet', opus: 'opus' },
      },
    });
  });
});
