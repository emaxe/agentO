import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { delimiter, dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIsolatedEnvironment } from '../../test-utils/isolated-environment.js';
import { setEnvCI } from '../../platform/env.js';
import { redactSecretText } from '../../config/mask.js';

const cli = resolve('dist/bin/agento.js');
const key = 'STAGE1_FIXTURE_ONLY_08';
type Mode = 'child' | 'independent';
type Case = { agent: string; command: string; model: string; proxy: boolean; envOnly: boolean };
const cases: Case[] = [
  { agent: 'claude-code', command: 'claude', model: 'gpt-4', proxy: true, envOnly: false },
  { agent: 'qwen', command: 'qwen', model: 'gpt-6', proxy: true, envOnly: false },
  { agent: 'qwen', command: 'qwen', model: 'gpt-4', proxy: false, envOnly: false },
  { agent: 'copilot', command: 'copilot', model: 'gpt-4', proxy: false, envOnly: true },
];
let fixture: ReturnType<typeof createIsolatedEnvironment>;
let server: Server;
let upstream: string;
let bin: string;
let marker: string;
let fail = false;
let requests: Array<{
  path: string;
  auth: boolean;
  model: unknown;
  old: unknown;
  replacement: unknown;
}>;
const active = new Set<ReturnType<typeof spawn>>();
beforeEach(async () => {
  fixture = createIsolatedEnvironment();
  bin = join(fixture.root, 'bin');
  marker = join(fixture.root, 'observed.json');
  await mkdir(bin);
  // Always exercise an ESM ancestor, even when the runner's TMPDIR is outside
  // the checkout. Extensionless POSIX executables need their own CJS boundary.
  await writeFile(join(fixture.root, 'package.json'), '{"type":"module"}');
  await writeFile(join(bin, 'package.json'), '{"type":"commonjs"}');
  await mkdir(join(fixture.project, '.git', 'info'), { recursive: true });
  await writeFile(join(fixture.project, '.git', 'info', 'exclude'), '# fixture\n');
  fail = false;
  requests = [];
  server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push({
        path: req.url ?? '',
        auth: req.headers.authorization === 'Bearer ' + key,
        model: body.model,
        old: body.max_tokens,
        replacement: body.max_completion_tokens,
      });
      res.writeHead(fail ? 503 : 200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          fail
            ? { error: { message: 'fixture unavailable' } }
            : {
                id: 'chatcmpl-fixture',
                model: body.model,
                choices: [
                  {
                    message: { role: 'assistant', content: 'fixture reply' },
                    finish_reason: 'stop',
                  },
                ],
                usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
              },
        ),
      );
    } catch {
      res.writeHead(400);
      res.end('{}');
    }
  });
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('loopback unavailable');
  upstream = 'http://127.0.0.1:' + addr.port + '/v1';
});

afterEach(async () => {
  await Promise.allSettled(
    [...active].map(
      (proc) =>
        new Promise<void>((done) => {
          proc.once('close', () => done());
          proc.kill('SIGKILL');
        }),
    ),
  );
  active.clear();
  try {
    server?.closeAllConnections();
    if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
    if (upstream) await assertClosed(upstream);
  } finally {
    fixture.dispose();
  }
});

function run(args: string[], input = '') {
  const env = {
    ...process.env,
    SHELL: join(fixture.root, 'missing-shell'),
    FIXTURE_MARKER: marker,
  };
  setEnvCI(env, 'PATH', bin + delimiter + (process.env.PATH ?? ''), process.platform);
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const proc = spawn(process.execPath, [cli, ...args], {
      cwd: fixture.project,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    active.add(proc);
    let stdout = '',
      stderr = '',
      timedOut = false;
    proc.stdout.on('data', (chunk) => (stdout += chunk));
    proc.stderr.on('data', (chunk) => (stderr += chunk));
    proc.stdin.on('error', () => {});
    proc.stdin.end(input);
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill('SIGKILL');
    }, 10000);
    proc.once('error', (err) => {
      clearTimeout(timer);
      active.delete(proc);
      reject(err);
    });
    proc.once('close', (code) => {
      clearTimeout(timer);
      active.delete(proc);
      if (timedOut) reject(new Error('fixture CLI deadline'));
      else done({ code, stdout, stderr });
    });
  });
}

