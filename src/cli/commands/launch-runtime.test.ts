import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { delimiter, dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIsolatedEnvironment } from '../../test-utils/isolated-environment.js';
import { setEnvCI } from '../../platform/env.js';
import { redactSecretText } from '../../config/mask.js';

const cli = resolve('dist/bin/agento.js');
let fixture: ReturnType<typeof createIsolatedEnvironment>;
let server: Server;
let upstream: string;
let hits: number;
let bin: string;
let marker: string;

beforeEach(async () => {
  fixture = createIsolatedEnvironment();
  bin = join(fixture.root, 'bin');
  marker = join(fixture.root, 'agent-result.json');
  await mkdir(bin);
  // Always exercise an ESM ancestor, even when the runner's TMPDIR is outside
  // the checkout. Extensionless POSIX executables need their own CJS boundary.
  await writeFile(join(fixture.root, 'package.json'), '{"type":"module"}');
  await writeFile(join(bin, 'package.json'), '{"type":"commonjs"}');
  hits = 0;
  server = createServer((_req, res) => {
    hits++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address');
  upstream = 'http://127.0.0.1:' + address.port;
  const providerId = '00000000-0000-0000-0000-000000000001';
  await mkdir(join(fixture.home, '.agento'));
  await writeFile(
    join(fixture.home, '.agento', 'config.json'),
    JSON.stringify({
      providers: [
        {
          id: providerId,
          name: 'fixture',
          type: 'openai-compatible',
          apiKey: 'fixture-only',
          baseUrl: upstream + '/v1',
          models: [{ name: 'gpt-6', capabilities: { image: false, video: false, audio: false } }],
        },
      ],
      profiles: [
        {
          id: '00000000-0000-0000-0000-000000000002',
          name: 'test',
          models: [{ providerId, model: 'gpt-6' }],
        },
      ],
      settings: {
        defaultLaunchMode: 'child',
        defaultConfigScope: 'global',
        mergeAgentConfigs: true,
      },
    }),
  );
});

afterEach(async () => {
  server?.closeAllConnections();
  if (server?.listening) await new Promise<void>((done) => server.close(() => done()));
  fixture.dispose();
});

async function fakeClaude() {
  const script = join(fixture.root, 'fake-claude.cjs');
  await writeFile(
    script,
    [
      'const fs=require("node:fs"),os=require("node:os"),path=require("node:path");',
      'const settings=JSON.parse(fs.readFileSync(path.join(os.homedir(),".claude","settings.json"),"utf8"));',
      'const url=settings.env.ANTHROPIC_BASE_URL;if(new URL(url).hostname!=="127.0.0.1")process.exit(99);',
      'fs.writeFileSync(process.env.FIXTURE_MARKER,JSON.stringify({url,pid:process.pid}));',
      '(async()=>{try {const res=await fetch(url.replace(/\\/$/,"")+"/v1/models",{signal:AbortSignal.timeout(900)});',
      'fs.writeFileSync(process.env.FIXTURE_MARKER,JSON.stringify({url,pid:process.pid,status:res.status}));',
      'if(process.env.FIXTURE_WAIT && res.status===200){setTimeout(()=>process.exit(72),5000);return;} process.exit(res.status===200 ? Number(process.env.FIXTURE_EXIT||0):71);',
      '}catch{process.exit(70)}})();',
    ].join('\n'),
  );
  if (process.platform === 'win32') {
    await writeFile(
      join(bin, 'claude.cmd'),
      '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n',
    );
  } else {
    await writeFile(
      join(bin, 'claude'),
      '#!/usr/bin/env node\nrequire(' + JSON.stringify(script) + ');\n',
      { mode: 0o700 },
    );
  }
}

/**
 * PATH for the spawned CLI: the fixture's fake binaries, the running Node's own
 * directory (fake agents start with `#!/usr/bin/env node`), and the POSIX system
 * directories. The host PATH is deliberately excluded: a real agent installed in
 * e.g. `~/.local/bin` would be found by `execvp` once the fixture's broken-shebang
 * script fails with ENOENT, silently replacing the ENOENT the test asserts on.
 */
function fixturePath(): string {
  const dirs = [bin, dirname(process.execPath), '/usr/bin', '/bin'];
  return [...new Set(dirs)].join(delimiter);
}

function run(args: string[], extra: Record<string, string> = {}, interrupt = false) {
  const env = {
    ...process.env,
    ...extra,
    SHELL: join(fixture.root, 'missing-shell'),
    FIXTURE_MARKER: marker,
  };
  setEnvCI(env, 'PATH', fixturePath(), process.platform);
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(
    (resolvePromise, reject) => {
      const child = spawn(process.execPath, [cli, ...args], {
        cwd: fixture.project,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '',
        stderr = '';
      child.stdout.on('data', (data) => {
        stdout += data;
      });
      child.stderr.on('data', (data) => {
        stderr += data;
      });
      let timedOut = false;
      let sent = false;
      const interval = interrupt
        ? setInterval(() => {
            if (sent) return;
            void readFile(marker, 'utf8')
              .then((raw) => {
                if (!sent && JSON.parse(raw).status === 200) {
                  sent = true;
                  child.kill('SIGTERM');
                }
              })
              .catch(() => {});
          }, 40)
        : undefined;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, 8000);
      const clear = () => {
        clearTimeout(timer);
        clearInterval(interval);
      };
      child.once('error', (err) => {
        clear();
        reject(err);
      });
      child.once('close', (code) => {
        clear();
        if (timedOut) reject(new Error('CLI deadline'));
        else resolvePromise({ code, stdout, stderr });
      });
    },
  );
}

function diagnostic(result: { code: number | null; stdout: string; stderr: string }): string {
  return redactSecretText(
    'CLI exit ' + result.code + ': ' + result.stderr + '\n' + result.stdout,
    'fixture-only',
  ).slice(0, 2000);
}

async function observedMarker(result: { code: number | null; stdout: string; stderr: string }) {
  expect(existsSync(marker), diagnostic(result)).toBe(true);
  return JSON.parse(await readFile(marker, 'utf8'));
}

describe('built independent CLI uses real loopback proxy', () => {
  it('agent gets HTTP 200 before exiting, preserves exit 7 and leaves manual restore', async () => {
    await fakeClaude();
    const result = await run(
      ['launch', '-p', 'test', '-a', 'claude-code', '-m', 'independent', '-s', 'global'],
      { FIXTURE_EXIT: '7' },
    );
    expect(result.code, diagnostic(result)).toBe(7);
    const observed = await observedMarker(result);
    expect(observed.status).toBe(200);
    expect(hits).toBe(1);
    await expect(
      fetch(observed.url + '/health', { signal: AbortSignal.timeout(500) }),
    ).rejects.toThrow();
    const config = join(fixture.home, '.claude', 'settings.json');
    expect(existsSync(config)).toBe(true);
    expect((await run(['restore', '-a', 'claude-code', '-s', 'global'])).code).toBe(0);
    expect(existsSync(config)).toBe(false);
  }, 15_000);
  it('child restores config and closes proxy after HTTP 200', async () => {
    await fakeClaude();
    const result = await run([
      'launch',
      '-p',
      'test',
      '-a',
      'claude-code',
      '-m',
      'child',
      '-s',
      'global',
    ]);
    expect(result.code, diagnostic(result)).toBe(0);
    const observed = await observedMarker(result);
    expect(observed.status).toBe(200);
    expect(hits).toBe(1);
    expect(existsSync(join(fixture.home, '.claude', 'settings.json'))).toBe(false);
    expect(
      existsSync(join(fixture.home, '.agento', 'backups', 'claude-code', 'global.bak.json')),
    ).toBe(false);
    await expect(
      fetch(observed.url + '/health', { signal: AbortSignal.timeout(500) }),
    ).rejects.toThrow();
  }, 15_000);

  it.skipIf(process.platform === 'win32')(
    'failed independent spawn ENOENT rolls back prepared files',
    async () => {
      await writeFile(join(bin, 'claude'), '#!/agento-nonexistent-interpreter\n', { mode: 0o700 });
      const result = await run([
        'launch',
        '-p',
        'test',
        '-a',
        'claude-code',
        '-m',
        'independent',
        '-s',
        'global',
      ]);
      expect(result.code, diagnostic(result)).toBe(127);
      expect(existsSync(join(fixture.home, '.claude', 'settings.json'))).toBe(false);
      expect(
        existsSync(join(fixture.home, '.agento', 'backups', 'claude-code', 'global.bak.json')),
      ).toBe(false);
    },
    15_000,
  );

  it.skipIf(process.platform === 'win32')(
    'independent forwards SIGTERM and closes proxy but keeps backup',
    async () => {
      await fakeClaude();
      const result = await run(
        ['launch', '-p', 'test', '-a', 'claude-code', '-m', 'independent', '-s', 'global'],
        { FIXTURE_WAIT: '1' },
        true,
      );
      expect(result.code, diagnostic(result)).toBe(1);
      const observed = await observedMarker(result);
      expect(observed.status).toBe(200);
      expect(() => process.kill(observed.pid, 0)).toThrow();
      await expect(
        fetch(observed.url + '/health', { signal: AbortSignal.timeout(500) }),
      ).rejects.toThrow();
      expect(existsSync(join(fixture.home, '.claude', 'settings.json'))).toBe(true);
      expect((await run(['restore', '-a', 'claude-code', '-s', 'global'])).code).toBe(0);
      expect(existsSync(join(fixture.home, '.claude', 'settings.json'))).toBe(false);
    },
    15_000,
  );
});
