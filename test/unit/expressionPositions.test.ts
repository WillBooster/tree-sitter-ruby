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

test('keeps a rescue clause outside an endless method with an open range', () => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse('begin\n  def upper = 2..\nrescue RangeError\n  recover\nend')!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.firstNamedChild?.namedChildren.map((node) => node?.type)).toEqual(['method', 'rescue']);
  } finally {
    tree.delete();
    parser.delete();
  }
});