function diagnostic(result: { code: number | null; stdout: string; stderr: string }): string {
  return redactSecretText(
    'CLI exit ' + result.code + ': ' + result.stderr + '\n' + result.stdout,
    key,
  ).slice(0, 2000);
}

async function observedMarker(result: { code: number | null; stdout: string; stderr: string }) {
  expect(existsSync(marker), diagnostic(result)).toBe(true);
  return JSON.parse(await readFile(marker, 'utf8'));
}

async function ok(args: string[], input = '') {
  const result = await run(args, input);
  expect(result.code, args.slice(0, 2).join(' ') + ': ' + diagnostic(result)).toBe(0);
  expect(result.stdout + result.stderr).not.toContain(key);
  return result;
}
function cfgPath(c: Case) {
  return join(fixture.project, '.' + c.command, 'settings.json');
}

async function setup(c: Case) {
  await ok(
    [
      'provider',
      'add',
      '-n',
      'Fixture',
      '-t',
      'openai-compatible',
      '-u',
      upstream,
      '-M',
      c.model,
      '--api-key-stdin',
    ],
    key + '\n',
  );
  await ok(['profile', 'add', '-n', 'Work', '-m', 'Fixture:' + c.model]);
  const file = cfgPath(c);
  await mkdir(dirname(file), { recursive: true });
  const original = JSON.stringify({ fixtureOriginal: true, nested: { keep: 'yes' } });
  await writeFile(file, original);
  const script = join(fixture.root, 'fake-agent.cjs');
  const code = [
    'const fs=require("node:fs"),path=require("node:path");',
    'const command=' + JSON.stringify(c.command) + ';',
    'let base,model,token;',
    'if(command==="copilot"){base=process.env.COPILOT_PROVIDER_BASE_URL;model=process.env.COPILOT_MODEL;token=process.env.COPILOT_PROVIDER_API_KEY;}',
    'else {const cfg=JSON.parse(fs.readFileSync(path.join(process.cwd(),"."+command,"settings.json"),"utf8"));',
    'if(command==="claude"){base=cfg.env.ANTHROPIC_BASE_URL;model=cfg.env.ANTHROPIC_MODEL;token=process.env.AGENTO_ANTHROPIC_API_KEY;}',
    'else {const entry=cfg.modelProviders.openai[0];base=entry.baseUrl;model=entry.id;token=cfg.env[entry.envKey];}}',
    'if(new URL(base).hostname!=="127.0.0.1")process.exit(99);',
    'const endpoint=base.replace(/\\/$/,"")+(command==="claude"?"/v1/messages":"/chat/completions");',
    'const headers={"content-type":"application/json",...(command==="claude"?{"x-api-key":token}:{authorization:"Bearer "+token})};',
    'const body={model,messages:[{role:"user",content:"fixture"}],max_tokens:42};',
    '(async()=>{try{const res=await fetch(endpoint,{method:"POST",headers,body:JSON.stringify(body),signal:AbortSignal.timeout(3000)});',
    'const result=await res.json();fs.writeFileSync(process.env.FIXTURE_MARKER,JSON.stringify({pid:process.pid,base,status:res.status,translated:Array.isArray(result.content),model}));',
    'process.exit(res.ok?0:17);}catch{process.exit(70)}})();',
  ].join('\n');
  await writeFile(script, code);
  if (process.platform === 'win32')
    await writeFile(
      join(bin, c.command + '.cmd'),
      '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n',
    );
  else
    await writeFile(
      join(bin, c.command),
      '#!/usr/bin/env node\nrequire(' + JSON.stringify(script) + ');\n',
      { mode: 0o700 },
    );
  return { file, original };
}

async function noBackups() {
  const result = await ok(['restore', '--list']);
  expect(result.stdout).toContain('No active backups');
  const directory = join(fixture.home, '.agento', 'backups');
  async function list(dir: string): Promise<string[]> {
    if (!existsSync(dir)) return [];
    const entries = await readdir(dir, { withFileTypes: true });
    const files = await Promise.all(
      entries.map((e) => (e.isDirectory() ? list(join(dir, e.name)) : [e.name])),
    );
    return files.flat();
  }
  expect((await list(directory)).filter((f) => f.endsWith('.bak.json'))).toEqual([]);
}

