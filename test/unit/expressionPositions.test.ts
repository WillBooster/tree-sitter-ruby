import path from 'node:path';

import { Language, Parser } from '@willbooster/web-tree-sitter';
import { beforeAll, expect, test } from 'vitest';

import { currentWasmPath } from '../helpers/generationInputs.js';

let language: Language;

beforeAll(async () => {
  await Parser.init();
  language = await Language.load(currentWasmPath(path.join(import.meta.dirname, '../..')));
});

test.each([
  'p(<<DOC, class C \\\ntext\nDOC\n< Object\nend)\np(<<DOC, class D \\\n< Object\nDOC\n< Object\nend)\n',
  'p(<<DOC, def # note\ntext\nDOC\n(obj).ready = true)\n',
  'obj = Object.new\np(<<TEXT, def\nsome document\nTEXT\n (obj).ready = true)\n',
  'def limits = 1...\nunless closed? then 10 end',
  'def settings = build visible:\nunless hidden? then true end',
  'def obj.method; end\ndef other.method = value\ndef Obj.method; end\n',
  'def f; yield 1; end\nfoo(2)\n',
  'foo(1)\nfoo bar 2\ndef f; yield 3; end\nx in Integer\nvalue => Integer\n',
  'x = foo bar',
  'x += foo bar',
  'x = foo bar rescue q',
  'not foo bar',
  '!foo bar',
  'not foo bar in Integer',
  'def f; yield not foo bar; end',
  'def f; yield not foo bar in Integer; end',
  'def f; yield not x += foo y; end',
  ...['private', 'protected', 'public'].map(
    (name) =>
      `${name}\nreceiver.${name}\ndef ${name}(${name})\n  ${name} = 1\n  ${name}\nend\n:${name}\nif true\n  return\nend`
  ),
])('parses %j without errors', (source) => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each([
  ['def result = fetch(2) \\\n=begin\nnote\n=end\n::Entry', ['identifier', 'scope_resolution']],
  ['def result = fetch 2 \\\n=begin\nnote\n=end\nin Integer', ['method', 'comment', 'constant']],
  ['def bucket = _2 %q + 1', ['identifier', 'binary']],
  ['def target = @factory ::Item', ['identifier', 'scope_resolution']],
  ['def target = A::B ::C', ['identifier', 'call']],
  ['def target = A::B::C', ['identifier', 'scope_resolution']],
  ['def target = factory ::Item', ['identifier', 'call']],
  ['def target = create(arg)::Item', ['identifier', 'scope_resolution']],
  ['def target = create(arg)::item', ['identifier', 'call']],
  ['begin\n  def options = set flag:\n=begin\ntext\n=end\nrescue\n  retry\nend', ['method', 'comment', 'rescue']],
  ['begin\n  def options = set flag: \\\n=begin\ntext\n=end\nrescue\n  retry\nend', ['method', 'comment', 'rescue']],
  ['begin\n  def upper = 2..\nrescue RangeError\n  recover\nend', ['method', 'rescue']],
] as const)('preserves the scope of %j', (source, children) => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.firstNamedChild?.namedChildren.map((node) => node?.type)).toEqual(children);
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each([
  ['class Container ', '', 'constant', 'body_statement'],
  ['class Container ', '=begin\nnote\n=end\n', 'scope_resolution', undefined],
  ['module Container ', '\\\n=begin\nnote\n=end\n', 'scope_resolution', undefined],
  ['module Container', '', 'scope_resolution', undefined],
] as const)('preserves the declaration boundary after %j and a heredoc', (header, document, name, body) => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(`p(<<DOC, <<TWO, ${header}\\\ntext\nDOC\n::Fake\nTWO\n${document}::Entry\nend)`)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType('heredoc_content')[1]?.text).toBe('::Fake\n');
    const declaration = tree.rootNode.descendantsOfType(['class', 'module'])[0];
    expect(declaration?.childForFieldName('name')?.type).toBe(name);
    expect(declaration?.childForFieldName('body')?.type).toBe(body);
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each([
  ['tap { |sw| def sw.summarize(*) = nil }', 'def sw.summarize(*) = nil'],
  ['x = (def a = 1 )', 'def a = 1'],
  ['f(def b = 1 , 2)', 'def b = 1'],
  ['def c = 1 ;', 'def c = 1'],
  ['def d = 1 => e', 'def d = 1'],
  ['def f = 1 if g', 'def f = 1'],
  ['def h = 1 and i', 'def h = 1'],
  ['begin; def j = 1 end', 'def j = 1'],
  ['k ? def l = 1 : 2', 'def l = 1'],
  ['def m = <<X if n\ntext\nX\n', 'def m = <<X'],
] as const)('ends the endless method in %j before the following whitespace', (source, method) => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType(['method', 'singleton_method'])[0]?.text).toBe(method);
  } finally {
    tree.delete();
    parser.delete();
  }
});

test('returns a beginless range with a heredoc endpoint', () => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse('def f\n  return ...<<TEXT\nx\nTEXT\nend')!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    const result = tree.rootNode.descendantsOfType('return')[0];
    const range = result?.descendantsOfType('range')[0];
    expect(range?.childForFieldName('end')?.type).toBe('heredoc_beginning');
  } finally {
    tree.delete();
    parser.delete();
  }
});

test('distinguishes unary command arguments from subtraction in loop and singleton class headers', () => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(`for item in batch -1 do
  p item
end
class << target -1
end
items = [1]
for item in items -[1]
end`)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    const [first, second] = tree.rootNode.descendantsOfType('in').filter((node) => node?.isNamed);
    expect(first?.firstNamedChild?.type).toBe('call');
    expect(second?.firstNamedChild?.type).toBe('binary');
    expect(tree.rootNode.descendantsOfType('singleton_class')[0]?.childForFieldName('value')?.type).toBe('call');
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each([
  'def calculate(n, s) = n %s + 1',
  '[[8, 3]].map { |n, s| (n %s +1 ) }',
  'n = 8; s = 3; p(n %s +1 )',
  '[3].map do |s|\n  <<DOC\n#{n = 8; n %s +1 }\nDOC\nend',
])('preserves arithmetic after many assignments in %j', (expression) => {
  const parser = new Parser().setLanguage(language);
  const settings = Array.from({ length: 150 }, (_, i) => `setting_${i} = ${i}`).join('\n');
  const tree = parser.parse(`${settings}\n${expression}`)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType('binary').map((node) => node?.childForFieldName('operator')?.text)).toEqual([
      '+',
      '%',
    ]);
  } finally {
    tree.delete();
    parser.delete();
  }
});

test('a nested block local does not change a later command into subtraction', () => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(`${'1.times do\n'.repeat(16)}1.times do |; item|\nend\nitem -1\n${'end\n'.repeat(16)}`)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType('unary')[0]?.text).toBe('-1');
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each([String.raw`?\ `, '?\\\r\n'])('includes the escaped blank in %j', (literal) => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(`flags.index(${literal})`)!;
  try {
    expect(tree.rootNode.descendantsOfType('character')[0]?.text).toBe(literal);
  } finally {
    tree.delete();
    parser.delete();
  }
});
