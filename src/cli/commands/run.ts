import { Command } from 'commander';
import { createInterface } from 'node:readline/promises';
import { readConfig } from '../../config/store.js';
import { getWorkspaceEntry, normalizePinName, readUiState, writeLastLaunch } from '../../config/ui-state.js';
import { canonicalWorkspace } from '../../config/workspace.js';
import { resolveLaunchReference } from '../../tui/quick-launch.js';
import { describeLaunchReview, describePreviewLines } from '../../launcher/preview.js';
import { launchChild } from '../../launcher/child.js';
import { launchIndependent, executeIndependent } from '../../launcher/independent.js';
import { describeLocalError } from '../../config/errors.js';

export function createRunCommand(): Command {
  return new Command('run').description('Launch a named workspace pin after review')
    .argument('[name]').option('--list', 'List named launches in this workspace')
    .action(async (name: string | undefined, opts: { list?: boolean }) => {
      let secrets: string[] = [];
      try {
        if (Boolean(name) === Boolean(opts.list)) throw new Error('Specify a launch name or --list, not both.');
        const cwd = process.cwd();
        const config = await readConfig();
        secrets = config.providers.map(provider => provider.apiKey);
        const entry = getWorkspaceEntry(await readUiState(), canonicalWorkspace(cwd));
        const named = (entry?.pins ?? []).filter(pin => pin.name);
        if (opts.list) {
          if (!named.length) console.log('No named launches. Pin and name a launch in the TUI.');
          for (const pin of named) {
            const resolved = resolveLaunchReference(config, pin);
            console.log(pin.name + ': ' + (resolved.ok ? [resolved.launch.profileName, resolved.launch.agentLabel, resolved.launch.model].join(' · ') : 'Unavailable — ' + resolved.reason));
          }
          return;
        }
        const matches = named.filter(pin => pin.name === normalizePinName(name ?? ''));
        if (matches.length !== 1) throw new Error('Unknown or ambiguous launch name. Use agento run --list.');
        const pin = matches[0]!;
        const resolved = resolveLaunchReference(config, pin);
        if (!resolved.ok) throw new Error(resolved.reason);
        const { agent, profile } = resolved.launch;
        const options = { adapter: agent.adapter, profile, providers: config.providers, scope: pin.scope, cwd, mode: pin.mode, command: agent.command, args: agent.args };
        const review = await describeLaunchReview(options, config.settings.mergeAgentConfigs);
        if (review.preview.conflict) throw new Error(review.preview.conflict);
        if (review.fingerprint !== entry?.confirmed?.fingerprint) {
          if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Review required. Run this command in an interactive terminal.');
          for (const line of describePreviewLines(review.preview)) console.log(line);
          for (const warning of review.preview.warnings) console.warn(warning);
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          try {
            if ((await rl.question('Launch? [y/N] ')).trim().toLowerCase() !== 'y') return;
          } finally { rl.close(); }
        }
        const launchOptions = { ...options, confirmation: { fingerprint: review.fingerprint, mode: pin.mode } };
        const code = pin.mode === 'child' ? await launchChild(launchOptions)
          : await executeIndependent(await launchIndependent(launchOptions), cwd);
        if (code === 0) await writeLastLaunch(pin, review.fingerprint, { cwd }).catch(() => {});
        process.exitCode = code;
      } catch (error) {
        console.error('Error:', describeLocalError(error, secrets));
        process.exitCode = 1;
      }
    });
}
