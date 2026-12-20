/**
 * Tests for `agento launch` command — mode/scope runtime validation (007).
 *
 * Validates that invalid --mode / --scope values are rejected before any
 * side-effects occur, and that valid values (or settings fallbacks) proceed
 * to the correct launcher.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLaunchCommand } from './launch.js';

// ---------------------------------------------------------------------------
// Hoisted mock factories
// ---------------------------------------------------------------------------
const mocks = vi.hoisted(() => {
  /**
   * A minimal AgentAdapter-compatible mock object for "qwen".
   */
  const mockAdapter = {
    id: 'qwen',
    displayName: 'Qwen CLI',
    dev: false,
    supportedProviderTypes: ['openai-compatible', 'fireworks', 'openrouter'],
    configPaths: vi.fn(),
    readConfig: vi.fn(),
    buildConfig: vi.fn(),
    writeConfig: vi.fn(),
  };

  return {
    readConfig: vi.fn(),
    readUiState: vi.fn(),
    launchChild: vi.fn(),
    launchIndependent: vi.fn(),
    spawnSync: vi.fn(),
    listAgents: vi.fn(),
    getAgentCommand: vi.fn(),
    mockAdapter,
  };
});

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------
vi.mock('../../config/store.js', () => ({
  readConfig: mocks.readConfig,
}));

vi.mock('../../config/ui-state.js', () => ({
  readUiState: mocks.readUiState,
}));

vi.mock('../../launcher/child.js', () => ({
  launchChild: mocks.launchChild,
}));

vi.mock('../../launcher/independent.js', () => ({
  launchIndependent: mocks.launchIndependent,
}));

vi.mock('../../platform/spawn.js', () => ({
  spawnCommandSync: mocks.spawnSync,
}));

vi.mock('../../agents/registry.js', () => ({
  listAgents: mocks.listAgents.mockReturnValue([
    {
      id: 'qwen',
      label: 'Qwen CLI',
      adapter: mocks.mockAdapter,
      command: 'qwen',
      args: [],
    },
  ]),
  getAgentCommand: mocks.getAgentCommand,
}));

// ---------------------------------------------------------------------------
// Base fixture data
// ---------------------------------------------------------------------------
const PROVIDER_ID = '00000000-0000-0000-0000-000000000001';

