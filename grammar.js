// @ts-check

/** @import { ChoiceRule, DSL, GrammarSymbols, Rule, RuleOrLiteral, SeqRule } from '@willbooster/web-tree-sitter/dsl' */
const { alias, choice, field, grammar, optional, prec, repeat, repeat1, reserved, seq, token } =
  /** @type {typeof globalThis & DSL} */ (globalThis);

const PREC = {
  COMMENT: -2,
  CURLY_BLOCK: 1,
  DO_BLOCK: -1,

  AND: -2,
  OR: -2,
  NOT: 5,
  PATTERN: 7,
  ARGUMENT: 8,
  PAIR: 9,
  DEFINED: 10,
  ALIAS: 11,
  ASSIGN: 15,
  RESCUE: 16,
  CONDITIONAL: 20,
  RANGE: 25,
  BOOLEAN_OR: 30,
  BOOLEAN_AND: 35,
  RELATIONAL: 40,
  COMPARISON: 45,
  BITWISE_OR: 50,
  BITWISE_AND: 55,
  CALL: 56,
  SHIFT: 60,
  ADDITIVE: 65,
  MULTIPLICATIVE: 70,
  UNARY_MINUS: 75,
  EXPONENTIAL: 80,
  COMPLEMENT: 85,
};

// oxlint-disable-next-line unicorn/prefer-module -- The grammar is loaded as CommonJS by tree-sitter.
const CHARACTER_CLASSES = require('./src/unicodeCharacterClasses.json');
const UPPER_ALPHA_CHARS = characterClass(CHARACTER_CLASSES.uppercase);
const EXCLUDED_IDENTIFIER_CHARS = characterClass(CHARACTER_CLASSES.excludedIdentifier);
const UPPER_ALPHA_CHAR = new RegExp(`[${UPPER_ALPHA_CHARS}]`, 'u');
const IDENTIFIER_CHARS = new RegExp(`[^${EXCLUDED_IDENTIFIER_CHARS}]*`, 'u');
const LOWER_ALPHA_CHAR = new RegExp(`[^${EXCLUDED_IDENTIFIER_CHARS}${UPPER_ALPHA_CHARS}0-9]`, 'u');
const ALPHA_CHAR = new RegExp(`[^${EXCLUDED_IDENTIFIER_CHARS}0-9]`, 'u');

/** @param {number[][]} ranges */
function characterClass(ranges) {
  return ranges
    .map((range) => {
      const [first, last] = /** @type {[number, number]} */ (range);
      return first === last ? `\\u{${first.toString(16)}}` : `\\u{${first.toString(16)}}-\\u{${last.toString(16)}}`;
    })
    .join('');
}

