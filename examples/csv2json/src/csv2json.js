#!/usr/bin/env node
/**
 * Executable entry point (tech-plan §2.8). All work happens in `run()`;
 * output is written once, after processing has finished, and the exit
 * status is set via `process.exitCode` (never `process.exit()`, which can
 * truncate piped output).
 */
import { run } from './cli.js';

process.stdout.on('error', (e) => {
  if (e.code === 'EPIPE') process.exitCode = process.exitCode || 0;
  else throw e;
});

const { exitCode, stdout, stderr } = await run(process.argv.slice(2));
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = exitCode;
