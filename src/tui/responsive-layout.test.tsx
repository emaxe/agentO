import React from 'react';
import { Text } from 'ink';
import { cleanup, render } from 'ink-testing-library';
import { afterEach, describe, expect, it } from 'vitest';
import { SelectList } from './components/SelectList.js';
import { ProviderList } from './screens/ProviderList.js';
import { LaunchPreviewScreen } from './screens/LaunchPreview.js';
import { MainMenu } from './screens/MainMenu.js';
import type { LaunchPreview } from '../launcher/preview.js';
import { p } from '../test-utils/paths.js';

const originalRows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
const originalColumns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
function size(columns: number, rows: number) {
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: columns });
  Object.defineProperty(process.stdout, 'rows', { configurable: true, value: rows });
  process.stdout.emit('resize');
}
afterEach(() => {
  cleanup();
  if (originalRows) Object.defineProperty(process.stdout, 'rows', originalRows);
  else Reflect.deleteProperty(process.stdout, 'rows');
  if (originalColumns) Object.defineProperty(process.stdout, 'columns', originalColumns);
  else Reflect.deleteProperty(process.stdout, 'columns');
});
const wait = () => new Promise((resolve) => setTimeout(resolve, 80));

describe('responsive TUI', () => {
  it.each([[60,16],[80,24],[100,30],[120,40],[140,40]])('keeps a blocking warning and actions visible at %sx%s', (columns, rows) => {
    size(columns!, rows!);
    const preview: LaunchPreview = {
      agentId:'codex', agentLabel:'Codex', profileName:'Профиль', model:'gpt-5', providerName:'Fixture',
      cwd:p('project','длинный-каталог'.repeat(8)), mode:'independent', scope:'project', envOnly:false,
      files:[{path:p('home','config.toml'),action:'update'}], envKeys:['API_KEY'],
      backup:{active:false}, gitExclude:[], warnings:['BLOCKED: shared config file'], conflict:'shared config file', connection:'Via proxy',
    };
    for (const showDetails of [false,true]) {
      const ui = render(<LaunchPreviewScreen preview={preview} showDetails={showDetails} />);
      const frame = ui.lastFrame()!;
      expect(frame).toContain('BLOCKED');
      expect(frame).toContain('Enter/a recovery');
      expect(frame).toContain('gpt-5');
      expect(frame.split('\n').length).toBeLessThanOrEqual(rows!);
      ui.unmount();
    }
  });

  it.each(['alpha', 'bravo'])('reveals the complete long identity (%s) through details across resize', async (suffix) => {
    size(80, 24);
    const model = 'accounts/fireworks/models/' + 'large-group-'.repeat(8) + 'suffix-' + suffix;
    const providerName = 'Fixture provider ' + 'long-part-'.repeat(9) + 'provider-tail';
    const profileName = 'Fixture profile ' + 'long-part-'.repeat(9) + 'profile-tail';
    const preview: LaunchPreview = {
      agentId: 'codex', agentLabel: 'Codex CLI', profileName, model, providerName,
      cwd: p('work', 'project'), mode: 'child', scope: 'project', envOnly: false,
      files: [
        { path: p('work', 'project', '.codex', 'config.toml'), action: 'create' },
        { path: p('home', '.codex', 'config.toml'), action: 'update' },
        { path: p('home', '.codex', 'default.config.toml'), action: 'create' },
      ],
      envKeys: ['FIXTURE_API_KEY'], backup: { active: true, stale: false },
      gitExclude: [], warnings: ['An active backup already exists; run restore before launching.'],
    };
    const ui = render(<LaunchPreviewScreen preview={preview} />);
    expect(ui.lastFrame()).toContain('Technical details hidden');
    expect(ui.lastFrame()).not.toContain('suffix-' + suffix);
    ui.rerender(<LaunchPreviewScreen preview={preview} showDetails />);
    await wait();

    const readDetails = async (columns: number, rows: number) => {
      size(columns, rows);
      await wait();
      // Resize while the panel is open and possibly scrolled to the end.
      for (let i = 0; i < 12; i++) {
        ui.stdin.write('\u001b[5~');
        await wait();
      }
      const frames: string[] = [];
      for (let i = 0; i < 20; i++) {
        const frame = ui.lastFrame()!;
        frames.push(frame);
        expect(frame.split('\n').length).toBeLessThanOrEqual(rows);
        expect(frame).toContain('Enter/a recovery');
        expect(frame).toContain('d details');
        expect(frame).toContain('BLOCKED');
        ui.stdin.write('\u001b[6~');
        await wait();
      }
      const details = frames.map(frame => frame.split('Technical details')[1] ?? '').join('\n');
      // Assert all wrapped fragments, not just the final suffix; each row must
      // be reachable without losing any characters to the summary ellipsis.
      for (const identity of [
        `Model:    ${model}`, `Provider: ${providerName}`, `Profile:  ${profileName}`,
      ]) {
        const chars = [...identity];
        for (let i = 0; i < chars.length; i += columns - 2) {
          expect(details).toContain(chars.slice(i, i + columns - 2).join(''));
        }
      }
      expect(details).not.toContain('suffix-' + (suffix === 'alpha' ? 'bravo' : 'alpha'));
      for (const file of preview.files) expect(details).toContain(file.path);
      expect(details).toContain('FIXTURE_API_KEY');
    };
    await readDetails(80, 24);
    await readDetails(60, 16);
    await readDetails(80, 24);
  }, 20_000);

  it('keeps the selected row in view across 120×40 → 80×24 → 120×40 resizes', async () => {
    size(120, 40);
    const ui = render(
      <SelectList
        title="Models"
        items={Array.from({ length: 60 }, (_, i) => i)}
        selected={37}
        renderItem={(item, i, selected) => (
          <Text>
            {selected ? '▶ ' : '  '}row-{item}
          </Text>
        )}
      />,
    );
    await wait();
    expect(ui.lastFrame()).toContain('▶ row-37');
    const large = ui.lastFrame()!.split('\n').length;
    size(80, 24);
    await wait();
    expect(ui.lastFrame()).toContain('▶ row-37');
    expect(ui.lastFrame()!.split('\n').length).toBeLessThan(large);
    size(120, 40);
    await wait();
    expect(ui.lastFrame()).toContain('▶ row-37');
  });
  it.each([
    [80, 24],
    [120, 40],
  ])('bounds provider details and launch review at %s×%s', (columns, rows) => {
    size(columns!, rows!);
    const provider = {
      id: 'p',
      name: 'Provider',
      type: 'openai-compatible' as const,
      apiKey: 'secret',
      models: Array.from({ length: 100 }, (_, i) => ({
        name: `long-model-name-${i}`,
        capabilities: { image: true, video: false, audio: false },
      })),
    };
    const list = render(
      <ProviderList
        providers={[provider]}
        selected={0}
        onSelect={() => {}}
        onAdd={() => {}}
        onEdit={() => {}}
        onDelete={() => {}}
        onBack={() => {}}
        status="Error: operation failed"
      />,
    );
    expect(list.lastFrame()!.split('\n').length).toBeLessThanOrEqual(rows!);
    expect(list.lastFrame()).toContain('operation failed');
    expect(list.lastFrame()).toContain('▶ Provider');
    expect(list.lastFrame()).toContain('Esc: back');
    list.unmount();
    const preview: LaunchPreview = {
      agentId: 'codex',
      agentLabel: 'Codex',
      profileName: 'work',
      model: 'm',
      providerName: 'Provider',
      cwd: p('work', 'project'),
      mode: 'child',
      scope: 'project',
      envOnly: false,
      files: [
        { path: p('home', 'config.toml'), action: 'update' },
        { path: p('work', 'project', 'config.toml'), action: 'create' },
      ],
      envKeys: [],
      backup: { active: false },
      gitExclude: [],
      warnings: Array.from({ length: 60 }, (_, i) => `Warning detail ${i}`),
    };
    const review = render(<LaunchPreviewScreen preview={preview} showDetails />);
    expect(review.lastFrame()!.split('\n').length).toBeLessThanOrEqual(rows!);
    expect(review.lastFrame()).toContain('Enter launch');
    expect(review.lastFrame()).toContain('scroll');
  });

  it('keeps the 80×24 preview summary, warnings, actions and details toggle compact', async () => {
    size(80, 24);
    const preview: LaunchPreview = {
      agentId: 'codex',
      agentLabel: 'Codex CLI',
      profileName: 'work',
      model: 'm1',
      providerName: 'Provider',
      cwd: p('work', 'project'),
      mode: 'child',
      scope: 'project',
      envOnly: false,
      files: [
        { path: p('work', 'project', '.codex', 'config.toml'), action: 'create' },
        { path: p('home', '.codex', 'config.toml'), action: 'update' },
      ],
      envKeys: [],
      backup: { active: true, path: p('home', 'backup.json'), stale: false },
      gitExclude: ['/.codex/config.toml'],
      warnings: [
        'An active backup already exists; run restore before launching.',
        'Generated config may contain your API key.',
      ],
    };
    const comparison = {
      kind: 'changed' as const,
      changes: ['Profile: work → personal', 'Scope: project → global'],
      message: 'Profile: work → personal',
    };
    const review = render(
      <LaunchPreviewScreen preview={preview} comparison={comparison} showDetails />,
    );
    const visible = review.lastFrame() ?? '';
    expect(visible.split('\n').length).toBeLessThanOrEqual(24);
    expect(visible).toContain("What's changed:");
    expect(visible).toContain('Where:');
    expect(visible).toContain('After exit:');
    expect(visible).toContain('PROJECT SCOPE ALSO TOUCHES GLOBAL FILES');
    expect(visible).toContain('Warning: An active backup already exists');
    expect(visible).toContain('Enter/a recovery');
    expect(visible).toContain('d details');
    expect(visible).toContain('Technical details');
    expect(visible).toContain('Agent:    Codex CLI');

    review.rerender(
      <LaunchPreviewScreen preview={preview} comparison={comparison} showDetails={false} />,
    );
    await wait();
    const collapsed = review.lastFrame() ?? '';
    expect(collapsed.split('\n').length).toBeLessThanOrEqual(24);
    expect(collapsed).toContain("What's changed:");
    expect(collapsed).toContain('Warning: An active backup already exists');
    expect(collapsed).toContain('Enter/a recovery');
    expect(collapsed).toContain('Technical details hidden');
    expect(collapsed).toContain('Agent:    Codex CLI');
  });

  it('includes the full public change list in technical details when the summary truncates it', () => {
    size(120, 40);
    const preview: LaunchPreview = {
      agentId: 'claude-code',
      agentLabel: 'Claude Code',
      profileName: 'work',
      model: 'm1',
      providerName: 'Provider',
      cwd: p('work', 'project'),
      mode: 'child',
      scope: 'project',
      envOnly: false,
      files: [{ path: p('work', 'project', '.claude', 'settings.json'), action: 'update' }],
      envKeys: [],
      backup: { active: false },
      gitExclude: [],
      warnings: [],
    };
    const changes = Array.from({ length: 5 }, (_, i) => `Public change ${i + 1}`);
    const review = render(
      <LaunchPreviewScreen
        preview={preview}
        comparison={{ kind: 'changed', changes, message: changes[0]! }}
        showDetails
      />,
    );
    const frame = review.lastFrame() ?? '';
    expect(frame).toContain("What's changed: Public change 1");
    expect(frame).toContain('… +2 more changes');
    expect(frame).toContain("What's changed:");
    expect(frame).toContain('  Public change 4');
    expect(frame).toContain('  Public change 5');
    expect(frame).toContain('Technical details');
  });

  it('renders each full warning once in the top warning block on an ample screen', () => {
    size(120, 50);
    const apiKeyWarning =
      'Generated config may contain your API key; it will be added to .git/info/exclude: /.x';
    const proxyWarning =
      'A local protocol-translation proxy will be started for Claude Code (openrouter).';
    const preview: LaunchPreview = {
      agentId: 'claude-code',
      agentLabel: 'Claude Code',
      profileName: 'work',
      model: 'm1',
      providerName: 'OpenRouter',
      cwd: p('work', 'project'),
      mode: 'child',
      scope: 'project',
      envOnly: false,
      files: [{ path: p('work', 'project', '.claude', 'settings.json'), action: 'update' }],
      envKeys: [],
      backup: { active: false },
      gitExclude: ['/.claude/settings.json'],
      warnings: [apiKeyWarning, proxyWarning],
    };
    const review = render(<LaunchPreviewScreen preview={preview} showDetails />);
    const frame = review.lastFrame() ?? '';
    expect(frame).toContain('Warnings (2)');
    expect(frame).toContain('Technical details');
    const count = (value: string) => frame.split(value).length - 1;
    expect(count(`Warning: ${apiKeyWarning}`)).toBe(1);
    expect(count(`Warning: ${proxyWarning}`)).toBe(1);
    expect(count('Warning:')).toBe(2);
    const details = frame.slice(frame.indexOf('Technical details'));
    expect(details).not.toContain(apiKeyWarning);
    expect(details).not.toContain(proxyWarning);
  });

  it('scrolls full warnings ahead of details when expanded and keeps compact warnings with d hint when collapsed', async () => {
    size(80, 18);
    const longWarning =
      'Generated config may contain your API key; it will be added to .git/info/exclude: /.claude/settings.json';
    const preview: LaunchPreview = {
      agentId: 'claude-code',
      agentLabel: 'Claude Code',
      profileName: 'work',
      model: 'm1',
      providerName: 'OpenRouter',
      cwd: p('work', 'project'),
      mode: 'child',
      scope: 'project',
      envOnly: false,
      files: [{ path: p('work', 'project', '.claude', 'settings.json'), action: 'update' }],
      envKeys: [],
      backup: { active: false },
      gitExclude: ['/.claude/settings.json'],
      warnings: [
        longWarning,
        'A local protocol-translation proxy will be started for Claude Code (openrouter).',
        ...Array.from({ length: 8 }, (_, i) => `Additional warning ${i + 1}`),
      ],
    };
    const review = render(<LaunchPreviewScreen preview={preview} showDetails />);
    const expanded = review.lastFrame() ?? '';
    expect(expanded.split('\n').length).toBeLessThanOrEqual(18);
    expect(expanded).toContain('Warnings (10)');
    expect(expanded).toContain('Warning: Generated config may contain your API key');
    expect(expanded).toContain('Technical details');
    expect(expanded).toContain('Enter launch');
    expect(expanded).toContain('scroll');
    expect(expanded.split('Warnings (').length - 1).toBe(1);

    review.rerender(<LaunchPreviewScreen preview={preview} showDetails={false} />);
    await wait();
    const collapsed = review.lastFrame() ?? '';
    expect(collapsed.split('\n').length).toBeLessThanOrEqual(18);
    expect(collapsed).toContain('Warnings (10)');
    expect(collapsed).toContain('Warning: Generated config may contain your API key');
    expect(collapsed).toContain('more warnings');
    expect(collapsed).toContain('press d');
    expect(collapsed).toContain('Technical details hidden');
    expect(collapsed).toContain('Enter launch');
    expect(collapsed).toContain('Agent:    Claude Code');
  });

  it('keeps the home menu with pinned and recent quick launches within 80×24', async () => {
    size(80, 24);
    const ref = {
      profileId: 'p1',
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    const item = (profileName: string, agentLabel: string, pinned: boolean) => ({
      ref: { ...ref, profileId: profileName },
      profileName,
      agentLabel,
      mode: 'child',
      scope: 'project',
      pinned,
    });
    const menu = render(
      <MainMenu
        onSelect={() => {}}
        onExit={() => {}}
        outcome={{ agent: 'Claude Code exited (code 0).', recovery: 'Config restored.' }}
        state={{
          providers: 1,
          profiles: 3,
          recoveryCount: 1,
          repeatNeedsReview: true,
          lastLaunch: {
            profileName: 'work',
            agentLabel: 'Claude Code',
            model: 'm1',
            mode: 'child',
            scope: 'project',
          },
          quickLaunches: {
            workspace: p('work', 'repo'),
            pinned: [
              item('work', 'Claude Code', true),
              item('personal', 'Codex CLI', true),
              item('ops', 'OpenCode', true),
            ],
            recent: [item('recent', 'Qwen CLI', false)],
          },
        }}
      />,
    );
    await wait();
    const frame = menu.lastFrame() ?? '';
    expect(frame.split('\n').length).toBeLessThanOrEqual(24);
    expect(frame).toContain('Quick launches');
    expect(frame).toContain('★');
    expect(frame).toContain('Launch last (r · review)');
    expect(frame).toContain('Tab quick');
  });
});
