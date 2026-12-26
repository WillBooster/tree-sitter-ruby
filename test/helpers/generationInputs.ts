import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export function currentWasmPath(root: string): string {
  const wasmPath = path.join(root, 'tree-sitter-ruby.wasm');
  const sources = [
    'grammar.js',
    'tree-sitter.json',
    'src/parser.c',
    'src/scanner.c',
    'src/unicode_character_classes.h',
    'src/unicodeCharacterClasses.json',
    'src/tree_sitter/parser.h',
  ].map((name) => fs.statSync(path.join(root, name)).mtimeMs);
  assert.ok(
    Math.max(...sources) <= fs.statSync(wasmPath).mtimeMs,
    'grammar.js, tree-sitter.json, or src/ changed after the Wasm build; run `bun run build/ci`'
  );
  return wasmPath;
}
