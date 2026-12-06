import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runShell } from '../src/runtime/sandbox.js';
import { LOCAL_TOOLS } from '../src/runtime/tools.js';
import { createWorkspace } from '../src/runtime/workspace.js';

const TEST_FILE = `import test from 'node:test';\nimport assert from 'node:assert';\nimport { add } from '../src/add.mjs';\ntest('adds', () => assert.equal(add(2, 3), 5));\n`;

let root: string;
beforeEach(() => {
  root = createWorkspace([
    { path: 'src/add.mjs', content: 'export const add = (a, b) => a + b;\n' },
    { path: 'test/add.test.mjs', content: TEST_FILE },
  ]);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe.runIf(process.platform === 'darwin')('shell sandbox', () => {
  it('runs node and its test runner inside the workspace', async () => {
    expect((await runShell('node -e "console.log(6*7)"', root)).output.trim()).toBe('42');
    const res = await runShell('node --test', root);
    expect(res.exitCode, res.output).toBe(0);
  });

  it('allows writes in the workspace and blocks them elsewhere', async () => {
    expect((await runShell('echo hi > made.txt', root)).exitCode).toBe(0);
    expect(existsSync(path.join(root, 'made.txt'))).toBe(true);
    const escape = path.join(tmpdir(), `factory-escape-${process.pid}`);
    const res = await runShell(`echo hi > ${escape}`, root);
    expect(res.exitCode).not.toBe(0);
    expect(existsSync(escape)).toBe(false);
  });

  it('blocks reading the home directory, other temp workspaces and the network', async () => {
    // A file of our own in the home directory, so the test never passes just because nothing was there to read.
    const probe = path.join(homedir(), `.factory-sandbox-probe-${process.pid}`);
    const sibling = createWorkspace([{ path: 'secret.txt', content: 'other case' }]);
    writeFileSync(probe, 'home secret');
    try {
      const home = await runShell(`cat ${probe}`, root);
      expect(home.exitCode, home.output).not.toBe(0);
      expect(home.output).not.toContain('home secret');
      const other = await runShell(`cat ${path.join(sibling, 'secret.txt')}`, root);
      expect(other.exitCode, other.output).not.toBe(0);
      expect(other.output).not.toContain('other case');
    } finally {
      rmSync(probe, { force: true });
      rmSync(sibling, { recursive: true, force: true });
    }
    // Loopback, so this fails because of the sandbox and not because the machine is offline.
    const server = createServer((_req, res) => res.end('reachable'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address() as AddressInfo;
      const net = await runShell(`curl -s -m 5 http://127.0.0.1:${port}/`, root);
      expect(net.output).not.toContain('reachable');
      expect(net.exitCode).not.toBe(0);
    } finally {
      server.close();
    }
  });

  it('blocks the preferences daemon, signals to other processes and writes to .git', async () => {
    const prefs = await runShell('defaults read -g AppleLocale', root);
    expect(prefs.exitCode, prefs.output).not.toBe(0);
    const signal = await runShell(`kill -0 ${process.pid}`, root);
    expect(signal.exitCode, signal.output).not.toBe(0);
    mkdirSync(path.join(root, '.git/hooks'), { recursive: true });
    const hook = await runShell('echo "#!/bin/sh" > .git/hooks/pre-commit', root);
    expect(hook.exitCode).not.toBe(0);
    expect(existsSync(path.join(root, '.git/hooks/pre-commit'))).toBe(false);
  });

  it('cannot read the environment of the process that started it', async () => {
    process.env.FACTORY_PROBE_SECRET = 'leak-12345';
    try {
      // The usual route to another process's environment: sysctl KERN_PROCARGS2 on its pid.
      const py = [
        'import ctypes, sys',
        'libc = ctypes.CDLL(None)',
        `mib = (ctypes.c_int * 3)(1, 49, ${process.pid})`,
        'size = ctypes.c_size_t(1 << 20)',
        'buf = ctypes.create_string_buffer(size.value)',
        'rc = libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0)',
        "print('rc', rc, 'leaked', b'FACTORY_PROBE_SECRET' in buf.raw)",
      ].join('\n');
      writeFileSync(path.join(root, 'probe.py'), py);
      const res = await runShell('/usr/bin/python3 probe.py; ps eww -p ' + process.pid, root);
      expect(res.output).not.toContain('leaked True');
      expect(res.output).not.toContain('leak-12345');
    } finally {
      delete process.env.FACTORY_PROBE_SECRET;
    }
  });

  it('cannot move the workspace to get at its .git', async () => {
    mkdirSync(path.join(root, '.git/hooks'), { recursive: true });
    const res = await runShell('W="$PWD"; mv "$W" "$TMPDIR/moved" && echo x > "$TMPDIR/moved/.git/hooks/pre-commit"; mv "$TMPDIR/moved" "$W" 2>/dev/null; true', root);
    expect(existsSync(root), res.output).toBe(true);
    expect(existsSync(path.join(root, '.git/hooks/pre-commit'))).toBe(false);
    // Ordinary work inside the workspace still goes through.
    expect((await runShell('mkdir -p src && echo ok > src/a.txt && cat src/a.txt', root)).output).toContain('ok');
  });

  it('returns when the command returns, and kills what it left running', async () => {
    const started = Date.now();
    const res = await runShell('sleep 30 & echo started', root, 10_000);
    expect(res.output).toContain('started');
    expect(res.exitCode).toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
    const slow = await runShell('sleep 30', root, 500);
    expect(slow.exitCode).toBe(124);
    expect(slow.output).toContain('timed out');
  });

  it('gives commands a bare environment', async () => {
    process.env.FACTORY_TEST_SECRET = 'leak';
    try {
      expect((await runShell('env', root)).output).not.toContain('FACTORY_TEST_SECRET');
    } finally {
      delete process.env.FACTORY_TEST_SECRET;
    }
  });
});

describe.runIf(process.platform !== 'darwin' && process.env.FACTORY_UNSANDBOXED_BASH !== '1')('without a sandbox', () => {
  it('refuses to run model-written code', async () => {
    await expect(runShell('echo hi', root)).rejects.toThrow(/no sandbox/);
  });
});

describe('local tools', () => {
  it('reads, edits, globs and greps inside the workspace only', async () => {
    const t = LOCAL_TOOLS;
    expect(await t.Read!.run({ file_path: 'src/add.mjs' }, root)).toContain('1\texport const add');
    await t.Edit!.run({ file_path: 'src/add.mjs', old_string: 'a + b', new_string: 'b + a' }, root);
    expect(await t.Grep!.run({ pattern: 'b \\+ a' }, root)).toMatch(/^src\/add\.mjs:1:/);
    expect(await t.Glob!.run({ pattern: '**/*.mjs' }, root)).toBe('src/add.mjs\ntest/add.test.mjs');
    await expect(t.Read!.run({ file_path: '../../etc/hosts' }, root)).rejects.toThrow(/outside the workspace/);
    await expect(t.Edit!.run({ file_path: 'src/add.mjs', old_string: 'nope', new_string: 'x' }, root)).rejects.toThrow(/not found/);
    // A link planted in the workspace must not turn a workspace path into a write somewhere else.
    const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-outside-')));
    try {
      symlinkSync(path.join(outside, 'planted.txt'), path.join(root, 'link.txt'));
      await expect(t.Write!.run({ file_path: 'link.txt', content: 'x' }, root)).rejects.toThrow(/symbolic link/);
      expect(existsSync(path.join(outside, 'planted.txt'))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
    writeFileSync(path.join(root, 'dup.txt'), 'x x');
    await expect(t.Edit!.run({ file_path: 'dup.txt', old_string: 'x', new_string: 'y' }, root)).rejects.toThrow(/2 times/);
  });
});
