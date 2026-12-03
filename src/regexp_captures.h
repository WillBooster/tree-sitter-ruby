#ifndef TREE_SITTER_RUBY_REGEXP_CAPTURES_H_
#define TREE_SITTER_RUBY_REGEXP_CAPTURES_H_


static bool ruby_local_keyword(const char *word, unsigned length);

static uint32_t regexp_capture_name(LocalScopes *locals, const RegexpPattern *pattern,
                                    uint32_t *index, int32_t delimiter) {
    uint32_t start = *index;
    if (start >= pattern->size || !is_symbol_word_start(pattern->contents[start]) ||
        is_upper(pattern->contents[start])) return 0;
    char keyword[16] = {0};
    uint32_t name = 0;
    while (*index < pattern->size && ruby_identifier_character(pattern->contents[*index])) {
        int32_t c = pattern->contents[*index];
        uint32_t offset = *index - start;
        if (offset < sizeof(keyword) - 1) keyword[offset] = (char)(c < 128 ? c : 127);
        name = intern_local_node(locals, NAME_PREFIX, name, (uint32_t)c);
        (*index)++;
    }
    if (*index == pattern->size || pattern->contents[*index] != delimiter ||
        ruby_local_keyword(keyword, *index - start)) return 0;
    return name;
}

typedef Array(bool) RegexpOptions;

static uint32_t regexp_comment_end(const RegexpPattern *pattern, uint32_t i) {
    while (i < pattern->size && pattern->contents[i] != ')') {
        if (pattern->contents[i] == '\\' && i + 1 < pattern->size) i++;
        i++;
    }
    return i;
}

static uint32_t regexp_options_end(const RegexpPattern *pattern, uint32_t i, bool *extended) {
    bool enable = true;
    while (i < pattern->size) {
        int32_t flag = pattern->contents[i];
        if (flag == 'x') *extended = enable;
        else if (flag == '-') enable = false;
        else if (flag != 'm' && flag != 'i' && flag != 'a' && flag != 'd' && flag != 'u') break;
        i++;
    }
    return i;
}

// code-gauge-allow functionCognitiveComplexity -- Group prefixes share a cursor and may change extended mode for the group or its enclosing pattern.
static uint32_t scan_regexp_group(LocalScopes *locals, const RegexpPattern *pattern, uint32_t i,
                                  uint32_t *names, bool *extended, RegexpOptions *options) {
    bool enclosing = *extended;
    if (i + 2 < pattern->size && pattern->contents[i + 1] == '?') {
        uint32_t j = i + 2;
        int32_t kind = pattern->contents[j];
        if (kind == '#') return regexp_comment_end(pattern, j);
        if (kind == '<' || kind == '\'') {
            j++;
            uint32_t name = regexp_capture_name(locals, pattern, &j, kind == '<' ? '>' : '\'');
            if (name) {
                *names = intern_local_node(locals, TARGET_LIST, *names, name);
                i = j;
            }
        } else {
            j = regexp_options_end(pattern, j, extended);
            if (j > i + 2 && j < pattern->size && pattern->contents[j] == ')') return j;
        }
    }
    array_push(options, enclosing);
    return i;
}

// code-gauge-allow functionCognitiveComplexity -- Escape, character class, comment and group boundaries must be evaluated in source order.
static uint32_t collect_regexp_captures(LocalScopes *locals, const RegexpPattern *pattern, bool extended) {
    uint32_t names = 0;
    unsigned brackets = 0;
    RegexpOptions options = array_new();
    for (uint32_t i = 0; i < pattern->size; i++) {
        int32_t c = pattern->contents[i];
        if (c == '\\') {
            if (i + 1 < pattern->size) i++;
        } else if (c == '[') {
            brackets++;
        } else if (c == ']' && brackets) {
            brackets--;
        } else if (brackets) {
            continue;
        } else if (extended && c == '#') {
            while (i < pattern->size && pattern->contents[i] != '\n') i++;
        } else if (c == ')' && options.size) {
            extended = array_pop(&options);
        } else if (c == '(') {
            i = scan_regexp_group(locals, pattern, i, &names, &extended, &options);
        }
    }
    array_delete(&options);
    return names;
}

