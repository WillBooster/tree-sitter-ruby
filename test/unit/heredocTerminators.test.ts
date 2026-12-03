import path from 'node:path';

import { Language, Parser, type Tree } from '@willbooster/web-tree-sitter';
import { beforeAll, expect, test } from 'vitest';

import { currentWasmPath } from '../helpers/generationInputs.js';

let language: Language;

beforeAll(async () => {
  await Parser.init();
  language = await Language.load(currentWasmPath(path.join(import.meta.dirname, '../..')));
});

test.each([
  ['plain', '<<EOS', '', true],
  ['indented', '<<-EOS', ' \t', true],
  ['squiggly', '<<~EOS', '  ', true],
  ['single quoted', "<<'EOS'", '', false],
  ['double quoted', '<<"EOS"', '', true],
  ['command', '<<`EOS`', '', true],
] as const)('distinguishes blank-suffixed %s terminators from exact ones', (_, opening, indentation, interpolates) => {
  const parser = new Parser().setLanguage(language);
  try {
    for (const newline of ['\n', '\r\n']) {
      for (const suffix of ['', ' ', '\t', ' \t ']) {
        const header = `value = ${opening}`;
        const source = `${header}${newline}${indentation}EOS${suffix}${newline}#{value}${newline}${indentation}EOS${newline}following = 1`;
        const tree = parser.parse(source)!;
        try {
          const endStart = suffix === '' ? source.indexOf('EOS', header.length) : source.lastIndexOf('EOS');
          expectHeredoc(tree, source, header.length, endStart, interpolates && suffix !== '' ? ['#{value}'] : []);
        } finally {
          tree.delete();
        }
      }
    }
  } finally {
    parser.delete();
  }
});

