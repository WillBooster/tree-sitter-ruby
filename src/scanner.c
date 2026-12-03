#include "tree_sitter/alloc.h"
#include "tree_sitter/array.h"
#include "tree_sitter/parser.h"

#include <string.h>
#include <wctype.h>

typedef enum {
    LINE_BREAK,
    NO_LINE_BREAK,

    // Delimited literals
    SIMPLE_SYMBOL,
    STRING_START,
    SYMBOL_START,
    SUBSHELL_START,
    REGEX_START,
    STRING_ARRAY_START,
    SYMBOL_ARRAY_START,
    HEREDOC_BODY_START,
    STRING_CONTENT,
    HEREDOC_CONTENT,
    STRING_END,
    HEREDOC_BODY_END,
    HEREDOC_START,

    // Whitespace-sensitive tokens
    FORWARD_SLASH,
    BLOCK_AMPERSAND,
    SPLAT_STAR,
    UNARY_MINUS,
    UNARY_MINUS_NUM,
    BINARY_MINUS,
    BINARY_STAR,
    SINGLETON_CLASS_LEFT_ANGLE_LEFT_ANGLE,
    HASH_KEY_SYMBOL,
    IDENTIFIER_SUFFIX,
    CONSTANT_SUFFIX,
    HASH_SPLAT_STAR_STAR,
    BINARY_STAR_STAR,
    ELEMENT_REFERENCE_BRACKET,
    SHORT_INTERPOLATION,
    UNARY_PLUS,
    BINARY_PLUS,
    LINE_COMMENT,
    UNINTERPRETED,
    WORD_SEPARATOR,

    NONE
} TokenType;

typedef Array(char) String;

typedef struct {
    TokenType type;
    int32_t open_delimiter;
    int32_t close_delimiter;
    int32_t nesting_depth;
    bool allows_interpolation;
} Literal;

typedef struct {
    String word;
    bool end_word_indentation_allowed;
    bool allows_interpolation;
    bool started;
    // The body scan stopped before an interpolation or escape, so its next token cannot start a terminator line.
    bool mid_line;
} Heredoc;

enum { MAX_LOCALS = 8, MAX_OPENERS = 8, PARAMETER_LOOKAHEAD = 512 };

typedef struct {
    bool has_leading_whitespace;
    Array(Literal) literal_stack;
    Array(Heredoc) open_heredocs;
    // Hashes of the latest local names, newest first, with the column of the line that bound each. Only an assignment
    // starting a line (`name = ...`, `name += ...`) and the parenthesized parameters of a `def` starting a line bind
    // names. A `def`, `class` or `module` starts without the enclosing names, and the `end` (or `}`) closing a scope in
    // `openers` drops the names bound inside it; other dedents (`else`, the `end` of an `if`) keep them.
    uint8_t local_count;
    uint32_t locals[MAX_LOCALS];
    uint8_t local_columns[MAX_LOCALS];
    // 1 + the byte offset after a bound name or a variable that starts a line and is followed by a gap, so that the
    // operator after it is binary (`items <<item`, `total -1`, `@buf <<"x"`); 0 otherwise.
    uint32_t local_operand_offset;
    // Columns of the lines that opened a local scope (a definition, or a line ending with a `do` or `{` block), innermost
    // last.
    uint8_t opener_count;
    uint8_t openers[MAX_OPENERS];
} Scanner;

const char NON_IDENTIFIER_CHARS[] = {
    '\0', '\n', '\r', '\t', '\f', '\v', ' ', ':', ';', '`',  '"', '\'', '@', '$', '#', '.', ',', '|', '^', '&',
    '<',  '=',  '>',  '+',  '-', '*', '/', '\\', '%', '?',  '!', '~', '(', ')', '[', ']', '{', '}',
};

static inline void skip(Scanner *scanner, TSLexer *lexer) {
    scanner->has_leading_whitespace = true;
    lexer->advance(lexer, true);
}

static inline void advance(TSLexer *lexer) { lexer->advance(lexer, false); }

static inline void reset(Scanner *scanner) {
    array_delete(&scanner->literal_stack);
    for (uint32_t i = 0; i < scanner->open_heredocs.size; i++) {
        array_delete(&array_get(&scanner->open_heredocs, i)->word);
    }
    array_delete(&scanner->open_heredocs);
    scanner->local_count = 0;
    scanner->local_operand_offset = 0;
    scanner->opener_count = 0;
}

static inline unsigned serialize(Scanner *scanner, char *buffer) {
    unsigned size = 0;

    if (scanner->literal_stack.size * 5 + 2 >= TREE_SITTER_SERIALIZATION_BUFFER_SIZE) {
        return 0;
    }

    buffer[size++] = (char)scanner->literal_stack.size;
    for (uint32_t i = 0; i < scanner->literal_stack.size; i++) {
        Literal *literal = array_get(&scanner->literal_stack, i);
        buffer[size++] = literal->type;
        buffer[size++] = (char)literal->open_delimiter;
        buffer[size++] = (char)literal->close_delimiter;
        buffer[size++] = (char)literal->nesting_depth;
        buffer[size++] = (char)literal->allows_interpolation;
    }

    buffer[size++] = (char)scanner->open_heredocs.size;
    for (uint32_t i = 0; i < scanner->open_heredocs.size; i++) {
        Heredoc *heredoc = array_get(&scanner->open_heredocs, i);
        // Each heredoc takes 4 bytes plus its word, whose size is stored in one byte.
        if (heredoc->word.size > UINT8_MAX || size + 4 + heredoc->word.size > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) {
            return 0;
        }
        buffer[size++] = (char)heredoc->end_word_indentation_allowed;
        buffer[size++] = (char)heredoc->allows_interpolation;
        buffer[size++] = (char)(heredoc->started | heredoc->mid_line << 1);
        buffer[size++] = (char)heredoc->word.size;
        if (heredoc->word.size > 0) {
            memcpy(&buffer[size], heredoc->word.contents, heredoc->word.size);
        }
        size += heredoc->word.size;
    }

    if (scanner->local_count > 0 || scanner->local_operand_offset > 0 || scanner->opener_count > 0) {
        if (size + 6 + 5 * scanner->local_count + scanner->opener_count > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) {
            return size;
        }
        buffer[size++] = (char)scanner->local_count;
        memcpy(&buffer[size], scanner->locals, sizeof(uint32_t) * scanner->local_count);
        size += sizeof(uint32_t) * scanner->local_count;
        memcpy(&buffer[size], scanner->local_columns, scanner->local_count);
        size += scanner->local_count;
        memcpy(&buffer[size], &scanner->local_operand_offset, sizeof(uint32_t));
        size += sizeof(uint32_t);
        buffer[size++] = (char)scanner->opener_count;
        memcpy(&buffer[size], scanner->openers, scanner->opener_count);
        size += scanner->opener_count;
    }

    return size;
}

static inline void deserialize(Scanner *scanner, const char *buffer, unsigned length) {
    unsigned size = 0;
    scanner->has_leading_whitespace = false;
    reset(scanner);

    if (length == 0) {
        return;
    }

    uint8_t literal_depth = buffer[size++];
    for (unsigned j = 0; j < literal_depth; j++) {
        Literal literal = {0};
        literal.type = (TokenType)(buffer[size++]);
        literal.open_delimiter = (unsigned char)buffer[size++];
        literal.close_delimiter = (unsigned char)buffer[size++];
        literal.nesting_depth = (unsigned char)buffer[size++];
        literal.allows_interpolation = buffer[size++];
        array_push(&scanner->literal_stack, literal);
    }

    uint8_t open_heredoc_count = buffer[size++];
    for (unsigned j = 0; j < open_heredoc_count; j++) {
        Heredoc heredoc = {0};
        heredoc.end_word_indentation_allowed = buffer[size++];
        heredoc.allows_interpolation = buffer[size++];
        heredoc.started = buffer[size] & 1;
        heredoc.mid_line = (buffer[size++] >> 1) & 1;

        heredoc.word = (String)array_new();
        uint8_t word_length = buffer[size++];
        if (word_length > 0) {
            array_reserve(&heredoc.word, word_length);
            memcpy(heredoc.word.contents, &buffer[size], word_length);
        }
        heredoc.word.size = word_length;
        size += word_length;
        array_push(&scanner->open_heredocs, heredoc);
    }

    if (size < length) {
        scanner->local_count = (uint8_t)buffer[size++];
        memcpy(scanner->locals, &buffer[size], sizeof(uint32_t) * scanner->local_count);
        size += sizeof(uint32_t) * scanner->local_count;
        memcpy(scanner->local_columns, &buffer[size], scanner->local_count);
        size += scanner->local_count;
        memcpy(&scanner->local_operand_offset, &buffer[size], sizeof(uint32_t));
        size += sizeof(uint32_t);
        scanner->opener_count = (uint8_t)buffer[size++];
        memcpy(scanner->openers, &buffer[size], scanner->opener_count);
        size += scanner->opener_count;
    }

    assert(size == length);
}

