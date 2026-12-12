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
    $._command_arguments,
    $._command_head,
    $._call_prefix,
    $._call_operator,
    $._method_identifier,
    $._operator_operand,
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
    '/',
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
    $._operand_heredoc,
    $._multi_target,
    $._binding_target,
    $._bare_pattern_key,
    $._command_scope_close,
    // The scanner never emits this token. It keeps the method scope open for an inner `in` predicate.
    $._pattern_in,
    // This lookahead marks a method scope whose following do block belongs to the enclosing call.
    $._method_argument,
    $._method_scope_open,
    $._class_scope_open,
    $._state_limit,
    $._qualified_colon,
  ],

  extras: ($) => [$.comment, $.heredoc_body, /\s/, /\\\r?\n/],

  word: ($) => $.identifier,
  reserved: {
    global: () => ['do', 'else', 'elsif', 'end', 'ensure', 'in', 'rescue', 'then', 'when'],
    name: () => [],
  },

  supertypes: ($) => [
    $._statement,
    $._arg,
    $._method_name,
    $._expression,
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
        alias($._statement_test, $.test_pattern),
        $.begin_block,
        $.end_block,
        $._statement_expression
      ),

    _statement_expression: ($) =>
      prec.left(1, choice(alias($._bare_command, $.call), $.match_pattern, $._pattern_expression)),
    _pattern_expression: ($) => prec(-1, choice($.test_pattern, $._expression)),

    method: ($) => seq('def', $._method_scope_open, $._method_rest, $._scope_close),

    singleton_method: ($) => seq('def', $._singleton_method_object, $._method_rest, $._scope_close),

    _singleton_method_object: ($) =>
      seq(
        choice(
          seq($._method_scope_open, field('object', choice($._variable, $.nil, $.true, $.false))),
          seq('(', field('object', $._arg), ')', $._scope_open)
        ),
        choice('.', '::')
      ),

    // An endless definition whose body is a command call (`def name = raise Error, "message"`) ends its statement, so
    // it is no primary expression.
    _command_method: ($) => seq('def', $._method_scope_open, $._command_method_rest),

    _command_singleton_method: ($) => seq('def', $._singleton_method_object, $._command_method_rest),

    _endless_header: ($) =>
      seq(field('name', $._method_name), optional(field('parameters', alias($.parameters, $.method_parameters))), '='),
    _command_method_rest: ($) =>
      seq(
        $._endless_header,
        choice(
          seq(field('body', $._endless_command), $._command_scope_close),
          seq(field('body', alias($._rescued_endless_command, $.rescue_modifier)), $._scope_close)
        )
      ),

    _endless_command: ($) =>
      choice(
        alias($.command_call, $.call),
        alias($.return_command, $.return),
        alias($.yield_command, $.yield),
        alias($._negated_endless_command, $.unary)
      ),

    _negated_endless_command: ($) =>
      prec.right(
        PREC.NOT,
        seq(
          field('operator', 'not'),
          field('operand', choice($._expression, alias($._negated_pattern, $.test_pattern)))
        )
      ),

    _negated_pattern: ($) =>
      prec(
        PREC.PATTERN,
        seq(
          field('value', $._non_bare_expression),
          choice('in', $._pattern_in),
          field('pattern', $._pattern_top_expr_body)
        )
      ),

    _rescued_endless_command: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._endless_command), 'rescue', field('handler', $._arg))),

    _method_rest: ($) =>
      choice(
        seq($._endless_header, field('body', $._arg_rhs)),
        seq(
          field('name', $._method_name),
          choice(
            seq(field('parameters', alias($.parameters, $.method_parameters)), optional($._terminator)),
            seq(optional(field('parameters', alias($.bare_parameters, $.method_parameters))), $._terminator)
          ),
          optional(field('body', $.body_statement)),
          'end'
        )
      ),

    rescue_modifier_arg: ($) => prec(PREC.RESCUE, seq(field('body', $._arg), 'rescue', field('handler', $._arg))),

    // Shift rescue directly after an argument before assignment can reduce, including calls with blocks.
    rescue_modifier_expression: ($) =>
      prec(PREC.RESCUE, seq(field('body', choice($._arg, $._expression)), 'rescue', field('handler', $._expression))),

    parameters: ($) => seq('(', commaSep($._formal_parameter), ')'),

    bare_parameters: ($) => seq($._simple_formal_parameter, repeat(seq(',', $._formal_parameter))),

    block_parameters: ($) =>
      seq(
        '|',
        seq(commaSep($._formal_parameter), optional(',')),
        optional(seq(';', sep1(field('locals', $._parameter_name), ','))), // Block shadow args e.g. {|; a, b| ...}
        '|'
      ),

    _formal_parameter: ($) => choice($._simple_formal_parameter, alias($.parameters, $.destructured_parameter)),

    _simple_formal_parameter: ($) =>
      choice(
        $._parameter_name,
        $.splat_parameter,
        $.hash_splat_parameter,
        $.hash_splat_nil,
        $.forward_parameter,
        $.block_parameter,
        $.keyword_parameter,
        $.optional_parameter
      ),

    _parameter_name: ($) => alias($._parameter_binding, $.identifier),

    forward_parameter: () => '...',

    splat_parameter: ($) => prec.right(-2, seq('*', field('name', optional($._parameter_name)))),
    hash_splat_parameter: ($) => seq('**', field('name', optional($._parameter_name))),
    hash_splat_nil: () => seq('**', 'nil'),
    block_parameter: ($) => seq('&', field('name', optional($._parameter_name))),
    keyword_parameter: ($) =>
      prec.right(
        PREC.BITWISE_OR + 1,
        seq(field('name', $._parameter_name), token.immediate(':'), field('value', optional($._value_arg)))
      ),
    optional_parameter: ($) =>
      prec(PREC.BITWISE_OR + 1, seq(field('name', $._parameter_name), '=', field('value', $._value_arg))),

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

    superclass: ($) => seq('<', $._expression),

    singleton_class: ($) =>
      seq(
        'class',
        alias($._singleton_class_left_angle_left_langle, '<<'),
        field('value', $._expression),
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

    _jump_command_arguments: ($) => choice($._operand_heredoc, alias($.command_argument_list, $.argument_list)),
    return_command: ($) => prec.left(seq('return', $._jump_command_arguments)),
    yield_command: ($) => prec.left(seq('yield', alias($.command_argument_list, $.argument_list))),
    break_command: ($) => prec.left(seq('break', $._jump_command_arguments)),
    next_command: ($) => prec.left(seq('next', $._jump_command_arguments)),
    return: () => prec.left('return'),
    yield: ($) => prec.left(seq('yield', optional($.argument_list))),
    break: () => prec.left('break'),
    next: () => prec.left('next'),
    redo: ($) => prec.left(seq('redo', optional($.argument_list))),
    retry: ($) => prec.left(seq('retry', optional($.argument_list))),

    if_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'if', field('condition', $._statement_expression))),

    unless_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'unless', field('condition', $._statement_expression))),

    while_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'while', field('condition', $._statement_expression))),

    until_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'until', field('condition', $._statement_expression))),

    rescue_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'rescue', field('handler', $._statement_expression))),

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

    _case_value: ($) => prec.left($._statement),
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
        seq(optional($._line_break), field('value', $._case_value)),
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
        choice($._terminator, field('body', alias($._in_body, $.then)))
      ),

    _in_statements: ($) =>
      choice(
        $._statements,
        prec(
          2,
          seq(
            optional($._terminated_statements),
            choice(
              alias($._bare_command, $.call),
              alias($._receiver_command, $.call),
              alias($._clause_assignment, $.assignment),
              alias($._attribute_assignment, $.assignment)
            )
          )
        )
      ),
    _in_body: ($) => thenBody($, $._in_statements),

    pattern: ($) => choice($._arg, $.splat_argument),

    _guard: ($) => choice($.if_guard, $.unless_guard),

    if_guard: ($) => seq('if', field('condition', $._statement_expression)),

    unless_guard: ($) => seq('unless', field('condition', $._statement_expression)),

    _pattern_top_expr_body: ($) =>
      prec(
        -1,
        choice(
          $._pattern_expr,
          alias($._array_pattern_n, $.array_pattern),
          alias($._find_pattern_body, $.find_pattern),
          alias($._bare_hash_pattern_body, $.hash_pattern)
        )
      ),

    _array_pattern_n: ($) =>
      prec.right(
        choice(
          seq($._pattern_expr, alias(',', $.splat_parameter)),
          seq($._pattern_expr, ',', choice($._pattern_expr, $._array_pattern_n)),
          seq($.splat_parameter, repeat(seq(',', $._pattern_expr)))
        )
      ),

    _pattern_expr: ($) => choice($.as_pattern, $._pattern_expr_alt),

    as_pattern: ($) => seq(field('value', $._pattern_expr), '=>', field('name', $._parameter_name)),

    _pattern_expr_alt: ($) => choice($.alternative_pattern, $._pattern_expr_basic),

    alternative_pattern: ($) =>
      seq(
        field('alternatives', $._pattern_expr_basic),
        repeat1(seq('|', field('alternatives', $._pattern_expr_basic)))
      ),

    _array_pattern_body: ($) => choice($._pattern_expr, $._array_pattern_n),

    array_pattern: ($) =>
      prec.right(
        -1,
        choice(
          seq('[', optional($._array_pattern_body), ']'),
          seq(field('class', $._pattern_constant), token.immediate('['), optional($._array_pattern_body), ']'),
          seq(field('class', $._pattern_constant), token.immediate('('), optional($._array_pattern_body), ')')
        )
      ),

    _find_pattern_body: ($) => seq($.splat_parameter, repeat1(seq(',', $._pattern_expr)), ',', $.splat_parameter),
    find_pattern: ($) =>
      choice(
        seq('[', $._find_pattern_body, ']'),
        seq(field('class', $._pattern_constant), token.immediate('['), $._find_pattern_body, ']'),
        seq(field('class', $._pattern_constant), token.immediate('('), $._find_pattern_body, ')')
      ),

    _bare_hash_pattern_body: ($) =>
      hashPatternBody(alias($._bare_keyword_pattern, $.keyword_pattern), $._hash_pattern_any_rest),
    _hash_pattern_body: ($) => hashPatternBody($.keyword_pattern, $._hash_pattern_any_rest),

    _bare_keyword_pattern: ($) =>
      keywordPattern(alias($._bare_pattern_key, $.hash_key_symbol), $._pattern_key, $._pattern_expr),
    keyword_pattern: ($) =>
      keywordPattern(alias($._binding_target, $.hash_key_symbol), $._pattern_key, $._pattern_expr),

    _pattern_key: ($) =>
      choice(
        alias(reserved('name', $.identifier), $.hash_key_symbol),
        alias($.constant, $.hash_key_symbol),
        alias($.identifier_suffix, $.hash_key_symbol),
        alias($.constant_suffix, $.hash_key_symbol),
        $.string
      ),

    _hash_pattern_any_rest: ($) => choice($.hash_splat_parameter, $.hash_splat_nil),

    hash_pattern: ($) =>
      prec.right(
        -1,
        choice(
          seq('{', optional($._hash_pattern_body), '}'),
          seq(field('class', $._pattern_constant), token.immediate('['), $._hash_pattern_body, ']'),
          seq(field('class', $._pattern_constant), token.immediate('('), $._hash_pattern_body, ')')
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

    parenthesized_pattern: ($) => seq('(', $._pattern_expr, ')'),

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

    _pattern_primitive: ($) => choice($._pattern_literal, $._pattern_lambda),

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

    expression_reference_pattern: ($) => seq('^', '(', field('value', $._expression), ')'),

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

    begin: ($) => seq('begin', optional($._terminator), optional($._body_statement), 'end'),

    ensure: ($) => seq('ensure', optional($._statements)),

    rescue: ($) =>
      seq(
        'rescue',
        field('exceptions', optional($.exceptions)),
        field('variable', optional($.exception_variable)),
        choice($._terminator, field('body', $.then))
      ),

    exceptions: ($) => commaSep1(choice($._arg, $.splat_argument)),

    exception_variable: ($) => seq('=>', $._binding_lhs),

    body_statement: ($) => $._body_statement,

    _body_statement: ($) =>
      choice(
        seq($._statements, repeat(choice($.rescue, $.else, $.ensure))),
        seq(optional($._statements), repeat1(choice($.rescue, $.else, $.ensure)))
      ),

    // Method calls without parentheses (aka "command calls") are only allowed
    // in certain positions, like the top-level of a statement, the condition
    // of a postfix control-flow operator like `if`, or as the value of a
    // control-flow statement like `return`. In many other places, they're not
    // allowed.
    //
    // Because of this distinction, a lot of rules have two variants: the
    // normal variant, which can appear anywhere that an expression is valid,
    // and the "command" varaint, which is only valid in a more limited set of
    // positions, because it can contain "command calls".
    //
    // The `_expression` rule can appear in relatively few places, but can
    // contain command calls. The `_arg` rule can appear in many more places,
    // but requires a bare command call to be grouped or completed by a block.
    // This naming convention is based on Ruby's standard grammar.
    _expression: ($) => choice(alias($._bare_command, $.call), $._non_bare_expression),
    _non_bare_expression: ($) =>
      choice(
        alias($.command_binary, $.binary),
        alias($.command_unary, $.unary),
        alias($.command_assignment, $.assignment),
        alias($.command_operator_assignment, $.operator_assignment),
        alias($._non_bare_command, $.call),
        $._command_definition,
        alias($.return_command, $.return),
        alias($.yield_command, $.yield),
        alias($.break_command, $.break),
        alias($.next_command, $.next),
        $._arg
      ),

    _command_definition: ($) =>
      choice(alias($._command_method, $.method), alias($._command_singleton_method, $.singleton_method)),

    match_pattern: ($) =>
      prec(
        PREC.PATTERN,
        seq(field('value', choice($._arg, $._command_definition)), '=>', field('pattern', $._pattern_top_expr_body))
      ),

    _statement_test: ($) =>
      prec(-1, seq(field('value', $._statement), 'in', field('pattern', $._pattern_top_expr_body))),

    test_pattern: ($) =>
      prec(PREC.PATTERN, seq(field('value', $._expression), 'in', field('pattern', $._pattern_top_expr_body))),

    _arg: ($) => $._operator_operand,
    _operator_operand: ($) => choice($.return, $.break, $.next, $._value_arg),
    _value_arg: ($) =>
      choice(
        alias($._unary_minus_pow, $.unary),
        $._primary,
        $.assignment,
        $.operator_assignment,
        $.conditional,
        $.range,
        $.binary,
        $.unary
      ),

    _unary_minus_pow: ($) =>
      seq(field('operator', alias($._unary_minus_num, '-')), field('operand', alias($._pow, $.binary))),
    _pow: ($) =>
      prec.right(
        PREC.EXPONENTIAL,
        seq(
          field('left', $._simple_numeric),
          field('operator', alias($._binary_star_star, '**')),
          field('right', $._value_arg)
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
    _command_arguments: ($) => field('arguments', alias($._call_arguments, $.argument_list)),
    _command_head: ($) => choice($._call, $._bare_method, field('method', $.super)),

    command_call: ($) => choice($._bare_command, $._non_bare_command),
    _non_bare_command: ($) => choice($._receiver_command, seq(field('method', $.super), $._command_arguments)),
    _receiver_command: ($) => seq($._call, $._command_arguments),
    _bare_command: ($) => seq($._bare_method, $._command_arguments),

    _call_with_args: ($) => seq(choice($._command_head, $._call_prefix), field('arguments', $.argument_list)),
    call: ($) => {
      const receiver = $._command_head;

      const receiverArguments = $._call_with_args;

      const block = field('block', $.block);
      const doBlock = field('block', $.do_block);
      return choice(
        receiverArguments,
        seq(receiver, prec(PREC.CURLY_BLOCK, seq($._command_arguments, block))),
        seq(receiver, prec(PREC.DO_BLOCK, seq($._command_arguments, doBlock))),
        prec(PREC.CURLY_BLOCK, seq(receiverArguments, block)),
        prec(PREC.DO_BLOCK, seq(receiverArguments, doBlock)),
        prec(PREC.CURLY_BLOCK, seq(receiver, block)),
        prec(PREC.DO_BLOCK, seq(receiver, doBlock))
      );
    },

    _call_arguments: ($) =>
      prec.right(commaSep1(choice($._argument, seq('def', optional(seq('(', $._arg, ')')), $._method_argument)))),
    command_argument_list: ($) => prec.right(commaSep1($._argument)),

    argument_list: ($) => prec.right(seq(token.immediate('('), optional($._argument_list_with_trailing_comma), ')')),

    _argument_list_with_trailing_comma: ($) => prec.right(seq(commaSep1($._argument), optional(','))),

    _argument: ($) =>
      prec.left(
        PREC.PATTERN + 1,
        choice($._expression, $.splat_argument, $.hash_splat_argument, $.forward_argument, $.block_argument, $.pair)
      ),

    forward_argument: () => '...',
    splat_argument: ($) => prec.right(seq(alias($._splat_star, '*'), optional($._arg))),
    hash_splat_argument: ($) => prec.right(seq(alias($._hash_splat_star_star, '**'), optional($._arg))),
    block_argument: ($) => prec.right(seq(alias($._block_ampersand, '&'), optional($._arg))),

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
          field('parameters', optional($.block_parameters)),
          optional(field('body', $.block_body)),
          '}',
          $._scope_close
        )
      ),

    // Where both a block and a hash argument can start (`foo {`), the `{` would otherwise be shared until the contents
    // pick one. Reducing the brace on its own forces the choice right after it, and the precedence makes it a block, as
    // in Ruby.
    _block_open: () => prec(PREC.CURLY_BLOCK, '{'),

    _command_rhs: ($) =>
      prec.right(PREC.ASSIGN, choice($._expression, alias($.rescue_modifier_expression, $.rescue_modifier))),
    _arg_rhs: ($) => prec.right(PREC.ASSIGN, choice($._arg, alias($.rescue_modifier_arg, $.rescue_modifier))),
    _assignment_value: ($) => choice($._command_rhs, $._multiple_values),
    _multiple_values: ($) => choice(alias($._splat_value, $.splat_argument), $.right_assignment_list),
    _attribute_assignment_left: ($) => prec.right(PREC.ASSIGN, seq(field('left', alias($._call, $.call)), '=')),
    _ordinary_assignment_left: ($) => prec.right(PREC.ASSIGN, seq(field('left', $._non_attribute_lhs), '=')),
    assignment: ($) => choice(assign($._ordinary_assignment_left, $._arg_rhs), $._attribute_assignment),
    _attribute_assignment: ($) => assign($._attribute_assignment_left, $._arg_rhs),
    _multiple_assignment: ($) => assign(seq(field('left', $.left_assignment_list), '='), $._assignment_value),

    _clause_assignment: ($) =>
      choice(
        assign($._attribute_assignment_left, $._assignment_value),
        assign($._ordinary_assignment_left, $._multiple_values)
      ),

    command_assignment: ($) => choice($._clause_assignment, assign($._ordinary_assignment_left, $._command_rhs)),

    _operator_assignment_left: ($) =>
      seq(
        field('left', $._lhs),
        field('operator', choice('+=', '-=', '*=', '**=', '/=', '||=', '|=', '&&=', '&=', '%=', '>>=', '<<=', '^='))
      ),

    operator_assignment: ($) => prec.right(PREC.ASSIGN, seq($._operator_assignment_left, field('right', $._arg_rhs))),

    command_operator_assignment: ($) =>
      prec.right(PREC.ASSIGN, seq($._operator_assignment_left, field('right', $._command_rhs))),

    conditional: ($) =>
      prec.right(
        PREC.CONDITIONAL,
        seq(field('condition', $._value_arg), '?', field('consequence', $._arg), ':', field('alternative', $._arg))
      ),

    range: ($) => {
      const begin = field('begin', $._value_arg);
      const end = choice($._operand_heredoc, field('end', $._value_arg));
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
        [prec.left, PREC.AND, 'and'],
        [prec.left, PREC.OR, 'or'],
        [prec.left, PREC.BOOLEAN_OR, '||'],
        [prec.left, PREC.BOOLEAN_AND, '&&'],
        [prec.left, PREC.SHIFT, choice('<<', '>>')],
        [prec.left, PREC.COMPARISON, choice('<', '<=', '>', '>=')],
        [prec.left, PREC.BITWISE_AND, '&'],
        [prec.left, PREC.BITWISE_OR, choice('^', '|')],
        [prec.left, PREC.ADDITIVE, choice(alias($._binary_plus, '+'), alias($._binary_minus, '-'))],
        [prec.left, PREC.MULTIPLICATIVE, choice('/', '%', alias($._binary_star, '*'))],
        [prec.right, PREC.RELATIONAL, choice('==', '!=', '===', '<=>', '=~', '!~')],
        [prec.right, PREC.EXPONENTIAL, alias($._binary_star_star, '**')],
      ];
      // oxlint-enable typescript/unbound-method

      return choice(
        ...operators.map(([fn, precedence, operator]) =>
          fn(
            precedence,
            seq(field('left', $._value_arg), field('operator', operator), field('right', $._operator_operand))
          )
        )
      );
    },

    command_binary: ($) =>
      prec.left(
        seq(
          field('left', $._pattern_expression),
          field('operator', choice('or', 'and')),
          field('right', $._statement_expression)
        )
      ),

    unary: ($) =>
      unaryExpression(
        choice(
          alias($._unary_minus, '-'),
          alias($._binary_minus, '-'),
          alias($._unary_plus, '+'),
          alias($._binary_plus, '+')
        ),
        $._operator_operand,
        $._arg
      ),

    command_unary: ($) =>
      choice(
        prec.right(
          PREC.NOT,
          seq(
            field('operator', 'not'),
            field('operand', choice(alias($._bare_command, $.call), $._expression, $.test_pattern))
          )
        ),
        unaryExpression(choice(alias($._unary_minus, '-'), alias($._unary_plus, '+')), $._expression)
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

    right_assignment_list: ($) => prec(-1, commaSep1(choice($._arg, alias($._splat_value, $.splat_argument)))),

    // Unlike an argument, an assigned splat always has an operand, so no binary operator can follow its `*`.
    _splat_value: ($) => seq(alias($._splat_star, '*'), $._arg),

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
    constant_suffix: ($) => choice(token(seq(UPPER_ALPHA_CHAR, IDENTIFIER_CHARS, /[?]/)), $._constant_suffix),
    identifier: () => token(seq(LOWER_ALPHA_CHAR, IDENTIFIER_CHARS)),
    identifier_suffix: ($) => choice(token(seq(LOWER_ALPHA_CHAR, IDENTIFIER_CHARS, /[?]/)), $._identifier_suffix),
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

    character: () => /\?(\\\S(\{[0-9A-Fa-f]*\}|[0-9A-Fa-f]*|-\S([MC]-\S)?)?|\S)/,

    interpolation: ($) =>
      choice(seq('#{', optional($._statements), '}'), seq($._short_interpolation, $._nonlocal_variable)),

    string: ($) => seq(alias($._string_start, '"'), optional($._literal_contents), alias($._string_end, '"')),

    subshell: ($) => seq(alias($._subshell_start, '`'), optional($._literal_contents), alias($._string_end, '`')),

    string_array: ($) =>
      seq(
        alias($._string_array_start, '%w('),
        optional($._word_separator),
        sep(alias($._literal_contents, $.bare_string), $._word_separator),
        optional($._word_separator),
        alias($._string_end, ')')
      ),

    symbol_array: ($) =>
      seq(
        alias($._symbol_array_start, '%i('),
        optional($._word_separator),
        sep(alias($._literal_contents, $.bare_symbol), $._word_separator),
        optional($._word_separator),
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

    hash: ($) => seq('{', optional(seq(commaSep1(choice($.pair, $.hash_splat_argument)), optional(','))), '}'),

    _keyword_key: ($) =>
      choice(
        $.hash_key_symbol,
        alias(reserved('name', $.identifier), $.hash_key_symbol),
        alias($.constant, $.hash_key_symbol),
        alias($.identifier_suffix, $.hash_key_symbol),
        alias($.constant_suffix, $.hash_key_symbol)
      ),

    pair: ($) =>
      prec.right(
        choice(
          seq(field('key', $._arg), '=>', field('value', $._arg)),
          seq(field('key', $.string), token.immediate(':'), field('value', $._arg)),
          seq(
            field('key', $._keyword_key),
            token.immediate(':'),
            choice(
              field('value', optional($._arg)),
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
        $._block_scope_open,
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
        field('parameters', optional($.block_parameters)),
        optional(field('body', $.block_body)),
        '}',
        $._scope_close
      ),

    _bare_lambda_parameters: ($) => sep1($._bare_lambda_parameter, ','),

    // The body follows bare parameters, so their defaults are kept to simple values (`-> x=1 { }`, `-> a=a() { a }`).
    _bare_lambda_parameter: ($) =>
      choice(
        $._parameter_name,
        $.splat_parameter,
        $.hash_splat_parameter,
        $.block_parameter,
        alias($._bare_lambda_keyword_parameter, $.keyword_parameter),
        alias($._bare_lambda_optional_parameter, $.optional_parameter)
      ),

    _bare_lambda_keyword_parameter: ($) =>
      seq(field('name', $._parameter_name), token.immediate(':'), field('value', optional($._bare_lambda_default))),

    _bare_lambda_optional_parameter: ($) =>
      seq(field('name', $._parameter_name), '=', field('value', $._bare_lambda_default)),

    _bare_lambda_default: ($) =>
      prec(
        1,
        choice(
          $._literal,
          $.string,
          $.array,
          $.identifier,
          $.constant,
          $.scope_resolution,
          $.binary,
          $.nil,
          $.true,
          $.false,
          alias($._bare_lambda_default_call, $.call)
        )
      ),

    _bare_lambda_default_call: ($) =>
      choice(
        seq(field('method', $.identifier), field('arguments', $.argument_list)),
        prec(1, seq($._call, optional(field('arguments', $.argument_list))))
      ),

    _parenthesized_lambda_parameters: ($) =>
      seq('(', commaSep($._formal_parameter), optional(seq(';', sep1(field('locals', $._parameter_name), ','))), ')'),

    empty_statement: () => prec(-1, ';'),

    _terminator: ($) => choice($._line_break, ';'),
  },
});

/**
 * @param {Rule} keyword
 * @param {Rule} rest
 */
function hashPatternBody(keyword, rest) {
  return prec.right(choice(seq(commaSep1(keyword), optional(seq(',', optional(rest)))), rest));
}

/**
 * @param {Rule} binding
 * @param {Rule} key
 * @param {Rule} value
 */
function keywordPattern(binding, key, value) {
  return prec.right(-1, seq(field('key', choice(binding, key)), token.immediate(':'), optional(field('value', value))));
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
 * Creates a rule to optionally match one or more of the rules separated by `separator`
 *
 * @param {RuleOrLiteral} rule
 *
 * @param {RuleOrLiteral} separator
 *
 * @returns {ChoiceRule}
 */
function sep(rule, separator) {
  return optional(sep1(rule, separator));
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
 * Creates a rule to optionally match one or more of the rules separated by a comma
 *
 * @param {RuleOrLiteral} rule
 *
 * @returns {ChoiceRule}
 */
function commaSep(rule) {
  return optional(commaSep1(rule));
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

/** @param {Rule} left
 * @param {Rule} right */
function assign(left, right) {
  return prec.right(PREC.ASSIGN, seq(left, field('right', right)));
}