test.each(['\n', '\r\n'])('closes an exact terminator at EOF with %j', (newline) => {
  const parser = new Parser().setLanguage(language);
  const source = `value = <<EOS${newline}body${newline}EOS`;
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    const body = tree.rootNode.descendantsOfType('heredoc_body')[0]!;
    const end = body.descendantsOfType('heredoc_end')[0]!;
    expect(end.text).toBe('EOS');
    expect(end.startIndex).toBe(source.length - 3);
    expect(end.endIndex).toBe(source.length);
    expect(
      body
        .descendantsOfType('heredoc_content')
        .map(({ text }) => text)
        .join('')
    ).toBe(`${newline}body${newline}`);
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each(['\n', '\r\n'])('keeps blank-suffixed delimiter text at EOF in the body with %j', (newline) => {
  const parser = new Parser().setLanguage(language);
  try {
    for (const suffix of [' ', '\t', ' \t ']) {
      const source = `value = <<EOS${newline}body${newline}EOS${suffix}`;
      const tree = parser.parse(source)!;
      try {
        expect(tree.rootNode.hasError).toBe(true);
        expect(tree.rootNode.descendantsOfType('heredoc_end').some((node) => !node.isMissing)).toBe(false);
        expect(
          tree.rootNode
            .descendantsOfType('heredoc_content')
            .map(({ text }) => text)
            .join('')
        ).toBe(`${newline}body${newline}EOS${suffix}`);
      } finally {
        tree.delete();
      }
    }
  } finally {
    parser.delete();
  }
});

test.each(['<<""', "<<''", '<<``'])('ends %s at the first empty line', (opening) => {
  const parser = new Parser().setLanguage(language);
  const source = `value = ${opening}\nbody\n\nafter = 1`;
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType('heredoc_end').map((node) => node.startIndex)).toEqual([
      source.indexOf('\n\n') + 1,
    ]);
    expect(tree.rootNode.lastNamedChild?.text).toBe('after = 1');
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each<[string, string[], string[]]>([
  ['/(?<out>a)/ =~ value; out <<""', ['/(?<out>a)/ =~ value', 'out <<""'], []],
  [
    '/(?<out>a)/ =~ callback do; out <<""\nbody\n\nend; out <<""',
    ['/(?<out>a)/ =~ callback do; out <<""\nbody\n\nend', 'out <<""'],
    ['<<""'],
  ],
  ['def f(out) = 1..\n out <<""', ['out <<""'], []],
  ['begin\n  def f(out) = 1.. \nrescue\n  out <<""\nbody\n\n\nend', [], ['<<""']],
  ['if c\n  def f(out) = 1...\nelse\n  out <<""\nbody\n\n\nend', [], ['<<""']],
  ['begin\n  def f(out) = 1..\n=begin\nc\n=end\nensure\n  out <<""\nbody\n\n\nend', [], ['<<""']],
  ['foo(out) + ((b,c)=[2,3]); out <<EOS\nbody\nEOS', ['foo(out) + ((b,c)=[2,3])'], ['<<EOS']],
  ['/(?<out>a)/ =~ callback do; end.map[0]; out <<""', ['/(?<out>a)/ =~ callback do; end.map[0]', 'out <<""'], []],
  [
    '/(?<out>a)/ =~ callback do; end + -callback2 do; end.map do; out <<""\nbody\n\nend',
    [
      '/(?<out>a)/ =~ callback do; end + -callback2 do; end.map do; out <<""\nbody\n\nend',
      'callback do; end + -callback2 do; end.map do; out <<""\nbody\n\nend',
    ],
    ['<<""'],
  ],
  ['(def f(out) = 1..\n); out <<""\nbody\n\n', [], ['<<""']],
  ['%r{(?\'out\'a)} =~ value; out <<""', ["%r{(?'out'a)} =~ value", 'out <<""'], []],
  ['print %r (?<out>a)  =~ value; out <<""', ['%r (?<out>a)  =~ value', 'out <<""'], []],
  ['value =~ /(?<out>a)/; out <<""\nbody\n\n', ['value =~ /(?<out>a)/'], ['<<""']],
  ['(/(?<out>a)/) =~ value; out <<""\nbody\n\n', ['(/(?<out>a)/) =~ value'], ['<<""']],
  ['/(?<out>a)#{other}/ =~ value; out <<""\nbody\n\n', ['/(?<out>a)#{other}/ =~ value'], ['<<""']],
  ['value => {out: # capture\n}; out <<""', ['out <<""'], []],
  [
    '/(?<out>a)/ =~ <<EOS\n#{out <<""\nbody\n\n}\nEOS\n.strip',
    ['/(?<out>a)/ =~ <<EOS\n#{out <<""\nbody\n\n}\nEOS\n.strip'],
    ['<<EOS', '<<""'],
  ],
  ['def f(in: 1) = /(?<out>a)/ =~ value()? 1 : (out <<""\nbody\n\n)', ['/(?<out>a)/ =~ value()', 'out <<""'], []],
  ['puts out, 1; (b, c) = [2, 3]; out <<""\nbody\n\n', [], ['<<""']],
  ['(a, out # names\n) = [1, 2]; a <<""; out <<""', ['a <<""', 'out <<""'], []],
  ['outer = []; foo(def f(out) = puts 1 do end => (outer <<""))', ['outer <<""'], []],
  ['outer = []; def f(out) = yield 1 in result; outer <<""', ['outer <<""'], []],
  ['def self.f(out) = build 1 do end => result; out <<""\nbody\n\n', [], ['<<""']],
  ['[def f(out) = out, (out <<""\nbody\n\n)]', [], ['<<""']],
  ['def (out = Object.new).f; end; out <<""', ['out <<""'], []],
  ['out ||= []; out <<""', ['out <<""'], []],
  ['(a, (b, c)) = values; a <<""; b <<""; c <<""', ['a <<""', 'b <<""', 'c <<""'], []],
  ['for a, b in values; end; a <<""; b <<""', ['a <<""', 'b <<""'], []],
  ['for x in /(?<out>a)/ =~ [1]; out <<""; end', ['/(?<out>a)/ =~ [1]', 'out <<""'], []],
  ['def g(outer); def f(out) = yield 1 in result; outer <<""; end', ['outer <<""'], []],
  ['if puts out, 1 then (b, c) = [2, 3] end; out <<""\nbody\n\n', [], ['<<""']],
  ['[out, ((b, c) = [2, 3])]; out <<EOS\nbody\nEOS', [], ['<<EOS']],
  ['[foo(out, bar), ((b, c) = [2, 3])]; out <<""\nbody\n\n', [], ['<<""']],
  ['[out, @x = 1] + ((x, y) = [2, 3]); out <<""\nbody\n\n', ['[out, @x = 1] + ((x, y) = [2, 3])'], ['<<""']],
  ['out, b, = [1, 2]; out <<""; b <<""', ['out <<""', 'b <<""'], []],
  ['a, * # c\n b = [1, 2]; a <<""', ['a <<""'], []],
  ['/(?<out>a)/ =~ x ||= "a"; out <<""', ['/(?<out>a)/ =~ x ||= "a"', 'out <<""'], []],
  ['/(?<out>a)/ =~ x = a ? b : (out <<""\nbody\n\n)', ['/(?<out>a)/ =~ x = a ? b : (out <<""\nbody\n\n)'], ['<<""']],
  ['/(?<out>a)/ =~ x = callback do; end; out <<""', ['/(?<out>a)/ =~ x = callback do; end', 'out <<""'], []],
  [
    '/(?<out>a)/ =~ x = a && callback do; end; out <<""',
    ['/(?<out>a)/ =~ x = a && callback do; end', 'a && callback do; end', 'out <<""'],
    [],
  ],
  ['/(?<out>a)/ =~ defined? a rescue out <<""', ['/(?<out>a)/ =~ defined? a ', 'out <<""'], []],
  [
    '/(?<out>a)/ =~ x = /(?<inner>b)/ =~ y; inner <<""',
    ['/(?<out>a)/ =~ x = /(?<inner>b)/ =~ y', '/(?<inner>b)/ =~ y', 'inner <<""'],
    [],
  ],
  ['/(?<out>a)/ =~ # c\n  defined? a rescue out <<""', ['/(?<out>a)/ =~ # c\n  defined? a ', 'out <<""'], []],
  ['foo.bar +/(?<out>a)/ =~ x; out <<""\nbody\n\n', ['+/(?<out>a)/ =~ x'], ['<<""']],
  ['/(?<out>a)/ =~ <<EOS \\\nbody\nEOS', ['/(?<out>a)/ =~ <<EOS \\\nbody\nEOS'], ['<<EOS']],
  [
    '/(?<out>a)/ =~ <<EOS \\\nbody\nEOS\n.strip\nout <<""\n',
    ['/(?<out>a)/ =~ <<EOS \\\nbody\nEOS\n.strip', 'out <<""'],
    ['<<EOS'],
  ],
  ['-> a = /(?<out>a)/ =~ x do; out <<""; end', ['/(?<out>a)/ =~ x ', 'out <<""'], []],
  ['-> a = /(?<out>a)/ =~ x { out <<"" }', ['/(?<out>a)/ =~ x ', 'out <<""'], []],
  ['foo def f(out) = puts(1) do\n  out <<""\nbody\n\n\nend', [], ['<<""']],
  ['value => {out:}; out <<""', ['out <<""'], []],
  ['puts a, b = 1; a <<""\nbody\n\n', [], ['<<""']],
  ['each { |out| out <<"" }; out <<""\nbody\n\n', ['out <<""'], ['<<""']],
  ['out = 1; def f; out <<""\nbody\n\nend; out <<""', ['out <<""'], ['<<""']],
  ['[a, b]; obj.x = 1; a <<""\nbody\n\n', [], ['<<""']],
  ['out = []; class C < (out <<""); end', ['out <<""'], []],
  ['def f(out) = 1 rescue 2 rescue out <<""\nbody\n\n', [], ['<<""']],
  ['foo!<<""; foo! <<""\nbody\n\n', ['foo!<<""'], ['<<""']],
  ['Foo<<""; Foo <<""\nbody\n\n', ['Foo<<""'], ['<<""']],
])('resolves heredoc and shift operands in %s', (source, shifts, heredocs) => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType('binary').map(({ text }) => text)).toEqual(shifts);
    expect(tree.rootNode.descendantsOfType('heredoc_beginning').map(({ text }) => text)).toEqual(heredocs);
  } finally {
    tree.delete();
    parser.delete();
  }
});

