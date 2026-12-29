import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    rubyParserDirectory: string;
  }
}

// Installing once keeps a source build of the CLI out of individual test timeouts.
export default function installCli(project: TestProject): () => void {
  const root = path.resolve(import.meta.dirname, '../..');
  execFileSync('script/tree-sitter', ['--version'], { cwd: root, stdio: 'inherit' });

  const directory = fs.mkdtempSync(path.join(root, '.tmp/ruby-parser-'));
  configure(directory);
  project.provide('rubyParserDirectory', directory);
  project.onTestsRerun(() => {
    // The CLI only checks timestamps of the C files. Header edits also require a fresh parser.
    fs.rmSync(directory, { recursive: true, force: true });
    fs.mkdirSync(directory);
    configure(directory);
  });
  return () => fs.rmSync(directory, { recursive: true, force: true });
}

function configure(directory: string): void {
  fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({ 'parser-directories': [directory] }));
}