static inline bool is_iden_char(int32_t c);

static inline bool is_at_line_start(const TSLexer *lexer) {
    TSLexerPosition position;
    lexer->get_position(lexer, &position);
    return position.column == 0;
}
static inline uint32_t scan_local_name(TSLexer *lexer, char *word, size_t capacity, size_t *length);
static inline bool scan_scope_keyword(Scanner *scanner, TSLexer *lexer, const char *word, uint32_t column);
static inline bool is_local(const Scanner *scanner, uint32_t hash);
static inline void mark_operand_before_gap(Scanner *scanner, TSLexer *lexer);
static inline void bind_local(Scanner *scanner, uint32_t hash, uint32_t column);
static inline void drop_locals_right_of(Scanner *scanner, uint32_t column);
static inline void enter_line(Scanner *scanner, uint32_t column, const char *word, int32_t first);
static inline void push_opener(Scanner *scanner, uint32_t column);
static inline bool line_opens_block(TSLexer *lexer);
static inline bool units_open_block(const uint8_t *units, uint32_t count);
static inline bool starts_loop_keyword(const uint8_t *units, uint32_t count);
static inline bool is_one_of(const char *word, const char *const *words);
static const char *const CLAUSE_KEYWORDS[] = {"else", "elsif", "rescue", "ensure", "when", "in", "then", NULL};
static inline bool advance_within(TSLexer *lexer, unsigned *budget);
static inline bool advance_within_peek(TSLexer *lexer, unsigned *budget);
static inline bool rest_of_line_closes(TSLexer *lexer, bool endless);
static inline bool scan_assignment(TSLexer *lexer);
static inline void scan_line_start_names(Scanner *scanner, TSLexer *lexer, uint32_t column, int32_t first, char *word, size_t capacity);

// Ruby separates tokens and percent-array words with ASCII whitespace only, whatever the C locale says.
static inline bool is_ascii_space(int32_t c) { return c == ' ' || (c >= '\t' && c <= '\r'); }
static inline bool scan_line_comment(TSLexer *lexer);


// Finishes a word whose start was read, emitting it when it is a `!`-suffixed identifier or a hash key; other words
// are left to the internal lexer.
static inline bool scan_suffixed_word_rest(TSLexer *lexer, const bool *valid_symbols) {
    while (is_iden_char(lexer->lookahead)) {
        advance(lexer);
    }
    if (valid_symbols[HASH_KEY_SYMBOL] && lexer->lookahead == ':') {
        lexer->mark_end(lexer);
        advance(lexer);
        lexer->result_symbol = HASH_KEY_SYMBOL;
        return lexer->lookahead != ':';
    }
    if (valid_symbols[IDENTIFIER_SUFFIX] && lexer->lookahead == '!') {
        advance(lexer);
        lexer->mark_end(lexer);
        lexer->result_symbol = IDENTIFIER_SUFFIX;
        return lexer->lookahead != '=';
    }
    return false;
}

// Reads past the end of a LINE_BREAK the line it ends at and returns whether it starts with `and` or `or`, which continue
// the previous line (Ruby 4.0). Otherwise it updates the local scopes from the line: see `Scanner.locals`.
static inline bool scan_line_start_locals(Scanner *scanner, TSLexer *lexer) {
    TSLexerPosition line_start;
    lexer->get_position(lexer, &line_start);
    int32_t first = lexer->lookahead;
    char word[7] = {0};
    if (first == '@' || first == '$' || first == '_' || (first >= 'a' && first <= 'z') || first > 0x7f) {
        scan_line_start_names(scanner, lexer, line_start.column, first, word, sizeof(word));
        if (strcmp(word, "and") == 0 || strcmp(word, "or") == 0) {
            return true;
        }
    } else {
        enter_line(scanner, line_start.column, "", first);
    }
    // The `do` of a loop header and a block in a condition open no scope at this line's column.
    static const char *const NON_BLOCK_LINES[] = {"def", "class", "module", "if", "unless", "elsif", "while", "until", "for", "case", "when", NULL};
    if (!is_one_of(word, NON_BLOCK_LINES) && line_opens_block(lexer)) {
        push_opener(scanner, line_start.column);
    }
    return false;
}

static inline void scan_line_start_names(Scanner *scanner, TSLexer *lexer, uint32_t column, int32_t first, char *word,
                                         size_t capacity) {
    bool variable = first == '@' || first == '$';
    while (lexer->lookahead == '@' || lexer->lookahead == '$') {
        advance(lexer);
    }
    size_t length = 0;
    uint32_t hash = scan_local_name(lexer, word, capacity, &length);
    if (variable || lexer->lookahead == '?' || lexer->lookahead == '!') {
        word[0] = '\0';
    }
    enter_line(scanner, column, word, first);
    // Instance, class and global variables are operands wherever they appear.
    if (variable) {
        mark_operand_before_gap(scanner, lexer);
        return;
    }
    if (word[0] == '\0' && (lexer->lookahead == '?' || lexer->lookahead == '!')) {
        return;
    }
    // A definition closed on its own line (`def m = v`, `class E < S; end`) opens no scope.
    if (strcmp(word, "def") == 0 || strcmp(word, "class") == 0 || strcmp(word, "module") == 0) {
        uint8_t saved_count = scanner->local_count;
        uint32_t saved_locals[MAX_LOCALS];
        uint8_t saved_columns[MAX_LOCALS];
        memcpy(saved_locals, scanner->locals, sizeof(saved_locals));
        memcpy(saved_columns, scanner->local_columns, sizeof(saved_columns));
        bool may_be_endless = scan_scope_keyword(scanner, lexer, word, column);
        if (rest_of_line_closes(lexer, may_be_endless)) {
            scanner->local_count = saved_count;
            memcpy(scanner->locals, saved_locals, sizeof(saved_locals));
            memcpy(scanner->local_columns, saved_columns, sizeof(saved_columns));
        } else {
            push_opener(scanner, column);
        }
        return;
    }
    if (is_local(scanner, hash)) {
        mark_operand_before_gap(scanner, lexer);
    } else {
        while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
            advance(lexer);
        }
    }
    if (scan_assignment(lexer)) {
        bind_local(scanner, hash, column);
    }
}

// Reads an assignment operator after a target and returns whether it was one.
static inline bool scan_assignment(TSLexer *lexer) {
    char operator[4] = {0};
    size_t operator_length = 0;
    while (operator_length < 3 && lexer->lookahead != 0 && strchr("+-*/%|&^<>", lexer->lookahead) != NULL) {
        operator[operator_length++] = (char)lexer->lookahead;
        advance(lexer);
    }
    if (lexer->lookahead != '=') {
        return false;
    }
    advance(lexer);
    static const char *const ASSIGNMENT_OPERATORS[] = {"", "+", "-", "*", "/", "%", "**", "|", "&", "^", "<<", ">>", "||", "&&", NULL};
    return is_one_of(operator, ASSIGNMENT_OPERATORS) &&
           (operator_length > 0 || (lexer->lookahead != '=' && lexer->lookahead != '~' && lexer->lookahead != '>'));
}

// Reads an identifier, returning its hash and keeping it in `word` when it fits (keywords do), or leaving `word` empty.
static inline uint32_t scan_local_name(TSLexer *lexer, char *word, size_t capacity, size_t *length) {
    uint32_t hash = 2166136261u;
    while (is_iden_char(lexer->lookahead)) {
        hash = (hash ^ (uint32_t)lexer->lookahead) * 16777619u;
        if (*length < capacity - 1) {
            word[*length] = (char)lexer->lookahead;
        }
        (*length)++;
        advance(lexer);
    }
    if (*length > capacity - 1) {
        word[0] = '\0';
    }
    return hash;
}