test('publishes named captures before a loop body that starts with do', () => {
  const parser = new Parser().setLanguage(language);
  const tree = parser.parse('while /(?<out>a)/ =~ callback do; out <<""; end')!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    expect(tree.rootNode.descendantsOfType('do_block')).toHaveLength(0);
    expect(tree.rootNode.descendantsOfType('binary').at(-1)?.text).toBe('out <<""');
  } finally {
    tree.delete();
    parser.delete();
  }
});

test('requires a separator between defined? and a heredoc operand', () => {
  const parser = new Parser().setLanguage(language);
  for (const gap of ['', ' ']) {
    const tree = parser.parse(`defined?${gap}<<""\nbody\n\n`)!;
    try {
      expect(tree.rootNode.hasError).toBe(gap === '');
      expect(tree.rootNode.descendantsOfType('heredoc_beginning')).toHaveLength(gap.length);
    } finally {
      tree.delete();
    }
  }
  parser.delete();
});

test.each([
  '#{name}',
  '#@name',
  '#$name',
  '#@@name',
  '#$-x',
  '#@言',
  '#$言',
  'A#{name}',
  '言#{name}',
  'A#@name',
  'A#$name',
  'A#@@name',
  'A#$-x',
  'A#@言',
  'A#$言',
])('preserves interpolation in a blank-suffixed delimiter-shaped line: %s', (label) => {
  const parser = new Parser().setLanguage(language);
  const interpolations = ['#{value}', '#@other', '#$other', '#@@other', '#$-y'];
  const source = `value = <<"${label}"\n${label} \n${interpolations.join('\n')}\n#@1 #plain\n${label}\nfollowing = 1`;
  const tree = parser.parse(source)!;
  try {
    expect(tree.rootNode.hasError).toBe(false);
    const body = tree.rootNode.descendantsOfType('heredoc_body')[0]!;
    expect(body.descendantsOfType('interpolation').map(({ text }) => text)).toEqual([
      label.slice(label.indexOf('#')),
      ...interpolations,
    ]);
    const end = body.descendantsOfType('heredoc_end')[0]!;
    expect(end.text).toBe(label);
    expect(end.startIndex).toBe(source.lastIndexOf(label));
    expect(body.text).toBe(source.slice(source.indexOf('\n'), source.lastIndexOf(label) + label.length));
    expect(tree.rootNode.lastNamedChild?.text).toBe('following = 1');
  } finally {
    tree.delete();
    parser.delete();
  }
});

