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
  PATTERN: 6,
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
    $._plain_target,
    $._more_target,
    $._prefixed_argument_operand,
    $._arg_rhs,
    $._call_operator,
    $._body_statement,
  ],
  externals: ($) => [
    $._line_break,
    $._chained_scope_gap,
    $._continued_argument_line,
    $._anonymous_argument_end,
    $._no_line_break,
    $._jump_operand,

    // Delimited literals
    $.simple_symbol,
    $._string_start,
    $._chained_string_start,
    $._word_separator,
    $._literal_escape,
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
    $._unary_plus,
    $._binary_plus,
    $._unary_minus,
    $._unary_minus_num,
    $._binary_minus,
    $._binary_star,
    $._bitwise_and,
    $._singleton_class_left_angle_left_langle,
    $.hash_key_symbol,
    $._identifier_suffix,
    $._constant_suffix,
    $._hash_splat_star_star,
    $._binary_star_star,
    $._modulo_assignment,
    $._element_reference_bracket,
    $._short_interpolation,
    $._line_comment,
    $._block_comment,
    $._uninterpreted,
    $._not_parenthesized,
    $._lambda_brace,
    $._heredoc_resume,
    $._body_comment,
    $._body_line_break,
    $._end_of_source,
    $._endless_equals,
    $._spaced_endless_equals,
    $._local_identifier,
    $.identifier,
    $._parameter_identifier,
    $._local_scope,
    $._method_scope,
    $._class_body_scope,
    $._block_scope,
    $._leave_scope,
    $._binding_identifier,
    $._first_target,
    $._next_target,
    $._statement_semicolon,
    $._commit_targets,
    $._capture_match_operator,
    $._before_match_do,
    $._publish_loop_match,
    $._before_lambda_brace,
    $._leave_assigned_match,
    // Context signal only. A regexp immediately following one of these operators is part of the match's left operand.
    $._strong_regexp_operand,
    $._hash_capture,
    $._unbraced_hash_capture,
    'defined?',
  ],

  extras: ($) => [$.comment, $.heredoc_body, $._heredoc_resume, /[ \t\r\n\f\v]/, /\\\r?\n/],

  word: ($) => $.identifier,

  reserved: {
    global: () => [],
    variables: ($) => ['do', 'in', 'ensure', 'rescue', 'else', $.line, $.file, $.encoding],
    methodNames: () => [],
  },

  conflicts: ($) => [
    [$.call_with_block, $._capture_block_receiver],
    [$._for_value, $.binary],
    [$.binary, $._capture_block_binary],
    [$._arg, $.call_with_block],
    [$._capture_operand, $.call_with_block],
    [$.assignment, $._capture_assignment],
    [$.operator_assignment, $._capture_operator_assignment],
    [$.unary, $._capture_defined],
    [$._for_pattern_arg, $._arg],
    [$._yield_value, $._value_argument_expression, $.pair],
    [$._yield_value, $._value_argument_expression],
    [$._value_argument_expression, $.pair],
    [$._for_definition_arguments, $.command_argument_list],
    [$._for_definition_arguments, $._arg],
    [$._for_definition_block_call, $._super_command, $.command_call_with_block, $.call, $._variable],
    [$._for_pattern_arg, $._pattern_arg],
    [$._for_definition_arguments, $._argument_command_value],
    [$._for_value, $._pattern_arg],
    [$._for_value, $._pattern_arg, $._arg],
    [$._for_value, $._non_pattern_expression],
    [$._for_logical_expression, $._primary],
    [$._for_completed_command, $._chained_test_pattern],
    [$._for_logical_expression, $._command_value],
    [$._for_value, $._command_value],
    [$._for_completed_command, $.command_call],
    [$._for_value, $._for_completed_command],
    [$._for_value, $._arg],
    [$._for_value, $._primary],
    [$._for_logical_expression, $._expression],
    [$._command_not_operand_expression, $._chained_test_pattern, $._negated_chained_test_pattern],
    [
      $._command_not_operand_expression,
      $._chained_test_pattern,
      $._negated_chained_test_pattern,
      $._yield_test_pattern,
    ],
    [$._command_value, $._ordinary_rhs_expression],
    [$._command_value, $._yield_value, $._ordinary_rhs_expression],
    [$._expression, $._test_pattern_not_operand_expression, $._yield_pattern_not_operand_expression],
    [$._command_value, $._command_not_operand_expression, $._yield_value],
    [$._yield_value, $._ordinary_rhs_expression],
    [$._yield_argument_expression, $._yield_assignment_rhs],
    [$._command_value, $._test_pattern_not_operand_expression],
    [$._test_pattern_not_operand_expression, $._yield_pattern_not_operand_expression],
    [$._expression, $._yield_pattern_not_operand_expression],
    [$._command_not_operand_expression, $._yield_value],
    [$._command_not_operand_expression, $._chained_match_pattern, $._yield_value],
    [$._command_not_operand_expression, $._pattern_command_operand_expression],
    [$._command_not_operand_expression, $._chained_match_pattern],
    [$._yield_pattern_not_operand_expression, $._yield_value],
    [$._command_value, $._command_not_operand_expression, $._test_pattern_not_operand_expression],
    [$._command_not_operand_expression, $._test_pattern_not_operand_expression],
    [$._non_pattern_expression, $._command_not_operand_expression],
    [$._expression, $._test_pattern_not_operand_expression],
    [$._expression, $._command_not_operand_expression],
    [$._command_value, $._command_not_operand_expression],
    [$._signed_command_argument_list, $._yield_signed_argument_list],
    [$._chained_match_pattern, $._yield_value],
    [$._endless_body_rescue, $._yield_method_body_rescue],
    [$._pattern_command_not, $._command_not],
    [$._negated_chained_test_pattern, $._yield_test_pattern],
    [$._chained_test_pattern, $._negated_chained_test_pattern, $._yield_test_pattern, $._command_not],
    [$._chained_test_pattern, $._negated_chained_test_pattern, $._command_not],
    [$._command_not, $._test_pattern_not],
    [$.unary, $._command_not],
    [$._command_value, $._argument_command_value, $._yield_value],
    [$._jump_assignment, $.assignment],
    [$._jump_binary, $.binary],
    [$._jump_range, $.range],
    [$._argument_command_value, $._chained_match_pattern, $._yield_value],
    [$._argument_command_value, $._yield_value, $.pair],
    [$._argument_command_value, $._yield_value],
    [$._argument_command_value, $._command_pair_head],
    [$._argument_command_value, $.pair],
    [$._argument_command_value, $._command_definition_pair],
    [$._argument_command_value, $._chained_match_pattern],
    [$._argument_command_value, $._chained_test_pattern],
    [$._command_value, $._argument_command_value],
    [$._command_pair_key_arguments, $._yield_command_pair_key_arguments],
    [$._yield_argument_list, $._yield_call_pair_key_arguments],
    [$.command_call, $._command_pair, $._yield_command_pair],
    [$._command_pair, $._yield_command_pair],
    [$._command_pair_head, $._yield_command_pair_head],
    [$._command_value, $._command_pair, $._yield_command_pair],
    [$._pattern_unary, $.unary],
    [$._arg, $._pattern_arg],
    [$._chained_assignment, $._pattern_chained_assignment],
    [$.command_assignment, $._pattern_command_assignment],
    [$.assignment, $._pattern_assignment],
    [$._command_argument, $._yield_call_pair_key_arguments],
    [$._yield_argument, $._yield_call_pair_key_arguments],
    [$._yield_argument, $._command_argument, $._yield_call_pair_key_arguments],
    [$._yield_argument, $._yield_pair_key_arguments],
    [$._yield_pattern_not, $._test_pattern_not],
    [$._yield_argument_list, $._yield_pair_key_arguments],
    [$._endless_method_rest, $._yield_value],
    [$._endless_command_operand, $._yield_value],
    [$._yield_argument, $._command_argument],
    [$._command_value, $._yield_value, $.pair],
    [$._command_value, $._chained_match_pattern, $._yield_value],
    [$._command_value, $._yield_value],
    [$._yield_value, $.pair],
    [$._yield_value, $._yield_command_pair_head],
    [$._chained_command_argument_list, $.command_argument_list],
    [$._pair_block_argument, $.block_argument],
    [$.command_call_with_block, $._super_command_with_block],
    [$.command_call, $._command_pair],
    [$._command_value, $._command_pair],
    [$._statement, $._chained_test_pattern],
    [$._chained_test_pattern, $.command_call],
    [$._command_value, $._chained_test_pattern],
    [$._non_pattern_expression, $._chained_test_pattern],
    [$._chained_primary, $._chained_lhs],
    [$._command_value, $.pair],
    [$._command_value, $._command_definition_pair],
    [$._chained_match_pattern, $.command_call],
    [$.call, $._variable],
    [$._primary, $.call],
    [$._primary, $._variable],
    [$._primary, $.command_call_with_block, $._variable],
    [$._primary, $._super_command, $.command_call_with_block, $._variable],
    [$._non_pattern_expression, $._chained_match_pattern],
    [$._command_value, $._chained_match_pattern],
    [$._array_pattern_n, $.as_pattern, $._find_pattern_body],
  ],

  supertypes: ($) => [
    $._statement,
    $._argument_expression,
    $._command_value_expression,
    $._ordinary_rhs_expression,
    $._yield_assignment_rhs,
    $._command_not_operand_expression,
    $._yield_not_operand_expression,
    $._test_pattern_not_operand_expression,
    $._yield_pattern_not_operand_expression,
    $._pattern_command_operand_expression,
    $._command_argument_expression,
    $._yield_argument_expression,
    $._value_argument_expression,
    $._pattern_arg,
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
    program: ($) => seq(optional($._statements), optional(seq(alias($._end_of_source, '__END__'), $.uninterpreted))),

    // External extras must yield to the internal lexer after __END__.
    uninterpreted: ($) => choice(/(.|\s)*/, $._uninterpreted),

    block_body: ($) => $._statements,

    _statements: ($) =>
      choice(
        seq(repeat1(choice(seq($._statement, $._terminator), $.empty_statement)), optional($._statement)),
        $._statement
      ),

    begin_block: ($) => seq('BEGIN', '{', optional($._statements), '}'),
    end_block: ($) => seq('END', '{', optional($._statements), '}'),

    _statement: ($) =>
      choice(
        $.undef,
        $.alias,
        $.if_modifier,
        $.unless_modifier,
        $.while_modifier,
        $.until_modifier,
        $.rescue_modifier,
        $.begin_block,
        $.end_block,
        $._expression
      ),

    method: ($) => seq('def', $._method_rest, $._leave_scope),

    singleton_method: ($) => singletonMethod($, $._method_rest, $._leave_scope),

    _method_rest: ($) => seq($._method_header, optional(field('body', $.body_statement)), 'end'),

    // A definition can end wherever an expression can, so the states of a rule ending in its body are copied for each
    // context. The prefixes of definitions are rules of their own so that their states are shared by every context.
    _method_header: ($) =>
      prec.right(
        seq(
          choice(
            seq(field('name', choice($._spaced_definition_name, $.setter, alias('[]=', $.operator))), $._method_scope),
            seq(field('name', $._gapless_definition_name), $._local_scope)
          ),
          choice(
            seq(field('parameters', alias($.parameters, $.method_parameters)), optional($._terminator)),
            seq(field('parameters', alias($.bare_parameters, $.method_parameters)), $._terminator),
            $._body_separator
          )
        )
      ),

    _endless_method_header: ($) => {
      const parameters = seq(
        field('parameters', alias($.parameters, $.method_parameters)),
        alias($._endless_equals, '=')
      );
      return choice(
        seq(
          field('name', $._spaced_definition_name),
          $._method_scope,
          choice(alias($._spaced_endless_equals, '='), parameters)
        ),
        seq(
          field('name', $._gapless_definition_name),
          $._local_scope,
          choice(alias($._endless_equals, '='), parameters)
        )
      );
    },

    _singleton_method_object: ($) =>
      seq(
        choice(
          field(
            'object',
            choice(
              $.super,
              reserved('variables', $.identifier),
              $.constant,
              $.self,
              $.nil,
              $.true,
              $.false,
              $._nonlocal_variable
            )
          ),
          seq('(', field('object', $._arg), ')')
        ),
        choice('.', '::')
      ),

    // As in Ruby's grammar, an endless definition is an argument rather than a primary, so it is never the receiver of a
    // call or element reference.
    _endless_method: ($) => seq('def', $._endless_method_rest),

    _endless_singleton_method: ($) => singletonMethod($, $._endless_method_rest),

    _endless_method_rest: ($) =>
      seq($._endless_method_header, field('body', endlessBody($, $._arg, $._endless_body_rescue))),

    rescue_modifier_arg: ($) => prec(PREC.RESCUE, seq(field('body', $._arg), 'rescue', field('handler', $._arg))),

    _command_value_rescue: ($) =>
      prec(
        PREC.RESCUE,
        seq(field('body', alias($._command_value_expression, $._expression)), 'rescue', field('handler', $._arg))
      ),

    rescue_modifier_expression: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._non_pattern_expression), 'rescue', field('handler', $._arg))),

    _endless_body_rescue: ($) => endlessBodyRescue($, $._arg),

    _command_method: ($) => seq('def', $._command_method_rest),

    _command_singleton_method: ($) => singletonMethod($, $._command_method_rest),

    _command_method_rest: ($) => seq($._endless_method_header, field('body', $._endless_command)),

    // Ruby 4.0's default parser (Prism) lets an endless body hold at most one `rescue`, applied outside any `not`; a
    // further `rescue` applies to the whole definition.
    _endless_command: ($) => choice($._endless_command_operand, alias($._endless_command_rescue, $.rescue_modifier)),

    _endless_command_operand: ($) =>
      choice(
        alias($.command_call, $.call),
        alias($.command_call_with_block, $.call),
        $._chained_arg,
        alias($._chained_assignment, $.assignment),
        alias($._chained_operator_assignment, $.operator_assignment),
        alias($.return_command, $.return),
        alias($.yield_command, $.yield),
        alias($._endless_command_not, $.unary),
        alias($._command_method, $.method),
        alias($._command_singleton_method, $.singleton_method)
      ),

    _endless_command_not: ($) =>
      choice($._test_pattern_not, prec.right(PREC.NOT, seq(field('operator', 'not'), field('operand', $._expression)))),

    _endless_command_rescue: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._endless_command_operand), 'rescue', field('handler', $._arg))),

    parameters: ($) => seq('(', commaSep($._formal_parameter), ')'),

    bare_parameters: ($) => seq($._simple_formal_parameter, repeat(seq(',', $._formal_parameter))),

    block_parameters: ($) =>
      seq(
        '|',
        seq(commaSep($._formal_parameter), optional(',')),
        optional(seq(';', sep1(field('locals', alias($._parameter_identifier, $.identifier)), ','))), // Block shadow args e.g. {|; a, b| ...}
        '|'
      ),

    _formal_parameter: ($) => choice($._simple_formal_parameter, alias($.parameters, $.destructured_parameter)),

    _simple_formal_parameter: ($) =>
      choice(
        alias($._parameter_identifier, $.identifier),
        $.splat_parameter,
        $.hash_splat_parameter,
        $.hash_splat_nil,
        $.forward_parameter,
        $.block_parameter,
        $.keyword_parameter,
        $.optional_parameter
      ),

    forward_parameter: () => '...',

    splat_parameter: ($) =>
      prec.right(-2, seq('*', field('name', optional(alias($._parameter_identifier, $.identifier))))),
    hash_splat_parameter: ($) => seq('**', field('name', optional(alias($._parameter_identifier, $.identifier)))),
    hash_splat_nil: () => seq('**', 'nil'),
    block_parameter: ($) => seq('&', field('name', optional(alias($._parameter_identifier, $.identifier)))),
    keyword_parameter: ($) =>
      prec.right(
        PREC.BITWISE_OR + 1,
        seq(
          field('name', alias($._parameter_identifier, $.identifier)),
          token.immediate(':'),
          field('value', optional($._arg))
        )
      ),
    optional_parameter: ($) =>
      prec(
        PREC.BITWISE_OR + 1,
        seq(field('name', alias($._parameter_identifier, $.identifier)), '=', field('value', $._arg))
      ),

    class: ($) =>
      seq(
        'class',
        field('name', choice($.constant, $.scope_resolution)),
        choice(
          seq(field('superclass', $.superclass), $._terminator, $._local_scope),
          seq($._class_body_scope, optional($._terminator))
        ),
        optional(field('body', $.body_statement)),
        'end',
        $._leave_scope
      ),

    superclass: ($) => seq('<', $._expression),

    singleton_class: ($) =>
      seq(
        'class',
        alias($._singleton_class_left_angle_left_langle, '<<'),
        field('value', $._arg),
        $._terminator,
        $._local_scope,
        optional(field('body', $.body_statement)),
        'end',
        $._leave_scope
      ),

    module: ($) =>
      seq(
        'module',
        field('name', choice($.constant, $.scope_resolution)),
        $._class_body_scope,
        optional($._terminator),
        optional(field('body', $.body_statement)),
        'end',
        $._leave_scope
      ),

    return_command: ($) => prec.left(seq('return', alias($.command_argument_list, $.argument_list))),
    yield_command: ($) => prec.left(seq('yield', alias($._yield_argument_list, $.argument_list))),
    break_command: ($) => prec.left(seq('break', alias($._jump_argument_list, $.argument_list))),
    next_command: ($) => prec.left(seq('next', alias($._jump_argument_list, $.argument_list))),
    return: ($) => prec.left(seq('return', optional($._jump_operand))),
    yield: ($) => prec.left(seq('yield', optional($.argument_list))),
    break: ($) => prec.left(seq('break', optional($._jump_operand))),
    next: ($) => prec.left(seq('next', optional($._jump_operand))),
    redo: ($) => prec.left(seq('redo', optional($.argument_list))),
    retry: ($) => prec.left(seq('retry', optional($.argument_list))),

    if_modifier: ($) => prec(PREC.RESCUE, seq(field('body', $._statement), 'if', field('condition', $._expression))),

    unless_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'unless', field('condition', $._expression))),

    while_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'while', field('condition', $._expression))),

    until_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'until', field('condition', $._expression))),

    rescue_modifier: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._statement), 'rescue', field('handler', $._expression))),

    while: ($) => seq('while', field('condition', $._statement), field('body', $.do)),

    until: ($) => seq('until', field('condition', $._statement), field('body', $.do)),

    for: ($) =>
      seq(
        'for',
        field('pattern', choice($._lhs, alias($._binding_identifier, $.identifier), $.left_assignment_list)),
        field('value', $.in),
        field('body', $.do)
      ),

    in: ($) => seq('in', $._commit_targets, $._for_collection),

    _for_collection: ($) => prec(2, choice($._for_operand, alias($._for_logical_expression, $.binary))),

    _for_operand: ($) =>
      choice(
        $._for_value,
        alias($._for_not, $.unary),
        alias($._for_negated_command_predicate, $.unary),
        alias($._for_negated_boolean, $.binary),
        alias($._for_yield_predicate, $.yield),
        alias($._for_test_pattern, $.test_pattern),
        alias($._for_logical_test_pattern, $.test_pattern)
      ),

    _for_value: ($) =>
      choice(
        primaryExpression($, $._lhs, $.call, $.method, $.singleton_method, false),
        alias($._unary_minus_pow, $.unary),
        alias($._endless_method, $.method),
        alias($._endless_singleton_method, $.singleton_method),
        alias($._command_method, $.method),
        alias($._command_singleton_method, $.singleton_method),
        $.assignment,
        $.operator_assignment,
        $.conditional,
        $.range,
        alias($._for_value_binary, $.binary),
        alias($._capture_match, $.binary),
        alias($._pattern_unary, $.unary),
        alias($.command_call, $.call),
        alias($.command_call_with_block, $.call),
        alias($._for_definition_block_call, $.call),
        alias($.yield_command, $.yield),
        $._chained_arg,
        alias($._ordinary_chained_assignment, $.assignment),
        alias($._ordinary_chained_operator_assignment, $.operator_assignment),
        alias($.command_operator_assignment, $.operator_assignment),
        alias($._chained_operator_assignment, $.operator_assignment),
        alias($.command_unary, $.unary),
        $._command_unary_arg
      ),

    _for_not: ($) =>
      prec.right(
        PREC.NOT,
        seq(
          field('operator', 'not'),
          field(
            'operand',
            choice(
              $._for_value,
              $.test_pattern,
              alias($._for_not, $.unary),
              alias($._for_yield_predicate, $.yield),
              alias($._for_negated_command_predicate, $.unary)
            )
          )
        )
      ),
    _for_negated_bare_command: ($) =>
      prec.right(PREC.NOT, seq(field('operator', 'not'), field('operand', alias($._bare_command, $.call)))),

    _for_definition_block_call: ($) =>
      prec.dynamic(
        6,
        prec(
          PREC.DO_BLOCK,
          seq(
            choice(
              field('method', choice($._variable, $._function_identifier, $.super)),
              $._call,
              $._chained_command_call
            ),
            field('arguments', alias($._for_definition_arguments, $.argument_list)),
            field('block', $.do_block)
          )
        )
      ),
    _for_definition_arguments: ($) =>
      choice(
        alias($._command_method, $.method),
        alias($._command_singleton_method, $.singleton_method),
        seq(
          repeat(seq($._command_argument, ',')),
          choice(alias($._endless_method, $.method), alias($._endless_singleton_method, $.singleton_method))
        )
      ),

    _for_completed_command: ($) =>
      choice(
        alias($._receiver_command, $.call),
        alias($._super_command, $.call),
        alias($._chained_command, $.call),
        alias($.yield_command, $.yield),
        alias($.command_call_with_block, $.call)
      ),

    _for_command_predicate: ($) =>
      prec(
        PREC.PATTERN,
        seq(field('value', $._for_completed_command), 'in', field('pattern', $._pattern_top_expr_body))
      ),

    _for_negated_command_predicate: ($) =>
      prec.dynamic(
        4,
        prec.right(
          PREC.NOT,
          seq(field('operator', 'not'), field('operand', alias($._for_command_predicate, $.test_pattern)))
        )
      ),

    _for_yield_predicate: ($) =>
      prec.dynamic(6, seq('yield', field('arguments', alias($._for_yield_predicate_arguments, $.argument_list)))),
    _for_yield_predicate_arguments: ($) =>
      choice(alias($._for_negated_command_predicate, $.unary), alias($._for_negated_boolean, $.binary)),

    _for_test_pattern: ($) =>
      prec(
        PREC.PATTERN,
        seq(
          field(
            'value',
            choice(
              $._for_pattern_arg,
              $._for_completed_command,
              alias($._for_negated_bare_command, $.unary),
              alias($._for_negated_boolean, $.binary),
              alias($._bare_command, $.call),
              $._chained_arg,
              alias($._ordinary_chained_assignment, $.assignment),
              alias($._chained_operator_assignment, $.operator_assignment),
              alias($.command_operator_assignment, $.operator_assignment),
              alias($.command_unary, $.unary),
              $._command_unary_arg
            )
          ),
          'in',
          field('pattern', $._pattern_top_expr_body)
        )
      ),

    _for_negated_boolean: ($) => {
      const left = field(
        'left',
        choice(alias($._for_negated_command_predicate, $.unary), alias($._for_negated_boolean, $.binary))
      );
      const right = field('right', $._for_pattern_arg);
      return choice(
        prec.left(PREC.BOOLEAN_AND, seq(left, field('operator', '&&'), right)),
        prec.left(PREC.BOOLEAN_OR, seq(left, field('operator', '||'), right))
      );
    },

    _for_pattern_arg: ($) => patternArgument($, alias($._for_value_binary, $.binary)),
    _for_value_binary: ($) => binaryExpression($, $._for_pattern_arg, $._for_pattern_arg, { allowKeyword: false }),

    _for_logical_test_pattern: ($) =>
      prec(
        PREC.PATTERN,
        prec.dynamic(
          4,
          seq(field('value', alias($._for_logical_command, $.binary)), 'in', field('pattern', $._pattern_top_expr_body))
        )
      ),

    _for_logical_command: ($) =>
      prec.left(
        seq(
          field('left', choice($._for_operand, alias($._for_logical_expression, $.binary))),
          field('operator', choice('and', 'or')),
          field('right', alias($._bare_command, $.call))
        )
      ),

    _for_logical_expression: ($) =>
      prec.dynamic(
        2,
        prec.left(
          seq(
            field('left', choice($._for_operand, alias($._for_logical_expression, $.binary))),
            field('operator', choice('and', 'or')),
            field(
              'right',
              choice(
                $._for_operand,
                alias($._test_pattern_not, $.unary),
                alias($._command_not, $.unary),
                $.test_pattern,
                $.match_pattern,
                alias($._chained_match_pattern, $.match_pattern),
                $.return,
                $.break,
                $.next,
                $.retry,
                $.redo,
                alias($.return_command, $.return),
                alias($.break_command, $.break),
                alias($.next_command, $.next)
              )
            )
          )
        )
      ),

    do: ($) => seq(choice(seq('do', optional($._publish_loop_match)), $._terminator), optional($._statements), 'end'),

    case: ($) =>
      seq(
        'case',
        optional(seq(optional($._line_break), field('value', $._statement))),
        optional($._terminator),
        repeat($.when),
        optional($.else),
        'end'
      ),

    case_match: ($) =>
      seq(
        'case',
        seq(optional($._line_break), field('value', $._statement)),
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
        choice($._terminator, field('body', $.then))
      ),

    pattern: ($) => choice($._arg, $.splat_argument),

    _guard: ($) => choice($.if_guard, $.unless_guard),

    if_guard: ($) => seq('if', field('condition', $._expression)),

    unless_guard: ($) => seq('unless', field('condition', $._expression)),

    _pattern_top_expr_body: ($) =>
      prec(
        -1,
        choice(
          $._pattern_expr,
          alias($._array_pattern_n, $.array_pattern),
          alias($._find_pattern_body, $.find_pattern),
          alias($._unbraced_hash_pattern_body, $.hash_pattern)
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

    as_pattern: ($) =>
      seq(field('value', $._pattern_expr), '=>', field('name', alias($._binding_identifier, $.identifier))),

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

    _hash_pattern_body: ($) => hashPatternBody($, $.keyword_pattern),
    _unbraced_hash_pattern_body: ($) => hashPatternBody($, alias($._unbraced_keyword_pattern, $.keyword_pattern)),

    keyword_pattern: ($) => keywordPattern($, $._hash_capture),
    _unbraced_keyword_pattern: ($) => keywordPattern($, $._unbraced_hash_capture),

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
          alias($._binding_identifier, $.identifier),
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
    then: ($) =>
      choice(seq($._terminator, $._statements), seq(optional($._terminator), 'then', optional($._statements))),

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

    exception_variable: ($) => seq('=>', choice($._lhs, alias($._binding_identifier, $.identifier))),

    body_statement: ($) => choice(seq($._body_comments, optional($._body_statement)), $._body_statement),

    _body_comments: ($) => repeat1(alias($._body_comment, $.comment)),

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
    // but cannot contain command calls (unless they are wrapped in parens).
    // This naming convention is based on Ruby's standard grammar.
    _expression: ($) =>
      choice(
        $._non_pattern_expression,
        alias($._chained_match_pattern, $.match_pattern),
        alias($._negated_command_match_pattern, $.match_pattern),
        alias($._chained_test_pattern, $.test_pattern),
        $.match_pattern,
        $.test_pattern
      ),

    _non_pattern_expression: ($) =>
      choice(
        alias($.command_binary, $.binary),
        alias($.command_unary, $.unary),
        $._command_unary_arg,
        $._command_value
      ),

    _command_value: ($) => commandValue($, true),

    _command_value_expression: ($) => $._command_value,

    _command_not_operand_expression: ($) =>
      prec.right(
        PREC.NOT - 1,
        choice(
          commandValue($, false),
          alias($._ordinary_chained_assignment, $.assignment),
          alias($.command_operator_assignment, $.operator_assignment),
          alias($._chained_operator_assignment, $.operator_assignment),
          alias($.command_unary, $.unary),
          $._command_unary_arg,
          prec.dynamic(3, $.match_pattern)
        )
      ),

    _yield_not_operand_expression: ($) =>
      choice(
        $._yield_value,
        alias($._yield_unary, $.unary),
        alias($._yield_not_operator_assignment, $.operator_assignment)
      ),

    _test_pattern_not_operand_expression: ($) =>
      choice(
        $.test_pattern,
        alias($._negated_chained_test_pattern, $.test_pattern),
        alias($._test_pattern_not, $.unary)
      ),

    _yield_pattern_not_operand_expression: ($) =>
      choice($.test_pattern, alias($._yield_test_pattern, $.test_pattern), alias($._yield_pattern_not, $.unary)),

    _argument_command_value: ($) =>
      choice(
        commandValue($, false),
        alias($._ordinary_chained_assignment, $.assignment),
        alias($._ordinary_chained_operator_assignment, $.operator_assignment)
      ),

    _chained_match_pattern: ($) =>
      choice(
        prec.dynamic(
          1,
          seq(
            commandPatternSubject(
              $,
              choice(
                $._chained_arg,
                alias($._chained_command, $.call),
                alias($._pattern_command_assignment, $.assignment),
                alias($._pattern_chained_assignment, $.assignment),
                alias($._chained_operator_assignment, $.operator_assignment),
                alias($.command_operator_assignment, $.operator_assignment),
                alias($.command_call_with_block, $.call),
                alias($._receiver_command, $.call),
                alias($._pattern_command_binary, $.binary),
                alias($.command_unary, $.unary),
                $._command_unary_arg,
                alias($.yield_command, $.yield)
              ),
              choice(alias($._command_method, $.method), alias($._command_singleton_method, $.singleton_method)),
              '=>'
            ),
            field('pattern', $._pattern_top_expr_body)
          )
        ),
        seq(
          field('value', choice($.if_modifier, $.unless_modifier, $.while_modifier, $.until_modifier)),
          '=>',
          field('pattern', $._pattern_top_expr_body)
        ),
        prec(
          PREC.PATTERN,
          seq(field('value', alias($._super_command, $.call)), '=>', field('pattern', $._pattern_top_expr_body))
        )
      ),
    _negated_command_match_pattern: ($) =>
      prec(
        PREC.PATTERN,
        seq(field('value', alias($._pattern_command_not, $.unary)), '=>', field('pattern', $._pattern_top_expr_body))
      ),

    _chained_test_pattern: ($) => chainedTestPattern($),

    _negated_chained_test_pattern: ($) => prec(PREC.PATTERN, chainedTestPattern($, false)),

    match_pattern: ($) =>
      prec(
        PREC.PATTERN,
        prec.dynamic(
          1,
          seq(field('value', alias($._pattern_arg, $._arg)), '=>', field('pattern', $._pattern_top_expr_body))
        )
      ),

    test_pattern: ($) =>
      prec(
        PREC.PATTERN,
        prec.dynamic(
          2,
          seq(field('value', alias($._pattern_arg, $._arg)), 'in', field('pattern', $._pattern_top_expr_body))
        )
      ),

    _pattern_arg: ($) => patternArgument($, $.binary),

    _pattern_unary: ($) =>
      choice(
        prec(PREC.DEFINED, seq(field('operator', 'defined?'), field('operand', choice($._arg, $.begin)))),
        strongUnaryExpression(choice($._arg, $._strong_regexp_operand), choice(alias($._unary_minus, '-'), '+'))
      ),

    _arg: ($) =>
      ordinaryArgument($, { assignment: $.assignment, binary: $.binary, conditional: $.conditional, range: $.range }),

    _jump_arg: ($) =>
      prec(
        1,
        ordinaryArgument($, {
          assignment: alias($._jump_assignment, $.assignment),
          binary: alias($._jump_binary, $.binary),
          conditional: alias($._jump_conditional, $.conditional),
          range: alias($._jump_range, $.range),
        })
      ),

    _jump_binary: ($) => choice(binaryExpression($, $._jump_arg), $._capture_match),

    _jump_conditional: ($) => conditionalExpression($, $._jump_arg),

    _jump_range: ($) => rangeExpression($, $._jump_arg, true),

    _unary_minus_pow: ($) =>
      seq(field('operator', alias($._unary_minus_num, '-')), field('operand', alias($._pow, $.binary))),
    _pow: ($) =>
      prec.right(
        PREC.EXPONENTIAL,
        seq(
          field('left', $._simple_numeric),
          field('operator', alias($._binary_star_star, '**')),
          field('right', $._arg)
        )
      ),

    _primary: ($) => primaryExpression($, $._lhs, $.call, $.method, $.singleton_method),

    parenthesized_statements: ($) => seq('(', optional($._statements), ')'),

    element_reference: ($) => elementReference($, $._primary),

    scope_resolution: ($) =>
      prec.left(
        PREC.CALL + 1,
        seq(choice('::', seq(field('scope', $._primary), token.immediate('::'))), field('name', $.constant))
      ),

    _call_operator: () => choice('.', '&.', token.immediate('::')),
    _call: ($) =>
      prec.left(
        PREC.CALL,
        seq(
          field('receiver', $._primary),
          field('operator', $._call_operator),
          field('method', choice($.identifier, $.operator, $.constant, $._function_identifier))
        )
      ),

    command_call: ($) => choice($._bare_command, $._super_command, $._receiver_command, $._chained_command),

    _bare_command: ($) =>
      seq(
        field('method', choice($._variable, $._function_identifier)),
        field('arguments', alias($.command_argument_list, $.argument_list))
      ),

    _super_command: ($) =>
      prec.dynamic(
        1,
        seq(
          field('method', $.super),
          field(
            'arguments',
            choice(
              alias($.command_argument_list, $.argument_list),
              alias($._signed_command_argument_list, $.argument_list)
            )
          )
        )
      ),

    _receiver_command: ($) =>
      seq($._call, field('arguments', alias($._chained_command_argument_list, $.argument_list))),

    _chained_command: ($) =>
      seq($._chained_command_call, field('arguments', alias($._chained_command_argument_list, $.argument_list))),

    command_call_with_block: ($) =>
      choice(
        commandCallWithBlock(
          $,
          field('method', choice($._variable, $._function_identifier, $.super)),
          $.command_argument_list
        ),
        commandCallWithBlock($, $._call, $._chained_command_argument_list),
        commandCallWithBlock($, $._chained_command_call, $._chained_command_argument_list)
      ),

    _super_command_with_block: ($) => commandCallWithBlock($, field('method', $.super), $.command_argument_list),

    _chained_arg: ($) =>
      choice(
        $._chained_primary,
        alias($._chained_binary, $.binary),
        alias($._chained_conditional, $.conditional),
        alias($._chained_range, $.range)
      ),

    _chained_primary: ($) =>
      choice(
        prec.left(alias($._chained_command_call, $.call)),
        alias($._chained_call, $.call),
        alias($._chained_element_reference, $.element_reference),
        alias($._chained_scope_resolution, $.scope_resolution)
      ),

    _chained_command_call: ($) =>
      seq(
        field('receiver', choice(alias($.command_call_with_block, $.call), $._chained_primary)),
        field('operator', $._call_operator),
        field('method', choice($.identifier, $._function_identifier, $.operator, $.constant))
      ),

    _chained_scope_resolution: ($) =>
      prec.left(
        PREC.CALL + 1,
        seq(
          choice(
            field('scope', choice(alias($.command_call_with_block, $.call), $._chained_primary)),
            seq(
              field(
                'scope',
                choice(
                  alias($.command_call_with_block, $.call),
                  alias($._chained_call, $.call),
                  alias($._chained_element_reference, $.element_reference)
                )
              ),
              $._chained_scope_gap
            )
          ),
          token.immediate('::'),
          field('name', $.constant)
        )
      ),

    _chained_element_reference: ($) =>
      elementReference($, choice(alias($.command_call_with_block, $.call), $._chained_primary)),

    _chained_call: ($) => {
      const receiver = $._chained_command_call;
      const receiverArguments = seq(
        choice(receiver, seq(field('receiver', $._chained_primary), field('operator', $._call_operator))),
        field('arguments', $.argument_list)
      );
      return choice(
        receiverArguments,
        prec(PREC.CURLY_BLOCK, seq(choice(receiver, receiverArguments), field('block', $.block))),
        prec(PREC.DO_BLOCK, seq(choice(receiver, receiverArguments), field('block', $.do_block)))
      );
    },

    call: ($) => callExpression($, $._primary, $._call),

    _chained_command_argument_list: ($) =>
      prec.right(
        choice(seq($._command_argument, repeat(seq(',', $._value_argument))), $._signed_command_argument_list)
      ),

    _signed_command_argument_list: ($) =>
      prec.right(
        seq(choice($._chained_plus_arg, alias($._chained_plus_pair, $.pair)), repeat(seq(',', $._value_argument)))
      ),

    _chained_plus_arg: ($) =>
      choice(
        alias($._chained_plus_argument, $.unary),
        alias($._chained_plus_binary, $.binary),
        alias($._chained_plus_conditional, $.conditional),
        alias($._chained_plus_range, $.range)
      ),
    _chained_plus_binary: ($) => binaryExpression($, $._chained_plus_arg),
    _chained_plus_conditional: ($) => conditionalExpression($, $._chained_plus_arg),
    _chained_plus_range: ($) => rangeExpression($, $._chained_plus_arg, false),
    _chained_plus_pair: ($) => prec.right(seq(field('key', $._chained_plus_arg), '=>', field('value', $._arg))),
    _chained_plus_argument: ($) =>
      prec.right(
        PREC.COMPLEMENT,
        seq(field('operator', alias($._unary_plus, '+')), field('operand', choice($._arg, $._strong_regexp_operand)))
      ),

    _grouped_command_argument_list: ($) => $.parenthesized_statements,

    command_argument_list: ($) => prec.right(seq($._command_argument, repeat(seq(',', $._value_argument)))),

    _jump_argument_list: ($) => prec.right(seq($._jump_argument, repeat(seq(',', $._jump_value_argument)))),

    _jump_argument: ($) =>
      prec.left(1, argument($, $._jump_argument_value, $._command_pair, alias($._jump_pair, $.pair))),

    _jump_value_argument: ($) =>
      prec.left(
        choice($._jump_arg, $.splat_argument, $.hash_splat_argument, $.block_argument, alias($._jump_pair, $.pair))
      ),

    _jump_argument_value: ($) =>
      prec.right(
        choice(
          commandValue($, false, $._jump_arg),
          alias($._ordinary_chained_assignment, $.assignment),
          alias($._ordinary_chained_operator_assignment, $.operator_assignment)
        )
      ),

    _yield_argument_list: ($) => prec.right(commaSep1($._yield_argument)),

    _yield_argument: ($) =>
      prec.left(1, argument($, alias($._yield_argument_expression, $._expression), $._yield_command_pair)),

    _yield_argument_expression: ($) => prec(PREC.RESCUE, $._yield_value),

    _yield_value: ($) =>
      choice(
        $._arg,
        alias($._yield_call, $.call),
        alias($._yield_not, $.unary),
        alias($._yield_pattern_not, $.unary),
        alias($._yield_method, $.method),
        alias($._yield_singleton_method, $.singleton_method),
        alias($.yield_command, $.yield)
      ),

    _yield_call: ($) =>
      choice(
        seq(
          choice(field('method', choice($._variable, $._function_identifier, $.super)), $._call),
          field('arguments', alias($._yield_argument_list, $.argument_list))
        ),
        seq(
          choice(field('method', $.super), $._call),
          field('arguments', alias($._yield_signed_argument_list, $.argument_list))
        )
      ),

    _yield_signed_argument_list: ($) =>
      prec.right(
        seq(choice($._chained_plus_arg, alias($._chained_plus_pair, $.pair)), repeat(seq(',', $._yield_argument)))
      ),

    _yield_not: ($) =>
      prec.right(
        PREC.NOT,
        seq(field('operator', 'not'), field('operand', alias($._yield_not_operand_expression, $._expression)))
      ),

    _yield_not_operator_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', choice($._lhs, $._chained_lhs)),
          field('operator', assignmentOperator($)),
          field('right', alias($._yield_assignment_rhs, $._expression))
        )
      ),

    _yield_nested_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', choice($._lhs, $._chained_lhs)),
          '=',
          field('right', alias($._yield_assignment_rhs, $._expression))
        )
      ),

    _yield_assignment_rhs: ($) =>
      choice(
        $._yield_value,
        alias($._yield_not_operator_assignment, $.operator_assignment),
        alias($._yield_nested_assignment, $.assignment),
        alias($._yield_rescue, $.rescue_modifier)
      ),

    _yield_unary: ($) =>
      prec.right(
        PREC.COMPLEMENT,
        seq(field('operator', '!'), field('operand', alias($._yield_argument_expression, $._expression)))
      ),

    _yield_pattern_not: ($) =>
      prec.dynamic(
        3,
        prec.right(
          PREC.NOT,
          seq(field('operator', 'not'), field('operand', alias($._yield_pattern_not_operand_expression, $._expression)))
        )
      ),

    _yield_test_pattern: ($) =>
      prec(
        PREC.PATTERN,
        prec.dynamic(
          1,
          seq(
            commandPatternSubject(
              $,
              choice(alias($._yield_not, $.unary), alias($._yield_unary, $.unary), alias($.yield_command, $.yield)),
              choice(alias($._yield_method, $.method), alias($._yield_singleton_method, $.singleton_method)),
              'in'
            ),
            field('pattern', $._pattern_top_expr_body)
          )
        )
      ),

    _yield_method: ($) => seq('def', $._yield_method_rest),

    _yield_singleton_method: ($) => singletonMethod($, $._yield_method_rest),

    _yield_method_rest: ($) =>
      seq($._endless_method_header, field('body', endlessBody($, $._yield_value, $._yield_method_body_rescue))),

    _yield_method_body_rescue: ($) => endlessBodyRescue($, $._yield_value),

    _yield_rescue: ($) =>
      prec(
        PREC.RESCUE,
        seq(field('body', alias($._yield_argument_expression, $._expression)), 'rescue', field('handler', $._arg))
      ),

    argument_list: ($) => prec.right(seq(token.immediate('('), optional($._argument_list_with_trailing_comma), ')')),

    _argument_list_with_trailing_comma: ($) =>
      prec.right(seq($._argument, repeat(seq(',', choice($._value_argument, $.forward_argument))), optional(','))),

    _value_argument_expression: ($) => $._arg,

    _command_argument_expression: ($) => $._argument_command_value,

    _value_argument: ($) =>
      prec.left(
        choice(
          alias($._value_argument_expression, $._expression),
          $.splat_argument,
          $.hash_splat_argument,
          $.block_argument,
          $.pair
        )
      ),

    _command_argument: ($) =>
      prec.left(
        1,
        choice(
          alias($._command_argument_expression, $._expression),
          $.splat_argument,
          $.hash_splat_argument,
          $.forward_argument,
          $.block_argument,
          $.pair,
          alias($._command_definition_pair, $.pair),
          alias($._command_pair, $.pair)
        )
      ),

    _command_pair: ($) => commandPair($, $._command_pair_head),

    // As with definitions, a pair ends wherever an expression can, so the key and `=>` are rules of their own so that
    // their states are shared by every context.
    _super_command_pair_head: ($) => prec.right(PREC.PATTERN, seq(field('key', alias($._super_command, $.call)), '=>')),

    _command_pair_head: ($) => commandPairHead($, $._command_pair_key),

    _yield_command_pair_head: ($) => commandPairHead($, $._yield_command_pair_key, false),

    _yield_command_pair: ($) => commandPair($, $._yield_command_pair_head),

    _yield_command_pair_key: ($) =>
      seq(
        choice(field('method', choice($._variable, $._function_identifier)), $._call),
        field('arguments', alias($._yield_command_pair_key_arguments, $.argument_list))
      ),

    _yield_command_pair_key_arguments: ($) =>
      prec.left(1, choice(alias($._yield_call_pair_key, $.call), alias($._pair_block_argument, $.block_argument))),

    _yield_pair_key: ($) => prec.left(seq('yield', alias($._yield_pair_key_arguments, $.argument_list))),

    _yield_pair_key_arguments: ($) => yieldPairKeyArguments($, true),

    _yield_call_pair_key_arguments: ($) => yieldPairKeyArguments($, false),

    _yield_call_pair_key: ($) =>
      seq(
        choice(field('method', choice($._variable, $._function_identifier, $.super)), $._call),
        field('arguments', alias($._yield_call_pair_key_arguments, $.argument_list))
      ),

    _command_pair_key: ($) =>
      seq(
        choice(field('method', choice($._variable, $._function_identifier)), $._call),
        field('arguments', alias($._command_pair_key_arguments, $.argument_list))
      ),

    _command_pair_key_arguments: ($) =>
      prec.left(
        1,
        choice(
          alias($.command_call, $.call),
          alias($.command_call_with_block, $.call),
          alias($._pair_block_argument, $.block_argument)
        )
      ),

    _pair_block_argument: ($) => prec.dynamic(1, seq(alias($._block_ampersand, '&'), $._arg)),

    _command_definition_pair: ($) =>
      prec.dynamic(
        2,
        prec.right(
          seq(
            field(
              'key',
              choice(alias($._command_method, $.method), alias($._command_singleton_method, $.singleton_method))
            ),
            '=>',
            field('value', $._arg)
          )
        )
      ),

    _argument: ($) => argument($, alias($._argument_expression, $._expression)),

    _argument_expression: ($) => choice($._argument_command_value, $.match_pattern, $.test_pattern),

    forward_argument: () => '...',
    _prefixed_argument_operand: ($) =>
      choice($._arg, prec.dynamic(2, seq($._continued_argument_line, $._arg)), $._anonymous_argument_end),

    splat_argument: ($) => prec.right(seq(alias($._splat_star, '*'), optional($._prefixed_argument_operand))),
    hash_splat_argument: ($) =>
      prec.right(seq(alias($._hash_splat_star_star, '**'), optional($._prefixed_argument_operand))),
    block_argument: ($) => prec.right(seq(alias($._block_ampersand, '&'), optional($._prefixed_argument_operand))),

    do_block: ($) =>
      seq(
        'do',
        $._block_scope,
        optional($._terminator),
        optional(seq(optional($._body_comments), field('parameters', $.block_parameters), optional($._terminator))),
        optional(field('body', $.body_statement)),
        'end',
        $._leave_scope
      ),

    block: ($) =>
      prec(
        PREC.CURLY_BLOCK,
        prec.dynamic(
          2,
          seq(
            $._block_open,
            $._block_scope,
            field('parameters', optional($.block_parameters)),
            optional(field('body', $.block_body)),
            '}',
            $._leave_scope
          )
        )
      ),

    // Where both a block and a hash argument can start (`foo {`, `x.y {`), the `{` would otherwise be shared until a
    // later conflict picks the hash. Reducing the brace on its own forces the choice right after it, and the precedence
    // makes it a block, as in Ruby.
    _block_open: () => prec(PREC.CURLY_BLOCK, '{'),

    _arg_rhs: ($) => choice($._arg, alias($.rescue_modifier_arg, $.rescue_modifier)),

    _ordinary_rhs_expression: ($) => prec(PREC.ASSIGN, $._arg_rhs),
    _chained_lhs: ($) =>
      choice(
        alias($._chained_command_call, $.call),
        alias($._chained_element_reference, $.element_reference),
        alias($._chained_scope_resolution, $.scope_resolution)
      ),

    _chained_left_assignment_list: ($) =>
      prec.left(-1, choice(seq($._chained_lhs, $._remaining_targets, optional(',')), seq($._chained_lhs, ','))),

    _chained_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          choice(
            seq(field('left', $._chained_lhs), '='),
            seq(field('left', alias($._chained_left_assignment_list, $.left_assignment_list)), '=', $._commit_targets)
          ),
          field(
            'right',
            choice(
              alias($._command_value_expression, $._expression),
              $.splat_argument,
              $.right_assignment_list,
              alias($._command_value_rescue, $.rescue_modifier)
            )
          )
        )
      ),

    _chained_operator_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._chained_lhs),
          field('operator', assignmentOperator($)),
          field(
            'right',
            choice(alias($._command_value_expression, $._expression), alias($._command_value_rescue, $.rescue_modifier))
          )
        )
      ),

    _pattern_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(field('left', $._lhs), '=', field('right', alias($._ordinary_rhs_expression, $._expression)))
      ),

    _pattern_command_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._lhs),
          '=',
          field(
            'right',
            choice(alias($._command_value_expression, $._expression), alias($._command_value_rescue, $.rescue_modifier))
          )
        )
      ),

    _pattern_chained_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._chained_lhs),
          '=',
          field(
            'right',
            choice(alias($._command_value_expression, $._expression), alias($._command_value_rescue, $.rescue_modifier))
          )
        )
      ),

    assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        choice(
          seq(
            choice(seq(field('left', $._lhs), '='), seq(field('left', $.left_assignment_list), '=', $._commit_targets)),
            field(
              'right',
              choice(alias($._ordinary_rhs_expression, $._expression), $.splat_argument, $.right_assignment_list)
            )
          )
        )
      ),

    // A jump argument is never a multiple assignment: Ruby reads `break a, b = 1` as two arguments.
    _jump_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._lhs),
          '=',
          field(
            'right',
            choice(alias($._ordinary_rhs_expression, $._expression), $.splat_argument, $.right_assignment_list)
          )
        )
      ),

    command_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          choice(seq(field('left', $._lhs), '='), seq(field('left', $.left_assignment_list), '=', $._commit_targets)),
          field(
            'right',
            choice(alias($._command_value_expression, $._expression), alias($._command_value_rescue, $.rescue_modifier))
          )
        )
      ),

    operator_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._lhs),
          field('operator', assignmentOperator($)),
          field('right', alias($._ordinary_rhs_expression, $._expression))
        )
      ),

    command_operator_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._lhs),
          field('operator', assignmentOperator($)),
          field(
            'right',
            choice(alias($._command_value_expression, $._expression), alias($._command_value_rescue, $.rescue_modifier))
          )
        )
      ),

    conditional: ($) => conditionalExpression($, $._arg),

    _chained_conditional: ($) => conditionalExpression($, $._chained_arg),

    range: ($) => rangeExpression($, $._arg, true),

    _chained_range: ($) => rangeExpression($, $._chained_arg, false),

    _range_sign: ($) =>
      prec.right(
        PREC.UNARY_MINUS,
        seq(field('operator', alias($._binary_minus, '-')), field('operand', choice($._arg, $._strong_regexp_operand)))
      ),

    _chained_binary: ($) => binaryExpression($, choice($._chained_arg, alias($.command_call_with_block, $.call))),

    _chained_unary: ($) =>
      prec.right(
        PREC.COMPLEMENT,
        seq(field('operator', '!'), field('operand', choice($._chained_arg, alias($.command_call_with_block, $.call))))
      ),

    _command_unary_arg: ($) =>
      choice(
        alias($._chained_unary, $.unary),
        alias($._command_unary_binary, $.binary),
        alias($._command_unary_conditional, $.conditional),
        alias($._command_unary_range, $.range)
      ),

    _command_unary_binary: ($) => binaryExpression($, $._command_unary_arg),

    _command_unary_conditional: ($) => conditionalExpression($, $._command_unary_arg),

    _command_unary_range: ($) => rangeExpression($, $._command_unary_arg, false),

    binary: ($) => choice(binaryExpression($, $._arg), $._capture_match),

    _capture_match: ($) =>
      prec.right(
        PREC.RELATIONAL,
        seq(
          field('left', $._arg),
          field('operator', alias($._capture_match_operator, '=~')),
          choice(
            seq(
              field('right', choice($._capture_operand, $._capture_block_operand)),
              choice($._leave_scope, $._before_match_do)
            ),
            // Operators binding tighter than an assignment or `defined?` continue this operand instead of ending the match.
            seq(field('right', $._open_capture_operand), choice($._leave_assigned_match, $._before_match_do))
          )
        )
      ),

    _capture_operand: ($) =>
      choice(
        alias($._unary_minus_pow, $.unary),
        $._primary,
        alias($._endless_method, $.method),
        alias($._endless_singleton_method, $.singleton_method),
        $.conditional,
        $.range,
        $.binary,
        alias($._capture_unary, $.unary)
      ),
    _capture_unary: ($) =>
      choice(
        prec.right(PREC.NOT, seq(field('operator', 'not'), field('operand', $._arg))),
        strongUnaryExpression(choice($._arg, $._strong_regexp_operand), choice(alias($._unary_minus, '-'), '+'))
      ),
    _open_capture_operand: ($) =>
      choice(
        alias($._capture_assignment, $.assignment),
        alias($._capture_operator_assignment, $.operator_assignment),
        alias($._capture_defined, $.unary)
      ),
    _capture_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          choice(seq(field('left', $._lhs), '='), seq(field('left', $.left_assignment_list), '=', $._commit_targets)),
          field(
            'right',
            choice(
              alias($._ordinary_rhs_expression, $._expression),
              $.splat_argument,
              $.right_assignment_list,
              $._capture_block_value
            )
          )
        )
      ),
    _capture_operator_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._lhs),
          field('operator', assignmentOperator($)),
          field('right', choice(alias($._ordinary_rhs_expression, $._expression), $._capture_block_value))
        )
      ),
    // An assigned value whose last call may take a `do` block.
    _capture_block_value: ($) =>
      choice($._capture_block_operand, alias($._capture_block_rescue, $.rescue_modifier), $._open_capture_operand),
    _capture_defined: ($) =>
      prec(
        PREC.DEFINED,
        seq(
          field('operator', 'defined?'),
          field('operand', choice($._arg, $.begin, $._capture_block_operand, $._open_capture_operand))
        )
      ),

    call_with_block: ($) =>
      seq(
        field(
          'call',
          choice($._primary, alias($._capture_block_member, $.call), alias($._capture_block_index, $.element_reference))
        ),
        $._before_match_do,
        field('block', $.do_block)
      ),

    _capture_block_operand: ($) =>
      choice(
        $._capture_block_receiver,
        alias($._capture_block_binary, $.binary),
        alias($._capture_block_unary, $.unary),
        alias($._capture_block_conditional, $.conditional),
        alias($._capture_block_range, $.range)
      ),
    _capture_block_conditional: ($) =>
      prec.right(
        PREC.CONDITIONAL,
        seq(
          field('condition', $._arg),
          '?',
          field('consequence', $._arg),
          ':',
          field('alternative', $._capture_block_operand)
        )
      ),
    _capture_block_range: ($) =>
      prec.right(
        PREC.RANGE,
        seq(field('begin', $._arg), field('operator', choice('..', '...')), field('end', $._capture_block_operand))
      ),
    _capture_block_rescue: ($) =>
      prec(PREC.RESCUE, seq(field('body', $._arg), 'rescue', field('handler', $._capture_block_operand))),
    _capture_block_unary: ($) =>
      strongUnaryExpression($._capture_block_operand, choice(alias($._unary_minus, '-'), '+')),
    _capture_block_binary: ($) =>
      choice(
        binaryExpression($, $._capture_block_operand, choice($._arg, $._capture_block_operand), {
          allowKeyword: false,
        }),
        binaryExpression($, $._arg, $._capture_block_operand, { allowKeyword: false })
      ),
    _capture_block_receiver: ($) =>
      choice(
        $.call_with_block,
        alias($._capture_block_member, $.call),
        alias($._capture_block_index, $.element_reference),
        alias($._capture_block_path, $.scope_resolution)
      ),
    _capture_block_path: ($) =>
      prec.left(
        PREC.CALL + 1,
        seq(field('scope', $._capture_block_receiver), token.immediate('::'), field('name', $.constant))
      ),
    _capture_block_index: ($) => elementReference($, $._capture_block_receiver),
    _capture_block_member: ($) =>
      prec.left(
        PREC.CALL,
        seq(
          field('receiver', $._capture_block_receiver),
          field('operator', $._call_operator),
          field('method', choice($.identifier, $.operator, $.constant, $._function_identifier)),
          optional(field('arguments', $.argument_list)),
          optional(field('block', choice($.block, $.do_block)))
        )
      ),

    _pattern_command_binary: ($) =>
      prec.left(
        1,
        seq(
          field('left', $._expression),
          field('operator', choice('or', 'and')),
          field('right', alias($.command_call, $.call))
        )
      ),

    command_binary: ($) =>
      prec.left(
        1,
        seq(field('left', $._expression), field('operator', choice('or', 'and')), field('right', $._expression))
      ),

    unary: ($) =>
      unaryExpression(
        $._arg,
        choice(alias($._unary_minus, '-'), '+'),
        choice($._arg, $.begin),
        $._strong_regexp_operand
      ),

    command_unary: ($) =>
      prec.right(
        PREC.COMPLEMENT,
        seq(field('operator', '!'), field('operand', alias($._command_argument_expression, $._expression)))
      ),

    _pattern_command_operand_expression: ($) => alias($.command_call, $.call),

    _pattern_command_not: ($) =>
      prec.right(
        PREC.NOT,
        seq(field('operator', 'not'), field('operand', alias($._pattern_command_operand_expression, $._expression)))
      ),

    _command_not: ($) =>
      prec.right(
        PREC.NOT,
        seq(field('operator', 'not'), field('operand', alias($._command_not_operand_expression, $._expression)))
      ),

    _ordinary_chained_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(field('left', $._chained_lhs), '=', field('right', alias($._ordinary_rhs_expression, $._expression)))
      ),

    _ordinary_chained_operator_assignment: ($) =>
      prec.right(
        PREC.ASSIGN,
        seq(
          field('left', $._chained_lhs),
          field('operator', assignmentOperator($)),
          field('right', alias($._ordinary_rhs_expression, $._expression))
        )
      ),

    _test_pattern_not: ($) =>
      prec.dynamic(
        3,
        prec.right(
          PREC.NOT,
          seq(field('operator', 'not'), field('operand', alias($._test_pattern_not_operand_expression, $._expression)))
        )
      ),

    parenthesized_unary: ($) =>
      choice(
        prec(PREC.CALL, seq(field('operator', 'defined?'), field('operand', $.parenthesized_statements))),
        prec(
          PREC.CALL,
          seq(field('operator', alias($._not_parenthesized, 'not')), field('operand', $.parenthesized_statements))
        )
      ),

    unary_literal: ($) =>
      prec.right(
        PREC.UNARY_MINUS,
        seq(field('operator', choice(alias($._unary_minus_num, '-'), '+')), field('operand', $._simple_numeric))
      ),

    _literal: ($) => choice($.simple_symbol, $.delimited_symbol, $._numeric, $.line, $.file, $.encoding),

    _numeric: ($) => choice($._simple_numeric, alias($.unary_literal, $.unary)),

    _simple_numeric: ($) => choice($.integer, $.float, $.complex, $.rational),

    right_assignment_list: ($) => prec(-1, commaSep1(choice($._arg, $.splat_argument))),

    left_assignment_list: ($) => $._mlhs,
    _mlhs: ($) => {
      const first = choice($._plain_target, alias($._first_target, $.identifier));
      return prec.left(
        -1,
        choice(
          seq(first, $._remaining_targets, optional(',')),
          seq(first, ','),
          $.rest_assignment,
          $.destructured_left_assignment
        )
      );
    },
    _nested_mlhs: ($) => prec.left(-1, seq($._more_target, optional($._remaining_targets), optional(','))),
    _remaining_targets: ($) => repeat1(seq(',', $._more_target)),
    _more_target: ($) => choice($._plain_target, alias($._next_target, $.identifier)),
    _plain_target: ($) => choice($._lhs, $.rest_assignment, $.destructured_left_assignment),
    destructured_left_assignment: ($) => prec(-1, seq('(', $._nested_mlhs, ')')),

    rest_assignment: ($) => prec(-1, seq('*', optional(choice($._lhs, alias($._next_target, $.identifier))))),

    _function_identifier: ($) => choice(alias($.identifier_suffix, $.identifier), alias($.constant_suffix, $.constant)),
    _function_identifier_call: ($) => prec.left(field('method', $._function_identifier)),
    _lhs: ($) => leftHandSide($, $.scope_resolution, $.element_reference, alias($._call, $.call)),

    _variable: ($) =>
      prec.right(
        choice($.super, reserved('variables', $.identifier), alias($._local_identifier, $.identifier), $.constant)
      ),

    operator: ($) => choice($._nonsetter_operator, '[]='),

    _nonsetter_operator: ($) => choice($._spaced_method_operator, $._gapless_method_operator),

    _spaced_method_operator: () => choice('|', '^', '&', '==', '>', '<', '*', '/', '%', '!', '**', '<<', '>>', '[]'),

    _gapless_method_operator: () =>
      choice('<=>', '===', '=~', '>=', '<=', '+', '!=', '-', '!@', '!~', '~', '+@', '-@', '~@', '`'),

    _method_name: ($) =>
      choice($._nonsetter_method_name, $.setter, alias('[]=', $.operator), $.simple_symbol, $.delimited_symbol),

    _nonsetter_method_name: ($) => choice($._spaced_definition_name, $._gapless_definition_name),

    _spaced_definition_name: ($) =>
      choice($._method_identifier, $._function_identifier, $.constant, alias($._spaced_method_operator, $.operator)),

    _gapless_definition_name: ($) => alias($._gapless_method_operator, $.operator),

    _method_identifier: ($) =>
      choice(
        reserved('methodNames', $.identifier),
        alias($.self, $.identifier),
        alias($.super, $.identifier),
        alias($.nil, $.identifier),
        alias($.true, $.identifier),
        alias($.false, $.identifier)
      ),

    _nonlocal_variable: ($) => choice($.instance_variable, $.class_variable, $.global_variable),

    setter: ($) =>
      seq(field('name', choice($._method_identifier, alias($.constant, $.identifier))), token.immediate('=')),

    undef: ($) => seq('undef', commaSep1($._method_name)),
    alias: ($) =>
      choice(
        seq('alias', field('name', $._method_name), field('alias', $._method_name)),
        seq(
          'alias',
          field('name', $.global_variable),
          field('alias', alias($._alias_global_variable, $.global_variable))
        )
      ),

    comment: ($) => choice($._line_comment, $._block_comment, token(prec(PREC.COMMENT, seq('#', /.*/)))),

    integer: () => /0[bB][01](_?[01])*|0[oO]?[0-7](_?[0-7])*|(0[dD])?\d(_?\d)*|0[xX][0-9a-fA-F](_?[0-9a-fA-F])*/,
    _int_or_float: ($) => choice($.integer, $.float),
    // oxlint-disable-next-line no-useless-escape -- The regex source reaches src/grammar.json as written, so it keeps upstream's spelling.
    float: () => /\d(_?\d)*(\.\d)?(_?\d)*([eE][\+-]?\d(_?\d)*)?/,
    complex: ($) =>
      choice(
        seq($._int_or_float, token.immediate('i')),
        seq(alias($._int_or_float, $.rational), token.immediate('ri'))
      ),
    rational: ($) => seq($._int_or_float, token.immediate('r')),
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

    global_variable: ($) => choice($._named_global_variable, /\$[0-9]+/),

    _alias_global_variable: ($) => choice($._named_global_variable, '$0'),

    _named_global_variable: () =>
      token(
        choice(
          /\$(-[a-zA-Z0-9_]|[!@&`'+~=/\\,;.<>*$?:"])/,
          seq('$-', /[^\u0000-\u007F]/),
          seq('$', ALPHA_CHAR, IDENTIFIER_CHARS)
        )
      ),

    chained_string: ($) => seq($.string, repeat1(alias($._quoted_string, $.string))),

    _quoted_string: ($) =>
      seq(alias($._chained_string_start, '"'), optional($._literal_contents), alias($._string_end, '"')),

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

    heredoc_body: ($) =>
      seq($._heredoc_body_start, repeat(choice($.heredoc_content, $.interpolation, $.escape_sequence)), $.heredoc_end),

    _literal_contents: ($) =>
      repeat1(
        choice($.string_content, $.interpolation, $.escape_sequence, alias($._literal_escape, $.escape_sequence))
      ),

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
              choice(/\r\n/, /[^\\]/, seq('\\', choice(/\r\n/, /x[0-9a-fA-F]{1,2}/, /[0-7]{1,3}/, /[^uUx0-7cCM]/)))
            ),
            /[^ux0-7]/, // single character
            /x[0-9a-fA-F]{1,2}/, // hex code
            /[0-7]{1,3}/, // octal
            /u[0-9a-fA-F]{4}/, // single unicode
            /u\{[0-9a-fA-F ]+\}/ // multiple unicode
          )
        )
      ),

    array: ($) => seq('[', optional(seq(commaSep1(choice($._value_argument, $.forward_argument)), optional(','))), ']'),

    hash: ($) => seq('{', optional(seq(commaSep1(choice($.pair, $.hash_splat_argument)), optional(','))), '}'),

    pair: ($) => hashPair($, $._arg),

    _jump_pair: ($) => hashPair($, $._jump_arg),

    lambda: ($) =>
      seq(
        '->',
        $._block_scope,
        choice(
          seq(
            field(
              'parameters',
              optional(
                choice(
                  alias($._parenthesized_lambda_parameters, $.lambda_parameters),
                  alias($.bare_parameters, $.lambda_parameters)
                )
              )
            ),
            choice(
              field('body', alias($._lambda_block, $.block)),
              seq(optional($._publish_loop_match), field('body', $.do_block))
            )
          ),
          seq(
            field('parameters', alias($._capture_default_lambda_parameters, $.lambda_parameters)),
            field('body', alias($._lambda_block, $.block))
          )
        ),
        $._leave_scope
      ),

    // A bare parameter's default ends at the lambda's `{`, which is valid only after the capture match's scope ends.
    _capture_default_lambda_parameters: ($) =>
      seq(
        optional(seq($._simple_formal_parameter, repeat(seq(',', $._formal_parameter)), ',')),
        alias($._capture_default_parameter, $.optional_parameter)
      ),

    _capture_default_parameter: ($) =>
      seq(
        field('name', alias($._parameter_identifier, $.identifier)),
        '=',
        field('value', alias($._lambda_brace_capture_match, $.binary))
      ),

    _lambda_brace_capture_match: ($) =>
      prec.right(
        PREC.RELATIONAL,
        seq(
          field('left', $._arg),
          field('operator', alias($._capture_match_operator, '=~')),
          field('right', $._arg),
          $._before_lambda_brace
        )
      ),

    // As with parse.y's tLAMBEG, the scanner emits this `{` where a lambda body can start, so that it opens the body
    // after bare parameters even where a parameter default could take a block or start a hash (`-> a=b() { }`,
    // `-> x: { }`).
    _lambda_block: ($) =>
      seq(
        alias($._lambda_brace, '{'),
        field('parameters', optional($.block_parameters)),
        optional(field('body', $.block_body)),
        '}'
      ),

    _parenthesized_lambda_parameters: ($) =>
      seq(
        '(',
        commaSep($._formal_parameter),
        optional(seq(';', sep1(field('locals', alias($._parameter_identifier, $.identifier)), ','))),
        ')'
      ),

    _semicolon: ($) => choice(';', alias($._statement_semicolon, ';')),

    empty_statement: ($) => prec(-1, $._semicolon),

    // The scanner emits comments after this line break into the body even when only comments precede `end`. It follows
    // only a method name: after an expression, its validity would split the states of every expression from those of
    // other contexts.
    _body_separator: ($) => choice(prec.dynamic(1, $._body_line_break), $._semicolon),

    _terminator: ($) => choice(prec.dynamic(1, $._line_break), $._semicolon),
  },
});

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

/**
 * @param {GrammarSymbols<string>} $
 */
function assignmentOperator($) {
  return choice(
    '+=',
    '-=',
    '*=',
    '**=',
    '/=',
    '||=',
    '|=',
    '&&=',
    '&=',
    alias($._modulo_assignment, '%='),
    '>>=',
    '<<=',
    '^='
  );
}

/**
 * @param {RuleOrLiteral} operand
 * @param {RuleOrLiteral} sign
 * @param {RuleOrLiteral} definedOperand
 * @param {RuleOrLiteral} strongRegexpOperand
 */
function unaryExpression(operand, sign, definedOperand, strongRegexpOperand) {
  return choice(
    prec(PREC.DEFINED, seq(field('operator', 'defined?'), field('operand', definedOperand))),
    prec.right(PREC.NOT, seq(field('operator', 'not'), field('operand', operand))),
    strongUnaryExpression(choice(operand, strongRegexpOperand), sign)
  );
}

/**
 * @param {RuleOrLiteral} operand
 * @param {RuleOrLiteral} sign
 */
function strongUnaryExpression(operand, sign) {
  return choice(
    prec.right(PREC.UNARY_MINUS, seq(field('operator', sign), field('operand', operand))),
    prec.right(PREC.COMPLEMENT, seq(field('operator', choice('!', '~')), field('operand', operand)))
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} left
 * @param {RuleOrLiteral} right
 * @param {{ allowKeyword?: boolean, minimumPrecedence?: number }} options
 */
function binaryExpression($, left, right = $._arg, { allowKeyword = true, minimumPrecedence = -Infinity } = {}) {
  // oxlint-disable typescript/unbound-method -- The DSL's `prec` functions do not use `this`.
  /** @type {[(precedence: number, rule: RuleOrLiteral) => Rule, number, RuleOrLiteral][]} */
  const operators = [
    [prec.left, PREC.BOOLEAN_OR, '||'],
    [prec.left, PREC.BOOLEAN_AND, '&&'],
    [prec.left, PREC.SHIFT, choice('<<', '>>')],
    [prec.left, PREC.COMPARISON, choice('<', '<=', '>', '>=')],
    [prec.left, PREC.BITWISE_AND, alias($._bitwise_and, '&')],
    [prec.left, PREC.BITWISE_OR, choice('^', '|')],
    [prec.left, PREC.ADDITIVE, choice('+', alias($._binary_plus, '+'), alias($._binary_minus, '-'))],
    [prec.left, PREC.MULTIPLICATIVE, choice('/', '%', alias($._binary_star, '*'))],
    [prec.right, PREC.RELATIONAL, choice('==', '!=', '===', '<=>', '=~', '!~')],
    [prec.right, PREC.EXPONENTIAL, alias($._binary_star_star, '**')],
  ];
  if (allowKeyword) {
    operators.unshift([prec.left, PREC.AND, 'and'], [prec.left, PREC.OR, 'or']);
  }
  // oxlint-enable typescript/unbound-method

  return choice(
    ...operators
      .filter(([, precedence]) => precedence > minimumPrecedence)
      .map(([fn, precedence, operator]) =>
        fn(
          precedence,
          seq(
            field('left', left),
            field('operator', operator),
            field('right', precedence > PREC.RELATIONAL ? choice(right, $._strong_regexp_operand) : right)
          )
        )
      )
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} object
 */
function elementReference($, object) {
  const indexed = seq(
    field('object', object),
    alias($._element_reference_bracket, '['),
    optional($._argument_list_with_trailing_comma),
    ']'
  );
  return choice(
    prec.left(1, indexed),
    prec(PREC.CURLY_BLOCK + 1, seq(indexed, field('block', $.block))),
    prec(PREC.DO_BLOCK, seq(indexed, field('block', $.do_block)))
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} condition
 * @param {RuleOrLiteral} branch
 */
function conditionalExpression($, condition, branch = $._arg) {
  return prec.right(
    PREC.CONDITIONAL,
    seq(field('condition', condition), '?', field('consequence', branch), ':', field('alternative', branch))
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} begin
 * @param {boolean} allowBeginless
 * @param {RuleOrLiteral} endValue
 */
function rangeExpression($, begin, allowBeginless, endValue = $._arg) {
  const end = field('end', choice(endValue, alias($._range_sign, $.unary)));
  const operator = field('operator', choice('..', '...'));
  // `_no_line_break` never matches; it tells the scanner that the end may follow on the next line.
  const bounded = seq(field('begin', begin), operator, optional(choice(end, $._no_line_break)));
  return prec.right(PREC.RANGE, allowBeginless ? choice(bounded, seq(operator, end)) : bounded);
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} receiver
 * @param {RuleOrLiteral} argumentsRule
 */
function commandCallWithBlock($, receiver, argumentsRule) {
  const args = field('arguments', alias(argumentsRule, $.argument_list));
  return choice(
    seq(
      receiver,
      prec(
        PREC.CURLY_BLOCK,
        seq(field('arguments', alias($._grouped_command_argument_list, $.argument_list)), field('block', $.block))
      )
    ),
    prec.dynamic(1, seq(receiver, prec(PREC.DO_BLOCK, seq(args, field('block', $.do_block)))))
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} head
 */
function commandPair($, head) {
  return prec.dynamic(
    1,
    choice(
      prec.right(PREC.PATTERN, seq($._super_command_pair_head, field('value', $._arg))),
      prec.right(seq(head, field('value', $._arg)))
    )
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} key
 * @param {boolean} allowBlockContinuation
 */
function commandPairHead($, key, allowBlockContinuation = true) {
  return prec.right(
    seq(
      field(
        'key',
        choice(
          alias(key, $.call),
          alias($._super_command_with_block, $.call),
          alias($._yield_pair_key, $.yield),
          alias(allowBlockContinuation ? $._pattern_command_not : $._yield_not, $.unary),
          alias($._chained_assignment, $.assignment),
          alias($._chained_operator_assignment, $.operator_assignment),
          ...(allowBlockContinuation ? [$._chained_arg] : [])
        )
      ),
      '=>'
    )
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} expression
 * @param {RuleOrLiteral} commandPairRule
 * @param {RuleOrLiteral} pair
 */
function argument($, expression, commandPairRule = $._command_pair, pair = $.pair) {
  return prec.left(
    choice(
      expression,
      $.splat_argument,
      $.hash_splat_argument,
      $.forward_argument,
      $.block_argument,
      pair,
      alias(commandPairRule, $.pair),
      alias($._command_definition_pair, $.pair)
    )
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} rest
 * @param {RuleOrLiteral[]} close
 */
function singletonMethod($, rest, ...close) {
  return seq('def', $._singleton_method_object, rest, ...close);
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} value
 * @param {RuleOrLiteral} rescue
 */
function endlessBody($, value, rescue) {
  return choice(value, alias(rescue, $.rescue_modifier));
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} value
 */
function endlessBodyRescue($, value) {
  return prec(PREC.RESCUE, seq(field('body', value), 'rescue', field('handler', $._arg)));
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {boolean} allowCall
 */
function yieldPairKeyArguments($, allowCall) {
  return prec.right(
    1,
    seq(
      repeat(seq($._yield_argument, ',')),
      choice(
        $.pair,
        $.splat_argument,
        $.hash_splat_argument,
        alias($._yield_command_pair, $.pair),
        alias($._command_definition_pair, $.pair),
        ...(allowCall ? [alias($._yield_call_pair_key, $.call)] : [])
      )
    )
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} lhs
 * @param {RuleOrLiteral} call
 * @param {RuleOrLiteral} method
 * @param {RuleOrLiteral} singletonMethod
 * @param {boolean} [allowJump]
 */
function primaryExpression($, lhs, call, method, singletonMethod, allowJump = true) {
  return choice(
    prec(1, $.super),
    $.parenthesized_statements,
    lhs,
    alias($._function_identifier_call, $.call),
    call,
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
    method,
    singletonMethod,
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
    ...(allowJump ? [$.return, $.break, $.next, $.redo, $.retry] : []),
    $.yield,
    alias($.parenthesized_unary, $.unary),
    $.heredoc_beginning
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} binary
 */
function patternArgument($, binary) {
  return choice(
    alias($._unary_minus_pow, $.unary),
    $._primary,
    alias($._endless_method, $.method),
    alias($._endless_singleton_method, $.singleton_method),
    $.operator_assignment,
    $.conditional,
    $.range,
    binary,
    alias($._pattern_unary, $.unary),
    alias($._pattern_assignment, $.assignment)
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} scopeResolution
 * @param {RuleOrLiteral} elementReference
 * @param {RuleOrLiteral} member
 */
function leftHandSide($, scopeResolution, elementReference, member) {
  return prec.left(
    choice($._variable, $.self, $._nonlocal_variable, $.true, $.false, $.nil, scopeResolution, elementReference, member)
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} primary
 * @param {RuleOrLiteral} member
 * @param {boolean} allowDoBlock
 */
function callExpression($, primary, member, allowDoBlock = true) {
  const receiver = choice(member, field('method', choice($._variable, $._function_identifier, $.super)));

  const args = field('arguments', $.argument_list);
  const receiverArguments = seq(
    choice(receiver, prec.left(PREC.CALL, seq(field('receiver', primary), field('operator', $._call_operator)))),
    args
  );

  const block = field('block', $.block);
  const doBlock = field('block', $.do_block);
  return choice(
    receiverArguments,
    prec(PREC.CURLY_BLOCK, seq(receiverArguments, block)),
    ...(allowDoBlock ? [prec(PREC.DO_BLOCK, seq(receiverArguments, doBlock))] : []),
    prec(PREC.CURLY_BLOCK, seq(receiver, block)),
    ...(allowDoBlock ? [prec(PREC.DO_BLOCK, seq(receiver, doBlock))] : [])
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} key the key before `=>`
 */
function hashPair($, key) {
  return prec.dynamic(
    3,
    prec.right(
      choice(
        seq(field('key', key), '=>', field('value', $._arg)),
        seq(field('key', choice($.string)), token.immediate(':'), field('value', $._arg)),
        seq(
          field(
            'key',
            choice(
              $.hash_key_symbol,
              alias($.identifier, $.hash_key_symbol),
              alias($.constant, $.hash_key_symbol),
              alias($.identifier_suffix, $.hash_key_symbol),
              alias($.constant_suffix, $.hash_key_symbol)
            )
          ),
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
    )
  );
}

/**
 * The rules that start with an operand are parameters, so that a copy of `_arg` can restrict its leftmost operand.
 *
 * @param {GrammarSymbols<string>} $
 * @param {{assignment: RuleOrLiteral, binary: RuleOrLiteral, conditional: RuleOrLiteral, range: RuleOrLiteral}} rules
 */
function ordinaryArgument($, { assignment, binary, conditional, range }) {
  return choice(
    alias($._unary_minus_pow, $.unary),
    $._primary,
    alias($._endless_method, $.method),
    alias($._endless_singleton_method, $.singleton_method),
    assignment,
    $.operator_assignment,
    conditional,
    range,
    binary,
    $.unary
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {boolean} allowAssignment
 * @param {RuleOrLiteral} ordinary
 */
function commandValue($, allowAssignment, ordinary = $._arg) {
  return choice(
    prec(0, alias($._command_not, $.unary)),
    prec(0, alias($._test_pattern_not, $.unary)),
    alias($._command_method, $.method),
    alias($._command_singleton_method, $.singleton_method),
    ...(allowAssignment
      ? [alias($.command_assignment, $.assignment), alias($.command_operator_assignment, $.operator_assignment)]
      : []),
    alias($.command_call, $.call),
    alias($.command_call_with_block, $.call),
    $._chained_arg,
    ...(allowAssignment
      ? [alias($._chained_assignment, $.assignment), alias($._chained_operator_assignment, $.operator_assignment)]
      : []),
    alias($.return_command, $.return),
    alias($.yield_command, $.yield),
    alias($.break_command, $.break),
    alias($.next_command, $.next),
    ordinary
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} ordinary
 * @param {RuleOrLiteral} method
 * @param {string} operator
 */
function commandPatternSubject($, ordinary, method, operator) {
  return seq(field('value', choice(ordinary, method)), operator);
}

/** @param {GrammarSymbols<string>} $ */
function chainedTestPattern($, allowModifiers = true) {
  return prec.dynamic(
    1,
    seq(
      commandPatternSubject(
        $,
        choice(
          $._chained_arg,
          ...(allowModifiers
            ? [alias($._pattern_command_assignment, $.assignment), alias($._pattern_chained_assignment, $.assignment)]
            : [alias($._ordinary_chained_assignment, $.assignment)]),
          alias($._chained_operator_assignment, $.operator_assignment),
          alias($.command_operator_assignment, $.operator_assignment),
          alias($.command_call_with_block, $.call),
          alias($._chained_command, $.call),
          alias($._receiver_command, $.call),
          alias($._pattern_command_binary, $.binary),
          alias($.command_unary, $.unary),
          $._command_unary_arg,
          alias($._command_not, $.unary),
          alias($.yield_command, $.yield),
          alias($._super_command, $.call),
          ...(allowModifiers
            ? [$.if_modifier, $.unless_modifier, $.while_modifier, $.until_modifier, $.rescue_modifier]
            : [])
        ),
        choice(alias($._command_method, $.method), alias($._command_singleton_method, $.singleton_method)),
        'in'
      ),
      field('pattern', $._pattern_top_expr_body)
    )
  );
}
/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} key
 */
function hashPatternBody($, key) {
  return prec.right(
    choice(
      seq(commaSep1(key), optional(',')),
      seq(commaSep1(key), ',', $._hash_pattern_any_rest),
      $._hash_pattern_any_rest
    )
  );
}

/**
 * @param {GrammarSymbols<string>} $
 * @param {RuleOrLiteral} capture
 */
function keywordPattern($, capture) {
  return prec.right(
    -1,
    seq(
      field(
        'key',
        choice(
          alias($.identifier, $.hash_key_symbol),
          alias(capture, $.hash_key_symbol),
          alias($.constant, $.hash_key_symbol),
          alias($.identifier_suffix, $.hash_key_symbol),
          alias($.constant_suffix, $.hash_key_symbol),
          $.string
        )
      ),
      token.immediate(':'),
      optional(field('value', $._pattern_expr))
    )
  );
}
