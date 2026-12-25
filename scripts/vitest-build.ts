import { createRequire } from 'node:module';
import type { TestProject } from 'vitest/node';
import { spawnCommandSync } from '../src/platform/spawn.js';
// Build steps shared with `npm run build`, so the direct Vitest path also leaves
// `dist/` free of output from deleted sources and keeps `agento` executable.
import { cleanDist, makeBinExecutable } from './build-helpers.mjs';

const require = createRequire(import.meta.url);

/** Build once before workers start, also for direct/filtered Vitest runs. */
export default function setup(project: TestProject): void {
  const build = () => {
    cleanDist();
    const result = spawnCommandSync(process.execPath, [require.resolve('typescript/bin/tsc')], {
      cwd: project.config.root,
      stdio: 'inherit',
      timeout: 120_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error('Vitest build failed: ' + (result.signal ?? result.status));
    }
    makeBinExecutable();
  };

  build();
  // Watch reruns may follow a source edit while dist still contains old JS.
  project.onTestsRerun(build);
}