test.each([String.raw`\n`, String.raw`A\n`, String.raw`言\n`])(
  'preserves escapes in a blank-suffixed delimiter-shaped line: %s',
  (label) => {
    const parser = new Parser().setLanguage(language);
    const source = `value = <<"${label}"\n${label} \n${label}\nfollowing = 1`;
    const tree = parser.parse(source)!;
    try {
      expect(tree.rootNode.hasError).toBe(false);
      const body = tree.rootNode.descendantsOfType('heredoc_body')[0]!;
      expect(body.descendantsOfType('escape_sequence').map(({ text }) => text)).toEqual([String.raw`\n`]);
      expect(body.descendantsOfType('heredoc_end').map(({ text }) => text)).toEqual([label]);
      expect(body.text).toBe(source.slice(source.indexOf('\n'), source.lastIndexOf(label) + label.length));
      expect(tree.rootNode.lastNamedChild?.text).toBe('following = 1');
    } finally {
      tree.delete();
      parser.delete();
    }
  }
);

test.each(['\n', '\r\n'])('retains interior token ranges in heredocs with %j', (newline) => {
  const parser = new Parser().setLanguage(language);
  const label = String.raw`A#{name}\n`;
  const header = `value = <<"${label}"`;
  try {
    for (const name of ['name', 'other']) {
      const source = `${header}${newline}${label.replace('name', name)} ${newline}${label}${newline}following = 1`;
      const tree = parser.parse(source)!;
      try {
        expect(tree.rootNode.hasError).toBe(false);
        const body = tree.rootNode.descendantsOfType('heredoc_body')[0]!;
        const interpolations = body.descendantsOfType('interpolation');
        const escapes = body.descendantsOfType('escape_sequence');
        expect(interpolations.map(({ text }) => text)).toEqual([`#{${name}}`]);
        expect(escapes.map(({ text }) => text)).toEqual([String.raw`\n`]);
        expect(interpolations[0]!.startIndex).toBe(source.indexOf('#{', header.length));
        expect(escapes[0]!.startIndex).toBe(interpolations[0]!.endIndex);
        const end = body.descendantsOfType('heredoc_end')[0]!;
        expect(end.text).toBe(label);
        expect(end.startIndex).toBe(source.lastIndexOf(label));
        expect(body.text).toBe(source.slice(header.length, end.endIndex));
        expect(body.endPosition).toEqual(positionAt(source, end.endIndex));
        expect(tree.rootNode.lastNamedChild?.text).toBe('following = 1');
      } finally {
        tree.delete();
      }
    }
  } finally {
    parser.delete();
  }
});

test.each(['<<"\0x\n', 'value = <<"\0x"\nbody\n'])(
  'finishes malformed NUL-prefixed heredocs within a progress budget: %j',
  (source) => {
    const parser = new Parser().setLanguage(language);
    let progressChecks = 0;
    let tree: Tree | undefined;
    try {
      tree =
        parser.parse(source, {
          progressCallback: () => {
            if (++progressChecks > 100) throw new Error('Parsing the short malformed heredoc did not finish');
          },
        }) ?? undefined;
      expect(tree).toBeTruthy();
      expect(tree!.rootNode.endIndex).toBe(source.length);
    } finally {
      tree?.delete();
      parser.delete();
    }
  }
);

function expectHeredoc(
  tree: Tree,
  source: string,
  bodyStart: number,
  endStart: number,
  interpolations: string[]
): void {
  expect(tree.rootNode.hasError, source).toBe(false);
  const bodies = tree.rootNode.descendantsOfType('heredoc_body');
  expect(bodies).toHaveLength(1);
  const body = bodies[0]!;
  const end = body.descendantsOfType('heredoc_end')[0]!;
  expect(end.text).toBe('EOS');
  expect(end.startIndex).toBe(endStart);
  expect(end.endIndex).toBe(endStart + 3);
  expect(body.text).toBe(source.slice(bodyStart, endStart + 3));
  expect(body.startPosition).toEqual(positionAt(source, bodyStart));
  expect(body.endPosition).toEqual(positionAt(source, endStart + 3));
  expect(body.descendantsOfType('interpolation').map(({ text }) => text)).toEqual(interpolations);
  expect(tree.rootNode.lastNamedChild?.text).toBe('following = 1');
}

function positionAt(source: string, index: number): { row: number; column: number } {
  const lines = source.slice(0, index).split('\n');
  return { row: lines.length - 1, column: lines.at(-1)!.length };
}
