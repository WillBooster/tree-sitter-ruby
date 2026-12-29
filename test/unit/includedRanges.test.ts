import path from 'node:path';

import { Language, Parser, type Point, type Range } from '@willbooster/web-tree-sitter';
import { afterEach, beforeAll, beforeEach, expect, test } from 'vitest';

import { currentWasmPath } from '../helpers/generationInputs.js';

let language: Language;
let parser: Parser;

beforeAll(async () => {
  await Parser.init();
  language = await Language.load(currentWasmPath(path.join(import.meta.dirname, '../..')));
});
beforeEach(() => {
  parser = new Parser();
  parser.setLanguage(language);
});
afterEach(() => parser.delete());

test.each([
  '<%\n=begin\n%>\n<p>old</p>\n<%\n=end\n%>\n<% value %>',
  '<%\n=begin %>\n<p/>\n<% x = 1\ny %>\n<%\n=end %><% value %>',
])('keeps an embedded document across template tags: %s', (source) => {
  const tree = parser.parse(source, { includedRanges: includedRanges(source) })!;
  try {
    expect(tree.rootNode.toString()).toBe('(program (comment) (identifier))');
    expect(tree.rootNode.lastNamedChild?.text).toBe('value');
  } finally {
    tree.delete();
  }
});

test.each([
  ['<% # first %>\n<p>HTML</p>\n<% value %>', '(program (comment) (identifier))', ['# first ']],
  ['<% if ready # why %>\n<p>HTML</p>\n<% end %>', '(program (if condition: (identifier) (comment)))', ['# why ']],
  ['<%# one %><%# two %><% value %>', '(program (comment) (comment) (identifier))', ['# one ', '# two ']],
  ['<% # first%>\n<p>HTML</p>\n<%\nvalue %>', '(program (comment) (identifier))', ['# first']],
  ['<% foo\n# c %>\n<% bar %>', '(program (identifier) (comment) (identifier))', ['# c ']],
  ['<% foo\n  # c %>\n<% bar %>', '(program (identifier) (comment) (identifier))', ['# c ']],
  ['<% foo\n# c\n.bar %>', '(program (call receiver: (identifier) (comment) method: (identifier)))', ['# c']],
  ['<% foo\n# c %><% .bar %>', '(program (identifier) (comment) (ERROR) (identifier))', ['# c ']],
  ['<% foo\n# c %><% &.bar %>', '(program (identifier) (comment) (ERROR) (identifier))', ['# c ']],
  ['<% foo %><% .bar %>', '(program (identifier) (ERROR) (identifier))', []],
  ['<% foo\n%>\n<% &.bar %>', '(program (identifier) (ERROR) (identifier))', []],
  ['<% # last %>', '(program (comment))', ['# last ']],
  ['<% # first\nvalue %>', '(program (comment) (identifier))', ['# first']],
] as const)('ends included comments without swallowing later Ruby: %s', (source, expected, comments) => {
  const tree = parser.parse(source, { includedRanges: includedRanges(source) })!;
  try {
    expect(tree.rootNode.toString()).toBe(expected);
    expect(tree.rootNode.descendantsOfType('comment').map((node) => node.text)).toEqual(comments);
  } finally {
    tree.delete();
  }
});

test('a comment after an unfinished tag leaves later Ruby visible during recovery', () => {
  const source = '<% do %>\n<%# note %>\n<% [1, %>\n<% value %>';
  const tree = parser.parse(source, { includedRanges: includedRanges(source) })!;
  try {
    expect(tree.rootNode.descendantsOfType(['comment', 'identifier']).map((node) => node.text)).toEqual([
      '# note ',
      'value',
    ]);
  } finally {
    tree.delete();
  }
});

test.each([
  ['<%x=1%><%item%>', '(integer)'],
  ['<%x=1r%><%i%>', '(rational (integer))'],
  ['<%x=1ri%><%remaining%>', '(complex (rational (integer)))'],
] as const)('keeps numeric suffixes within each Ruby fragment: %s', (source, right) => {
  const tree = parser.parse(source, { includedRanges: includedRanges(source) })!;
  try {
    expect(tree.rootNode.toString()).toBe(`(program (assignment left: (identifier) right: ${right}) (identifier))`);
  } finally {
    tree.delete();
  }
});

test.each([
  ['\n# ordinary\nvalue', '(program (comment) (identifier))', ['# ordinary']],
  ['value # trailing', '(program (identifier) (comment))', ['# trailing']],
  ['value\n__END__\n# data', '(program (identifier) (uninterpreted))', []],
  ['=begin\nblock\n=end\nvalue', '(program (comment) (identifier))', ['=begin\nblock\n=end\n']],
] as const)('preserves ordinary comment tokens and their spans: %s', (source, expected, comments) => {
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.toString()).toBe(expected);
    expect(tree.rootNode.descendantsOfType('comment').map((node) => node.text)).toEqual(comments);
  } finally {
    tree.delete();
  }
});

test.each(['Ruby', 'template'])(
  'endless methods in %s keep chained calls but exclude following documentation',
  (format) => {
    const first = 'def first = items\n# filter\n# before returning\n.compact';
    const second = 'def second = 2';
    const prefix = `${first}\n# Documents second.`;
    const source = format === 'Ruby' ? `${prefix}\n${second}` : `<%${prefix}%>\n<%${second}%>`;
    const tree = parser.parse(source, format === 'Ruby' ? undefined : { includedRanges: includedRanges(source) })!;
    try {
      expect(tree.rootNode.descendantsOfType('method').map((method) => method.text)).toEqual([first, second]);
    } finally {
      tree.delete();
    }
  }
);

function includedRanges(source: string): Range[] {
  return [...source.matchAll(/<%([\s\S]*?)%>/g)].map((match) => {
    const startIndex = match.index + 2;
    const endIndex = startIndex + match[1]!.length;
    return { startIndex, endIndex, startPosition: pointAt(source, startIndex), endPosition: pointAt(source, endIndex) };
  });
}

function pointAt(source: string, index: number): Point {
  const lines = source.slice(0, index).split('\n');
  return { row: lines.length - 1, column: lines.at(-1)!.length };
}
