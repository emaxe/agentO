import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIsolatedEnvironment } from '../../test-utils/isolated-environment.js';

const cli = resolve('dist/bin/agento.js');
const marker = 'FIXTURE_SECRET_07_12345678';
let fixture: ReturnType<typeof createIsolatedEnvironment>;
beforeEach(() => {
  fixture = createIsolatedEnvironment();
});
afterEach(() => fixture.dispose());

function run(args: string[], input = '', extra: Record<string, string> = {}) {
  return new Promise<{ code: number | null; output: string }>((done, reject) => {
    const child = spawn(process.execPath, [cli, 'provider', ...args], {
      cwd: fixture.project,
      env: { ...process.env, ...extra },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '',
      expired = false;
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const timer = setTimeout(() => {
      expired = true;
      child.kill('SIGKILL');
    }, 6000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (expired) reject(new Error('CLI deadline'));
      else done({ code, output });
    });
  });
}
const add = (name: string) => ['add', '-n', name, '-t', 'openai-compatible', '-M', 'model'];
async function config() {
  return JSON.parse(await readFile(join(fixture.home, '.agento', 'config.json'), 'utf8'));
}
describe('built CLI key sources', () => {
  it('stdin and env keys save exact bytes excluding one CRLF, edit without source preserves key', async () => {
    const a = await run([...add('stdin'), '--api-key-stdin'], ' ' + marker + ' \r\n');
    expect(a.code).toBe(0);
    expect(a.output).not.toContain(marker);
    expect((await config()).providers[0].apiKey).toBe(' ' + marker + ' ');
    const b = await run(['edit', 'stdin', '-n', 'renamed']);
    expect(b.code).toBe(0);
    expect((await config()).providers[0].apiKey).toBe(' ' + marker + ' ');
    const c = await run(['edit', 'renamed', '--api-key-env', 'FIXTURE_ENV'], '', {
      FIXTURE_ENV: marker,
    });
    expect(c.code).toBe(0);
    expect(c.output).not.toContain(marker);
    expect((await config()).providers[0].apiKey).toBe(marker);
    const d = await run([...add('env'), '--api-key-env', 'FIXTURE_ENV'], '', {
      FIXTURE_ENV: marker + '-env',
    });
    expect(d.code).toBe(0);
    expect((await config()).providers[1].apiKey).toBe(marker + '-env');
    expect((await run(['list', '--json'])).output).not.toContain(marker);
    expect(existsSync(join(fixture.home, '.agento', 'ui-state.json'))).toBe(false);
  }, 20000);
  it('legacy -k remains and conflict or absent/invalid source does not write', async () => {
    const bads = [
      { args: [...add('none')], data: '' },
      { args: [...add('empty'), '--api-key-stdin'], data: '\r\n' },
      { args: [...add('multi'), '--api-key-stdin'], data: marker + '\nline\n' },
      { args: [...add('missing'), '--api-key-env', 'ABSENT_FIXTURE_VAR'], data: '' },
      { args: [...add('conflict'), '-k', marker, '--api-key-stdin'], data: 'ignored' },
      { args: [...add('invalid'), '--api-key-stdin'], data: marker + 'н\n' },
    ];
    for (const bad of bads) {
      const r = await run(bad.args, bad.data);
      expect(r.code).not.toBe(0);
      expect(r.output).not.toContain(marker);
    }
    expect(existsSync(join(fixture.home, '.agento', 'config.json'))).toBe(false);
    const valid = await run([...add('legacy'), '-k', marker]);
    expect(valid.code).toBe(0);
    expect((await config()).providers[0].apiKey).toBe(marker);
    expect(valid.output).not.toContain(marker);
  }, 25000);
  it('redacts a key echoed by loopback provider errors before output and never saves a rejected provider', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: marker }));
    });
    try {
      await new Promise<void>((done, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', done);
      });
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('no address');
      const r = await run(
        [
          'add',
          '-n',
          'echo',
          '-t',
          'openai-compatible',
          '--api-key-stdin',
          '-u',
          'http://127.0.0.1:' + addr.port + '/v1',
          '--fetch-models',
        ],
        marker + '\n',
      );
      expect(r.code).not.toBe(0);
      expect(r.output).toContain('401');
      expect(r.output).not.toContain(marker);
      expect(existsSync(join(fixture.home, '.agento', 'config.json'))).toBe(false);
    } finally {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((done) => server.close(() => done()));
    }
  }, 15000);
});
