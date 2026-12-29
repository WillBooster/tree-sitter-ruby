import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe } from 'vitest';

import { testCommand } from './run.js';

describe.concurrent('native Ruby parser', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const directory = path.join(root, '.tmp', `ruby-${randomUUID()}`);
  const library = path.join(directory, process.platform === 'darwin' ? 'ruby.dylib' : 'ruby.so');

  beforeAll(() => {
    fs.mkdirSync(directory);
    execFileSync('script/tree-sitter', ['build', '--output', library], {
      cwd: root,
      env: { ...process.env, TREE_SITTER_LIBDIR: directory, XDG_CACHE_HOME: directory },
      stdio: 'inherit',
      timeout: 300_000,
    });
  }, 310_000);
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

  testCommand(
    'parses the corpus in test/corpus as expected',
    ['script/tree-sitter', 'test', '--lib-path', library, '--lang-name', 'ruby'],
    300_000
  );
  testCommand(
    'fails to parse exactly the real-world Ruby files in script/known-failures.txt',
    ['script/parse-examples', '--check', '--lib-path', library],
    1_800_000
  );
});
