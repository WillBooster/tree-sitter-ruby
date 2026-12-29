import path from 'node:path';

import { Language, Parser } from '@willbooster/web-tree-sitter';
import { expect, test } from 'vitest';

import { currentWasmPath } from '../helpers/generationInputs.js';

const Root = path.join(import.meta.dirname, '../..');
await Parser.init();
const parser = new Parser();
parser.setLanguage(await Language.load(currentWasmPath(Root)));

// Thread CPU excludes concurrent test workers and background Wasm compilation/collection.
test('recovers from an error on each line with bounded CPU growth', { timeout: 60_000 }, () => {
  const line = '$ a\n';
  const small = line.repeat(2000);
  const large = line.repeat(20_000);
  checkGrowth(small, large, true);
});

test('continues calls through comment chains with bounded CPU growth', { timeout: 60_000 }, () => {
  const small = `receiver\n${'# comment\n'.repeat(500)}.call\n`;
  const large = `receiver\n${'# comment\n'.repeat(5000)}.call\n`;
  checkGrowth(small, large);
});

test.each([
  ['method', 'def x\n', '  value\nend\n'],
  ['class', 'class X\n', '  value\nend\n'],
  ['module', 'module X\n', '  value\nend\n'],
  ['do block', 'foo do\n', '  value\nend\n'],
  ['do block parameters', 'foo do\n', '|value|\n  value\nend\n'],
  ['empty do block parameters', 'foo do\n', '||\n  value\nend\n'],
  ['comment-only method', 'def x\n', 'end\n'],
  ['comment-only class', 'class X\n', 'end\n'],
] as const)('bounds leading comment growth in a %s', { timeout: 60_000 }, (_, header, tail) => {
  const small = `${header}${'  # comment\n'.repeat(500)}${tail}`;
  const large = `${header}${'  # comment\n'.repeat(5000)}${tail}`;
  checkGrowth(small, large);
});

test.each(['|value|', '||'])(
  'bounds embedded-document chains before block parameters %s',
  { timeout: 60_000 },
  (parameters) => {
    const small = `foo do\n${'=begin\ncomment\n=end\n'.repeat(500)}${parameters}\nvalue\nend\n`;
    const large = `foo do\n${'=begin\ncomment\n=end\n'.repeat(5000)}${parameters}\nvalue\nend\n`;
    checkGrowth(small, large);
  }
);

test.each([['modulo with prefix-like variables', 'def f(left, q)\n', 'value = left %q + 1\n', 'end\nfollowing']])(
  'bounds parsing growth for %s',
  { timeout: 60_000 },
  (_, prefix, line, suffix) => {
    checkGrowth(`${prefix}${line.repeat(500)}${suffix}`, `${prefix}${line.repeat(5000)}${suffix}`);
  }
);

test('recovers from an ampersand at the start of a line after percent literals', { timeout: 10_000 }, () => {
  expect(parseCpuTime('b-c\u0003\u00DD%%%%%%%\u00C0%%a\n& <"%l')).toBeLessThan(1_000_000);
});

function checkGrowth(small: string, large: string, expectedError = false): void {
  parseCpuTime(small, expectedError);
  parseCpuTime(large, expectedError);
  const growthLimit = 18;
  const timeLimit = 5_000_000;
  const ratios: number[] = [];
  const largeSamples: number[] = [];
  for (let run = 0; run < 5; run++) {
    const smallTime = parseSample(small, expectedError);
    const largeTime = parseSample(large, expectedError);
    ratios.push(largeTime / smallTime);
    largeSamples.push(largeTime);
    // Once three samples pass each limit, neither median of five can fail.
    if (
      ratios.filter((ratio) => ratio < growthLimit).length >= 3 &&
      largeSamples.filter((time) => time < timeLimit).length >= 3
    )
      break;
  }
  expect(ratios.toSorted((a, b) => a - b)[2]).toBeLessThan(growthLimit);
  expect(largeSamples.toSorted((a, b) => a - b)[2]).toBeLessThan(timeLimit);
}

function parseCpuTime(source: string, expectedError = true): number {
  const start = process.threadCpuUsage();
  const tree = parser.parse(source);
  const { system, user } = process.threadCpuUsage(start);
  if (!tree) throw new Error('The parser returned no tree');
  const { hasError } = tree.rootNode;
  tree.delete();
  expect(hasError).toBe(expectedError);
  return system + user;
}

function parseSample(source: string, expectedError: boolean): number {
  const start = process.threadCpuUsage();
  let parses = 0;
  let microseconds = 0;
  let unexpectedTrees = 0;
  do {
    const tree = parser.parse(source);
    if (!tree) throw new Error('The parser returned no tree');
    unexpectedTrees += Number(tree.rootNode.hasError !== expectedError);
    tree.delete();
    parses++;
    const { system, user } = process.threadCpuUsage(start);
    microseconds = system + user;
  } while (microseconds < 50_000 && parses < 4096);
  expect(unexpectedTrees).toBe(0);
  expect(microseconds).toBeGreaterThan(0);
  return microseconds / parses;
}