// `def`, `class` and `module` start a scope without the enclosing names; a `def` binds its parenthesized parameters,
// read within a bounded lookahead so that each definition costs constant time, for its body right of its column. Returns
// whether the definition may still be endless, which bare parameters (`def name value = nil`) rule out.
static inline bool scan_scope_keyword(Scanner *scanner, TSLexer *lexer, const char *word, uint32_t column) {
    scanner->local_count = 0;
    if (strcmp(word, "def") != 0) {
        return false;
    }
    unsigned budget = PARAMETER_LOOKAHEAD;
    // A setter name (`def name=(value)`) keeps its `=`; a spaced one separates an endless body.
    int32_t previous = ' ';
    bool name_started = false;
    bool gap = false;
    while (lexer->lookahead != '(' && lexer->lookahead != '\n' && lexer->lookahead != ';' &&
           (lexer->lookahead != '=' || is_iden_char(previous) || previous == ']')) {
        if (is_ascii_space(lexer->lookahead)) {
            gap = name_started;
        } else if (gap) {
            return false;
        } else {
            name_started = true;
        }
        previous = lexer->lookahead;
        if (!advance_within(lexer, &budget)) {
            return false;
        }
    }
    if (lexer->lookahead != '(') {
        return lexer->lookahead == '=';
    }
    if (!advance_within(lexer, &budget)) {
        return false;
    }
    for (;;) {
        while (is_ascii_space(lexer->lookahead) || lexer->lookahead == '*' || lexer->lookahead == '&') {
            if (!advance_within(lexer, &budget)) {
                return true;
            }
        }
        char name[1] = {0};
        size_t name_length = 0;
        if (lexer->lookahead == '_' || (lexer->lookahead >= 'a' && lexer->lookahead <= 'z') || lexer->lookahead > 0x7f) {
            bind_local(scanner, scan_local_name(lexer, name, sizeof(name), &name_length), column + 1);
        }
        // Skip a default value, which may span lines and hold quoted delimiters.
        unsigned depth = 0;
        while (depth > 0 || (lexer->lookahead != ',' && lexer->lookahead != ')')) {
            if (lexer->lookahead == '(' || lexer->lookahead == '[' || lexer->lookahead == '{') {
                depth++;
            } else if (lexer->lookahead == ')' || lexer->lookahead == ']' || lexer->lookahead == '}') {
                depth--;
            } else if (lexer->lookahead == '"' || lexer->lookahead == '\'') {
                int32_t quote = lexer->lookahead;
                if (!advance_within(lexer, &budget)) {
                    return true;
                }
                while (lexer->lookahead != quote) {
                    if ((lexer->lookahead == '\\' && !advance_within(lexer, &budget)) || !advance_within(lexer, &budget)) {
                        return true;
                    }
                }
            }
            if (!advance_within(lexer, &budget)) {
                return true;
            }
        }
        if (lexer->lookahead != ',' || !advance_within(lexer, &budget)) {
            return true;
        }
    }
}

// Reads the rest of the line within a bounded lookahead and returns whether it holds an `end` word or, for an endless
// definition, an `=` outside parentheses, skipping quoted strings and a trailing comment.
static inline bool rest_of_line_closes(TSLexer *lexer, bool endless) {
    unsigned budget = PARAMETER_LOOKAHEAD;
    unsigned depth = 0;
    int32_t previous = ' ';
    while (lexer->lookahead != '\n' && advance_within_peek(lexer, &budget)) {
        int32_t c = lexer->lookahead;
        if (c == '#') {
            return false;
        }
        if (c == '"' || c == '\'' || c == '`') {
            advance(lexer);
            while (lexer->lookahead != c && lexer->lookahead != '\n' && advance_within_peek(lexer, &budget)) {
                if (lexer->lookahead == '\\') {
                    advance(lexer);
                }
                advance(lexer);
            }
            previous = c;
            if (lexer->lookahead == c) {
                advance(lexer);
            }
            continue;
        }
        if (c == '(' || c == '[' || c == '{') {
            depth++;
        } else if ((c == ')' || c == ']' || c == '}') && depth > 0) {
            depth--;
        } else if (endless && depth == 0 && c == '=' && strchr("=!<>", previous) == NULL && !is_iden_char(previous) &&
                   previous != ']') {
            advance(lexer);
            if (lexer->lookahead != '=' && lexer->lookahead != '~' && lexer->lookahead != '>') {
                return true;
            }
            previous = '=';
            continue;
        } else if (c == 'e' && !is_iden_char(previous) && previous != '.' && previous != ':') {
            advance(lexer);
            if (lexer->lookahead == 'n') {
                advance(lexer);
                if (lexer->lookahead == 'd') {
                    advance(lexer);
                    if (!is_iden_char(lexer->lookahead) && lexer->lookahead != '?' && lexer->lookahead != '!') {
                        return true;
                    }
                }
            }
            previous = 'e';
            continue;
        }
        previous = c;
        advance(lexer);
    }
    return false;
}

// Checks the lookahead budget for one more character without consuming it.
static inline bool advance_within_peek(TSLexer *lexer, unsigned *budget) {
    if (*budget == 0 || lexer->eof(lexer)) {
        return false;
    }
    (*budget)--;
    return true;
}

static inline bool advance_within(TSLexer *lexer, unsigned *budget) {
    if (*budget == 0 || lexer->eof(lexer)) {
        return false;
    }
    (*budget)--;
    advance(lexer);
    return true;
}

// Skips the gap after an operand and, when an ambiguous operator follows it, marks the operand's end for the next scan.
static inline void mark_operand_before_gap(Scanner *scanner, TSLexer *lexer) {
    TSLexerPosition operand_end;
    lexer->get_position(lexer, &operand_end);
    bool gap = false;
    while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
        gap = true;
        advance(lexer);
    }
    if (gap && lexer->lookahead != 0 && strchr("<+-*&%/[", lexer->lookahead) != NULL) {
        scanner->local_operand_offset = operand_end.bytes + 1;
    }
}

static inline bool is_one_of(const char *word, const char *const *words) {
    for (; *words; words++) {
        if (strcmp(word, *words) == 0) {
            return true;
        }
    }
    return false;
}

// Applies a line starting at `column` with `word` (or the character `first`) to the scopes: the `end` or `}` at the
// column of the innermost scope closes it and drops its names, a clause keyword there continues it, and any other
// dedent keeps the names bound right of it (as for the branches of an `if`).
static inline void enter_line(Scanner *scanner, uint32_t column, const char *word, int32_t first) {
    uint8_t capped = column < UINT8_MAX ? (uint8_t)column : UINT8_MAX;
    while (scanner->opener_count > 0 && scanner->openers[scanner->opener_count - 1] > capped) {
        scanner->opener_count--;
    }
    if (scanner->opener_count > 0 && scanner->openers[scanner->opener_count - 1] == capped) {
        if (is_one_of(word, CLAUSE_KEYWORDS)) {
            return;
        }
        if (strcmp(word, "end") == 0 || first == '}') {
            drop_locals_right_of(scanner, column);
            scanner->opener_count--;
            return;
        }
    }
    for (uint8_t i = 0; i < scanner->local_count; i++) {
        if (scanner->local_columns[i] > column) {
            scanner->local_columns[i] = capped;
        }
    }
}

static inline void push_opener(Scanner *scanner, uint32_t column) {
    if (scanner->opener_count == MAX_OPENERS) {
        memmove(&scanner->openers[0], &scanner->openers[1], MAX_OPENERS - 1);
        scanner->opener_count--;
    }
    scanner->openers[scanner->opener_count++] = column < UINT8_MAX ? (uint8_t)column : UINT8_MAX;
}

// Whether `while`, `until` or `for`, whose `do` delimits a loop rather than a block, starts at `units`.
static inline bool starts_loop_keyword(const uint8_t *units, uint32_t count) {
    static const char *const LOOPS[] = {"while", "until", "for"};
    for (size_t k = 0; k < sizeof(LOOPS) / sizeof(LOOPS[0]); k++) {
        size_t length = strlen(LOOPS[k]);
        if (count > length && memcmp(units, LOOPS[k], length) == 0 && !is_iden_char(units[length])) {
            return true;
        }
    }
    return false;
}