const baseConfig = {
  providers: [
    {
      id: PROVIDER_ID,
      name: 'MyProvider',
      type: 'openai-compatible',
      apiKey: 'k',
      baseUrl: 'https://api.example.com',
      models: [{ name: 'qwen-max', capabilities: { image: true, video: false, audio: false } }],
    },
  ],
  profiles: [
    {
      id: '00000000-0000-0000-0000-000000000002',
      name: 'default',
      models: [{ providerId: PROVIDER_ID, model: 'qwen-max' }],
    },
  ],
  settings: {
    defaultLaunchMode: 'child',
    defaultConfigScope: 'global',
  },
};

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------
async function runLaunch(args: string[]): Promise<void> {
  const command = createLaunchCommand();
  await command.parseAsync(args, { from: 'user' });
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------
describe('launch command — mode/scope validation', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();

    // Default readConfig return value
    mocks.readConfig.mockResolvedValue(structuredClone(baseConfig));
    mocks.readUiState.mockResolvedValue({});

    // Default agent registry mocks
    mocks.listAgents.mockReturnValue([
      {
        id: 'qwen',
        label: 'Qwen CLI',
        adapter: mocks.mockAdapter,
        command: 'qwen',
        args: [],
      },
    ]);

    mocks.getAgentCommand.mockReturnValue({
      adapter: mocks.mockAdapter,
      command: 'qwen',
      args: [],
    });

    // Default launchers
    mocks.launchChild.mockResolvedValue(0);
    mocks.launchIndependent.mockResolvedValue({ command: 'qwen', args: [], env: {} });
    mocks.spawnSync.mockReturnValue({ status: 0 });

    // Spy on process.exit and console.error
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // Test 1: invalid --mode
  // -------------------------------------------------------------------------
  it('rejects invalid --mode before writing configs', async () => {
    await runLaunch(['-p', 'default', '-a', 'qwen', '--mode', 'chlid']);

    expect(errorSpy).toHaveBeenCalledWith(
      'Error: Invalid mode: chlid. Supported: child, independent',
    );
    expect(mocks.launchChild).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('falls back to the last launch when -p/-a are omitted', async () => {
    mocks.readUiState.mockResolvedValue({
      lastLaunch: {
        profileId: '00000000-0000-0000-0000-000000000002',
        agentId: 'qwen',
        mode: 'child',
        scope: 'global',
      },
    });

    await runLaunch([]);

    expect(mocks.launchChild).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(errorSpy.mock.calls.map((call) => String(call[0])).join(' ')).toContain(
      'using the last launch',
    );
  });

  it('resolves a unique profile/agent prefix case-insensitively', async () => {
    await runLaunch(['-p', 'DEF', '-a', 'QW']);

    expect(mocks.launchChild).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  // -------------------------------------------------------------------------
  // Test 2: invalid --scope
  // -------------------------------------------------------------------------
  it('rejects invalid --scope before writing configs', async () => {
    await runLaunch(['-p', 'default', '-a', 'qwen', '--scope', 'workspace']);

    expect(errorSpy).toHaveBeenCalledWith(
      'Error: Invalid scope: workspace. Supported: global, project',
    );
    expect(mocks.launchChild).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  // -------------------------------------------------------------------------
  // Test 3: valid --mode child
  // -------------------------------------------------------------------------
  it('accepts --mode child and launches', async () => {
    await runLaunch(['-p', 'default', '-a', 'qwen', '--mode', 'child']);

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(mocks.launchChild).toHaveBeenCalledOnce();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Test 4: valid --mode independent
  // -------------------------------------------------------------------------
  it('accepts --mode independent and launches', async () => {
    await runLaunch(['-p', 'default', '-a', 'qwen', '--mode', 'independent']);

    expect(mocks.launchIndependent).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('propagates the agent exit code in independent mode', async () => {
    mocks.spawnSync.mockReturnValue({ status: 3 });

    await runLaunch(['-p', 'default', '-a', 'qwen', '--mode', 'independent']);

    expect(exitSpy).toHaveBeenCalledWith(3);
  });

  it('applies --model as a one-off effective profile for launch', async () => {
    const config = structuredClone(baseConfig);
    config.profiles[0]!.models.push({ providerId: PROVIDER_ID, model: 'qwen-small' });
    mocks.readConfig.mockResolvedValue(config);

    await runLaunch(['-p', 'default', '-a', 'qwen', '--model', 'qwen-small']);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(mocks.launchChild).toHaveBeenCalledOnce();
    const launched = mocks.launchChild.mock.calls[0]?.[0] as {
      profile: { modelSettings?: { defaultModel?: string } };
    };
    expect(launched.profile.modelSettings?.defaultModel).toBe('qwen-small');
  });

  it('rejects an unknown --model before launching', async () => {
    await runLaunch(['-p', 'default', '-a', 'qwen', '--model', 'missing']);

    expect(mocks.launchChild).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy.mock.calls.map((call) => call.map(String).join(' ')).join(' ')).toMatch(
      /unknown model/i,
    );
  });

  it('exits 127 when the agent command is missing in independent mode', async () => {
    mocks.spawnSync.mockReturnValue({
      status: null,
      error: Object.assign(new Error('spawn qwen ENOENT'), { code: 'ENOENT' }),
    });

    await runLaunch(['-p', 'default', '-a', 'qwen', '--mode', 'independent']);

    expect(errorSpy).toHaveBeenCalledWith('Error: failed to start "qwen": spawn qwen ENOENT');
    expect(exitSpy).toHaveBeenCalledWith(127);
  });

  // -------------------------------------------------------------------------
  // Test 5: valid --scope global
  // -------------------------------------------------------------------------
  it('accepts --scope global and launches', async () => {
    await runLaunch(['-p', 'default', '-a', 'qwen', '--scope', 'global']);

    expect(mocks.launchChild).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  // -------------------------------------------------------------------------
  // Test 6: valid --scope project
  // -------------------------------------------------------------------------
  it('accepts --scope project and launches', async () => {
    await runLaunch(['-p', 'default', '-a', 'qwen', '--scope', 'project']);

    expect(mocks.launchChild).toHaveBeenCalledOnce();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  // -------------------------------------------------------------------------
  // Test 7: falls back to settings.defaultLaunchMode when --mode is omitted
  // -------------------------------------------------------------------------
  it('falls back to settings when --mode is not provided', async () => {
    const config = structuredClone(baseConfig);
    config.settings.defaultLaunchMode = 'child';
    mocks.readConfig.mockResolvedValue(config);

    // No --mode flag
    await runLaunch(['-p', 'default', '-a', 'qwen']);

    expect(mocks.launchChild).toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  // -------------------------------------------------------------------------
  // Test 8: falls back to settings.defaultConfigScope when --scope is omitted
  // -------------------------------------------------------------------------
  it('falls back to settings when --scope is not provided', async () => {
    const config = structuredClone(baseConfig);
    config.settings.defaultConfigScope = 'global';
    mocks.readConfig.mockResolvedValue(config);

    // No --scope flag
    await runLaunch(['-p', 'default', '-a', 'qwen']);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(mocks.launchChild).toHaveBeenCalled();
  });
});
