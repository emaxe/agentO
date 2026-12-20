/**
 * MainMenu discoverability.
 *
 * The menu shipped no key hints at all — a first-run user sees five words and
 * has to guess. Numbers select items directly, matching the hint line.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import { MainMenu } from './MainMenu.js';

const settle = () => new Promise((r) => setTimeout(r, 50));

describe('MainMenu', () => {
  it('shows the navigation hint', () => {
    const { lastFrame } = render(<MainMenu onSelect={() => {}} onExit={() => {}} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('↑↓');
    expect(frame).toContain('Enter');
    expect(frame).toContain('1-7');
    expect(frame).toContain('Antigravity CLI (agy)');
  });

  it('opens the native Antigravity route with 7', async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<MainMenu onSelect={onSelect} onExit={() => {}} />);
    await settle();
    stdin.write('7');
    await settle();
    expect(onSelect).toHaveBeenCalledWith('antigravity');
  });

  it('selects items with number keys', async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<MainMenu onSelect={onSelect} onExit={() => {}} />);
    await settle();
    stdin.write('4');
    await settle();
    expect(onSelect).toHaveBeenCalledWith('providers');
  });

  it('keeps Enter working after a number moves the cursor', async () => {
    const onSelect = vi.fn();
    const { stdin } = render(<MainMenu onSelect={onSelect} onExit={() => {}} />);
    await settle();
    stdin.write('5');
    await settle();
    onSelect.mockClear();
    stdin.write('\r');
    await settle();
    expect(onSelect).toHaveBeenCalledWith('agents');
  });

  it('shows the first-run path when there are no profiles', () => {
    const { lastFrame } = render(
      <MainMenu onSelect={() => {}} onExit={() => {}} state={{ providers: 0, profiles: 0 }} />,
    );
    const frame = lastFrame() ?? '';
    expect(frame).toContain('Providers: 0 · Profiles: 0');
    expect(frame).toContain('Set up AgentO');
    expect(frame).toContain('one guided flow');
  });

  it('shows the last launch when one is recorded', () => {
    const { lastFrame } = render(
      <MainMenu
        onSelect={() => {}}
        onExit={() => {}}
        state={{
          providers: 1,
          profiles: 1,
          lastLaunch: {
            profileName: 'work',
            agentLabel: 'Claude Code',
            mode: 'child',
            scope: 'global',
          },
        }}
      />,
    );
    expect(lastFrame()).toContain('Last: work → Claude Code (child, global)');
  });
  it('focuses quick launches with Tab, launches with Enter and toggles pin with p', async () => {
    const onSelect = vi.fn();
    const onSelectQuick = vi.fn();
    const onTogglePin = vi.fn();
    const ref = {
      profileId: 'p1',
      agentId: 'claude-code' as const,
      mode: 'child' as const,
      scope: 'project' as const,
    };
    const item = {
      ref,
      profileName: 'work',
      agentLabel: 'Claude Code',
      mode: 'child',
      scope: 'project',
      pinned: false,
    };
    const { stdin, lastFrame } = render(
      <MainMenu
        onSelect={onSelect}
        onExit={() => {}}
        onSelectQuick={onSelectQuick}
        onTogglePin={onTogglePin}
        state={{
          providers: 1,
          profiles: 1,
          quickLaunches: { workspace: 'repo', pinned: [], recent: [item] },
        }}
      />,
    );
    expect(lastFrame()).toContain('· work → Claude Code (child, project)');
    await settle();
    stdin.write('\t');
    await settle();
    expect(lastFrame()).toContain('p pin/unpin');
    expect(lastFrame()).toContain('▶· work → Claude Code');
    stdin.write('p');
    await settle();
    expect(onTogglePin).toHaveBeenCalledWith(item);
    stdin.write('v');
    await settle();
    expect(onSelectQuick).toHaveBeenCalledWith(item, true);
    onSelectQuick.mockClear();
    stdin.write('\r');
    await settle();
    expect(onSelectQuick).toHaveBeenCalledWith(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('preserves quick selection by key when a recent row moves to pins', async () => {
    const make = (id: string, profileName: string, pinned: boolean) => ({
      ref: {
        profileId: id,
        agentId: 'claude-code' as const,
        mode: 'child' as const,
        scope: 'project' as const,
      },
      profileName,
      agentLabel: 'Claude Code',
      mode: 'child',
      scope: 'project',
      pinned,
    });
    const alpha = make('p1', 'alpha', false);
    const beta = make('p2', 'beta', false);
    const props = { onSelect: () => {}, onExit: () => {}, onTogglePin: vi.fn() };
    const { stdin, lastFrame, rerender } = render(
      <MainMenu
        {...props}
        state={{
          providers: 1,
          profiles: 2,
          quickLaunches: { workspace: 'repo', pinned: [], recent: [alpha, beta] },
        }}
      />,
    );
    await settle();
    stdin.write('\t');
    await settle();
    stdin.write('\u001B[B');
    await settle();
    expect(lastFrame()).toContain('▶· beta → Claude Code');
    rerender(
      <MainMenu
        {...props}
        state={{
          providers: 1,
          profiles: 2,
          quickLaunches: {
            workspace: 'repo',
            pinned: [{ ...beta, pinned: true }],
            recent: [alpha],
          },
        }}
      />,
    );
    await settle();
    expect(lastFrame()).toContain('▶★ beta → Claude Code');
    expect(lastFrame()).not.toContain('▶· alpha');
  });

  it('repeats the last launch with r', async () => {
    const onSelect = vi.fn();
    const { stdin } = render(
      <MainMenu
        onSelect={onSelect}
        onExit={() => {}}
        state={{
          providers: 1,
          profiles: 1,
          lastLaunch: {
            profileName: 'work',
            agentLabel: 'Goose',
            model: 'm1',
            mode: 'child',
            scope: 'project',
          },
        }}
      />,
    );
    await settle();
    stdin.write('r');
    await settle();
    expect(onSelect).toHaveBeenCalledWith('repeat');
  });
});
