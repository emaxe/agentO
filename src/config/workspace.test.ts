import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { mkdtempOutsideGit } from '../test-utils/git-fixtures.js';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalWorkspace } from './workspace.js';

let root = '';

beforeEach(async () => {
  root = await mkdtempOutsideGit('agento-workspace-');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('canonicalWorkspace', () => {
  it('maps nested directories to the canonical git root', async () => {
    const repo = join(root, 'repo');
    const nested = join(repo, 'packages', 'app');
    await mkdir(join(repo, '.git'), { recursive: true });
    await mkdir(nested, { recursive: true });

    expect(canonicalWorkspace(nested)).toBe(await realpath(repo));
  });

  it('falls back to the canonical cwd outside git', async () => {
    const plain = join(root, 'plain', 'nested');
    await mkdir(plain, { recursive: true });

    expect(canonicalWorkspace(plain)).toBe(await realpath(plain));
  });

  it('canonicalizes symlinked paths', async () => {
    const repo = join(root, 'repo');
    const link = join(root, 'link');
    await mkdir(join(repo, '.git'), { recursive: true });
    await symlink(repo, link);

    expect(canonicalWorkspace(join(link, 'deep'))).toBe(await realpath(repo));
  });

  it('treats linked worktree roots (gitdir file) as separate canonical workspaces', async () => {
    const main = join(root, 'main');
    const worktree = join(root, 'worktree');
    await mkdir(join(main, '.git'), { recursive: true });
    await mkdir(worktree, { recursive: true });
    await writeFile(join(worktree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'wt')}\n`);

    expect(canonicalWorkspace(worktree)).toBe(await realpath(worktree));
    expect(canonicalWorkspace(join(worktree, 'src'))).toBe(await realpath(worktree));
    expect(canonicalWorkspace(main)).not.toBe(canonicalWorkspace(worktree));
  });
});