// The same as `line_opens_block` over UTF-8 bytes read without advancing the lexer.
static inline bool units_open_block(const uint8_t *units, uint32_t count) {
    bool opener = false;
    uint8_t previous = ' ';
    for (uint32_t i = 0; i < count && units[i] != '\n' && units[i] != '#'; i++) {
        uint8_t c = units[i];
        if (c == '"' || c == '\'' || c == '`') {
            for (i++; i < count && units[i] != c && units[i] != '\n'; i++) {
                if (units[i] == '\\') {
                    i++;
                }
            }
            if (i >= count || units[i] == '\n') {
                return false;
            }
            opener = false;
            previous = c;
            continue;
        }
        if (opener && c == '|') {
            for (i++; i < count && units[i] != '|' && units[i] != '\n'; i++) {
            }
            if (i >= count || units[i] == '\n') {
                return false;
            }
            continue;
        }
        if (!is_iden_char(previous) && previous != '.' && previous != ':' && starts_loop_keyword(&units[i], count - i)) {
            return false;
        }
        if (c == '{') {
            opener = true;
        } else if (c == 'd' && i + 1 < count && units[i + 1] == 'o' && !is_iden_char(previous) && previous != '.' &&
                   previous != ':') {
            uint8_t next = i + 2 < count ? units[i + 2] : ' ';
            opener = !is_iden_char(next) && next != '?' && next != '!';
            previous = 'o';
            i++;
            continue;
        } else if (!is_ascii_space(c)) {
            opener = false;
        }
        previous = c;
    }
    return opener;
}

// Reads the rest of the line within a bounded lookahead and returns whether it ends with a block opener: `do` or `{`,
// optionally followed by block parameters, before the line end or a comment.
static inline bool line_opens_block(TSLexer *lexer) {
    uint32_t count = 0;
    uint32_t size = 0;
    const uint8_t *units = lexer->peek_units ? lexer->peek_units(lexer, &count, &size) : NULL;
    if (units != NULL && size == 1) {
        return units_open_block(units, count < PARAMETER_LOOKAHEAD ? count : PARAMETER_LOOKAHEAD);
    }
    unsigned budget = PARAMETER_LOOKAHEAD;
    bool opener = false;
    int32_t previous = ' ';
    while (lexer->lookahead != '\n' && lexer->lookahead != '#' && advance_within_peek(lexer, &budget)) {
        int32_t c = lexer->lookahead;
        if (c == '"' || c == '\'' || c == '`') {
            advance(lexer);
            while (lexer->lookahead != c && lexer->lookahead != '\n' && advance_within_peek(lexer, &budget)) {
                if (lexer->lookahead == '\\') {
                    advance(lexer);
                }
                advance(lexer);
            }
            if (lexer->lookahead == c) {
                advance(lexer);
            }
            opener = false;
            previous = c;
            continue;
        }
        if (opener && c == '|') {
            advance(lexer);
            while (lexer->lookahead != '|' && lexer->lookahead != '\n' && advance_within_peek(lexer, &budget)) {
                advance(lexer);
            }
            if (lexer->lookahead == '|') {
                advance(lexer);
            }
            continue;
        }
        if (c == '{') {
            opener = true;
        } else if (c == 'd' && !is_iden_char(previous) && previous != '.' && previous != ':') {
            advance(lexer);
            previous = 'd';
            if (lexer->lookahead == 'o') {
                advance(lexer);
                previous = 'o';
                opener = !is_iden_char(lexer->lookahead) && lexer->lookahead != '?' && lexer->lookahead != '!';
                if (!opener) {
                    continue;
                }
                continue;
            }
            opener = false;
            continue;
        } else if (!is_ascii_space(c)) {
            opener = false;
        }
        previous = c;
        advance(lexer);
    }
    return opener;
}

static inline bool is_local(const Scanner *scanner, uint32_t hash) {
    for (uint8_t i = 0; i < scanner->local_count; i++) {
        if (scanner->locals[i] == hash) {
            return true;
        }
    }
    return false;
}

static inline void bind_local(Scanner *scanner, uint32_t hash, uint32_t column) {
    if (is_local(scanner, hash)) {
        return;
    }
    memmove(&scanner->locals[1], &scanner->locals[0], sizeof(uint32_t) * (MAX_LOCALS - 1));
    memmove(&scanner->local_columns[1], &scanner->local_columns[0], MAX_LOCALS - 1);
    scanner->locals[0] = hash;
    scanner->local_columns[0] = column < UINT8_MAX ? (uint8_t)column : UINT8_MAX;
    if (scanner->local_count < MAX_LOCALS) {
        scanner->local_count++;
    }
}

static inline void drop_locals_right_of(Scanner *scanner, uint32_t column) {
    uint8_t kept = 0;
    for (uint8_t i = 0; i < scanner->local_count; i++) {
        if (scanner->local_columns[i] <= column) {
            scanner->locals[kept] = scanner->locals[i];
            scanner->local_columns[kept] = scanner->local_columns[i];
            kept++;
        }
    }
    scanner->local_count = kept;
}

static inline bool scan_clause_keyword(TSLexer *lexer) {
    static const char *const KEYWORDS[] = {"rescue", "ensure", "else", "elsif", "end", "when", "in"};
    char word[7] = {0};
    size_t length = 0;
    while (length < sizeof(word) - 1 && lexer->lookahead >= 'a' && lexer->lookahead <= 'z') {
        word[length++] = (char)lexer->lookahead;
        advance(lexer);
    }
    if (is_iden_char(lexer->lookahead) || lexer->lookahead == '?' || lexer->lookahead == '!') {
        return false;
    }
    for (size_t i = 0; i < sizeof(KEYWORDS) / sizeof(KEYWORDS[0]); i++) {
        if (strcmp(word, KEYWORDS[i]) == 0) {
            return true;
        }
    }
    return false;
}

static inline bool scan_whitespace(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols) {
    bool heredoc_body_start_is_valid = scanner->open_heredocs.size > 0 && !scanner->open_heredocs.contents[0].started &&
                                       valid_symbols[HEREDOC_BODY_START];
    bool crossed_newline = false;
    bool after_shorthand_line = false;

    for (;;) {
        if (!valid_symbols[NO_LINE_BREAK] && valid_symbols[LINE_BREAK] && lexer->is_at_included_range_start(lexer)) {
            lexer->mark_end(lexer);
            lexer->result_symbol = LINE_BREAK;
            return true;
        }

        // A heredoc whose opener ends the file starts its body there, so the missing terminator is reported.
        if (heredoc_body_start_is_valid && lexer->eof(lexer)) {
            lexer->result_symbol = HEREDOC_BODY_START;
            scanner->open_heredocs.contents[0].started = true;
            return true;
        }

        switch (lexer->lookahead) {
            case ' ':
            case '\t':
            case '\f':
            case '\v':
                skip(scanner, lexer);
                break;
            case '\r':
                if (heredoc_body_start_is_valid) {
                    lexer->result_symbol = HEREDOC_BODY_START;
                    scanner->open_heredocs.contents[0].started = true;
                    return true;
                } else {
                    skip(scanner, lexer);
                    break;
                }
            case '\n':
                if (heredoc_body_start_is_valid) {
                    lexer->result_symbol = HEREDOC_BODY_START;
                    scanner->open_heredocs.contents[0].started = true;
                    return true;
                } else if (!valid_symbols[NO_LINE_BREAK] && valid_symbols[LINE_BREAK] && !crossed_newline) {
                    lexer->mark_end(lexer);
                    // Keep the saved LINE_BREAK endpoint, but exclude this newline from a following external token.
                    lexer->advance(lexer, true);
                    crossed_newline = true;
                } else if (valid_symbols[NO_LINE_BREAK] && valid_symbols[LINE_BREAK] && !crossed_newline) {
                    // A shorthand pair at the end of a line (`log user:`) takes its value from the next line,
                    // unless that line starts a clause of the enclosing statement.
                    skip(scanner, lexer);
                    after_shorthand_line = true;
                } else {
                    skip(scanner, lexer);
                }
                break;
            case '\\':
                advance(lexer);
                if (lexer->lookahead == '\r') {
                    skip(scanner, lexer);
                }
                if (is_ascii_space(lexer->lookahead)) {
                    skip(scanner, lexer);
                } else {
                    return false;
                }
                break;
            default:
                if (after_shorthand_line && lexer->lookahead >= 'a' && lexer->lookahead <= 'z' &&
                    strchr("eirw", lexer->lookahead) != NULL) {
                    lexer->mark_end(lexer);
                    if (scan_clause_keyword(lexer)) {
                        lexer->result_symbol = LINE_BREAK;
                        return true;
                    }
                    return scan_suffixed_word_rest(lexer, valid_symbols);
                }
                if (crossed_newline) {
                    if (lexer->lookahead == '|') {
                        // Ruby 4.0 continues a line before one starting with `||`, `and`, or `or`.
                        advance(lexer);
                        if (lexer->lookahead == '|') {
                            return false;
                        }
                        lexer->result_symbol = LINE_BREAK;
                    } else if (lexer->lookahead != '.' && lexer->lookahead != '&' && lexer->lookahead != '#') {
                        lexer->result_symbol = LINE_BREAK;
                        if (scan_line_start_locals(scanner, lexer)) {
                            return false;
                        }
                    } else if (lexer->lookahead == '.') {
                        // Don't return LINE_BREAK for the call operator (`.`) but do return one for range
                        // operators
                        // (`..` and `...`)
                        advance(lexer);
                        if (!lexer->eof(lexer) && lexer->lookahead == '.') {
                            lexer->result_symbol = LINE_BREAK;
                        } else {
                            return false;
                        }
                    }
                }
                return true;
        }
    }
}

