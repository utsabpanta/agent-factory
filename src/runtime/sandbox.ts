import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

export interface ShellResult {
  exitCode: number;
  output: string;
}

const MAX_OUTPUT = 8 * 1024 * 1024;
const q = (p: string) => `"${p.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const within = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);

/**
 * Seatbelt profile for model-written code. It is an allow-by-default profile
 * with the dangerous classes removed, not a deny-by-default one, so treat it
 * as damage limitation rather than a security boundary:
 *
 * - no network, and no Mach service lookups (which also closes the usual
 *   escapes through `open`, `osascript` and the preferences daemon);
 * - no signals to, and no inspection of, processes outside the sandbox (the
 *   arguments and environment of this process are readable by any unconfined
 *   child, and that environment holds the API keys);
 * - writes only in the workspace (but not its `.git`) and a scratch directory,
 *   and the workspace itself cannot be renamed or removed, which would carry
 *   its `.git` out from under the rule that protects it;
 * - no reads of the home directory or of the shared temp directory, where
 *   other cases' workspaces live, except the workspace, scratch and Node.
 *
 * The read rules matter as much as the write rules: whatever a command prints
 * is sent to the model provider.
 */
export function seatbeltProfile(root: string, scratch: string): string {
  const home = realpathSync(homedir());
  const temp = realpathSync(tmpdir());
  const prefix = realpathSync(path.dirname(path.dirname(process.execPath)));
  // If Node sits directly under the home directory, its "prefix" is the home
  // directory itself: allow only the binary, never the whole of home.
  const node = within(prefix, home) ? `(literal ${q(realpathSync(process.execPath))})` : `(subpath ${q(prefix)})`;
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny mach-lookup)',
    '(deny signal (target others))',
    '(deny process-info* (target others))',
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(root)}) (subpath ${q(scratch)}) (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/") (regex #"^/dev/tty"))`,
    `(deny file-write* (subpath ${q(path.join(root, '.git'))}) (literal ${q(root)}))`,
    `(deny file-read* (subpath ${q(home)}) (subpath ${q(temp)}))`,
    `(allow file-read-metadata (subpath ${q(home)}) (subpath ${q(temp)}))`,
    `(allow file-read* (subpath ${q(root)}) (subpath ${q(scratch)}) ${node})`,
  ].join('\n');
}

/**
 * Runs model-written code: agent shell commands on non-Claude models, and the
 * `command` checks of eval cases on every model. (Agent shell commands on
 * Claude models use the Agent SDK's own sandbox.)
 *
 * The confinement is macOS Seatbelt. On other platforms the command is refused
 * unless FACTORY_UNSANDBOXED_BASH=1, which is meant for when the whole factory
 * already runs inside a container.
 */
/** Whether model-written code can be run on this machine at all. */
export function sandboxAvailable(): boolean {
  return process.platform === 'darwin' || process.env.FACTORY_UNSANDBOXED_BASH === '1';
}

export async function runSandboxed(file: string, args: string[], root: string, timeoutMs = 120_000): Promise<ShellResult> {
  let bin = file;
  let argv = args;
  let scratch: string | null = null;
  if (process.platform === 'darwin') {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-sh-')));
    bin = '/usr/bin/sandbox-exec';
    argv = ['-p', seatbeltProfile(root, scratch), file, ...args];
  } else if (process.env.FACTORY_UNSANDBOXED_BASH !== '1') {
    throw new Error('no sandbox for model-written code on this platform; run the factory in a container and set FACTORY_UNSANDBOXED_BASH=1');
  } else {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-sh-')));
  }
  // A bare environment: no API keys or tokens from this process reach model-written code.
  const env = { PATH: process.env.PATH ?? '', HOME: scratch, TMPDIR: scratch, LANG: process.env.LANG ?? 'en_US.UTF-8' };
  try {
    return await new Promise<ShellResult>((resolve) => {
      // Its own process group, so background children die with it instead of outliving the run.
      const child = spawn(bin, argv, { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      let timedOut = false;
      let settled = false;
      const collect = (chunk: Buffer) => {
        if (output.length < MAX_OUTPUT) output += chunk.toString('utf8');
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      const killGroup = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, timeoutMs);
      const finish = (exitCode: number, note = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        killGroup();
        resolve({ exitCode, output: output + note });
      };
      child.on('error', (err) => finish(127, err.message));
      // `exit`, not `close`: a backgrounded grandchild can hold the pipes open long after the command returned.
      child.on('exit', (code) => setTimeout(() => finish(timedOut ? 124 : (code ?? 1), timedOut ? `\n[timed out after ${timeoutMs / 1000}s]` : ''), 50));
    });
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

export function runShell(command: string, root: string, timeoutMs = 120_000): Promise<ShellResult> {
  return runSandboxed('/bin/sh', ['-c', command], root, timeoutMs);
}
