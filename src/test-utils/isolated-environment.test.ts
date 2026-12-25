import {
  existsSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  symlinkSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertFixturePath, createIsolatedEnvironment } from './isolated-environment.js';

const importTime = {
  home: homedir(),
  codex: process.env.CODEX_HOME,
  hermes: process.env.HERMES_HOME,
};

describe('Vitest environment isolation', () => {
  it('has the suite fixture before imports and no inherited agent override', () => {
    const root = dirname(homedir());
    expect(basename(root)).toMatch(/^agento-test-/);
    expect(importTime).toEqual({ home: homedir(), codex: undefined, hermes: undefined });
    expect(process.env.HOME).toBe(homedir());
    expect(process.env.USERPROFILE).toBe(homedir());
    const paths = [
      process.env.XDG_CONFIG_HOME,
      process.env.XDG_DATA_HOME,
      process.env.XDG_CACHE_HOME,
      process.env.APPDATA,
      process.env.LOCALAPPDATA,
    ];
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) {
      expect(path).toBeDefined();
      assertFixturePath(root, path!);
      expect(existsSync(path!)).toBe(true);
    }
    expect(process.env.CODEX_HOME).toBeUndefined();
    expect(process.env.HERMES_HOME).toBeUndefined();
  });

  it('restores inherited values, including absent variables, and deletes only its own root', () => {
    const parent = createIsolatedEnvironment();
    try {
      process.env.CODEX_HOME = parent.codexHome;
      process.env.HERMES_HOME = parent.hermesHome;
      delete process.env.XDG_CACHE_HOME;
      writeFileSync(join(parent.codexHome, 'sentinel'), 'codex sentinel');
      writeFileSync(join(parent.hermesHome, 'sentinel'), 'hermes sentinel');
      const child = createIsolatedEnvironment();
      try {
        expect(homedir()).toBe(child.home);
        assertFixturePath(child.root, tmpdir());
        expect(process.env.CODEX_HOME).toBeUndefined();
        expect(process.env.HERMES_HOME).toBeUndefined();
        expect(process.env.XDG_CACHE_HOME).toBeDefined();
        expect(child.codexHome).not.toBe(child.hermesHome);
        expect(() => assertFixturePath(child.root, join(parent.codexHome, 'sentinel'))).toThrow(
          /escapes/,
        );
      } finally {
        child.dispose();
        child.dispose();
      }
      expect(existsSync(child.root)).toBe(false);
      expect(homedir()).toBe(parent.home);
      expect(process.env.CODEX_HOME).toBe(parent.codexHome);
      expect(process.env.HERMES_HOME).toBe(parent.hermesHome);
      expect(process.env.XDG_CACHE_HOME).toBeUndefined();
      expect(readdirSync(parent.codexHome)).toEqual(['sentinel']);
      expect(readdirSync(parent.hermesHome)).toEqual(['sentinel']);
      expect(readFileSync(join(parent.codexHome, 'sentinel'), 'utf8')).toBe('codex sentinel');
      expect(readFileSync(join(parent.hermesHome, 'sentinel'), 'utf8')).toBe('hermes sentinel');
    } finally {
      parent.dispose();
    }
  });

  it('asserts the nearest existing ancestor for a yet-unwritten path', () => {
    const fixture = createIsolatedEnvironment();
    try {
      const folder = join(fixture.home, 'config');
      mkdirSync(folder);
      expect(realpathSync(folder)).toBe(folder);
      expect(() => assertFixturePath(fixture.root, join(folder, 'new', 'file.json'))).not.toThrow();
      expect(() => assertFixturePath(fixture.root, join(fixture.root, '..', 'outside'))).toThrow(
        /escapes/,
      );
      const alias = join(fixture.home, 'alias');
      // The parent suite's temp directory is outside this nested fixture.
      symlinkSync(dirname(fixture.root), alias, 'junction');
      expect(() => assertFixturePath(fixture.root, join(alias, 'file.json'))).toThrow(/outside/);
    } finally {
      fixture.dispose();
    }
  });
});