static inline bool scan_operator(TSLexer *lexer) {
    switch (lexer->lookahead) {
        // <, <=, <<, <=>
        case '<':
            advance(lexer);
            if (lexer->lookahead == '<') {
                advance(lexer);
            } else if (lexer->lookahead == '=') {
                advance(lexer);
                if (lexer->lookahead == '>') {
                    advance(lexer);
                }
            }
            return true;

        // >, >=, >>
        case '>':
            advance(lexer);
            if (lexer->lookahead == '>' || lexer->lookahead == '=') {
                advance(lexer);
            }
            return true;

        // ==, ===, =~
        case '=':
            advance(lexer);
            if (lexer->lookahead == '~') {
                advance(lexer);
                return true;
            }
            if (lexer->lookahead == '=') {
                advance(lexer);
                if (lexer->lookahead == '=') {
                    advance(lexer);
                }
                return true;
            }
            return false;

        // +, -, ~, +@, -@, ~@
        case '+':
        case '-':
        case '~':
            advance(lexer);
            if (lexer->lookahead == '@') {
                advance(lexer);
            }
            return true;

        // &, ^, |, /, %`
        case '&':
        case '^':
        case '|':
        case '/':
        case '%':
        case '`':
            advance(lexer);
            return true;

        // !, !=, !~
        case '!':
            advance(lexer);
            if (lexer->lookahead == '=' || lexer->lookahead == '~' || lexer->lookahead == '@') {
                advance(lexer);
            }
            return true;

        // *, **
        case '*':
            advance(lexer);
            if (lexer->lookahead == '*') {
                advance(lexer);
            }
            return true;

        // [], []=
        case '[':
            advance(lexer);
            if (lexer->lookahead == ']') {
                advance(lexer);
            } else {
                return false;
            }
            if (lexer->lookahead == '=') {
                advance(lexer);
            }
            return true;

        default:
            return false;
    }
}

static inline bool is_iden_char(int32_t c) {
    return c > 0x7f || memchr(&NON_IDENTIFIER_CHARS, c, sizeof(NON_IDENTIFIER_CHARS)) == NULL;
}

typedef enum { NOT_SPECIAL, SPECIAL_GLOBAL, INVALID_GLOBAL } SpecialGlobal;

static inline SpecialGlobal scan_special_global_name(TSLexer *lexer);
static inline void scan_symbol_name_suffix(TSLexer *lexer);

static inline bool scan_symbol_identifier(TSLexer *lexer) {
    if (lexer->lookahead == '@') {
        advance(lexer);
        if (lexer->lookahead == '@') {
            advance(lexer);
        }
    } else if (lexer->lookahead == '$') {
        advance(lexer);
        SpecialGlobal special = scan_special_global_name(lexer);
        if (special != NOT_SPECIAL) {
            return special == SPECIAL_GLOBAL;
        }
    }

    if (iswdigit(lexer->lookahead)) {
        return false;
    }
    if (!is_iden_char(lexer->lookahead)) {
        return scan_operator(lexer);
    }
    while (is_iden_char(lexer->lookahead)) {
        advance(lexer);
    }
    lexer->mark_end(lexer);
    scan_symbol_name_suffix(lexer);
    return true;
}

// Reads the name of a punctuation (`$:`), option (`$-w`), or numbered (`$1`) global after its `$`.
static inline SpecialGlobal scan_special_global_name(TSLexer *lexer) {
    if (lexer->lookahead == '-') {
        advance(lexer);
        if (!is_iden_char(lexer->lookahead)) {
            return INVALID_GLOBAL;
        }
        advance(lexer);
        return SPECIAL_GLOBAL;
    }
    if (lexer->lookahead > 0 && lexer->lookahead < 0x80 &&
        strchr("!@&`'+~=/\\,;.<>*$?:\"", lexer->lookahead) != NULL) {
        advance(lexer);
        return SPECIAL_GLOBAL;
    }
    if (!iswdigit(lexer->lookahead)) {
        return NOT_SPECIAL;
    }
    while (iswdigit(lexer->lookahead)) {
        advance(lexer);
    }
    return SPECIAL_GLOBAL;
}

// A suffix is part of the name unless it starts an operator (`:a!=b`, `:a==b`, `:a=~b`, `:a=>b`); `{:a==>1}` is
// `:a=` then `=>`.
static inline void scan_symbol_name_suffix(TSLexer *lexer) {
    if (lexer->lookahead == '?' || lexer->lookahead == '!') {
        advance(lexer);
        if (lexer->lookahead != '=' && lexer->lookahead != '~') {
            lexer->mark_end(lexer);
        }
    } else if (lexer->lookahead == '=') {
        advance(lexer);
        if (lexer->lookahead == '=') {
            TSLexerCheckpoint setter_end;
            lexer->get_checkpoint(lexer, &setter_end);
            advance(lexer);
            if (lexer->lookahead == '>') {
                lexer->mark_end_at(lexer, &setter_end);
            }
        } else if (lexer->lookahead != '>' && lexer->lookahead != '~') {
            lexer->mark_end(lexer);
        }
    }
}

