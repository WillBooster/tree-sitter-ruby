import { spawn } from 'node:child_process';
import path from 'node:path';

import { expect, inject, test } from 'vitest';

const repositoryRoot = path.resolve(import.meta.dirname, '../..');

// Leaves time to kill the command and report its output before the runner's own test timeout.
const KillMargin = 10_000;

// A stuck scanner can run in a grandchild of script/parse-examples, so kill the entire group on timeout.
export function testCommand(name: string, command: [string, ...string[]], timeout: number): void {
  test(
    name,
    async () => {
      const directory = inject('rubyParserDirectory');
      // Keep the WASI SDK cached across runs. Native lock files belong to the temporary cache.
      const cache = command.includes('--wasm')
        ? { TREE_SITTER_LIBDIR: path.join(repositoryRoot, '.tmp/tree-sitter-lib') }
        : { TREE_SITTER_LIBDIR: directory, XDG_CACHE_HOME: directory };
      const child = spawn(command[0], command.slice(1), {
        cwd: repositoryRoot,
        detached: true,
        env: { ...process.env, ...cache },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (data) => (output += data));
      child.stderr.on('data', (data) => (output += data));
      const killGroup = (): void => {
        try {
          process.kill(-child.pid!, 'SIGKILL');
        } catch {
          // The group has already exited.
        }
      };
      // The group no longer receives the terminal's Ctrl-C, so the runner forwards its own end to it.
      const onSignal = (signal: NodeJS.Signals): void => {
        killGroup();
        process.kill(process.pid, signal);
      };
      process.on('exit', killGroup);
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
      const timer = setTimeout(killGroup, timeout);
      const exitCode = await new Promise((resolve) => child.on('close', resolve));
      clearTimeout(timer);
      process.off('exit', killGroup);
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      expect(exitCode, output).toBe(0);
    },
    timeout + KillMargin
  );
}
