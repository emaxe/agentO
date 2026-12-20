/**
 * CLI command: `agento agy`
 *
 * Native Google Antigravity CLI route: uses agy's existing Google sign-in and
 * settings, requires no AgentO API profile, and never reads/writes auth files.
 */
import { Command } from 'commander';
import {
  agyCatalogFailureMessage,
  formatAgyModel,
  readAgyModels,
} from '../../antigravity/catalog.js';
import { runAntigravitySession, validateAgyModelId } from '../../antigravity/launcher.js';

export function createAgyCommand(): Command {
  return new Command('agy')
    .description('Launch Google Antigravity CLI (agy) with native Google sign-in')
    .option('--model <id>', 'Model ID for this agy session (refer to `agy models`)')
    .option('--list-models', 'List models reported by `agy models` (read-only) and exit')
    .action(async (opts: { model?: string; listModels?: boolean }) => {
      try {
        if (opts.listModels) {
          if (opts.model !== undefined) {
            console.error('Error: Use --list-models without --model.');
            process.exitCode = 1;
            return;
          }
          const result = await readAgyModels();
          if (!result.ok) {
            console.error(agyCatalogFailureMessage(result.reason));
            process.exitCode = 1;
            return;
          }
          console.log('Agent default');
          for (const model of result.models) {
            console.log(formatAgyModel(model));
          }
          if (result.models.length === 0) {
            console.log('No models reported by `agy models`; use --model <id> or omit --model.');
          }
          process.exitCode = 0;
          return;
        }

        const model = opts.model !== undefined ? validateAgyModelId(opts.model) : undefined;
        const result = await runAntigravitySession(model);
        if (result.missing) {
          console.error(agyCatalogFailureMessage('not-installed'));
        }
        process.exitCode = result.exitCode;
      } catch (err) {
        console.error('Error:', err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