static inline bool scan_open_delimiter(Scanner *scanner, TSLexer *lexer, Literal *literal, const bool *valid_symbols) {
    switch (lexer->lookahead) {
        case '"':
            literal->type = STRING_START;
            literal->open_delimiter = literal->close_delimiter = lexer->lookahead;
            literal->allows_interpolation = true;
            advance(lexer);
            return true;

        case '\'':
            literal->type = STRING_START;
            literal->open_delimiter = literal->close_delimiter = lexer->lookahead;
            literal->allows_interpolation = false;
            advance(lexer);
            return true;

        case '`':
            if (!valid_symbols[SUBSHELL_START]) {
                return false;
            }
            literal->type = SUBSHELL_START;
            literal->open_delimiter = literal->close_delimiter = lexer->lookahead;
            literal->allows_interpolation = true;
            advance(lexer);
            return true;

        case '/':
            if (!valid_symbols[REGEX_START]) {
                return false;
            }
            literal->type = REGEX_START;
            literal->open_delimiter = literal->close_delimiter = lexer->lookahead;
            literal->allows_interpolation = true;
            advance(lexer);
            if (valid_symbols[FORWARD_SLASH]) {
                if (!scanner->has_leading_whitespace) {
                    return false;
                }
                if (lexer->lookahead == ' ' || lexer->lookahead == '\t' || lexer->lookahead == '\n' ||
                    lexer->lookahead == '\r') {
                    return false;
                }
                if (lexer->lookahead == '=') {
                    return false;
                }
            }
            return true;

        case '%':
            // As in Ruby, `%` after an operand that takes no arguments (`"%{a}" %{a: 1}`) or right after an operand (`n%(m)`)
            // is the modulo operator.
            if (valid_symbols[FORWARD_SLASH] && (!valid_symbols[SPLAT_STAR] || !scanner->has_leading_whitespace)) {
                return false;
            }
            advance(lexer);

            switch (lexer->lookahead) {
                case 's':
                    if (!valid_symbols[SIMPLE_SYMBOL]) {
                        return false;
                    }
                    literal->type = SYMBOL_START;
                    literal->allows_interpolation = false;
                    advance(lexer);
                    break;

                case 'r':
                    if (!valid_symbols[REGEX_START]) {
                        return false;
                    }
                    literal->type = REGEX_START;
                    literal->allows_interpolation = true;
                    advance(lexer);
                    break;

                case 'x':
                    if (!valid_symbols[SUBSHELL_START]) {
                        return false;
                    }
                    literal->type = SUBSHELL_START;
                    literal->allows_interpolation = true;
                    advance(lexer);
                    break;

                case 'q':
                    if (!valid_symbols[STRING_START]) {
                        return false;
                    }
                    literal->type = STRING_START;
                    literal->allows_interpolation = false;
                    advance(lexer);
                    break;

                case 'Q':
                    if (!valid_symbols[STRING_START]) {
                        return false;
                    }
                    literal->type = STRING_START;
                    literal->allows_interpolation = true;
                    advance(lexer);
                    break;

                case 'w':
                    if (!valid_symbols[STRING_ARRAY_START]) {
                        return false;
                    }
                    literal->type = STRING_ARRAY_START;
                    literal->allows_interpolation = false;
                    advance(lexer);
                    break;

                case 'i':
                    if (!valid_symbols[SYMBOL_ARRAY_START]) {
                        return false;
                    }
                    literal->type = SYMBOL_ARRAY_START;
                    literal->allows_interpolation = false;
                    advance(lexer);
                    break;

                case 'W':
                    if (!valid_symbols[STRING_ARRAY_START]) {
                        return false;
                    }
                    literal->type = STRING_ARRAY_START;
                    literal->allows_interpolation = true;
                    advance(lexer);
                    break;

                case 'I':
                    if (!valid_symbols[SYMBOL_ARRAY_START]) {
                        return false;
                    }
                    literal->type = SYMBOL_ARRAY_START;
                    literal->allows_interpolation = true;
                    advance(lexer);
                    break;

                default:
                    if (!valid_symbols[STRING_START]) {
                        return false;
                    }
                    literal->type = STRING_START;
                    literal->allows_interpolation = true;
                    // `%=` is the modulo assignment, so only a typed literal (`%r=a=`) takes `=` as its delimiter.
                    if (lexer->lookahead == '=') {
                        return false;
                    }
                    break;
            }

            switch (lexer->lookahead) {
                case '(':
                    literal->open_delimiter = '(';
                    literal->close_delimiter = ')';
                    break;

                case '[':
                    literal->open_delimiter = '[';
                    literal->close_delimiter = ']';
                    break;

                case '{':
                    literal->open_delimiter = '{';
                    literal->close_delimiter = '}';
                    break;

                case '<':
                    literal->open_delimiter = '<';
                    literal->close_delimiter = '>';
                    break;

                case '\r':
                case '\n':
                case ' ':
                case '\t':
                    // If the `/` operator is valid, then so is the `%` operator, which means
                    // that a `%` followed by whitespace should be considered an operator,
                    // not a percent string.
                    if (valid_symbols[FORWARD_SLASH]) {
                        return false;
                    }
                    literal->open_delimiter = literal->close_delimiter = lexer->lookahead;
                    break;

                case '|':
                case '!':
                case '#':
                case '/':
                case '\\':
                case '@':
                case '$':
                case '%':
                case '^':
                case '&':
                case '*':
                case ')':
                case ']':
                case '}':
                case '>':
                case '=':
                case '+':
                case '-':
                case '~':
                case '`':
                case ',':
                case '.':
                case '?':
                case ':':
                case ';':
                case '_':
                case '"':
                case '\'':
                    literal->open_delimiter = lexer->lookahead;
                    literal->close_delimiter = lexer->lookahead;
                    break;
                default:
                    return false;
            }

            advance(lexer);
            return true;

        default:
            return false;
    }
}

static inline bool is_heredoc_word_char(int32_t c) { return c > 0x7f || iswalnum(c) || c == '_'; }

static inline uint8_t encode_utf8(int32_t c, char bytes[4]) {
    if (c < 0x80) {
        bytes[0] = (char)c;
        return 1;
    }
    if (c < 0x800) {
        bytes[0] = (char)(0xc0 | (c >> 6));
        bytes[1] = (char)(0x80 | (c & 0x3f));
        return 2;
    }
    if (c < 0x10000) {
        bytes[0] = (char)(0xe0 | (c >> 12));
        bytes[1] = (char)(0x80 | ((c >> 6) & 0x3f));
        bytes[2] = (char)(0x80 | (c & 0x3f));
        return 3;
    }
    bytes[0] = (char)(0xf0 | (c >> 18));
    bytes[1] = (char)(0x80 | ((c >> 12) & 0x3f));
    bytes[2] = (char)(0x80 | ((c >> 6) & 0x3f));
    bytes[3] = (char)(0x80 | (c & 0x3f));
    return 4;
}

// Heredoc words are stored as UTF-8 so that a non-ASCII label is compared losslessly.
static inline void push_heredoc_word_char(String *word, int32_t c) {
    char bytes[4];
    uint8_t length = encode_utf8(c, bytes);
    for (uint8_t i = 0; i < length; i++) {
        array_push(word, bytes[i]);
    }
}

// Returns whether the label is quoted, which lets it be empty.
static inline bool scan_heredoc_word(TSLexer *lexer, Heredoc *heredoc) {
    String word = array_new();
    int32_t quote = 0;

    switch (lexer->lookahead) {
        case '\'':
        case '"':
        case '`':
            quote = lexer->lookahead;
            advance(lexer);
            while (lexer->lookahead != quote && !lexer->eof(lexer)) {
                push_heredoc_word_char(&word, lexer->lookahead);
                advance(lexer);
            }
            advance(lexer);
            break;

        default:
            if (is_heredoc_word_char(lexer->lookahead)) {
                push_heredoc_word_char(&word, lexer->lookahead);
                advance(lexer);
                while (is_heredoc_word_char(lexer->lookahead)) {
                    push_heredoc_word_char(&word, lexer->lookahead);
                    advance(lexer);
                }
            }
            break;
    }

    heredoc->word = word;
    heredoc->allows_interpolation = quote != '\'';
    return quote != 0;
}

static inline bool scan_short_interpolation(TSLexer *lexer, const bool has_content, const TSSymbol content_symbol) {
    int32_t start = lexer->lookahead;
    if (start == '@' || start == '$') {
        if (has_content) {
            lexer->result_symbol = content_symbol;
            return true;
        }
        lexer->mark_end(lexer);
        advance(lexer);
        bool is_short_interpolation = false;
        if (start == '$') {
            if (lexer->lookahead > 0 && lexer->lookahead < 0x80 &&
                strchr("!@&`'+~=/\\,;.<>*$?:\"", lexer->lookahead) != NULL) {
                is_short_interpolation = true;
            } else {
                if (lexer->lookahead == '-') {
                    advance(lexer);
                    is_short_interpolation = is_iden_char(lexer->lookahead) && !iswdigit(lexer->lookahead);
                } else {
                    is_short_interpolation = is_iden_char(lexer->lookahead);
                }
            }
        }
        if (start == '@') {
            if (lexer->lookahead == '@') {
                advance(lexer);
            }
            is_short_interpolation = is_iden_char(lexer->lookahead) && !iswdigit(lexer->lookahead);
        }

        if (is_short_interpolation) {
            lexer->result_symbol = SHORT_INTERPOLATION;
            return true;
        }
    }
    return false;
}

