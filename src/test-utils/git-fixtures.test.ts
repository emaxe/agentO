import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { addToGitExclude, findGitRoot } from '../config/git-exclude.js';
import { createIsolatedEnvironment } from './isolated-environment.js';
import { createSuiteTestEnvironment, mkdtempOutsideGit } from './git-fixtures.js';

describe('test fixtures inside a repository', () => {
  it('protects the enclosing repo and keeps real non-Git fixtures outside it', async () => {
    const outer = createIsolatedEnvironment();
    let suite: ReturnType<typeof createSuiteTestEnvironment> | undefined;
    let outside: string | undefined;
    try {
      const info = join(outer.project, '.git', 'info');
      const exclude = join(info, 'exclude');
      await mkdir(info, { recursive: true });
      await writeFile(exclude, '# outer fixture\n');
      const nested = join(outer.project, 'tmp');
      await mkdir(nested);
      process.env.TMPDIR = nested;
      process.env.TMP = nested;
      process.env.TEMP = nested;
      suite = createSuiteTestEnvironment();
      expect(findGitRoot(suite.project)).toBe(suite.root);
      expect(findGitRoot(tmpdir())).toBe(suite.root);
      expect(
        await addToGitExclude(suite.project, [join(suite.project, '.claude', 'settings.json')]),
      ).toEqual({
        added: ['/project/.claude/settings.json'],
      });
      expect(await readFile(exclude, 'utf8')).toBe('# outer fixture\n');
      const inherited = tmpdir();
      outside = await mkdtempOutsideGit('agento-nongit-');
      expect(findGitRoot(outside)).toBeNull();
      expect(tmpdir()).toBe(inherited);
      expect(await addToGitExclude(outside, [join(outside, 'settings.json')])).toEqual({
        added: [],
      });
    } finally {
      if (outside) await rm(outside, { recursive: true, force: true });
      suite?.dispose();
      outer.dispose();
    }
  });
});
