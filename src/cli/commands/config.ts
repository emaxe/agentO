/**
 * CLI command: `agento config`
 *
 * `path` prints the files AgentO reads and writes. Useful in scripts and when
 * reporting a problem without hunting through the home directory.
 */
import { createInterface } from 'node:readline/promises';
import { readKeyInput } from '../provider-key.js';
import { readPortableFile, describeImportEndpoint, planPortableImport, materializeImport, applyPortableImport, type ImportBinding } from '../../config/portable-import.js';
import { exportPortableConfig } from '../../config/portable-config.js';
import { readConfig } from '../../config/store.js';
import { Command } from 'commander';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function createConfigCommand(): Command {
  const cmd = new Command('config').description('Inspect and transfer AgentO configuration (without secrets)');

  cmd
    .command('path')
    .description('Print config, UI state and backup paths')
    .option('--json', 'Output JSON')
    .action((opts: { json?: boolean }) => {
      const dir = join(homedir(), '.agento');
      const paths = {
        config: join(dir, 'config.json'),
        uiState: join(dir, 'ui-state.json'),
        backups: join(dir, 'backups'),
      };
      if (opts.json) {
        console.log(JSON.stringify(paths, null, 2));
      } else {
        console.log(`config:  ${paths.config}`);
        console.log(`uiState: ${paths.uiState}`);
        console.log(`backups: ${paths.backups}`);
      }
      process.exitCode = 0;
    });

  cmd.command('export').description('Write one versioned JSON document without secrets to stdout')
    .action(async () => {
      try {
        const { document,warnings } = exportPortableConfig(await readConfig());
        for (const warning of warnings) console.error('Warning: '+warning);
        console.log(JSON.stringify(document,null,2));
        process.exitCode = 0;
      } catch {
        console.error('Export failed: invalid configuration or unsafe public fields. No document written.');
        process.exitCode = 1;
      }
    });
  cmd.command('import').description('Review and atomically merge a portable config')
    .argument('<file>').option('--dry-run','Preview without prompts, network or writes')
    .action(async (path:string,opts:{dryRun?:boolean}) => {
      try {
        const {document,fingerprint}=await readPortableFile(path);
        const current=await readConfig();
        const plan=planPortableImport(document,current);
        // A local secret can also occur inside a user-provided label/model name.
        const safe = (value:string) => current.providers.some(p=>p.apiKey && value.includes(p.apiKey)) ? '[hidden sensitive field]' : value;
        const printDestination = (p:typeof plan.providers[number], url?:string) => {
          console.log(safe(`Provider: ${p.name} · ${p.type} · API mode: ${p.apiModes} · ${url ? describeImportEndpoint(url,true) : p.destination} · ${p.needsKey?'new key required':'reuse local key only for matching endpoint'}`));
        };
        for (const p of plan.providers) {
          printDestination(p);
          for (const change of p.changes) console.log(safe('  Model: '+change));
        }
        for (const p of plan.profiles) {
          console.log(safe(`Profile: ${p.name} · ${p.existing?'existing':'new'}`));
          for (const change of p.changes) console.log(safe('  '+change));
        }
        console.log(plan.applySettings ? `Apply settings: ${document.settings.defaultLaunchMode}, ${document.settings.defaultConfigScope}, merge=${document.settings.mergeAgentConfigs}` : 'Keep existing local settings.');
        if (opts.dryRun) { console.log('Dry run: no changes.'); return; }
        if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Import requires interactive confirmation and credentials.');
        const bindings=new Map<string,ImportBinding>();
        const question=async (prompt:string) => {
          const rl=createInterface({input:process.stdin,output:process.stderr});
          try { return await rl.question(prompt); } finally { rl.close(); }
        };
        for (const p of plan.providers) {
          const binding:ImportBinding={};
          if (p.needsUrl) binding.url=(await readKeyInput(true,process.stdin,process.stderr,'Enter endpoint URL (hidden; no embedded credentials): ')).trim();
          printDestination(p,binding.url);
          if (p.needsKey) {
            if ((await question('Bind a new key to this endpoint? [y/N] ')).trim().toLowerCase()!=='y') {
              console.log('Cancelled. No changes.'); return;
            }
            console.error('Enter key for the endpoint above (never exported).');
            binding.key=await readKeyInput(true);
          }
          bindings.set(p.id,binding);
        }
        const next=materializeImport(plan,current,bindings);
        if (JSON.stringify(next)===JSON.stringify(current)) { console.log('Already up to date.'); return; }
        for (const p of plan.providers) printDestination(p,bindings.get(p.id)?.url);
        if ((await question('Apply this import? [y/N] ')).trim().toLowerCase()!=='y') { console.log('Cancelled. No changes.'); return; }
        const changed=await applyPortableImport(path,fingerprint,plan,bindings);
        console.log(changed?'Imported configuration.':'Already up to date.');
      } catch (error) {
        // Never echo untrusted JSON, endpoint or key values from validation/IO errors.
        const message=error instanceof Error && /^(?:Import |Invalid |Unsupported |Duplicate |Unknown imported |Profile identity |Provider identity |Provider endpoint |Unrecognized |Manual endpoints |Custom endpoint |Enter a valid |Endpoint must |Missing API key|Local config changed|API key input cancelled)/.test(error.message)
          ? error.message : 'Import failed. No configuration applied.';
        console.error(message);process.exitCode=1;
      }
    });
  return cmd;
}
