import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { AgentOConfig } from '../config/schema.js';

let home = '';
vi.mock('node:os', async original => ({ ...(await original<typeof import('node:os')>()), homedir: () => home }));
vi.mock('./shell-path-resolver.js', () => ({ shellPathResolver: { resolve: async () => '/usr/bin:/bin' } }));

describe('confirmed launch material at transaction boundary', () => {
  it.each(['key', 'endpoint', 'merge', 'deleted', 'model', 'unchanged'] as const)(
    'compares the actual configuration before effects: %s', async mutation => {
      vi.resetModules();
      home = await mkdtemp(join(tmpdir(), 'agento-plan-'));
      const cwd = join(home, 'project');
      const oldCodexHome = process.env.CODEX_HOME;
      process.env.CODEX_HOME = join(home, 'codex');
      const { writeConfig, backupExists } = await import('../config/store.js');
      const { codexAdapter } = await import('../adapters/codex.js');
      const { describeLaunchReview } = await import('./preview.js');
      const { prepareLaunchTransaction } = await import('./transaction.js');
      const { LaunchReviewChangedError } = await import('./launch-plan.js');
      const providerId = '00000000-0000-0000-0000-000000000001';
      const profileId = '00000000-0000-0000-0000-000000000002';
      const config: AgentOConfig = {
        providers: [{ id: providerId, name: 'Fixture', type: 'openai-compatible', apiKey: 'synthetic-key-a', baseUrl: 'https://example.test/v1', models: [{ name: 'gpt-5', capabilities: { image: true, video: false, audio: false } }] }],
        profiles: [{ id: profileId, name: 'Fixture', models: [{ providerId, model: 'gpt-5' }] }],
        settings: { defaultLaunchMode: 'child', defaultConfigScope: 'project', mergeAgentConfigs: true },
      };
      try {
        await writeConfig(config);
        const options = { adapter: codexAdapter, profile: config.profiles[0]!, providers: config.providers, scope: 'project' as const, mode: 'child' as const, cwd };
        const review = await describeLaunchReview(options, true);
        expect(JSON.stringify(review)).not.toContain('synthetic-key-a');
        expect(review.preview.files).toHaveLength(3);
        expect(review.preview.files.every(file => !existsSync(file.path))).toBe(true);
        const changed = structuredClone(config);
        if (mutation === 'key') changed.providers[0]!.apiKey = 'synthetic-key-b';
        if (mutation === 'endpoint') changed.providers[0]!.baseUrl = 'https://other.test/v1';
        if (mutation === 'merge') changed.settings.mergeAgentConfigs = false;
        if (mutation === 'deleted') changed.profiles = [];
        if (mutation === 'model') changed.profiles[0]!.models[0]!.model = 'gpt-4';
        await writeConfig(changed);
        const launch = () => prepareLaunchTransaction({ ...options, command: 'fixture', confirmation: { fingerprint: review.fingerprint, mode: 'child' } });
        if (mutation === 'unchanged') {
          const result = await launch();
          expect(Object.values(result.execReq.env)).toContain('synthetic-key-a');
          expect(review.preview.files.every(file => existsSync(file.path))).toBe(true);
          await result.cleanup();
        } else {
          await expect(launch()).rejects.toBeInstanceOf(LaunchReviewChangedError);
        }
        expect(backupExists('codex', 'project', cwd)).toBe(false);
        expect(review.preview.files.every(file => !existsSync(file.path))).toBe(true);
      } finally {
        if (oldCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldCodexHome;
        await rm(home, { force: true, recursive: true });
      }
    }
  );
});

describe('review and prepared file matrix', () => {
  it.each([
    ['claude-code', 'gpt-4', true, false],
    ['qwen', 'gpt-4', false, false],
    ['qwen', 'gpt-5', true, false],
    ['hermes', 'gpt-4', false, false],
    ['copilot', 'gpt-4', false, true],
  ] as const)('%s %s: exact paths, env names and route', async (agent, model, proxy, envOnly) => {
    vi.resetModules();
    home = await mkdtemp(join(tmpdir(), 'agento-plan-matrix-'));
    const oldHermes = process.env.HERMES_HOME;
    process.env.HERMES_HOME = join(home, 'hermes');
    const { writeConfig, readBackup } = await import('../config/store.js');
    const { getAgent } = await import('../agents/registry.js');
    const { describeLaunchReview } = await import('./preview.js');
    const { prepareLaunchTransaction } = await import('./transaction.js');
    const adapter = getAgent(agent, { dev: true })!.adapter;
    const providerId = '00000000-0000-0000-0000-000000000001';
    const config: AgentOConfig = {
      providers: [{ id: providerId, name: 'Fixture', type: 'openai-compatible', apiKey: 'synthetic-matrix', baseUrl: 'https://api.openai.com/v1', models: [{ name: model, capabilities: { image: true, video: false, audio: false } }] }],
      profiles: [{ id: '00000000-0000-0000-0000-000000000002', name: 'Fixture', models: [{ providerId, model }] }],
      settings: { defaultLaunchMode: 'child', defaultConfigScope: 'project', mergeAgentConfigs: true },
    };
    const cwd = join(home, 'project');
    try {
      await writeConfig(config);
      const options = { adapter, profile: config.profiles[0]!, providers: config.providers, mode: 'child' as const, scope: 'project' as const, cwd };
      const { preview, fingerprint } = await describeLaunchReview(options, true);
      expect(preview.model).toBe(model);
      expect(preview.connection).toBe(proxy ? 'Via proxy' : 'Direct');
      expect(preview.envOnly).toBe(envOnly);
      expect(preview.files.every(f => !existsSync(f.path))).toBe(true);
      const prepared = await prepareLaunchTransaction({ ...options, command: 'fixture', confirmation: { mode: 'child', fingerprint } });
      try {
        expect(Boolean(prepared.stopProxy)).toBe(proxy);
        expect(preview.envKeys.every(key => key in prepared.execReq.env)).toBe(true);
        const backup = await readBackup(agent, 'project', cwd);
        expect(backup?.files.map(file => file.path) ?? []).toEqual(preview.files.map(file => file.path));
        expect(preview.files.every(file => existsSync(file.path))).toBe(true);
      } finally {
        await prepared.cleanup();
      }
      expect(preview.files.every(file => !existsSync(file.path))).toBe(true);
      expect(await readBackup(agent, 'project', cwd)).toBeNull();
    } finally {
      if (oldHermes === undefined) delete process.env.HERMES_HOME; else process.env.HERMES_HOME = oldHermes;
      await rm(home, {force: true, recursive: true});
    }
  });
});