static bool regexp_starts_interpolation(TSLexer *lexer, const Literal *literal, RegexpPattern *pattern) {
    int32_t prefix = lexer->lookahead;
    if (prefix == '{') return true;
    if ((prefix != '@' && prefix != '$') || prefix == literal->close_delimiter) return false;
    array_push(pattern, prefix);
    advance(lexer);
    if ((prefix == '@' && lexer->lookahead == '@') || (prefix == '$' && lexer->lookahead == '-')) {
        if (lexer->lookahead == literal->close_delimiter) return false;
        prefix = lexer->lookahead;
        array_push(pattern, prefix);
        advance(lexer);
    }
    return is_short_interpolation_name_start(prefix, lexer->lookahead);
}

static bool read_static_regexp(TSLexer *lexer, const Literal *literal, RegexpPattern *pattern) {
    unsigned depth = 1;
    while (!at_eof(lexer)) {
        int32_t c = lexer->lookahead;
        advance(lexer);
        if (c == literal->close_delimiter && --depth == 0) return true;
        if (c != literal->close_delimiter && c == literal->open_delimiter) depth++;
        array_push(pattern, c);
        if (c == '#') {
            if (regexp_starts_interpolation(lexer, literal, pattern)) return false;
        } else if (c == '\\' && !at_eof(lexer)) {
            array_push(pattern, lexer->lookahead);
            advance(lexer);
        }
    }
    return false;
}

static void record_regexp_match(Scanner *scanner, TSLexer *lexer, const RegexpPattern *pattern, bool extended) {
    TSLexerPosition position;
    lexer->get_position(lexer, &position);
    advance(lexer);
    if (lexer->lookahead == '~') {
        advance(lexer);
        uint32_t names = collect_regexp_captures(&scanner->locals, pattern, extended);
        if (names) {
            scanner->locals.capture = intern_local_node(&scanner->locals, CAPTURE_LOCATION, position.bytes, names);
        }
    }
}

static void scan_regexp_captures(Scanner *scanner, TSLexer *lexer, const Literal *literal) {
    lexer->mark_end(lexer);
    RegexpPattern pattern = array_new();
    if (read_static_regexp(lexer, literal, &pattern)) {
        bool extended = false;
        while (is_lower(lexer->lookahead)) {
            extended |= lexer->lookahead == 'x';
            advance(lexer);
        }
        if (skip_operand_gap(lexer) && lexer->lookahead == '=') {
            record_regexp_match(scanner, lexer, &pattern, extended);
        }
    }
    array_delete(&pattern);
}

static bool right_operand_is_defined(TSLexer *lexer) {
    while (skip_operand_gap(lexer)) {
        if (lexer->lookahead == '#') {
            scan_line_comment(lexer);
        } else if (lexer->lookahead == '\r' || lexer->lookahead == '\n') {
            advance(lexer);
        } else {
            return scan_word_text(lexer, "defined?");
        }
    }
    return false;
}

static bool at_recorded_capture_match(const Scanner *scanner, TSLexer *lexer) {
    if (!scanner->locals.capture) return false;
    TSLexerPosition position;
    lexer->get_position(lexer, &position);
    return position.bytes == array_get(&scanner->locals.nodes, scanner->locals.capture - 1)->left;
}

static bool scan_capture_match_operator(Scanner *scanner, TSLexer *lexer) {
    if (!at_recorded_capture_match(scanner, lexer)) return false;
    LocalNode capture = *array_get(&scanner->locals.nodes, scanner->locals.capture - 1);
    advance(lexer);
    if (lexer->lookahead != '~') return false;
    advance(lexer);
    lexer->mark_end(lexer);
    bool block = scope_has_numbered_parameters(&scanner->locals);
    enum LocalNodeKind kind = right_operand_is_defined(lexer) ? (block ? BLOCK_DEFINED_MATCH_SCOPE : DEFINED_MATCH_SCOPE)
                                                              : (block ? BLOCK_MATCH_SCOPE : MATCH_SCOPE);
    scanner->locals.scope = intern_local_node(&scanner->locals, kind, scanner->locals.scope, capture.right);
    scanner->locals.capture = 0;
    lexer->result_symbol = CAPTURE_MATCH_OPERATOR;
    return true;
}

#endif