// oxlint-disable-next-line unicorn/prefer-module -- This package is CommonJS, so tree-sitter loads grammar.js as CommonJS.
module.exports = grammar({
  name: 'ruby',
  inline: ($) => [
    $._bare_method,
    $._command_head,
    $._call_prefix,
    $._call_operator,
    $._method_identifier,
    $._multiple_values,
    $._non_attribute_lhs,
    $._parameter_name,
    $._terminator,
  ],
  externals: ($) => [
    $._line_break,
    $._no_line_break,

    // Delimited literals
    $.simple_symbol,
    $._string_start,
    $._symbol_start,
    $._subshell_start,
    $._regex_start,
    $._string_array_start,
    $._symbol_array_start,
    $._heredoc_body_start,
    $.string_content,
    $.heredoc_content,
    $._string_end,
    $.heredoc_end,
    $.heredoc_beginning,

    // Tokens that require lookahead
    $._binary_slash,
    $._block_ampersand,
    $._splat_star,
    $._unary_minus,
    $._unary_minus_num,
    $._binary_minus,
    $._binary_star,
    $._singleton_class_left_angle_left_langle,
    $.hash_key_symbol,
    $._identifier_suffix,
    $._constant_suffix,
    $._hash_splat_star_star,
    $._binary_star_star,
    $._element_reference_bracket,
    $._short_interpolation,
    $._unary_plus,
    $._binary_plus,
    $._line_comment,
    $._end_of_source,
    $._uninterpreted,
    $._word_separator,
    $._literal_continuation,

    $._scope_open,
    $._block_scope_open,
    $._scope_close,
    $._local_variable,
    $._parameter_binding,
    $._lambda_brace,
    $._imaginary_suffix,
    $._rational_suffix,
    $._rational_imaginary_suffix,
    $._multi_target,
    $._binding_target,
    $._method_scope_open,
    $._class_scope_open,
    $._state_limit,
    $._qualified_colon,
    $._endless_body_start,
    $._conditional_colon,
    $._label_string_end,
    $._lambda_scope_open,
    // The scanner never emits this token, which marks the states between a method name and its first argument.
    $._command_start,
  ],

  // The scanner picks each of these from its own state and the source, whatever else the parser state accepts.
  mergeableExternals: ($) => [
    $._line_break,
    $._binary_slash,
    $._binary_minus,
    $._binary_star,
    $._binary_star_star,
    $._binary_plus,
    $._element_reference_bracket,
    $._end_of_source,
    $._lambda_brace,
    $._qualified_colon,
    $._conditional_colon,
  ],

  extras: ($) => [$.comment, $.heredoc_body, /\s/, /\\\r?\n/],

  word: ($) => $.identifier,
  reserved: {
    global: () => ['and', 'do', 'else', 'elsif', 'end', 'ensure', 'in', 'or', 'rescue', 'then', 'when'],
    name: () => [],
  },

  supertypes: ($) => [
    $._statement,
    $._expression,
    $._method_name,
    $._variable,
    $._primary,
    $._simple_numeric,
    $._lhs,
    $._nonlocal_variable,
    $._pattern_top_expr_body,
    $._pattern_expr,
    $._pattern_expr_basic,
    $._pattern_primitive,
    $._pattern_constant,
  ],

  rules: {
    program: ($) => seq(optional($._statements), optional(seq($._end_of_source, $.uninterpreted))),

    // External extras must yield to the internal lexer after __END__.
    uninterpreted: ($) => choice(/(.|\s)*/, $._uninterpreted),

    block_body: ($) => $._statements,

    _terminated_statements: ($) => repeat1(choice(seq($._statement, $._terminator), $.empty_statement)),
    _statements: ($) => choice(seq($._terminated_statements, optional($._statement)), $._statement),

    // As in Ruby, `in` after a command starts a clause (`case foo 1 in 2`) instead of matching the command's value.
    _clause_statements: ($) =>
      choice(seq($._terminated_statements, optional($._statement_before_clause)), $._statement_before_clause),
    _statement_before_clause: ($) =>
      choice(
        $._statement,
        prec(PREC.PATTERN, alias($._command_call, $.call)),
        alias($._command_assignment, $.assignment)
      ),
    _command_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._lhs),
          '=',
          field('right', choice(alias($._command_call, $.call), alias($._command_assignment, $.assignment)))
        )
      ),

    begin_block: ($) => seq('BEGIN', '{', optional($._statements), '}'),
    end_block: ($) => seq('END', '{', optional($._statements), '}'),

    _statement: ($) =>
      choice(
        alias($._multiple_assignment, $.assignment),
        $.undef,
        $.alias,
        $.if_modifier,
        $.unless_modifier,
        $.while_modifier,
        $.until_modifier,
        $.rescue_modifier,
        $.begin_block,
        $.end_block,
        $._expression_statement
      ),

    _expression_statement: ($) =>
      choice(
        $.match_pattern,
        $.test_pattern,
        alias($._logical_binary, $.binary),
        alias($._list_assignment, $.assignment),
        alias($._pattern_negation, $.unary),
        $._expression
      ),

    _logical_binary: ($) =>
      prec.left(
        PREC.AND,
        seq(
          field('left', $._expression_statement),
          field('operator', choice('or', 'and')),
          field('right', $._expression_statement)
        )
      ),
    _negation: ($) => prec.right(PREC.NOT, seq(field('operator', 'not'), field('operand', $._expression))),
    _pattern_negation: ($) => prec.right(PREC.NOT, seq(field('operator', 'not'), field('operand', $.test_pattern))),

    match_pattern: ($) =>
      prec(PREC.PATTERN, seq(field('value', $._expression), '=>', field('pattern', $._pattern_top_expr_body))),
    test_pattern: ($) =>
      prec(PREC.PATTERN, seq(field('value', $._expression), 'in', field('pattern', $._pattern_top_expr_body))),

    method: ($) => seq('def', $._method_scope_open, $._method_rest, $._scope_close),
    _endless_method: ($) => seq('def', $._method_scope_open, $._endless_rest),

    singleton_method: ($) => seq('def', $._singleton_method_object, $._method_rest, $._scope_close),
    _endless_singleton_method: ($) => seq('def', $._singleton_method_object, $._endless_rest),

    _singleton_method_object: ($) =>
      seq(
        choice(
          seq($._method_scope_open, field('object', choice($._variable, $.nil, $.true, $.false))),
          seq('(', field('object', $._expression), ')', $._scope_open)
        ),
        choice('.', '::')
      ),

    _endless_rest: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('name', $._method_name),
          optional(field('parameters', alias($.parameters, $.method_parameters))),
          '=',
          $._endless_body_start,
          field('body', $._right_hand_side)
        )
      ),

    _method_rest: ($) =>
      seq(
        field('name', $._method_name),
        choice(
          seq(field('parameters', alias($.parameters, $.method_parameters)), optional($._terminator)),
          seq(optional(field('parameters', alias($.bare_parameters, $.method_parameters))), $._terminator)
        ),
        optional(field('body', $.body_statement)),
        'end'
      ),

    _right_hand_side: ($) =>
      prec.right(PREC.ASSIGN, choice($._expression, alias($._rescued_expression, $.rescue_modifier))),
    _rescued_expression: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._expression), 'rescue', field('handler', $._expression))),

    parameters: ($) => seq('(', optional(seq(commaSep1($._enclosed_formal_parameter), optional($._line_break))), ')'),

    bare_parameters: ($) => seq($._simple_formal_parameter, repeat(seq(',', $._formal_parameter))),

    block_parameters: ($) =>
      seq(
        '|',
        optional(seq(commaSep1($._enclosed_formal_parameter), optional(choice(',', $._line_break)))),
        optional(seq(';', sep1(field('locals', $._parameter_name), ','))), // Block shadow args e.g. {|; a, b| ...}
        '|'
      ),

    _formal_parameter: ($) => choice($._simple_formal_parameter, alias($.parameters, $.destructured_parameter)),

    _simple_formal_parameter: ($) =>
      choice($._plain_parameter, $.splat_parameter, $.hash_splat_parameter, $.block_parameter, $.keyword_parameter),
    // Between delimiters, a line break after an operator or a key does not end the parameter.
    _enclosed_formal_parameter: ($) =>
      choice(
        $._plain_parameter,
        alias($._enclosed_splat_parameter, $.splat_parameter),
        alias($._enclosed_hash_splat_parameter, $.hash_splat_parameter),
        alias($._enclosed_block_parameter, $.block_parameter),
        alias($._enclosed_keyword_parameter, $.keyword_parameter),
        alias($.parameters, $.destructured_parameter)
      ),
    _plain_parameter: ($) => choice($._parameter_name, $.hash_splat_nil, $.forward_parameter, $.optional_parameter),

    _parameter_name: ($) => alias($._parameter_binding, $.identifier),

    forward_parameter: () => '...',

    splat_parameter: ($) => prec.right(-2, seq('*', field('name', optional($._parameter_name)))),
    _enclosed_splat_parameter: ($) =>
      prec.right(-2, seq('*', optional(choice(field('name', $._parameter_name), $._no_line_break)))),
    hash_splat_parameter: ($) => seq('**', field('name', optional($._parameter_name))),
    _enclosed_hash_splat_parameter: ($) =>
      seq('**', optional(choice(field('name', $._parameter_name), $._no_line_break))),
    hash_splat_nil: () => seq('**', 'nil'),
    block_parameter: ($) => seq('&', field('name', optional($._parameter_name))),
    _enclosed_block_parameter: ($) => seq('&', optional(choice(field('name', $._parameter_name), $._no_line_break))),
    keyword_parameter: ($) =>
      prec.right(
        PREC.BITWISE_OR + 1,
        seq(field('name', $._parameter_name), token.immediate(':'), field('value', optional($._expression)))
      ),
    _enclosed_keyword_parameter: ($) =>
      prec.right(
        PREC.BITWISE_OR + 1,
        seq(
          field('name', $._parameter_name),
          token.immediate(':'),
          optional(choice(field('value', $._expression), $._no_line_break))
        )
      ),
    optional_parameter: ($) =>
      prec.right(PREC.BITWISE_OR + 1, seq(field('name', $._parameter_name), '=', field('value', $._expression))),

    class: ($) =>
      seq(
        'class',
        field('name', choice($.constant, $.scope_resolution)),
        choice(
          seq(field('superclass', $.superclass), $._terminator, $._scope_open),
          seq($._class_scope_open, optional($._terminator))
        ),
        optional(field('body', $.body_statement)),
        'end',
        $._scope_close
      ),

    superclass: ($) => seq('<', $._expression_statement),

    singleton_class: ($) =>
      seq(
        'class',
        alias($._singleton_class_left_angle_left_langle, '<<'),
        field('value', $._expression_statement),
        $._terminator,
        $._scope_open,
        optional(field('body', $.body_statement)),
        'end',
        $._scope_close
      ),

    module: ($) =>
      seq(
        'module',
        field('name', choice($.constant, $.scope_resolution)),
        $._class_scope_open,
        optional($._terminator),
        optional(field('body', $.body_statement)),
        'end',
        $._scope_close
      ),

    return_command: ($) => jumpCommand($, 'return'),
    yield_command: ($) =>
      prec.left(seq('yield', optional($._command_start), alias($.command_argument_list, $.argument_list))),
    break_command: ($) => jumpCommand($, 'break'),
    next_command: ($) => jumpCommand($, 'next'),
    // As in Ruby, `..` after a jump keyword starts its argument (`return ..5`) instead of continuing the bare jump.
    _range_first_argument_list: ($) =>
      prec.right(seq(alias($._beginless_range, $.range), repeat(seq(',', $._argument)))),
    _beginless_range: ($) =>
      prec.right(PREC.RANGE + 1, seq(field('operator', choice('..', '...')), field('end', $._expression))),

    return: () => prec.left('return'),
    yield: ($) => prec.left(seq('yield', optional($.argument_list))),
    break: () => prec.left('break'),
    next: () => prec.left('next'),
    redo: () => 'redo',
    retry: () => 'retry',

    if_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'if', field('condition', $._expression_statement))),

    unless_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'unless', field('condition', $._expression_statement))),

    while_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'while', field('condition', $._expression_statement))),

    until_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'until', field('condition', $._expression_statement))),

    rescue_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'rescue', field('handler', $._expression_statement))),

    while: ($) => seq('while', field('condition', $._statement), field('body', $.do)),

    until: ($) => seq('until', field('condition', $._statement), field('body', $.do)),

    for: ($) =>
      seq(
        'for',
        field('pattern', choice($._binding_lhs, $.left_assignment_list)),
        field('value', $.in),
        field('body', $.do)
      ),

    in: ($) => seq('in', $._statement),
    do: ($) => seq(choice(seq('do', optional($._terminator)), $._terminator), optional($._statements), 'end'),

    _case_value: ($) => prec.left($._statement_before_clause),
    case: ($) =>
      seq(
        'case',
        optional(seq(optional($._line_break), field('value', $._case_value))),
        optional($._terminator),
        repeat($.when),
        optional($.else),
        'end'
      ),

    case_match: ($) =>
      seq(
        'case',
        optional($._line_break),
        field('value', $._case_value),
        optional($._terminator),
        repeat1(field('clauses', $.in_clause)),
        optional(field('else', $.else)),
        'end'
      ),

    when: ($) => seq('when', commaSep1(field('pattern', $.pattern)), choice($._terminator, field('body', $.then))),

    in_clause: ($) =>
      seq(
        'in',
        field('pattern', $._pattern_top_expr_body),
        field('guard', optional($._guard)),
        choice($._terminator, field('body', alias($._clause_then, $.then)))
      ),

    pattern: ($) => choice($._expression, $.splat_argument),

    _guard: ($) => choice($.if_guard, $.unless_guard),

    if_guard: ($) => seq('if', field('condition', $._expression_statement)),

    unless_guard: ($) => seq('unless', field('condition', $._expression_statement)),

    _pattern_top_expr_body: ($) =>
      prec(
        -1,
        choice(
          $._pattern_expr,
          alias($._array_pattern_n, $.array_pattern),
          alias($._find_pattern_body, $.find_pattern),
          alias($._hash_pattern_body, $.hash_pattern)
        )
      ),

    _array_pattern_n: ($) => arrayPatternBody($, $._array_pattern_n, $.splat_parameter, alias(',', $.splat_parameter)),
    // Between brackets, a line break after a trailing comma does not end the pattern.
    _enclosed_array_pattern_n: ($) =>
      arrayPatternBody(
        $,
        $._enclosed_array_pattern_n,
        alias($._enclosed_splat_parameter, $.splat_parameter),
        seq(alias(',', $.splat_parameter), optional($._no_line_break))
      ),

    _pattern_expr: ($) => choice($.as_pattern, $._pattern_expr_alt),

    as_pattern: ($) => seq(field('value', $._pattern_expr), '=>', field('name', $._parameter_name)),

    _pattern_expr_alt: ($) => choice($.alternative_pattern, $._pattern_expr_basic),

    alternative_pattern: ($) =>
      seq(
        field('alternatives', $._pattern_expr_basic),
        repeat1(seq('|', field('alternatives', $._pattern_expr_basic)))
      ),

    _array_pattern_body: ($) => choice($._pattern_expr, $._enclosed_array_pattern_n),

    array_pattern: ($) =>
      prec.right(
        -1,
        choice(
          seq('[', optional(seq($._array_pattern_body, optional($._line_break))), ']'),
          seq(
            field('class', $._pattern_constant),
            token.immediate('['),
            optional(seq($._array_pattern_body, optional($._line_break))),
            ']'
          ),
          seq(
            field('class', $._pattern_constant),
            token.immediate('('),
            optional(seq($._array_pattern_body, optional($._line_break))),
            ')'
          )
        )
      ),

    _find_pattern_body: ($) => findPatternBody($, $.splat_parameter),
    _enclosed_find_pattern_body: ($) => findPatternBody($, alias($._enclosed_splat_parameter, $.splat_parameter)),
    find_pattern: ($) =>
      choice(
        seq('[', $._enclosed_find_pattern_body, optional($._line_break), ']'),
        seq(
          field('class', $._pattern_constant),
          token.immediate('['),
          $._enclosed_find_pattern_body,
          optional($._line_break),
          ']'
        ),
        seq(
          field('class', $._pattern_constant),
          token.immediate('('),
          $._enclosed_find_pattern_body,
          optional($._line_break),
          ')'
        )
      ),

    _hash_pattern_body: ($) => hashPatternBody($.keyword_pattern, $._hash_pattern_any_rest),

    keyword_pattern: ($) => prec.right(-1, seq($._pattern_key, optional(field('value', $._pattern_expr)))),
    // Between brackets, a line break after the key does not end the pattern.
    _enclosed_keyword_pattern: ($) =>
      prec.right(-1, seq($._pattern_key, optional(choice(field('value', $._pattern_expr), $._no_line_break)))),
    _pattern_key: ($) =>
      seq(field('key', choice($.hash_key_symbol, alias($._label_string, $.string))), token.immediate(':')),

    _enclosed_hash_pattern_body: ($) => {
      const rest = seq(
        choice(alias($._enclosed_hash_splat_parameter, $.hash_splat_parameter), $.hash_splat_nil),
        optional($._line_break)
      );
      return prec.right(
        choice(
          seq(
            commaSep1(alias($._enclosed_keyword_pattern, $.keyword_pattern)),
            optional(choice($._line_break, seq(',', optional(rest))))
          ),
          rest
        )
      );
    },

    _hash_pattern_any_rest: ($) => choice($.hash_splat_parameter, $.hash_splat_nil),

    hash_pattern: ($) =>
      prec.right(
        -1,
        choice(
          seq('{', optional($._enclosed_hash_pattern_body), '}'),
          seq(field('class', $._pattern_constant), token.immediate('['), $._enclosed_hash_pattern_body, ']'),
          seq(field('class', $._pattern_constant), token.immediate('('), $._enclosed_hash_pattern_body, ')')
        )
      ),

    _pattern_expr_basic: ($) =>
      prec.right(
        -1,
        choice(
          $._pattern_value,
          alias($._binding_target, $.identifier),
          $.array_pattern,
          $.find_pattern,
          $.hash_pattern,
          $.parenthesized_pattern
        )
      ),

    parenthesized_pattern: ($) => seq('(', $._pattern_expr, optional($._line_break), ')'),

    _pattern_value: ($) =>
      prec.right(
        -1,
        choice(
          $._pattern_primitive,
          alias($._pattern_range, $.range),
          $.variable_reference_pattern,
          $.expression_reference_pattern,
          $._pattern_constant
        )
      ),

    _pattern_range: ($) => {
      const begin = field('begin', $._pattern_primitive);
      const end = field('end', $._pattern_primitive);
      const operator = field('operator', choice('..', '...'));
      return choice(seq(begin, operator, end), seq(operator, end), seq(begin, operator));
    },

    _pattern_primitive: ($) =>
      choice($._pattern_literal, $._pattern_lambda, alias($._invalid_pattern, $.invalid_expression)),
    _invalid_pattern: ($) => prec(-10, seq($._pattern_primitive, choice('||', '||=', '|=', '!=', '=~', '=='))),

    _pattern_lambda: ($) => prec.right(-1, $.lambda),

    _pattern_literal: ($) =>
      prec.right(
        -1,
        choice(
          $._literal,
          $.string,
          $.subshell,
          $.heredoc_beginning,
          $.regex,
          $.string_array,
          $.symbol_array,
          $._keyword_variable
        )
      ),

    _keyword_variable: ($) => prec.right(-1, choice($.nil, $.self, $.true, $.false)),

    line: () => '__LINE__',
    file: () => '__FILE__',
    encoding: () => '__ENCODING__',

    variable_reference_pattern: ($) => seq('^', field('name', choice($.identifier, $._nonlocal_variable))),

    expression_reference_pattern: ($) => seq('^', '(', field('value', $._expression), optional($._line_break), ')'),

    _pattern_constant: ($) =>
      prec.right(-1, choice($.constant, alias($._pattern_constant_resolution, $.scope_resolution))),

    _pattern_constant_resolution: ($) =>
      seq(optional(field('scope', $._pattern_constant)), '::', field('name', $.constant)),

    if: ($) =>
      seq(
        'if',
        field('condition', $._statement),
        choice($._terminator, field('consequence', $.then)),
        field('alternative', optional(choice($.else, $.elsif))),
        'end'
      ),

    unless: ($) =>
      seq(
        'unless',
        field('condition', $._statement),
        choice($._terminator, field('consequence', $.then)),
        field('alternative', optional(choice($.else, $.elsif))),
        'end'
      ),

    elsif: ($) =>
      seq(
        'elsif',
        field('condition', $._statement),
        choice($._terminator, field('consequence', $.then)),
        field('alternative', optional(choice($.else, $.elsif)))
      ),

    else: ($) => seq('else', optional($._terminator), optional($._statements)),

    // oxlint-disable-next-line unicorn/no-thenable -- `then` is a grammar rule, whose name is the node type that trees and queries expose.
    then: ($) => thenBody($, $._statements),

    _clause_then: ($) => thenBody($, $._clause_statements),

    begin: ($) => seq('begin', optional($._terminator), optional($._body_statement), 'end'),

    ensure: ($) => seq('ensure', optional($._statements)),

    rescue: ($) =>
      seq(
        'rescue',
        field('exceptions', optional($.exceptions)),
        field('variable', optional($.exception_variable)),
        choice($._terminator, field('body', $.then))
      ),

    exceptions: ($) => commaSep1($._exception),
    // An exception ends before `=>`, unlike the key of a pair.
    _exception: ($) => prec(PREC.DEFINED, choice($._expression, $.splat_argument)),

    exception_variable: ($) => seq('=>', $._binding_lhs),

    body_statement: ($) => $._body_statement,

    _body_statement: ($) =>
      choice(
        seq($._statements, repeat(choice($.rescue, $.else, $.ensure))),
        seq(optional($._statements), repeat1(choice($.rescue, $.else, $.ensure)))
      ),

    _expression: ($) =>
      choice(
        $._primary,
        alias($._command_call, $.call),
        alias($._endless_method, $.method),
        alias($._endless_singleton_method, $.singleton_method),
        alias($.return_command, $.return),
        alias($.yield_command, $.yield),
        alias($.break_command, $.break),
        alias($.next_command, $.next),
        $.return,
        $.break,
        $.next,
        alias($._unary_minus_pow, $.unary),
        $.assignment,
        $.operator_assignment,
        $.conditional,
        $.range,
        $.binary,
        $.unary,
        alias($._negation, $.unary),
        $.invalid_expression
      ),

    invalid_expression: ($) =>
      choice(
        prec(-10, seq($._expression, choice('if', 'unless', 'while', 'until'))),
        prec(PREC.PAIR, seq($._expression, '=>', 'then'))
      ),

    _unary_minus_pow: ($) =>
      seq(field('operator', alias($._unary_minus_num, '-')), field('operand', alias($._pow, $.binary))),
    _pow: ($) =>
      prec.right(
        PREC.EXPONENTIAL,
        seq(
          field('left', $._simple_numeric),
          field('operator', alias($._binary_star_star, '**')),
          field('right', $._expression)
        )
      ),

    _primary: ($) =>
      choice(
        $.parenthesized_statements,
        $._lhs,
        alias($._function_identifier_call, $.call),
        $.call,
        $.array,
        $.string_array,
        $.symbol_array,
        $.hash,
        $.subshell,
        $._literal,
        $.string,
        $.character,
        $.chained_string,
        $.regex,
        $.lambda,
        $.method,
        $.singleton_method,
        $.class,
        $.singleton_class,
        $.module,
        $.begin,
        $.while,
        $.until,
        $.if,
        $.unless,
        $.for,
        $.case,
        $.case_match,
        $.yield,
        $.redo,
        $.retry,
        alias($.parenthesized_unary, $.unary),
        $.heredoc_beginning
      ),

    parenthesized_statements: ($) => seq('(', optional($._statements), ')'),

    element_reference: ($) =>
      prec.left(
        1,
        seq(
          field('object', $._primary),
          alias($._element_reference_bracket, '['),
          optional($._argument_list_with_trailing_comma),
          ']',
          optional(field('block', choice($.block, $.do_block)))
        )
      ),

    scope_resolution: ($) =>
      prec.left(
        PREC.CALL + 1,
        seq(choice('::', seq(field('scope', $._primary), alias($._qualified_colon, '::'))), field('name', $.constant))
      ),

    _call_operator: ($) => choice('.', '&.', alias($._qualified_colon, '::')),
    _call_prefix: ($) => prec(PREC.CALL + 1, seq(field('receiver', $._primary), field('operator', $._call_operator))),
    _call: ($) =>
      prec.left(
        PREC.CALL,
        seq(
          $._call_prefix,
          field('method', choice(reserved('name', $.identifier), $.operator, $.constant, $._function_identifier))
        )
      ),

    _bare_method: ($) => field('method', choice($._callable, $._function_identifier)),
    _command_arguments: ($) =>
      seq(optional($._command_start), field('arguments', alias($.command_argument_list, $.argument_list))),
    _command_head: ($) => choice($._call, $._bare_method, field('method', $.super)),

    _command_call: ($) => seq($._command_head, $._command_arguments),
    _call_with_args: ($) => seq(choice($._command_head, $._call_prefix), field('arguments', $.argument_list)),
    call: ($) => {
      const block = field('block', $.block);
      const doBlock = field('block', $.do_block);
      return choice(
        $._call_with_args,
        seq($._command_head, field('arguments', alias($._parenthesized_argument, $.argument_list)), block),
        seq($._command_head, prec(PREC.DO_BLOCK, seq($._command_arguments, doBlock))),
        prec(PREC.CURLY_BLOCK, seq($._call_with_args, block)),
        prec(PREC.DO_BLOCK, seq($._call_with_args, doBlock)),
        prec(PREC.CURLY_BLOCK, seq($._command_head, block)),
        prec(PREC.DO_BLOCK, seq($._command_head, doBlock))
      );
    },

    // `foo (1) { }` gives the block to `foo`.
    _parenthesized_argument: ($) => $.parenthesized_statements,

    command_argument_list: ($) => prec.right(commaSep1($._argument)),

    argument_list: ($) => prec.right(seq(token.immediate('('), optional($._argument_list_with_trailing_comma), ')')),

    _argument_list_with_trailing_comma: ($) =>
      seq(commaSep1($._argument), optional(choice(',', $._line_break, 'if', 'unless', 'while', 'until'))),

    _argument: ($) =>
      prec.left(
        PREC.ARGUMENT,
        choice($._expression, $.splat_argument, $.hash_splat_argument, $.forward_argument, $.block_argument, $.pair)
      ),

    forward_argument: () => '...',
    splat_argument: ($) =>
      prec.right(PREC.DEFINED, seq(alias($._splat_star, '*'), optional(choice($._expression, $._no_line_break)))),
    hash_splat_argument: ($) =>
      prec.right(seq(alias($._hash_splat_star_star, '**'), optional(choice($._expression, $._no_line_break)))),
    block_argument: ($) =>
      prec.right(seq(alias($._block_ampersand, '&'), optional(choice($._expression, $._no_line_break)))),

    do_block: ($) =>
      seq(
        'do',
        $._block_scope_open,
        optional($._terminator),
        optional(seq(field('parameters', $.block_parameters), optional($._terminator))),
        optional(field('body', $.body_statement)),
        'end',
        $._scope_close
      ),

    block: ($) =>
      prec(
        PREC.CURLY_BLOCK,
        seq(
          $._block_open,
          $._block_scope_open,
          optional(seq(field('parameters', $.block_parameters), optional($._terminator))),
          optional(field('body', $.block_body)),
          '}',
          $._scope_close
        )
      ),

    // Where both a block and a hash argument can start (`foo {`), the `{` would otherwise be shared until the contents
    // pick one. Reducing the brace on its own forces the choice right after it, and the precedence makes it a block, as
    // in Ruby.
    _block_open: () => prec(PREC.CURLY_BLOCK, '{'),

    assignment: ($) => prec.right(PREC.ASSIGN, seq(field('left', $._lhs), '=', field('right', $._right_hand_side))),
    _list_assignment: ($) =>
      prec.right(PREC.ASSIGN, seq(field('left', $._lhs), '=', field('right', $._multiple_values))),
    _multiple_values: ($) => choice(alias($._splat_value, $.splat_argument), $.right_assignment_list),
    _multiple_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(field('left', $.left_assignment_list), '=', field('right', choice($._right_hand_side, $._multiple_values)))
      ),

    operator_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._lhs),
          field('operator', choice('+=', '-=', '*=', '**=', '/=', '||=', '|=', '&&=', '&=', '%=', '>>=', '<<=', '^=')),
          field('right', $._right_hand_side)
        )
      ),

    conditional: ($) =>
      prec.right(
        PREC.CONDITIONAL,
        seq(
          field('condition', $._expression),
          '?',
          field('consequence', $._expression),
          optional($._line_break),
          alias($._conditional_colon, ':'),
          field('alternative', $._expression)
        )
      ),

    range: ($) => {
      const begin = field('begin', $._expression);
      const end = field('end', $._expression);
      const operator = field('operator', choice('..', '...'));
      // `_no_line_break` never matches; it tells the scanner that the end may follow on the next line.
      return prec.right(
        PREC.RANGE,
        choice(seq(begin, operator, optional(choice(end, $._no_line_break))), seq(operator, end))
      );
    },

    binary: ($) => {
      // oxlint-disable typescript/unbound-method -- The DSL's `prec` functions do not use `this`.
      /** @type {[(precedence: number, rule: RuleOrLiteral) => Rule, number, RuleOrLiteral][]} */
      const operators = [
        [prec.left, PREC.BOOLEAN_OR, '||'],
        [prec.left, PREC.BOOLEAN_AND, '&&'],
        [prec.left, PREC.SHIFT, choice('<<', '>>')],
        [prec.left, PREC.COMPARISON, choice('<', '<=', '>', '>=')],
        [prec.left, PREC.BITWISE_AND, '&'],
        [prec.left, PREC.BITWISE_OR, choice('^', '|')],
        [prec.left, PREC.ADDITIVE, choice(alias($._binary_plus, '+'), alias($._binary_minus, '-'))],
        [prec.left, PREC.MULTIPLICATIVE, choice(alias($._binary_slash, '/'), '%', alias($._binary_star, '*'))],
        [prec.right, PREC.RELATIONAL, choice('==', '!=', '===', '<=>', '=~', '!~')],
        [prec.right, PREC.EXPONENTIAL, alias($._binary_star_star, '**')],
      ];
      // oxlint-enable typescript/unbound-method

      return choice(
        ...operators.map(([fn, precedence, operator]) =>
          fn(precedence, seq(field('left', $._expression), field('operator', operator), field('right', $._expression)))
        )
      );
    },

    unary: ($) =>
      unaryExpression(
        choice(
          alias($._unary_minus, '-'),
          alias($._binary_minus, '-'),
          alias($._unary_plus, '+'),
          alias($._binary_plus, '+')
        ),
        $._expression
      ),

    // `not` binds tightly only to adjacent parentheses: `not (a).b` negates `(a).b`.
    parenthesized_unary: ($) =>
      prec(
        PREC.CALL,
        choice(
          seq(field('operator', 'defined?'), field('operand', $.parenthesized_statements)),
          seq(
            field('operator', 'not'),
            field('operand', alias($._adjacent_parenthesized_statements, $.parenthesized_statements))
          )
        )
      ),

    _adjacent_parenthesized_statements: ($) => seq(token.immediate('('), optional($._statements), ')'),

    unary_literal: ($) =>
      prec.right(
        PREC.UNARY_MINUS,
        seq(
          field('operator', choice(alias($._unary_minus_num, '-'), alias($._unary_plus, '+'))),
          field('operand', $._simple_numeric)
        )
      ),

    _literal: ($) => choice($.simple_symbol, $.delimited_symbol, $._numeric, $.line, $.file, $.encoding),

    _numeric: ($) => choice($._simple_numeric, alias($.unary_literal, $.unary)),

    _simple_numeric: ($) => choice($.integer, $.float, $.complex, $.rational),

    right_assignment_list: ($) => prec(-1, seq($._assignment_element, repeat1(seq(',', $._assignment_element)))),
    _assignment_element: ($) => prec(PREC.PATTERN + 1, choice($._expression, alias($._splat_value, $.splat_argument))),

    // Unlike an argument, an assigned splat always has an operand, so no binary operator can follow its `*`.
    _splat_value: ($) => seq(alias($._splat_star, '*'), $._expression),

    left_assignment_list: ($) => $._mlhs,
    _mlhs: ($) =>
      prec.left(
        -1,
        seq(
          choice(alias($._multi_target, $.identifier), $._lhs, $.rest_assignment, $.destructured_left_assignment),
          repeat(seq(',', $._assignment_target)),
          optional(',')
        )
      ),
    _binding_lhs: ($) => choice(alias($._binding_target, $.identifier), $._lhs),
    _assignment_target: ($) => choice($._binding_lhs, $.rest_assignment, $.destructured_left_assignment),
    destructured_left_assignment: ($) => prec(-1, seq('(', $._mlhs, ')')),
    rest_assignment: ($) => prec(-1, seq('*', optional($._binding_lhs))),

    _function_identifier: ($) => choice(alias($.identifier_suffix, $.identifier), alias($.constant_suffix, $.constant)),
    _function_identifier_call: ($) => prec.left(field('method', $._function_identifier)),
    _lhs: ($) => prec.left(choice($._non_attribute_lhs, alias($._call, $.call))),
    _non_attribute_lhs: ($) =>
      prec.left(
        choice(
          $._variable,
          // A known local, which cannot be a method call.
          alias($._local_variable, $.identifier),
          $.true,
          $.false,
          $.nil,
          $.scope_resolution,
          $.element_reference
        )
      ),

    _variable: ($) => prec.left(choice($.self, $._nonlocal_variable, $._callable, $.super)),
    _callable: ($) => prec.right(choice($.identifier, $.constant)),

    operator: () =>
      choice(
        '|',
        '^',
        '&',
        '<=>',
        '==',
        '===',
        '=~',
        '>',
        '>=',
        '<',
        '<=',
        '+',
        '!=',
        '-',
        '*',
        '/',
        '%',
        '!',
        '!~',
        '**',
        '<<',
        '>>',
        '~',
        '!@',
        '+@',
        '-@',
        '~@',
        '[]',
        '[]=',
        '`'
      ),

    _method_name: ($) =>
      choice(
        $._method_identifier,
        $._function_identifier,
        $.constant,
        $.setter,
        $.simple_symbol,
        $.delimited_symbol,
        $.operator,
        $._nonlocal_variable
      ),

    _method_identifier: ($) =>
      choice(
        reserved('name', $.identifier),
        alias($.self, $.identifier),
        alias($.super, $.identifier),
        alias($.true, $.identifier),
        alias($.false, $.identifier),
        alias($.nil, $.identifier)
      ),

    _nonlocal_variable: ($) => choice($.instance_variable, $.class_variable, $.global_variable),

    setter: ($) =>
      seq(field('name', choice($._method_identifier, alias($.constant, $.identifier))), token.immediate('=')),

    undef: ($) => seq('undef', commaSep1($._method_name)),
    alias: ($) => seq('alias', field('name', $._method_name), field('alias', $._method_name)),

    // The scanner ends a line comment at an included range boundary (`<% # note %>` in a template), which the internal
    // lexer would cross.
    comment: ($) =>
      choice(
        $._line_comment,
        token(
          prec(
            PREC.COMMENT,
            choice(
              seq('#', /.*/),
              // An embedded document ends only at a line starting with `=end` and a blank or the line end.
              seq(
                /=begin.*\r?\n/,
                repeat(/([^=\r\n].*|=|=[^e\r\n].*|=e|=e[^n\r\n].*|=en|=en[^d\r\n].*|=end[^ \t\f\v\r\n].*)?\r?\n/),
                /=end([ \t\f\v\r].*)?/
              )
            )
          )
        )
      ),

    integer: () => /0[bB][01](_?[01])*|0[oO]?[0-7](_?[0-7])*|(0[dD])?\d(_?\d)*|0[xX][0-9a-fA-F](_?[0-9a-fA-F])*/,
    _int_or_float: ($) => choice($.integer, $.float),
    // oxlint-disable-next-line no-useless-escape -- The regex source reaches src/grammar.json as written, so it keeps upstream's spelling.
    float: () => /\d(_?\d)*(\.\d)?(_?\d)*([eE][\+-]?\d(_?\d)*)?/,
    complex: ($) =>
      choice(
        seq($._int_or_float, alias($._imaginary_suffix, 'i')),
        seq(alias($._int_or_float, $.rational), alias($._rational_imaginary_suffix, 'ri'))
      ),
    rational: ($) => seq($._int_or_float, alias($._rational_suffix, 'r')),
    super: () => 'super',
    self: () => 'self',
    true: () => 'true',
    false: () => 'false',
    nil: () => 'nil',

    constant: () => token(seq(UPPER_ALPHA_CHAR, IDENTIFIER_CHARS)),
    constant_suffix: ($) => $._constant_suffix,
    identifier: () => token(seq(LOWER_ALPHA_CHAR, IDENTIFIER_CHARS)),
    identifier_suffix: ($) => $._identifier_suffix,
    instance_variable: () => token(seq('@', ALPHA_CHAR, IDENTIFIER_CHARS)),
    class_variable: () => token(seq('@@', ALPHA_CHAR, IDENTIFIER_CHARS)),

    global_variable: () =>
      token(
        choice(
          /\$(-[a-zA-Z0-9_]|[!@&`'+~=/\\,;.<>*$?:"]|[0-9]+)/,
          // oxlint-disable-next-line no-control-regex -- The class names every non-ASCII character.
          seq('$-', /[^\u0000-\u007F]/),
          seq('$', ALPHA_CHAR, IDENTIFIER_CHARS)
        )
      ),

    chained_string: ($) => seq($.string, repeat1($.string)),

    character: () => /\?(\\([MC]-|c))*(\\([ \t]|\r?\n|\S(\{[0-9A-Fa-f]*\}|[0-9A-Fa-f]*))|\S)/,

    interpolation: ($) =>
      choice(seq('#{', optional($._statements), '}'), seq($._short_interpolation, $._nonlocal_variable)),

    string: ($) => seq(alias($._string_start, '"'), optional($._literal_contents), alias($._string_end, '"')),

    _label_string: ($) =>
      seq(alias($._string_start, '"'), optional($._literal_contents), alias($._label_string_end, '"')),

    subshell: ($) => seq(alias($._subshell_start, '`'), optional($._literal_contents), alias($._string_end, '`')),

    string_array: ($) =>
      seq(
        alias($._string_array_start, '%w('),
        repeat(seq(optional(alias($._literal_contents, $.bare_string)), $._word_separator)),
        optional(alias($._literal_contents, $.bare_string)),
        alias($._string_end, ')')
      ),

    symbol_array: ($) =>
      seq(
        alias($._symbol_array_start, '%i('),
        repeat(seq(optional(alias($._literal_contents, $.bare_symbol)), $._word_separator)),
        optional(alias($._literal_contents, $.bare_symbol)),
        alias($._string_end, ')')
      ),

    delimited_symbol: ($) =>
      seq(alias($._symbol_start, ':"'), optional($._literal_contents), alias($._string_end, '"')),

    regex: ($) => seq(alias($._regex_start, '/'), optional($._literal_contents), alias($._string_end, '/')),

    heredoc_body: ($) => seq($._heredoc_body_start, repeat(literalPart($, $.heredoc_content)), $.heredoc_end),

    _literal_contents: ($) => repeat1(literalPart($, $.string_content)),

    // https://ruby-doc.org/core-2.5.0/doc/syntax/literals_rdoc.html#label-Strings
    escape_sequence: () =>
      token(
        seq(
          '\\',
          choice(
            /\r\n/,
            seq(
              choice(
                seq(choice('c', 'C-'), optional(String.raw`\M-`)),
                seq('M-', optional(choice(String.raw`\c`, String.raw`\C-`)))
              ),
              choice(/[^\\]/, seq('\\', choice(/\r\n/, /x[0-9a-fA-F]{1,2}/, /[0-7]{1,3}/, /[^uUx0-7cCM]/)))
            ),
            /[^ux0-7cCM]/, // single character
            /x[0-9a-fA-F]{1,2}/, // hex code
            /[0-7]{1,3}/, // octal
            /u[0-9a-fA-F]{4}/, // single unicode
            /u\{[0-9a-fA-F ]+\}/ // multiple unicode
          )
        )
      ),

    array: ($) => seq('[', optional($._argument_list_with_trailing_comma), ']'),

    hash: ($) =>
      seq(
        '{',
        optional(
          seq(
            commaSep1(choice($.pair, $.hash_splat_argument)),
            optional(choice(',', $._line_break, 'if', 'unless', 'while', 'until'))
          )
        ),
        '}'
      ),

    pair: ($) =>
      prec.right(
        choice(
          // `=>` after the first argument continues that argument instead of matching the whole command against a pattern.
          prec.right(PREC.PAIR, seq(field('key', $._expression), '=>', field('value', $._expression))),
          seq(field('key', alias($._label_string, $.string)), token.immediate(':'), field('value', $._expression)),
          seq(
            field('key', $.hash_key_symbol),
            token.immediate(':'),
            choice(
              field('value', optional($._expression)),
              // This alternative never matches, because '_no_line_break' tokens do not exist.
              // The purpose is give a hint to the scanner that it should not produce any line-break
              // terminators at this point.
              $._no_line_break
            )
          )
        )
      ),

    lambda: ($) =>
      seq(
        '->',
        $._lambda_scope_open,
        field(
          'parameters',
          optional(
            choice(
              alias($._parenthesized_lambda_parameters, $.lambda_parameters),
              alias($._bare_lambda_parameters, $.lambda_parameters)
            )
          )
        ),
        field('body', choice(alias($._lambda_block, $.block), $.do_block)),
        $._scope_close
      ),

    // As with parse.y's tLAMBEG, the scanner emits this `{` where a lambda body can start, so that it opens the body
    // after bare parameters even where a parameter default could take a block or start a hash (`-> a=b() { }`,
    // `-> x: { }`).
    _lambda_block: ($) =>
      seq(
        alias($._lambda_brace, '{'),
        $._block_scope_open,
        optional(seq(field('parameters', $.block_parameters), optional($._terminator))),
        optional(field('body', $.block_body)),
        '}',
        $._scope_close
      ),

    _bare_lambda_parameters: ($) => sep1($._simple_formal_parameter, ','),

    _parenthesized_lambda_parameters: ($) =>
      seq(
        '(',
        optional(seq(commaSep1($._enclosed_formal_parameter), optional($._line_break))),
        optional(seq(';', sep1(field('locals', $._parameter_name), ','))),
        ')'
      ),

    empty_statement: () => prec(-1, ';'),

    _terminator: ($) => choice($._line_break, ';'),
  },
});

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} rest
 * @param {RuleOrLiteral} splat
 * @param {RuleOrLiteral} trailingComma
 */
function arrayPatternBody($, rest, splat, trailingComma) {
  return prec.right(
    choice(
      seq($._pattern_expr, trailingComma),
      seq($._pattern_expr, ',', choice($._pattern_expr, rest)),
      seq(splat, repeat(seq(',', $._pattern_expr)))
    )
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} splat
 */
function findPatternBody($, splat) {
  return seq(splat, repeat1(seq(',', $._pattern_expr)), ',', splat);
}

/**
 * @param {Rule} keyword
 * @param {Rule} rest
 */
function hashPatternBody(keyword, rest) {
  return prec.right(choice(seq(commaSep1(keyword), optional(seq(',', optional(rest)))), rest));
}

/**
 * @param {RuleOrLiteral} sign
 * @param {RuleOrLiteral} operand
 * @param {RuleOrLiteral} [argument]
 */
function unaryExpression(sign, operand, argument = operand) {
  return choice(
    prec(PREC.DEFINED, seq(field('operator', 'defined?'), field('operand', argument))),
    prec.right(PREC.UNARY_MINUS, seq(field('operator', sign), field('operand', operand))),
    prec.right(PREC.COMPLEMENT, seq(field('operator', choice('!', '~')), field('operand', operand)))
  );
}

/**
 * Creates a rule to match one or more of the rules separated by `separator`
 *
 * @param {RuleOrLiteral} rule
 *
 * @param {RuleOrLiteral} separator
 *
 * @returns {SeqRule}
 */
function sep1(rule, separator) {
  return seq(rule, repeat(seq(separator, rule)));
}

/**
 * Creates a rule to match one or more of the rules separated by a comma
 *
 * @param {RuleOrLiteral} rule
 *
 * @returns {SeqRule}
 */
function commaSep1(rule) {
  return sep1(rule, ',');
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {string} keyword
 */
function jumpCommand($, keyword) {
  return choice(
    prec.left(seq(keyword, alias($.command_argument_list, $.argument_list))),
    prec(1, seq(keyword, alias($._range_first_argument_list, $.argument_list)))
  );
}

/** @param {GrammarSymbols<string>} $
 * @param {Rule} statements */
function thenBody($, statements) {
  return choice(seq($._terminator, statements), seq(optional($._terminator), 'then', optional(statements)));
}

/** @param {GrammarSymbols<string>} $
 * @param {Rule} content */
function literalPart($, content) {
  return choice(content, $.interpolation, $.escape_sequence, alias($._literal_continuation, $.escape_sequence));
}
