/**
 * CLI command: `agento doctor`
 *
 * One screen with the facts needed to triage a setup problem: versions, config
 * readability and location, active backups, and which agents are installed.
 * Read-only — it never fixes anything.
 */
import { describeLocalError } from '../../config/errors.js';
import { modelCatalogWarnings } from '../../config/model-catalog.js';
import { createInterface } from 'node:readline/promises';
import { inspectCompatibility, liveCompatibility, LIVE_LIMIT } from './compatibility-doctor.js';
import { describePreviewLines } from '../../launcher/preview.js';
import { Command } from 'commander';
import { access, constants } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../../config/store.js';
import { readUiState } from '../../config/ui-state.js';
import { VERSION } from '../../config/version.js';
import { backupExists } from '../../config/store.js';
import { getAgentInstaller, listAgents } from '../../agents/registry.js';

interface DoctorReport {
  version: string;
  node: string;
  platform: string;
  arch: string;
  configDir: string;
  configDirExists: boolean;
  configWritable: boolean;
  configPath: string;
  uiStatePath: string;
  configOk: boolean;
  configError?: string;
  providers: number;
  profiles: number;
  lastLaunch?: string;
  activeBackups: Array<{ agentId: string; scope: string }>;
  installedAgents: Array<{ id: string; installed: boolean; version?: string }>;
}

async function collect(): Promise<DoctorReport> {
  const configDir = join(homedir(), '.agento');
  const configPath = join(configDir, 'config.json');
  const uiStatePath = join(configDir, 'ui-state.json');

  let configOk = true;
  let configError: string | undefined;
  let providers = 0;
  let profiles = 0;
  try {
    const config = await readConfig();
    providers = config.providers.length;
    profiles = config.profiles.length;
    for (const profile of config.profiles) {
      for (const warning of modelCatalogWarnings(profile.models, config.providers)) console.warn(`Warning: ${warning}`);
    }
  } catch (err) {
    configOk = false;
    configError = describeLocalError(err);
  }

  const ui = await readUiState();
  const last = ui.lastLaunch;

  const cwd = process.cwd();
  const activeBackups: Array<{ agentId: string; scope: string }> = [];
  for (const agent of listAgents({ dev: true })) {
    for (const scope of ['global', 'project'] as const) {
      if (backupExists(agent.id, scope, cwd)) {
        activeBackups.push({ agentId: agent.id, scope });
      }
    }
  }

  const installedAgents = await Promise.all(
    listAgents({ dev: true }).map(async (agent) => {
      const installer = getAgentInstaller(agent.id, { dev: true });
      if (!installer) return { id: agent.id, installed: false };
      try {
        const result = await installer.checkInstalled();
        return {
          id: agent.id,
          installed: result.installed,
          ...(result.version ? { version: result.version } : {}),
        };
      } catch {
        return { id: agent.id, installed: false };
      }
    }),
  );

  let configWritable = false;
  try {
    await access(configDir, constants.W_OK);
    configWritable = true;
  } catch {
    configWritable = false;
  }

  return {
    version: VERSION,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    configDir,
    configDirExists: existsSync(configDir),
    configWritable,
    configPath,
    uiStatePath,
    configOk,
    ...(configError ? { configError } : {}),
    providers,
    profiles,
    ...(last
      ? { lastLaunch: `${last.profileId} → ${last.agentId} (${last.mode}, ${last.scope})` }
      : {}),
    activeBackups,
    installedAgents,
  };
}

export function createDoctorCommand(): Command {
  return new Command('doctor')
    .description('Print diagnostics for AgentO and installed agents')
    .option('--json', 'Output JSON')
    .option('--profile <name>', 'Inspect a profile without launching')
    .option('--agent <id>', 'Agent for profile compatibility')
    .option('--live', 'Opt-in network checks; may incur charges')
    .action(async (opts: { json?: boolean; profile?: string; agent?: string; live?: boolean }) => {
      let secrets: string[] = [];
      try {
        if (opts.profile || opts.agent || opts.live) {
          if (!opts.profile || !opts.agent) throw new Error('Specify both --profile and --agent.');
          const selection = await inspectCompatibility(opts.profile, opts.agent);
          secrets = selection.secrets;
          let checks;
          if (opts.live) {
            if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Live diagnostics require interactive confirmation. No request sent.');
            console.error(`Provider: ${selection.preview.providerName} · Model: ${selection.preview.model}. Up to ${LIVE_LIMIT} requests (catalog, response, stream, tools); may incur charges. Ctrl+C cancels.`);
            const rl = createInterface({ input: process.stdin, output: process.stderr });
            try { if ((await rl.question('Send requests? [y/N] ')).trim().toLowerCase() !== 'y') return; }
            finally { rl.close(); }
            const controller = new AbortController();
            const cancel = () => controller.abort();
            process.once('SIGINT', cancel);
            try { checks = await liveCompatibility(selection, controller.signal); }
            finally { process.removeListener('SIGINT', cancel); }
          }
          if (opts.json) console.log(JSON.stringify({ preview: selection.preview, ...(checks ? { checks } : {}) }, null, 2));
          else {
            for (const line of describePreviewLines(selection.preview)) console.log(line);
            for (const warning of selection.preview.warnings) console.warn(warning);
            for (const check of checks ?? []) console.log(`${check.check}: ${check.status} — ${check.detail}`);
          }
          process.exitCode = selection.preview.conflict || checks?.some(check => check.status === 'unavailable') ? 1 : 0;
          return;
        }
        const report = await collect();
        if (opts.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(
            `AgentO ${report.version} (Node ${report.node}, ${report.platform} ${report.arch})`,
          );
          console.log(
            `  config dir: ${report.configDir} (${report.configDirExists ? 'exists' : 'missing'}, ${report.configWritable ? 'writable' : 'not writable'})`,
          );
          console.log(`  config:     ${report.configPath}`);
          console.log(`  ui state:   ${report.uiStatePath}`);
          console.log(`  config ok:  ${report.configOk ? 'yes' : `no — ${report.configError}`}`);
          console.log(`  providers:  ${report.providers}`);
          console.log(`  profiles:   ${report.profiles}`);
          if (report.lastLaunch) console.log(`  last launch: ${report.lastLaunch}`);
          console.log(
            `  active backups (cwd): ${
              report.activeBackups.length > 0
                ? report.activeBackups.map((entry) => `${entry.agentId}[${entry.scope}]`).join(', ')
                : 'none'
            }`,
          );
          const installed = report.installedAgents
            .filter((agent) => agent.installed)
            .map((agent) => `${agent.id}${agent.version ? ` v${agent.version}` : ''}`);
          console.log(
            `  installed agents: ${installed.length > 0 ? installed.join(', ') : 'none detected'}`,
          );
        }
        process.exitCode = report.configOk ? 0 : 1;
        return;
      } catch (err) {
        console.error('Error:', describeLocalError(err, secrets));
        process.exit(1);
      }
    });
}