static inline bool scan_heredoc_content(Scanner *scanner, TSLexer *lexer) {
    uint32_t index = 0;
    while (index + 1 < scanner->open_heredocs.size && !array_get(&scanner->open_heredocs, index)->started) {
        index++;
    }
    Heredoc *heredoc = array_get(&scanner->open_heredocs, index);
    size_t position_in_word = 0;
    bool look_for_heredoc_end = !heredoc->mid_line;
    bool has_content = false;
    heredoc->mid_line = false;

    for (;;) {
        // An empty label (`<<""`) ends the body at a blank line, which starts at column 0.
        if (look_for_heredoc_end && position_in_word == heredoc->word.size &&
            (position_in_word > 0 || is_at_line_start(lexer))) {
            if (!has_content) {
                lexer->mark_end(lexer);
            }
            if (lexer->lookahead == '\n' || lexer->lookahead == '\r' || lexer->eof(lexer)) {
                if (has_content) {
                    lexer->result_symbol = HEREDOC_CONTENT;
                } else {
                    array_delete(&heredoc->word);
                    array_erase(&scanner->open_heredocs, index);
                    lexer->result_symbol = HEREDOC_BODY_END;
                }
                return true;
            }
            has_content = true;
            lexer->mark_end(lexer);
            position_in_word = 0;
            look_for_heredoc_end = false;
        }

        if (lexer->eof(lexer)) {
            // Without a terminator line, the body is left unfinished for the parser to report.
            lexer->mark_end(lexer);
            lexer->result_symbol = HEREDOC_CONTENT;
            return has_content;
        }

        char bytes[4];
        uint8_t length = encode_utf8(lexer->lookahead, bytes);
        if (look_for_heredoc_end && position_in_word + length <= heredoc->word.size &&
            memcmp(bytes, array_get(&heredoc->word, position_in_word), length) == 0) {
            advance(lexer);
            position_in_word += length;
        } else {
            // A matched prefix of the label is body text.
            if (position_in_word > 0) {
                has_content = true;
                lexer->mark_end(lexer);
            }
            position_in_word = 0;
            look_for_heredoc_end = false;

            if (heredoc->allows_interpolation && lexer->lookahead == '\\') {
                heredoc->mid_line = true;
                if (has_content) {
                    lexer->result_symbol = HEREDOC_CONTENT;
                    return true;
                }
                return false;
            }

            if (heredoc->allows_interpolation && lexer->lookahead == '#') {
                lexer->mark_end(lexer);
                advance(lexer);
                if (lexer->lookahead == '{') {
                    heredoc->mid_line = true;
                    if (has_content) {
                        lexer->result_symbol = HEREDOC_CONTENT;
                        return true;
                    }
                    return false;
                }
                if (scan_short_interpolation(lexer, has_content, HEREDOC_CONTENT)) {
                    heredoc->mid_line = true;
                    return true;
                }
                has_content = true;
                lexer->mark_end(lexer);
            } else if (lexer->lookahead == '\r' || lexer->lookahead == '\n') {
                // The body of a heredoc opened on this line of the body starts at its end.
                if (index > 0) {
                    if (has_content) {
                        lexer->result_symbol = HEREDOC_CONTENT;
                        return true;
                    }
                    array_get(&scanner->open_heredocs, 0)->started = true;
                    lexer->result_symbol = HEREDOC_BODY_START;
                    return true;
                }
                if (lexer->lookahead == '\r') {
                    advance(lexer);
                    if (lexer->lookahead == '\n') {
                        advance(lexer);
                    }
                } else {
                    advance(lexer);
                }
                has_content = true;
                look_for_heredoc_end = true;
                while (lexer->lookahead == ' ' || lexer->lookahead == '\t') {
                    advance(lexer);
                    if (!heredoc->end_word_indentation_allowed) {
                        look_for_heredoc_end = false;
                    }
                }
                lexer->mark_end(lexer);
            } else {
                has_content = true;
                advance(lexer);
                lexer->mark_end(lexer);
            }
        }
    }
}

static inline bool scan_literal_content(Scanner *scanner, TSLexer *lexer) {
    Literal *literal = array_back(&scanner->literal_stack);
    bool has_content = false;
    bool stop_on_space = literal->type == SYMBOL_ARRAY_START || literal->type == STRING_ARRAY_START;

    for (;;) {
        if (stop_on_space && is_ascii_space(lexer->lookahead)) {
            if (has_content) {
                lexer->mark_end(lexer);
                lexer->result_symbol = STRING_CONTENT;
                return true;
            }
            // The scanner reads separators so that an escape starting a word stays in that word.
            while (is_ascii_space(lexer->lookahead)) {
                advance(lexer);
            }
            lexer->mark_end(lexer);
            lexer->result_symbol = WORD_SEPARATOR;
            return true;
        }
        if (lexer->lookahead == literal->close_delimiter) {
            lexer->mark_end(lexer);
            if (literal->nesting_depth == 1) {
                if (has_content) {
                    lexer->result_symbol = STRING_CONTENT;
                } else {
                    advance(lexer);
                    if (literal->type == REGEX_START) {
                        while (iswlower(lexer->lookahead)) {
                            advance(lexer);
                        }
                    }
                    array_pop(&scanner->literal_stack);
                    lexer->result_symbol = STRING_END;
                    lexer->mark_end(lexer);
                }
                return true;
            }
            literal->nesting_depth--;
            advance(lexer);

        } else if (lexer->lookahead == literal->open_delimiter) {
            literal->nesting_depth++;
            advance(lexer);
        } else if (literal->allows_interpolation && lexer->lookahead == '#') {
            lexer->mark_end(lexer);
            advance(lexer);
            if (lexer->lookahead == '{') {
                if (has_content) {
                    lexer->result_symbol = STRING_CONTENT;
                    return true;
                }
                return false;
            }
            if (scan_short_interpolation(lexer, has_content, STRING_CONTENT)) {
                return true;
            }
        } else if (lexer->lookahead == '\\') {
            if (literal->allows_interpolation) {
                if (has_content) {
                    lexer->mark_end(lexer);
                    lexer->result_symbol = STRING_CONTENT;
                    return true;
                }
                return false;
            }
            advance(lexer);
            bool escaped_cr = lexer->lookahead == '\r';
            advance(lexer);
            if (escaped_cr && lexer->lookahead == '\n') {
                advance(lexer);
            }

        } else if (lexer->eof(lexer)) {
            advance(lexer);
            lexer->mark_end(lexer);
            return false;
        } else {
            advance(lexer);
        }

        has_content = true;
    }
}

