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
    expect(frame).toContain('1-6');
  });

  it('ignores Enter while loading and selects New launch for configured profiles without history', async () => {
    const onSelect = vi.fn();
    const ui = render(<MainMenu loading onSelect={onSelect} onExit={() => {}} />);
    await settle(); ui.stdin.write('\r'); await settle();
    expect(onSelect).not.toHaveBeenCalled();
    ui.rerender(<MainMenu state={{ providers: 1, profiles: 1 }} onSelect={onSelect} onExit={() => {}} />);
    await settle(); ui.stdin.write('\r'); await settle();
    expect(onSelect).toHaveBeenCalledWith('launch');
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

  it('does not launch a neighbouring quick row after the selected reference disappears', async () => {
    const make = (id: string) => ({ ref:{profileId:id,agentId:'claude-code' as const,mode:'child' as const,scope:'project' as const}, profileName:id, agentLabel:'Claude Code', mode:'child', scope:'project', pinned:false });
    const state = {providers:1,profiles:2,quickLaunches:{workspace:'repo',pinned:[],recent:[make('alpha'),make('beta')]}};
    const onSelect = vi.fn(), onSelectQuick = vi.fn(), onExit = vi.fn();
    const ui = render(<MainMenu state={state} onSelect={onSelect} onSelectQuick={onSelectQuick} onExit={onExit} />);
    await settle(); ui.stdin.write('\t'); await settle();
    ui.rerender(<MainMenu state={{...state, quickLaunches:{...state.quickLaunches,recent:[make('beta')]}}} onSelect={onSelect} onSelectQuick={onSelectQuick} onExit={onExit} />);
    await settle(); ui.stdin.write('\r'); await settle();
    expect(onSelectQuick).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    ui.stdin.write('\u001b[B'); await settle(); ui.stdin.write('\r'); await settle();
    expect(onSelectQuick).toHaveBeenCalledWith(make('beta'));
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

it('opens project preference, history and diagnostics via visible main shortcuts',async()=>{
  const onSelect=vi.fn(),onSelectQuick=vi.fn(),onPreference=vi.fn().mockResolvedValue(undefined);
  const preferred={ref:{profileId:'p',agentId:'codex' as const,mode:'child' as const,scope:'project' as const,name:'work'},profileName:'Work',agentLabel:'Codex',mode:'child',scope:'project',pinned:true};
  const ui=render(<MainMenu onSelect={onSelect} onExit={vi.fn()} onSelectQuick={onSelectQuick} onPreference={onPreference} state={{providers:1,profiles:1,preferred}} />);
  await new Promise(resolve=>setTimeout(resolve,80));
  ui.stdin.write('f');await new Promise(resolve=>setTimeout(resolve,60));
  expect(onSelectQuick).toHaveBeenCalledWith(preferred);
  ui.stdin.write('x');await new Promise(resolve=>setTimeout(resolve,60));
  expect(onPreference).toHaveBeenCalledTimes(1);
  ui.stdin.write('h');await new Promise(resolve=>setTimeout(resolve,60));
  ui.stdin.write('d');await new Promise(resolve=>setTimeout(resolve,60));
  expect(onSelect.mock.calls.map(call=>call[0])).toEqual(['history','diagnostics']);
  ui.unmount();
});
const defaultItem={ref:{profileId:'p',agentId:'codex' as const,mode:'child' as const,scope:'project' as const},profileName:'Work',agentLabel:'Codex',model:'codex-model',mode:'child',scope:'project',pinned:true};
it.each([undefined,{profileName:'Other',agentLabel:'Copilot',model:'other-model',mode:'child',scope:'project'},
  {profileName:'Work',agentLabel:'Codex',model:'codex-model',mode:'child',scope:'project'}])('focuses the project default on entry, not last (%j)',async lastLaunch=>{
  const onSelect=vi.fn(),onSelectQuick=vi.fn();
  const ui=render(<MainMenu onSelect={onSelect} onExit={vi.fn()} onSelectQuick={onSelectQuick} state={{providers:1,profiles:2,preferred:defaultItem,lastLaunch}}/>);
  await settle();
  expect(ui.lastFrame()).toContain('▶ Project default: Work → Codex');
  expect(ui.lastFrame()).toContain('codex-model');
  expect(onSelectQuick).not.toHaveBeenCalled();
  ui.stdin.write('\r');await settle();
  expect(onSelectQuick).toHaveBeenCalledWith(defaultItem);
  expect(onSelect).not.toHaveBeenCalled();
  if(lastLaunch){ui.stdin.write('r');await settle();expect(onSelect).toHaveBeenCalledWith('repeat');}
  ui.unmount();
});
it('does not enter the last launch when the project default is unavailable',async()=>{
  const onSelect=vi.fn(),onSelectQuick=vi.fn();
  const ui=render(<MainMenu onSelect={onSelect} onExit={vi.fn()} onSelectQuick={onSelectQuick}
    state={{providers:1,profiles:1,invalidPreference:true,lastLaunch:{profileName:'Other',agentLabel:'Copilot',mode:'child',scope:'project'}}}/>);
  await settle();ui.stdin.write('\r');await settle();
  expect(onSelect).not.toHaveBeenCalled();expect(onSelectQuick).not.toHaveBeenCalled();
  ui.unmount();
});
it('restores preferred focus after closing palette and blocks a replaced default',async()=>{
  const onSelect=vi.fn(),onSelectQuick=vi.fn(),props={onSelect,onSelectQuick,onExit:vi.fn()};
  const state={providers:1,profiles:2,preferred:defaultItem};
  const ui=render(<MainMenu {...props} state={state}/>);
  await settle();ui.stdin.write('\x0b');await settle();ui.stdin.write('\x1b');await settle();
  expect(ui.lastFrame()).toContain('▶ Project default: Work → Codex');
  ui.rerender(<MainMenu {...props} state={{...state,preferred:{...defaultItem,ref:{...defaultItem.ref,profileId:'replacement'}}}}/>);
  await settle();ui.stdin.write('\r');await settle();
  expect(onSelectQuick).not.toHaveBeenCalled();expect(onSelect).not.toHaveBeenCalled();
  ui.unmount();
});