async function assertClosed(base: string) {
  await expect(
    fetch(new URL('/health', base), { signal: AbortSignal.timeout(500) }),
  ).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
}

function launchArgs(c: Case, mode: Mode) {
  return ['launch', '-p', 'Work', '-a', c.agent, '-m', mode, '-s', 'project'];
}
async function checkLaunch(c: Case, mode: Mode) {
  const { file, original } = await setup(c);
  const config = join(fixture.home, '.agento', 'config.json');
  const before = await readFile(config);
  const exclude = join(fixture.project, '.git', 'info', 'exclude');
  const excludedBefore = await readFile(exclude);
  const dry = await ok([...launchArgs(c, mode), '--dry-run']);
  expect(dry.stdout.length).toBeGreaterThan(0);
  expect(await readFile(config)).toEqual(before);
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await readFile(exclude)).toEqual(excludedBefore);
  expect(existsSync(marker)).toBe(false);
  expect(requests).toHaveLength(0);
  await noBackups();

  const result = await ok(launchArgs(c, mode));
  const outcome = await observedMarker(result);
  expect(outcome.status).toBe(200);
  expect(outcome.model).toBe(c.model);
  expect(requests).toHaveLength(1);
  expect(requests[0].path).toBe('/v1/chat/completions');
  expect(requests[0].auth).toBe(true);
  if (c.command === 'qwen' && c.proxy) {
    expect(requests[0].replacement).toBe(42);
    expect(requests[0].old).toBeUndefined();
  } else if (c.command !== 'claude') expect(requests[0].old).toBe(42);
  if (c.command === 'claude') expect(outcome.translated).toBe(true);
  if (c.proxy) {
    expect(new URL(outcome.base).port).not.toBe(new URL(upstream).port);
    await assertClosed(outcome.base);
    if (mode === 'independent') expect(result.stderr).toContain('temporary proxy stops');
  } else expect(outcome.base).toBe(upstream);
  expect(() => process.kill(outcome.pid, 0)).toThrow();
  if (mode === 'independent' && !c.envOnly) {
    expect(JSON.parse(await readFile(file, 'utf8'))).not.toEqual(JSON.parse(original));
    expect((await ok(['restore', '--list'])).stdout).toContain(c.agent);
    await ok(['restore', '-a', c.agent, '-s', 'project']);
  }
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(JSON.parse(original));
  expect(await readFile(config)).toEqual(before);
  expect(existsSync(join(fixture.home, '.' + c.command, 'settings.json'))).toBe(false);
  await noBackups();
  console.log(
    'STAGE1_MATRIX',
    mode,
    c.agent,
    c.model,
    c.proxy ? 'proxy' : 'direct',
    'HTTP 200',
    c.envOnly ? 'unchanged' : mode === 'child' ? 'auto-restored' : 'manual-restored',
  );
}

describe('stage 1 built CLI matrix (real process and loopback HTTP)', () => {
  for (const mode of ['child', 'independent'] as const) {
    for (const c of cases)
      it(
        mode + ' ' + c.agent + ' ' + c.model + (c.proxy ? ' proxy' : ' direct'),
        () => checkLaunch(c, mode),
        30000,
      );
  }
  it('HTTP failure restores child state and permits a clean subsequent launch', async () => {
    const c = cases[0];
    const { file, original } = await setup(c);
    fail = true;
    const first = await run(launchArgs(c, 'child'));
    expect(first.code, diagnostic(first)).toBe(17);
    const bad = await observedMarker(first);
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(await readFile(file, 'utf8').then(JSON.parse)).toEqual(JSON.parse(original));
    await assertClosed(bad.base);
    expect(() => process.kill(bad.pid, 0)).toThrow();
    await noBackups();
    fail = false;
    const second = await ok(launchArgs(c, 'child'));
    const retry = await observedMarker(second);
    expect(retry.status).toBe(200);
    expect(requests).toHaveLength(2);
    expect(() => process.kill(retry.pid, 0)).toThrow();
    await assertClosed(retry.base);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(JSON.parse(original));
    await noBackups();
    console.log('STAGE1_FAULT', bad.status, '->', retry.status, 'automatic restore / retry');
  }, 30000);
});