static inline bool scan(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols) {
    bool raw_data = valid_symbols[UNINTERPRETED] && !valid_symbols[STRING_START];
    if (raw_data && scanner->open_heredocs.size == 0 && scanner->literal_stack.size == 0) {
        return false;
    }
    scanner->has_leading_whitespace = false;
    bool after_local_operand = false;
    if (scanner->local_operand_offset > 0) {
        TSLexerPosition position;
        lexer->get_position(lexer, &position);
        after_local_operand = position.bytes + 1 == scanner->local_operand_offset;
        scanner->local_operand_offset = 0;
    }

    // Contents of literals, which match any character except for some close delimiter
    if (!valid_symbols[STRING_START]) {
        if ((valid_symbols[STRING_CONTENT] || valid_symbols[STRING_END]) && scanner->literal_stack.size > 0) {
            return scan_literal_content(scanner, lexer);
        }
        if ((valid_symbols[HEREDOC_CONTENT] || valid_symbols[HEREDOC_BODY_END]) && scanner->open_heredocs.size > 0) {
            return scan_heredoc_content(scanner, lexer);
        }
    }

    // Whitespace
    lexer->result_symbol = NONE;
    if (!scan_whitespace(scanner, lexer, valid_symbols)) {
        return false;
    }
    if (lexer->result_symbol != NONE) {
        return true;
    }
    // After a local variable every ambiguous operator is binary, as when no gap precedes it.
    if (after_local_operand) {
        scanner->has_leading_whitespace = false;
    }

    switch (lexer->lookahead) {
        case '#':
            if (!raw_data && valid_symbols[LINE_COMMENT] && scan_line_comment(lexer)) {
                lexer->mark_end(lexer);
                lexer->result_symbol = LINE_COMMENT;
                return true;
            }
            return false;

        case '&':
            // As in Ruby, `&` right after an operand (`flags&mask`) is the bitwise operator.
            if (valid_symbols[BLOCK_AMPERSAND] && (scanner->has_leading_whitespace || !valid_symbols[BINARY_STAR])) {
                advance(lexer);
                // Whitespace after `&` makes it a binary operator only where one can follow an operand.
                if (lexer->lookahead != '&' && lexer->lookahead != '.' && lexer->lookahead != '=' &&
                    (!is_ascii_space(lexer->lookahead) || !valid_symbols[BINARY_STAR])) {
                    lexer->result_symbol = BLOCK_AMPERSAND;
                    return true;
                }
                return false;
            }
            break;

        case '<':
            if (valid_symbols[SINGLETON_CLASS_LEFT_ANGLE_LEFT_ANGLE]) {
                advance(lexer);
                if (lexer->lookahead == '<') {
                    advance(lexer);
                    lexer->result_symbol = SINGLETON_CLASS_LEFT_ANGLE_LEFT_ANGLE;
                    return true;
                }
                return false;
            }
            break;

        case '*':
            if (valid_symbols[SPLAT_STAR] || valid_symbols[BINARY_STAR] || valid_symbols[HASH_SPLAT_STAR_STAR] ||
                valid_symbols[BINARY_STAR_STAR]) {
                advance(lexer);
                if (lexer->lookahead == '=') {
                    return false;
                }
                if (lexer->lookahead == '*') {
                    if (valid_symbols[HASH_SPLAT_STAR_STAR] || valid_symbols[BINARY_STAR_STAR]) {
                        advance(lexer);
                        if (lexer->lookahead == '=') {
                            return false;
                        }
                        if (valid_symbols[BINARY_STAR_STAR] && !scanner->has_leading_whitespace) {
                            lexer->result_symbol = BINARY_STAR_STAR;
                            return true;
                        }
                        if (valid_symbols[HASH_SPLAT_STAR_STAR] && !is_ascii_space(lexer->lookahead)) {
                            lexer->result_symbol = HASH_SPLAT_STAR_STAR;
                            return true;
                        }
                        if (valid_symbols[BINARY_STAR_STAR]) {
                            lexer->result_symbol = BINARY_STAR_STAR;
                            return true;
                        }
                        if (valid_symbols[HASH_SPLAT_STAR_STAR]) {
                            lexer->result_symbol = HASH_SPLAT_STAR_STAR;
                            return true;
                        }
                        return false;
                    }
                    return false;
                }
                if (valid_symbols[BINARY_STAR] && !scanner->has_leading_whitespace) {
                    lexer->result_symbol = BINARY_STAR;
                    return true;
                }
                if (valid_symbols[SPLAT_STAR] && !is_ascii_space(lexer->lookahead)) {
                    lexer->result_symbol = SPLAT_STAR;
                    return true;
                }
                if (valid_symbols[BINARY_STAR]) {
                    lexer->result_symbol = BINARY_STAR;
                    return true;
                }
                if (valid_symbols[SPLAT_STAR]) {
                    lexer->result_symbol = SPLAT_STAR;
                    return true;
                }
                return false;
            }
            break;

        case '-':
            if (valid_symbols[UNARY_MINUS] || valid_symbols[UNARY_MINUS_NUM] || valid_symbols[BINARY_MINUS]) {
                advance(lexer);
                if (lexer->lookahead != '=' && lexer->lookahead != '>') {
                    if (valid_symbols[UNARY_MINUS_NUM] &&
                        (!valid_symbols[BINARY_STAR] || scanner->has_leading_whitespace) &&
                        iswdigit(lexer->lookahead)) {
                        lexer->result_symbol = UNARY_MINUS_NUM;
                        return true;
                    }
                    if (valid_symbols[UNARY_MINUS] && scanner->has_leading_whitespace && !is_ascii_space(lexer->lookahead)) {
                        lexer->result_symbol = UNARY_MINUS;
                    } else if (valid_symbols[BINARY_MINUS]) {
                        lexer->result_symbol = BINARY_MINUS;
                    } else {
                        lexer->result_symbol = UNARY_MINUS;
                    }
                    return true;
                }
                return false;
            }
            break;

        case '+':
            if (valid_symbols[UNARY_PLUS] || valid_symbols[BINARY_PLUS]) {
                advance(lexer);
                if (lexer->lookahead == '=') {
                    return false;
                }
                if (valid_symbols[UNARY_PLUS] && !is_ascii_space(lexer->lookahead) &&
                    (!valid_symbols[BINARY_STAR] || scanner->has_leading_whitespace)) {
                    lexer->result_symbol = UNARY_PLUS;
                } else if (valid_symbols[BINARY_PLUS]) {
                    lexer->result_symbol = BINARY_PLUS;
                } else {
                    lexer->result_symbol = UNARY_PLUS;
                }
                return true;
            }
            break;

        case ':':
            if (valid_symbols[SYMBOL_START]) {
                Literal literal = {0};
                literal.type = SYMBOL_START;
                literal.nesting_depth = 1;
                advance(lexer);

                switch (lexer->lookahead) {
                    case '"':
                        advance(lexer);
                        literal.open_delimiter = '"';
                        literal.close_delimiter = '"';
                        literal.allows_interpolation = true;
                        array_push(&scanner->literal_stack, literal);
                        lexer->result_symbol = SYMBOL_START;
                        return true;

                    case '\'':
                        advance(lexer);
                        literal.open_delimiter = '\'';
                        literal.close_delimiter = '\'';
                        literal.allows_interpolation = false;
                        array_push(&scanner->literal_stack, literal);
                        lexer->result_symbol = SYMBOL_START;
                        return true;

                    default:
                        if (scan_symbol_identifier(lexer)) {
                            lexer->result_symbol = SIMPLE_SYMBOL;
                            return true;
                        }
                }

                return false;
            }
            break;

        case '[':
            // Treat a square bracket as an element reference if either:
            // * the bracket is not preceded by any whitespace
            // * an arbitrary expression is not valid at the current position.
            if (valid_symbols[ELEMENT_REFERENCE_BRACKET] &&
                (!scanner->has_leading_whitespace || !valid_symbols[STRING_START])) {
                advance(lexer);
                lexer->result_symbol = ELEMENT_REFERENCE_BRACKET;
                return true;
            }
            break;

        default:
            break;
    }

    // Open delimiters for literals
    if (((valid_symbols[HASH_KEY_SYMBOL] || valid_symbols[IDENTIFIER_SUFFIX]) &&
         (iswalpha(lexer->lookahead) || lexer->lookahead == '_' || lexer->lookahead > 0x7f)) ||
        (valid_symbols[CONSTANT_SUFFIX] && iswupper(lexer->lookahead))) {
        TokenType validIdentifierSymbol = iswupper(lexer->lookahead) ? CONSTANT_SUFFIX : IDENTIFIER_SUFFIX;
        while (is_iden_char(lexer->lookahead)) {
            advance(lexer);
        }

        if (valid_symbols[HASH_KEY_SYMBOL] && lexer->lookahead == ':') {
            lexer->mark_end(lexer);
            advance(lexer);
            if (lexer->lookahead != ':') {
                lexer->result_symbol = HASH_KEY_SYMBOL;
                return true;
            }
        } else if (valid_symbols[validIdentifierSymbol] && lexer->lookahead == '!') {
            advance(lexer);
            if (lexer->lookahead != '=') {
                lexer->result_symbol = validIdentifierSymbol;
                return true;
            }
        }

        return false;
    }

    // Open delimiters for literals
    if (valid_symbols[STRING_START]) {
        Literal literal = {0};
        literal.nesting_depth = 1;

        if (lexer->lookahead == '<') {
            // As in Ruby, `<<` right after an operand (`list<<item`) or after one that takes no arguments (`"a" <<"b"`) is a
            // shift, not a heredoc.
            if (valid_symbols[BINARY_STAR] && (!scanner->has_leading_whitespace || !valid_symbols[SPLAT_STAR])) {
                return false;
            }
            advance(lexer);
            if (lexer->lookahead != '<') {
                return false;
            }
            advance(lexer);

            Heredoc heredoc = {0};
            if (lexer->lookahead == '-' || lexer->lookahead == '~') {
                advance(lexer);
                heredoc.end_word_indentation_allowed = true;
            }

            bool quoted = scan_heredoc_word(lexer, &heredoc);
            if (heredoc.word.size == 0 && !quoted) {
                array_delete(&heredoc.word);
                return false;
            }
            // A heredoc opened in the interpolation of a body being read (`#{<<~INNER}`) starts its body on the next line of
            // that body, before the rest of it.
            uint32_t pending = 0;
            while (pending < scanner->open_heredocs.size && !array_get(&scanner->open_heredocs, pending)->started) {
                pending++;
            }
            if (pending < scanner->open_heredocs.size) {
                array_insert(&scanner->open_heredocs, pending, heredoc);
            } else {
                array_push(&scanner->open_heredocs, heredoc);
            }
            lexer->result_symbol = HEREDOC_START;
            return true;
        }

        if (scan_open_delimiter(scanner, lexer, &literal, valid_symbols)) {
            array_push(&scanner->literal_stack, literal);
            lexer->result_symbol = literal.type;
            return true;
        }
        return false;
    }

    return false;
}

static inline bool scan_line_comment(TSLexer *lexer) {
    advance(lexer);
    while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
        if (lexer->is_at_included_range_start(lexer)) {
            return true;
        }
        advance(lexer);
    }
    return false;
}

void *tree_sitter_ruby_external_scanner_create() {
    Scanner *scanner = (Scanner *)ts_calloc(1, sizeof(Scanner));
    return scanner;
}

bool tree_sitter_ruby_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
    Scanner *scanner = (Scanner *)payload;
    return scan(scanner, lexer, valid_symbols);
}

unsigned tree_sitter_ruby_external_scanner_serialize(void *payload, char *buffer) {
    Scanner *scanner = (Scanner *)payload;
    return serialize(scanner, buffer);
}

void tree_sitter_ruby_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
    Scanner *scanner = (Scanner *)payload;
    deserialize(scanner, buffer, length);
}

void tree_sitter_ruby_external_scanner_destroy(void *payload) {
    Scanner *scanner = (Scanner *)payload;
    for (uint32_t i = 0; i < scanner->open_heredocs.size; i++) {
        array_delete(&array_get(&scanner->open_heredocs, i)->word);
    }
    array_delete(&scanner->open_heredocs);
    array_delete(&scanner->literal_stack);
    ts_free(scanner);
}
