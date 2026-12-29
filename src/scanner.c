#include "tree_sitter/alloc.h"
#include "tree_sitter/array.h"
#include "tree_sitter/parser.h"
#include "unicode_character_classes.h"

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
    BINARY_SLASH,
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
    END_OF_SOURCE,
    UNINTERPRETED,
    WORD_SEPARATOR,
    LITERAL_CONTINUATION,
    SCOPE_OPEN,
    BLOCK_SCOPE_OPEN,
    SCOPE_CLOSE,
    LOCAL_VARIABLE,
    PARAMETER_BINDING,
    LAMBDA_BRACE,
    IMAGINARY_SUFFIX,
    RATIONAL_SUFFIX,
    RATIONAL_IMAGINARY_SUFFIX,
    MULTI_TARGET,
    BINDING_TARGET,
    METHOD_SCOPE_OPEN,
    CLASS_SCOPE_OPEN,
    STATE_LIMIT,
    QUALIFIED_COLON,
    ENDLESS_BODY_START,
    CONDITIONAL_COLON,
    LABEL_STRING_END,
    LAMBDA_SCOPE_OPEN,
    COMMAND_START,

    NONE
} TokenType;

typedef Array(char) String;

typedef struct {
    TokenType type;
    int32_t open_delimiter;
    int32_t close_delimiter;
    int32_t nesting_depth;
    bool allows_interpolation;
    // The string is a hash key when a colon follows it.
    bool may_be_label;
} Literal;

// BARE_LAMBDA: the next `{` after an operand opens the body of the lambda. ENDLESS: the scope ends at the next line break.
enum { ISOLATED_SCOPE = 0x8000, BARE_LAMBDA = 0x4000, ENDLESS = 0x2000, LOCAL_COUNT_MASK = 0x1fff,
       MAX_SCOPES = 64, MAX_LOCALS = 2176, PAGE_NAMES = 128 };

typedef struct {
    uint32_t snapshot;
    uint16_t local_count;
    // Each entry packs the local count at scope entry below the scope flags.
    uint8_t scope_count;
    uint16_t scopes[MAX_SCOPES];
    // Hashes of the names bound by assignments and parameters, oldest first. The parser opens a scope at each
    // definition, class and module (isolated from the enclosing names) and at each block and lambda (seeing them), and
    // closes it at its end, dropping the names bound inside.
    uint32_t locals[MAX_LOCALS];
} Bindings;

typedef struct {
    uint32_t offsets[(MAX_LOCALS + PAGE_NAMES - 1) / PAGE_NAMES];
    uint16_t local_count;
    uint8_t scope_count;
    uint32_t scope_offset;
} BindingRef;

typedef enum { UNCONTINUED, CONTINUED, SEPARATED_NAME } Continuation;

typedef struct {
    uint32_t snapshot, label, saved;
    uint8_t depth, binding_source;
    uint8_t live_depth;
    uint16_t at_opener;
    bool end_word_indentation_allowed;
    bool allows_interpolation;
    bool started;
    // Before start, the previous terminator left its newline for this queued body.
    // During the body, the next token continues a logical line and cannot start a terminator.
    bool mid_line;
    Continuation continuation;
    bool has_pattern_key;
    uint32_t pattern_key;
} Heredoc;

typedef struct {
    bool has_leading_whitespace;
    uint32_t document_start, document_end;
    Array(Literal) literal_stack;
    // The runtime creates a scanner for each full parse. Serialized queues share immutable labels within that parse.
    Array(String) labels;
    Array(Heredoc) snapshots;
    Array(BindingRef) outer_bindings;
    Array(uint32_t) names;
    Array(uint16_t) scope_starts;
    Array(Heredoc) open_heredocs;
    Bindings bindings;
} Scanner;


static inline void skip(Scanner *scanner, TSLexer *lexer) {
    scanner->has_leading_whitespace = true;
    lexer->advance(lexer, true);
}

static inline void advance(TSLexer *lexer) { lexer->advance(lexer, false); }

// A branch can revisit an earlier queue. Share unchanged records across tokens and retain old versions until reset by the runtime.
static uint32_t save_heredoc(Scanner *scanner, Heredoc *h) {
    if (!h->snapshot || memcmp(h, array_get(&scanner->snapshots, h->snapshot - 1), sizeof *h)) {
        h->snapshot = scanner->snapshots.size + 1;
        array_push(&scanner->snapshots, *h);
    }
    return h->snapshot;
}

static bool can_open(const Scanner *scanner, TSLexer *lexer, bool heredoc) {
    unsigned literals = scanner->literal_stack.size + !heredoc;
    unsigned bodies = scanner->open_heredocs.size + heredoc;
    if (1 + 5 * literals + (1 + bodies) * sizeof(uint32_t) <= TREE_SITTER_SERIALIZATION_BUFFER_SIZE) return true;
    lexer->result_symbol = STATE_LIMIT;
    return false;
}

static unsigned page_length(unsigned count, unsigned start) {
    return count <= start ? 0 : count - start < PAGE_NAMES ? count - start : PAGE_NAMES;
}

static uint32_t recent_bindings(const Scanner *scanner, const Bindings *b) {
    for (uint32_t j = 0, count = scanner->outer_bindings.size; j < count && j <= 16; j++) {
        uint32_t id = j ? count - j : b->snapshot;
        const BindingRef *prior = array_get(&scanner->outer_bindings, id);
        if (prior->local_count != b->local_count || prior->scope_count != b->scope_count ||
            (b->scope_count && memcmp(array_get(&scanner->scope_starts, prior->scope_offset), b->scopes, b->scope_count * sizeof *b->scopes))) continue;
        unsigned i = 0;
        while (i < b->local_count && !memcmp(b->locals + i, array_get(&scanner->names, prior->offsets[i / PAGE_NAMES]),
                                              page_length(b->local_count, i) * sizeof(uint32_t))) i += PAGE_NAMES;
        if (i >= b->local_count) return id;
    }
    return 0;
}

// code-gauge-allow functionCognitiveComplexity -- Pages may extend in place only when no sibling has appended a different suffix.
static uint32_t save_bindings(Scanner *scanner, const Bindings *b) {
    uint32_t id = recent_bindings(scanner, b);
    if (id || (!b->local_count && !b->scope_count)) return id;
    BindingRef ref = {.scope_offset = scanner->scope_starts.size, .local_count = b->local_count, .scope_count = b->scope_count};
    if (b->scope_count) array_extend(&scanner->scope_starts, b->scope_count, b->scopes);
    const BindingRef *prior = array_get(&scanner->outer_bindings, b->snapshot);
    for (unsigned i = 0; i < b->local_count; i += PAGE_NAMES) {
        unsigned page = i / PAGE_NAMES, n = page_length(b->local_count, i);
        unsigned shared = page_length(prior->local_count < b->local_count ? prior->local_count : b->local_count, i);
        uint32_t start = prior->offsets[page];
        if (shared && ((shared < n && start + shared != scanner->names.size) ||
            memcmp(b->locals + i, array_get(&scanner->names, start), shared * sizeof(uint32_t)))) shared = 0;
        ref.offsets[page] = shared ? start : scanner->names.size;
        if (shared < n) array_extend(&scanner->names, n - shared, b->locals + i + shared);
    }
    array_push(&scanner->outer_bindings, ref);
    return scanner->outer_bindings.size - 1;
}

static void restore_bindings(const Scanner *scanner, uint32_t id, Bindings *b) {
    const BindingRef *ref = array_get(&scanner->outer_bindings, id);
    b->snapshot = id;
    b->local_count = ref->local_count;
    b->scope_count = ref->scope_count;
    if (b->scope_count) memcpy(b->scopes, array_get(&scanner->scope_starts, ref->scope_offset), b->scope_count * sizeof *b->scopes);
    for (unsigned i = 0; i < b->local_count; i += PAGE_NAMES)
        memcpy(b->locals + i, array_get(&scanner->names, ref->offsets[i / PAGE_NAMES]), page_length(b->local_count, i) * sizeof(uint32_t));
}

static inline unsigned serialize(Scanner *scanner, char *buffer) {
    unsigned size = 0;
    buffer[size++] = (char)scanner->literal_stack.size;
    for (uint32_t i = 0; i < scanner->literal_stack.size; i++) {
        Literal *literal = array_get(&scanner->literal_stack, i);
        buffer[size++] = literal->type;
        buffer[size++] = (char)literal->open_delimiter;
        buffer[size++] = (char)literal->close_delimiter;
        buffer[size++] = (char)literal->nesting_depth;
        buffer[size++] = (char)(literal->allows_interpolation | literal->may_be_label << 1);
    }

    uint32_t binding_id = save_bindings(scanner, &scanner->bindings);
    memcpy(buffer + size, &binding_id, sizeof binding_id);
    size += sizeof binding_id;
    for (uint32_t i = 0; i < scanner->open_heredocs.size; i++) {
        uint32_t id = save_heredoc(scanner, array_get(&scanner->open_heredocs, i));
        memcpy(buffer + size, &id, sizeof id);
        size += sizeof id;
    }
    return size;
}

static inline void deserialize(Scanner *scanner, const char *buffer, unsigned length) {
    unsigned size = 0;
    scanner->has_leading_whitespace = false;
    array_clear(&scanner->literal_stack);
    array_clear(&scanner->open_heredocs);
    if (!length) {
        restore_bindings(scanner, 0, &scanner->bindings);
        return;
    }

    uint8_t literal_depth = buffer[size++];
    for (unsigned j = 0; j < literal_depth; j++) {
        Literal literal = {0};
        literal.type = (TokenType)(buffer[size++]);
        literal.open_delimiter = (unsigned char)buffer[size++];
        literal.close_delimiter = (unsigned char)buffer[size++];
        literal.nesting_depth = (unsigned char)buffer[size++];
        literal.allows_interpolation = buffer[size] & 1;
        literal.may_be_label = buffer[size++] >> 1;
        array_push(&scanner->literal_stack, literal);
    }

    uint32_t binding_id;
    memcpy(&binding_id, buffer + size, sizeof binding_id);
    size += sizeof binding_id;
    restore_bindings(scanner, binding_id, &scanner->bindings);
    while (size < length) {
        uint32_t id;
        memcpy(&id, buffer + size, sizeof id);
        size += sizeof id;
        array_push(&scanner->open_heredocs, *array_get(&scanner->snapshots, id - 1));
    }
    assert(size == length);
}

static inline bool is_iden_char(int32_t c);

static inline TSLexerPosition lexer_position(const TSLexer *lexer) {
    TSLexerPosition position;
    lexer->get_position(lexer, &position);
    return position;
}

// Ruby separates tokens and percent-array words with ASCII whitespace only, whatever the C locale says.
static inline bool is_ascii_space(int32_t c) { return c == ' ' || (c >= '\t' && c <= '\r'); }
static inline bool scan_line_comment(TSLexer *lexer);

// Finishes a word whose start was read, emitting it when it is a hash key or ends with `?` or `!`; other words are left
// to the internal lexer.
static inline bool scan_suffixed_word_rest(TSLexer *lexer, const bool *valid_symbols, TokenType suffixed) {
    while (is_iden_char(lexer->lookahead)) {
        advance(lexer);
    }
    bool suffix = lexer->lookahead == '?' || lexer->lookahead == '!';
    if (suffix) {
        bool bang = lexer->lookahead == '!';
        advance(lexer);
        if (bang && lexer->lookahead == '=') return false;
    }
    lexer->mark_end(lexer);
    if (valid_symbols[HASH_KEY_SYMBOL] && lexer->lookahead == ':') {
        advance(lexer);
        lexer->result_symbol = HASH_KEY_SYMBOL;
        if (lexer->lookahead != ':') return true;
    }
    lexer->result_symbol = suffixed;
    return suffix && valid_symbols[suffixed];
}

// Reads past the end of a LINE_BREAK whether the next line starts with `and` or `or`, which continue the previous line
// (Ruby 4.0).
static inline bool line_starts_with_and_or(TSLexer *lexer) {
    char word[4] = {0};
    size_t length = 0;
    while (length < sizeof(word) - 1 && lexer->lookahead >= 'a' && lexer->lookahead <= 'z') {
        word[length++] = (char)lexer->lookahead;
        advance(lexer);
    }
    return !is_iden_char(lexer->lookahead) && lexer->lookahead != '?' && lexer->lookahead != '!' &&
           (strcmp(word, "and") == 0 || strcmp(word, "or") == 0);
}

static uint8_t visible_scope(const Bindings *bindings, uint8_t depth) {
    while (depth && !(bindings->scopes[depth - 1] & ISOLATED_SCOPE)) depth--;
    return depth;
}

static uint16_t first_visible_local(const Bindings *bindings) {
    uint8_t depth = visible_scope(bindings, bindings->scope_count);
    return depth ? bindings->scopes[depth - 1] & LOCAL_COUNT_MASK : 0;
}

static inline bool is_local(const Bindings *bindings, uint32_t hash) {
    for (uint16_t i = first_visible_local(bindings); i < bindings->local_count; i++) {
        if (bindings->locals[i] == hash) return true;
    }
    return false;
}

static inline void bind_local(Bindings *bindings, uint32_t hash) {
    if (bindings->local_count < MAX_LOCALS && !is_local(bindings, hash)) {
        bindings->locals[bindings->local_count++] = hash;
    }
}

// code-gauge-allow functionCognitiveComplexity -- One pass links each deferred body to its nearest visible source while preserving the isolation boundary.
static void save_pending_bindings(Scanner *scanner, uint8_t depth, bool live) {
    Heredoc *previous = NULL;
    uint8_t floor = visible_scope(&scanner->bindings, depth);
    uint16_t boundary = floor ? scanner->bindings.scopes[floor - 1] : ISOLATED_SCOPE;
    for (uint32_t i = 0; i < scanner->open_heredocs.size; i++) {
        Heredoc *h = array_get(&scanner->open_heredocs, i);
        if (h->started) break;
        if (!h->allows_interpolation || h->depth < floor || h->depth == UINT8_MAX) continue;
        if (h->depth == depth) {
            h->binding_source = previous ? (uint8_t)(h - previous) : 0;
            h->live_depth = live ? depth + 1 : 0;
            Bindings saved = scanner->bindings;
            saved.scope_count = 1;
            saved.scopes[0] = boundary;
            if (h->at_opener < saved.local_count) saved.local_count = h->at_opener;
            h->saved = save_bindings(scanner, &saved);
            h->depth = UINT8_MAX;
        }
        previous = h;
    }
}

enum { MAX_KEYWORD_LENGTH = 12 };
static uint32_t scan_local_name(TSLexer *lexer, char word[MAX_KEYWORD_LENGTH + 1]);
static bool scan_inline_space(TSLexer *lexer);
typedef enum { INLINE_TRIVIA, LOGICAL_BREAK, ASSIGNMENT_SIGN, OTHER_OPERATOR } BindingTrivia;
static BindingTrivia binding_trivia(Scanner *scanner, TSLexer *lexer, bool pending);

static bool scan_qualification(TSLexer *lexer, const bool *valid_symbols) {
    if (!valid_symbols[QUALIFIED_COLON]) return false;
    advance(lexer);
    lexer->mark_end(lexer);
    lexer->result_symbol = QUALIFIED_COLON;
    return true;
}

static void close_scope(Scanner *scanner) {
    if (scanner->bindings.scope_count > 0) {
        save_pending_bindings(scanner, scanner->bindings.scope_count, false);
        scanner->bindings.local_count = scanner->bindings.scopes[--scanner->bindings.scope_count] & LOCAL_COUNT_MASK;
    }
}

static void close_endless_scopes(Scanner *scanner) {
    const Bindings *bindings = &scanner->bindings;
    while (bindings->scope_count && (bindings->scopes[bindings->scope_count - 1] & ENDLESS)) close_scope(scanner);
}

// Whether the body of an endless method starts with a construct that can hold line breaks between statements.
static bool starts_multiline_body(TSLexer *lexer) {
    while (is_ascii_space(lexer->lookahead)) advance(lexer);
    if (lexer->lookahead == '(') return true;
    char word[MAX_KEYWORD_LENGTH + 1];
    scan_local_name(lexer, word);
    static const char OPENERS[][7] = {"begin", "case", "if", "unless", "until", "while"};
    for (size_t i = 0; i < sizeof OPENERS / sizeof *OPENERS; i++)
        if (!strcmp(word, OPENERS[i])) return true;
    return false;
}

static bool start_endless_body(Scanner *scanner, TSLexer *lexer) {
    lexer->mark_end(lexer);
    lexer->result_symbol = ENDLESS_BODY_START;
    if (!scanner->bindings.scope_count) return true;
    // The parser cannot tell where the body ends. A body with line breaks leaves its names to the enclosing scope.
    if (starts_multiline_body(lexer)) scanner->bindings.scope_count--;
    else scanner->bindings.scopes[scanner->bindings.scope_count - 1] |= ENDLESS;
    return true;
}

// code-gauge-allow functionCognitiveComplexity -- Receiver lookahead and the selected scope token must agree before changing the binding stack.
// code-gauge-allow functionNcss -- Keep the scope flags and token selection together so they use the same parser state.
static inline bool scan_scope_token(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols) {
    if (valid_symbols[SCOPE_CLOSE]) {
        close_endless_scopes(scanner);
        close_scope(scanner);
        lexer->result_symbol = SCOPE_CLOSE;
        return true;
    }
    if (valid_symbols[ENDLESS_BODY_START]) return start_endless_body(scanner, lexer);
    TokenType open = valid_symbols[METHOD_SCOPE_OPEN] ? METHOD_SCOPE_OPEN :
                     valid_symbols[CLASS_SCOPE_OPEN] ? CLASS_SCOPE_OPEN :
                     valid_symbols[SCOPE_OPEN] ? SCOPE_OPEN :
                     valid_symbols[LAMBDA_SCOPE_OPEN] ? LAMBDA_SCOPE_OPEN : BLOCK_SCOPE_OPEN;
    if (open == METHOD_SCOPE_OPEN || open == CLASS_SCOPE_OPEN) {
        lexer->mark_end(lexer);
        if (open == METHOD_SCOPE_OPEN) {
            scan_inline_space(lexer);
            binding_trivia(scanner, lexer, false);
            if (lexer->lookahead == '(') return false;
        } else if (lexer->lookahead == '<') {
            advance(lexer);
            if (lexer->lookahead != '<') return false;
        } else if (!scanner->has_leading_whitespace && lexer->lookahead == ':') {
            advance(lexer);
            if (lexer->lookahead == ':') return scan_qualification(lexer, valid_symbols);
        }
    }
    if (scanner->bindings.scope_count == MAX_SCOPES) {
        lexer->result_symbol = STATE_LIMIT;
        return true;
    }
    uint16_t flags = open == BLOCK_SCOPE_OPEN || open == LAMBDA_SCOPE_OPEN ? 0 : ISOLATED_SCOPE;
    if (open == LAMBDA_SCOPE_OPEN) {
        lexer->mark_end(lexer);
        scan_inline_space(lexer);
        if (lexer->lookahead != '(') flags |= BARE_LAMBDA;
    }
    scanner->bindings.scopes[scanner->bindings.scope_count++] = scanner->bindings.local_count | flags;
    lexer->result_symbol = open;
    return true;
}

static inline bool is_keyword(const char *word) {
    static const char KEYWORDS[][MAX_KEYWORD_LENGTH + 1] = {
        "__FILE__", "__LINE__", "__ENCODING__", "alias", "and",  "begin",  "break",  "case",  "class", "def",   "do",   "else",  "elsif",
        "end",   "ensure", "false", "for",   "if",    "in",    "module", "next",   "nil",  "not",   "or",
        "redo",  "rescue", "retry", "return", "self", "super", "then",  "true",   "undef", "unless", "until",
        "when",  "while", "yield",
    };
    for (size_t i = 0; i < sizeof(KEYWORDS) / sizeof(KEYWORDS[0]); i++) {
        if (strcmp(word, KEYWORDS[i]) == 0) return true;
    }
    return false;
}

static inline uint8_t encode_utf8(int32_t c, char bytes[4]) {
    static const uint8_t prefix[] = {0, 0, 0xc0, 0xe0, 0xf0};
    uint8_t length = 1 + (c >= 0x80) + (c >= 0x800) + (c >= 0x10000);
    for (uint8_t i = length - 1; i > 0; i--) {
        bytes[i] = (char)(0x80 | (c & 0x3f));
        c >>= 6;
    }
    bytes[0] = (char)(prefix[length] | c);
    return length;
}

static uint32_t hash_character(uint32_t hash, int32_t c) {
    char bytes[4];
    uint8_t length = encode_utf8(c, bytes);
    for (uint8_t i = 0; i < length; i++) hash = (hash ^ (uint8_t)bytes[i]) * 16777619u;
    return hash;
}

// Reads an identifier and returns its hash, keeping it in `word` when it is shorter than `word`.
static uint32_t scan_local_name(TSLexer *lexer, char word[MAX_KEYWORD_LENGTH + 1]) {
    uint32_t hash = 2166136261u;
    uint32_t length = 0;
    while (is_iden_char(lexer->lookahead)) {
        if (length < MAX_KEYWORD_LENGTH) {
            word[length] = lexer->lookahead < 128 ? (char)lexer->lookahead : (char)0xff;
        }
        hash = hash_character(hash, lexer->lookahead);
        length++;
        advance(lexer);
    }
    word[length <= MAX_KEYWORD_LENGTH ? length : 0] = '\0';
    return hash;
}

static inline bool scan_assignment(TSLexer *lexer) {
    int32_t first = lexer->lookahead;
    if (first <= 0 || first > 127 || !strchr("+-*/%|&^<>", first)) return false;
    advance(lexer);
    if (lexer->lookahead == first && strchr("*|&<>", first)) advance(lexer);
    else if (first == '<' || first == '>') return false;
    return lexer->lookahead == '=';
}

static bool scan_inline_space(TSLexer *lexer) {
    bool gap = false;
    while ((is_ascii_space(lexer->lookahead) && lexer->lookahead != '\n') || lexer->lookahead == '\\') {
        if (lexer->lookahead == '\\') {
            advance(lexer);
            if (lexer->lookahead == '\r') advance(lexer);
            if (lexer->lookahead != '\n') return false;
        }
        gap = true;
        advance(lexer);
    }
    return gap;
}

static bool next_document_line(TSLexer *lexer) {
    while (!lexer->eof(lexer) && lexer->lookahead != '\n') scan_line_comment(lexer);
    if (lexer->eof(lexer)) return false;
    advance(lexer);
    return true;
}

static bool document_marker(TSLexer *lexer, const char *marker) {
    while (*marker) {
        if (lexer->lookahead != *marker++) return false;
        advance(lexer);
        if (lexer->is_at_included_range_start(lexer)) return !*marker;
    }
    return is_ascii_space(lexer->lookahead) || lexer->eof(lexer);
}

static BindingTrivia scan_equals(Scanner *scanner, TSLexer *lexer, bool preserve_newline) {
    TSLexerPosition start = lexer_position(lexer);
    advance(lexer);
    if (lexer->lookahead == '>' || lexer->lookahead == '=' || lexer->lookahead == '~') return OTHER_OPERATOR;
    if (start.column || lexer->is_at_included_range_start(lexer) || !document_marker(lexer, "begin")) return ASSIGNMENT_SIGN;
    if (start.bytes >= scanner->document_start && start.bytes < scanner->document_end) return ASSIGNMENT_SIGN;
    while (next_document_line(lexer)) {
        if (!document_marker(lexer, "=end")) continue;
        if (!lexer->is_at_included_range_start(lexer) && !lexer->eof(lexer) && lexer->lookahead != '\n')
            scan_line_comment(lexer);
        if (!preserve_newline && lexer->lookahead == '\n' && !lexer->is_at_included_range_start(lexer)) advance(lexer);
        return INLINE_TRIVIA;
    }
    scanner->document_start = start.bytes;
    scanner->document_end = lexer_position(lexer).bytes;
    return ASSIGNMENT_SIGN;
}

static BindingTrivia binding_trivia(Scanner *scanner, TSLexer *lexer, bool pending) {
    bool newline = false;
    for (;;) {
        newline |= lexer->lookahead == '#' || lexer->lookahead == '\n';
        if (pending && newline) return LOGICAL_BREAK;
        if (lexer->lookahead == '#') scan_line_comment(lexer);
        else if (lexer->lookahead == '\n') advance(lexer);
        else if (lexer->lookahead == '=') {
            BindingTrivia token = scan_equals(scanner, lexer, false);
            if (token != INLINE_TRIVIA) return token;
        } else break;
        scan_inline_space(lexer);
    }
    return newline ? LOGICAL_BREAK : INLINE_TRIVIA;
}

static bool binding_end(TSLexer *lexer, BindingTrivia trivia) {
    if (trivia == ASSIGNMENT_SIGN || (lexer->lookahead < 128 && strchr(",;)]}|", lexer->lookahead))) return true;
    if (trivia == LOGICAL_BREAK) {
        int32_t c = lexer->lookahead;
        if (c != '.' && c != '&') return true;
        advance(lexer);
        return (c == '.') == (lexer->lookahead == '.');
    }
    char word[MAX_KEYWORD_LENGTH + 1];
    scan_local_name(lexer, word);
    return is_keyword(word) && strcmp(word, "do");
}

static TokenType local_variable_token(Scanner *scanner, TSLexer *lexer, uint32_t hash, const bool *valid_symbols, bool pending, bool binding, bool numbered);

static inline bool scan_local_variable(Scanner *scanner, TSLexer *lexer, uint32_t hash, const bool *valid_symbols, bool pending, bool numbered) {
    bool binding = valid_symbols[BINDING_TARGET] && !valid_symbols[UNARY_MINUS];
    TokenType token = valid_symbols[LOCAL_VARIABLE]
        ? local_variable_token(scanner, lexer, hash, valid_symbols, pending, binding, numbered)
        : binding ? BINDING_TARGET : NONE;
    if (token == NONE) return false;
    if (!numbered) bind_local(&scanner->bindings, hash);
    lexer->result_symbol = token;
    return true;
}

// code-gauge-allow functionParameterCount -- Keep the binding and numbered flags shared with scan_local_variable without adding scanner state.
static TokenType local_variable_token(Scanner *scanner, TSLexer *lexer, uint32_t hash, const bool *valid_symbols, bool pending, bool binding, bool numbered) {
    bool gap = scan_inline_space(lexer);
    bool local = gap && (numbered || is_local(&scanner->bindings, hash));
    BindingTrivia trivia = binding || lexer->lookahead == '=' ? binding_trivia(scanner, lexer, pending) : INLINE_TRIVIA;
    if (trivia == OTHER_OPERATOR) return NONE;
    bool operand = trivia == INLINE_TRIVIA && local && lexer->lookahead > 0 && lexer->lookahead < 128 && strchr("<+-*&%/[:?", lexer->lookahead);
    bool first = trivia == INLINE_TRIVIA && valid_symbols[MULTI_TARGET] && lexer->lookahead == ',';
    // An expression after => in an argument list can be a hash value instead of a pattern.
    bool target = binding && binding_end(lexer, trivia);
    if (!first && !target && !operand && trivia != ASSIGNMENT_SIGN && (trivia != INLINE_TRIVIA || !scan_assignment(lexer))) return NONE;
    return first ? MULTI_TARGET : target ? BINDING_TARGET : LOCAL_VARIABLE;
}

static inline bool clause_keyword(const char *word) {
    static const char KEYWORDS[][7] = {"rescue", "ensure", "else", "elsif", "end", "when", "in"};

    for (size_t i = 0; i < sizeof(KEYWORDS) / sizeof(KEYWORDS[0]); i++)
        if (strcmp(word, KEYWORDS[i]) == 0) return true;
    return false;
}

static int32_t read_key_escape(TSLexer *lexer, int base, int limit) {
    int32_t value = 0;
    for (int i = 0; i < limit; i++) {
        int32_t c = lexer->lookahead;
        if (c > 127 || !iswxdigit(c)) break;
        int digit = c <= '9' ? c - '0' : (c | 32) - 'a' + 10;
        if (digit >= base) break;
        value = value * base + digit;
        advance(lexer);
    }
    return value;
}

static bool scan_unicode_key_escape(TSLexer *lexer, uint32_t *hash) {
    advance(lexer);
    scan_inline_space(lexer);
    while (lexer->lookahead != '}') {
        int32_t c = read_key_escape(lexer, 16, 6);
        if (!c) return false;
        *hash = hash_character(*hash, c);
        scan_inline_space(lexer);
    }
    advance(lexer);
    return true;
}

static uint8_t read_key_byte(TSLexer *lexer) {
    uint8_t mask = 0xff, meta = 0;
    int32_t c = lexer->lookahead;
    while (c == 'M' || c == 'C' || c == 'c') {
        if (c == 'M') meta = 0x80;
        else mask = 0x9f;
        advance(lexer);
        if (c != 'c' && lexer->lookahead == '-') advance(lexer);
        c = lexer->lookahead;
        advance(lexer);
        if (c != '\\') return (c & mask) | meta;
        c = lexer->lookahead;
    }
    if (c >= '0' && c <= '7') return (read_key_escape(lexer, 8, 3) & mask) | meta;
    advance(lexer);
    if (c == 'x') return (read_key_escape(lexer, 16, 2) & mask) | meta;
    static const char mnemonics[] = "abefnrstv";
    const char *code = strchr(mnemonics, c);
    if (code) c = "\a\b\x1b\f\n\r \t\v"[code - mnemonics];
    return (c & mask) | meta;
}

static bool hash_key_escape(TSLexer *lexer, uint32_t *hash) {
    int32_t c = lexer->lookahead;
    if (c > 127) {
        advance(lexer);
        *hash = hash_character(*hash, c);
    } else if (c == 'u') {
        advance(lexer);
        if (lexer->lookahead == '{') return scan_unicode_key_escape(lexer, hash);
        *hash = hash_character(*hash, read_key_escape(lexer, 16, 4));
    } else if (c == '\r' || c == '\n') {
        advance(lexer);
        if (c == '\r' && lexer->lookahead == '\n') advance(lexer);
    } else *hash = (*hash ^ read_key_byte(lexer)) * 16777619u;
    return true;
}

static bool scan_quoted_key(TSLexer *lexer, Literal literal, uint32_t *hash) {
    while (!lexer->eof(lexer)) {
        int32_t c = lexer->lookahead;
        advance(lexer);
        if (c == literal.close_delimiter) return true;
        if (c == '\\' && literal.allows_interpolation) {
            if (!hash_key_escape(lexer, hash)) return false;
        } else if (is_iden_char(c)) *hash = hash_character(*hash, c);
        else return false;
    }
    return false;
}

static inline bool scan_continuation(TSLexer *lexer, Heredoc *pending, bool raw) {
    advance(lexer);
    bool cr = lexer->lookahead == '\r';
    if (cr) advance(lexer);
    if (lexer->lookahead != '\n') {
        if (raw && !cr && !lexer->eof(lexer)) advance(lexer);
        return false;
    }
    advance(lexer);
    if (pending) pending->continuation = CONTINUED;
    return true;
}

static inline bool start_heredoc(Scanner *scanner, Heredoc *pending, TSLexer *lexer) {
    if (pending->allows_interpolation && pending->depth != UINT8_MAX) save_pending_bindings(scanner, pending->depth, true);
    if (pending->depth == UINT8_MAX) {
        uint32_t outer = save_bindings(scanner, &scanner->bindings);
        restore_bindings(scanner, pending->saved, &scanner->bindings);
        pending->at_opener = scanner->bindings.local_count;
        pending->saved = outer;
    }
    pending->started = true;
    lexer->result_symbol = HEREDOC_BODY_START;
    return true;
}

static inline bool continues_expression(TSLexer *lexer) {
    int32_t first = lexer->lookahead;
    if (first != '.' && first != '&' && first != '|') return false;
    advance(lexer);
    if (first == '.') return lexer->lookahead != '.';
    return lexer->lookahead == first || (first == '&' && lexer->lookahead == '.');
}

typedef struct {
    // A newline after an operator whose operand may be left out: a clause keyword on the next line leaves it out.
    bool crossed;
    TSLexerCheckpoint end;
} OperandNewline;

static inline bool scan_whitespace(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols, Heredoc *pending, OperandNewline *operand_newline) {
    bool line_break = valid_symbols[LINE_BREAK];
    bool crossed_newline = false;

    for (;;) {
        if (!valid_symbols[NO_LINE_BREAK] && line_break && lexer->is_at_included_range_start(lexer)) {
            lexer->mark_end(lexer);
            lexer->result_symbol = LINE_BREAK;
            return true;
        }

        if (pending && (lexer->lookahead == '\r' || lexer->lookahead == '\n' || lexer->eof(lexer)))
            return start_heredoc(scanner, pending, lexer);

        switch (lexer->lookahead) {
            case ' ':
            case '\t':
            case '\f':
            case '\v':
                skip(scanner, lexer);
                break;
            case '\r':
                skip(scanner, lexer);
                break;
            case '\n':
                if (valid_symbols[CLASS_SCOPE_OPEN] && !valid_symbols[SCOPE_CLOSE]) return true;
                if (!valid_symbols[NO_LINE_BREAK] && line_break && !crossed_newline) {
                    lexer->mark_end(lexer);
                    // Keep the saved LINE_BREAK endpoint, but exclude this newline from a following external token.
                    lexer->advance(lexer, true);
                    crossed_newline = true;
                } else {
                    if (valid_symbols[NO_LINE_BREAK] && line_break && !operand_newline->crossed) {
                        operand_newline->crossed = true;
                        lexer->get_checkpoint(lexer, &operand_newline->end);
                    }
                    skip(scanner, lexer);
                }
                break;
            case '\\':
                if (pending) {
                    if (!scan_continuation(lexer, pending, false)) return false;
                    if (valid_symbols[CLASS_SCOPE_OPEN] && !valid_symbols[SCOPE_CLOSE] && scanner->has_leading_whitespace)
                        pending->continuation = SEPARATED_NAME;
                    return start_heredoc(scanner, pending, lexer);
                }
                advance(lexer);
                if (lexer->lookahead == '\r') skip(scanner, lexer);
                if (!is_ascii_space(lexer->lookahead)) return false;
                skip(scanner, lexer);
                break;
            default:
                if (crossed_newline && lexer->lookahead != '#') {
                    if (continues_expression(lexer)) return false;
                    if (line_starts_with_and_or(lexer)) return false;
                    lexer->result_symbol = LINE_BREAK;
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
    return ruby_identifier_character(c);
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
        case '\'':
        case '`':
            literal->type = lexer->lookahead == '`' ? SUBSHELL_START : STRING_START;
            if (!valid_symbols[literal->type]) return false;
            literal->open_delimiter = literal->close_delimiter = lexer->lookahead;
            literal->allows_interpolation = lexer->lookahead != '\'';
            advance(lexer);
            return true;

        case '/':
            if (!valid_symbols[REGEX_START]) return false;
            literal->type = REGEX_START;
            literal->open_delimiter = literal->close_delimiter = lexer->lookahead;
            literal->allows_interpolation = true;
            advance(lexer);
            // `//` after an operand would divide by a regex, which real code does not do, so it is an empty regex
            // (`(//..//)`).
            return !valid_symbols[BINARY_SLASH] || lexer->lookahead == '/' ||
                   (scanner->has_leading_whitespace && !is_ascii_space(lexer->lookahead) && lexer->lookahead != '=');

        case '%':
            // As in Ruby, `%` after an operand that takes no arguments (`"%{a}" %{a: 1}`) or right after an operand (`n%(m)`)
            // is the modulo operator.
            if (valid_symbols[BINARY_SLASH] && (!valid_symbols[SPLAT_STAR] || !scanner->has_leading_whitespace)) {
                return false;
            }
            advance(lexer);
            int32_t prefix = lexer->lookahead;
            literal->allows_interpolation = true;
            bool typed = true;
            switch (prefix) {
                case 's': literal->type = SYMBOL_START; literal->allows_interpolation = false; break;
                case 'r': literal->type = REGEX_START; break;
                case 'x': literal->type = SUBSHELL_START; break;
                case 'q':
                case 'Q':
                    literal->type = STRING_START;
                    literal->allows_interpolation = prefix == 'Q';
                    break;
                case 'w':
                case 'W':
                case 'i':
                case 'I':
                    literal->type = prefix == 'w' || prefix == 'W' ? STRING_ARRAY_START : SYMBOL_ARRAY_START;
                    literal->allows_interpolation = prefix == 'W' || prefix == 'I';
                    typed = false;
                    break;
                default:
                    if (prefix == '=' && valid_symbols[BINARY_SLASH]) return false;
                    literal->type = STRING_START;
                    typed = false;
                    break;
            }
            if (!valid_symbols[literal->type == SYMBOL_START ? SIMPLE_SYMBOL : literal->type]) return false;
            if (typed || literal->type != STRING_START) advance(lexer);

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

                default: {
                    int32_t c = lexer->lookahead;
                    if (is_ascii_space(c)) {
                        if (!typed && valid_symbols[BINARY_SLASH]) return false;
                    } else if (c < '!' || c > '~' || iswalnum(c)) return false;
                    literal->open_delimiter = literal->close_delimiter = c;
                    break;
                }
            }

            advance(lexer);
            if (literal->open_delimiter == '\r' && lexer->lookahead == '\n') {
                literal->open_delimiter = literal->close_delimiter = '\n';
                advance(lexer);
            }
            return true;

        default:
            return false;
    }
}

static inline bool is_heredoc_word_char(int32_t c) { return c > 0x7f || iswalnum(c) || c == '_'; }

// Heredoc words are stored as UTF-8 so that a non-ASCII label is compared losslessly.
static inline void push_heredoc_word_char(String *word, int32_t c) {
    char bytes[4];
    uint8_t length = encode_utf8(c, bytes);
    array_extend(word, length, bytes);
}

static inline bool scan_heredoc_word(Scanner *scanner, TSLexer *lexer, Heredoc *heredoc) {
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

    if (!word.size && !quote) return false;
    heredoc->label = scanner->labels.size;
    array_push(&scanner->labels, word);
    heredoc->allows_interpolation = quote != '\'';
    return true;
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

// Probe one physical line without moving the preceding content token's endpoint.
static inline bool scan_terminator(TSLexer *lexer, const Heredoc *heredoc, const String *word, bool has_content) {
    if (heredoc->end_word_indentation_allowed) {
        while (lexer->lookahead != '\n' && is_ascii_space(lexer->lookahead)) {
            bool cr = lexer->lookahead == '\r';
            if (cr && !has_content) lexer->mark_end(lexer);
            advance(lexer);
            if (cr && lexer->lookahead == '\n') return word->size == 0;
        }
    }
    for (size_t offset = 0; offset < word->size;) {
        char bytes[4];
        uint8_t length = encode_utf8(lexer->lookahead, bytes);
        if (offset + length > word->size || memcmp(bytes, word->contents + offset, length) != 0) return false;
        advance(lexer);
        offset += length;
    }
    if (!has_content) lexer->mark_end(lexer);
    if (lexer->lookahead == '\r') advance(lexer);
    return lexer->lookahead == '\n' || lexer->eof(lexer);
}

static bool pattern_value_omitted(Scanner *scanner, TSLexer *lexer) {
    scan_inline_space(lexer);
    if (binding_trivia(scanner, lexer, false) == LOGICAL_BREAK) return true;
    if (lexer->lookahead < 128 && strchr(",})];", lexer->lookahead)) return true;
    char word[MAX_KEYWORD_LENGTH + 1];
    scan_local_name(lexer, word);
    return !strcmp(word, "then") || !strcmp(word, "if") || !strcmp(word, "unless");
}

// Binds the name of a pattern key without a value. The value is known to be absent only after the pending heredocs.
static void bind_shorthand_key(Scanner *scanner, TSLexer *lexer, uint32_t hash) {
    while (is_ascii_space(lexer->lookahead) && lexer->lookahead != '\n') advance(lexer);
    if (lexer->lookahead == '\\') {
        uint32_t count = 0;
        while (count < scanner->open_heredocs.size && !scanner->open_heredocs.contents[count].started) count++;
        if (count) {
            Heredoc *last = &scanner->open_heredocs.contents[count - 1];
            last->has_pattern_key = true;
            last->pattern_key = hash;
            return;
        }
    }
    if (pattern_value_omitted(scanner, lexer)) bind_local(&scanner->bindings, hash);
}

static inline bool scan_literal_continuation(TSLexer *lexer, Heredoc *pending) {
    if (!scan_continuation(lexer, pending, false)) return false;
    lexer->mark_end(lexer);
    lexer->result_symbol = LITERAL_CONTINUATION;
    return true;
}

static void merge_heredoc_bindings(Scanner *scanner, uint32_t index, Bindings *outer) {
    Heredoc *body = array_get(&scanner->open_heredocs, index);
    Bindings prefix = *outer;
    prefix.scope_count = body->live_depth - 1;
    if (prefix.scope_count < outer->scope_count)
        prefix.local_count = outer->scopes[prefix.scope_count] & LOCAL_COUNT_MASK;
    uint16_t base = prefix.local_count;
    uint16_t tail = outer->local_count - base;
    for (unsigned i = body->at_opener; i < scanner->bindings.local_count && prefix.local_count + tail < MAX_LOCALS; i++)
        bind_local(&prefix, scanner->bindings.locals[i]);
    uint16_t added = prefix.local_count - base;
    if (!added) return;
    memmove(outer->locals + prefix.local_count, outer->locals + base, tail * sizeof(uint32_t));
    memcpy(outer->locals + base, prefix.locals + base, added * sizeof(uint32_t));
    outer->local_count += added;
    for (unsigned i = prefix.scope_count; i < outer->scope_count; i++) outer->scopes[i] += added;
    for (uint32_t i = index + 1; i < scanner->open_heredocs.size; i++) {
        Heredoc *later = array_get(&scanner->open_heredocs, i);
        if (later->started) break;
        if (later->depth != UINT8_MAX && later->depth > prefix.scope_count) later->at_opener += added;
    }
}

// code-gauge-allow functionCognitiveComplexity -- Propagation and scope restoration must precede removal of the current queue entry.
static void finish_heredoc(Scanner *scanner, TSLexer *lexer, uint32_t index, const Heredoc *heredoc) {
    Continuation continued = heredoc->continuation;
    bool queued = index + 1 < scanner->open_heredocs.size && !array_get(&scanner->open_heredocs, index + 1)->started;
    if (continued) {
        if (lexer->lookahead == '\n') advance(lexer);
        // Leave the final break before an absolute constant to preserve the gap preceding the backslash.
        if (continued != SEPARATED_NAME || lexer->lookahead != ':' || queued) lexer->mark_end(lexer);
    }
    for (uint32_t j = index + 1; j < scanner->open_heredocs.size; j++) {
        Heredoc *next = array_get(&scanner->open_heredocs, j);
        if (next->started) break;
        if (next->binding_source != j - index) continue;
        Bindings saved = {0};
        restore_bindings(scanner, next->saved, &saved);
        Bindings merged = scanner->bindings;
        unsigned i = 0;
        while (i < saved.local_count && i < merged.local_count && saved.locals[i] == merged.locals[i]) i++;
        for (; i < saved.local_count; i++) bind_local(&merged, saved.locals[i]);
        next->saved = save_bindings(scanner, &merged);
    }
    if (heredoc->depth == UINT8_MAX) {
        Bindings outer = {0};
        restore_bindings(scanner, heredoc->saved, &outer);
        if (heredoc->live_depth) merge_heredoc_bindings(scanner, index, &outer);
        scanner->bindings = outer;
    }
    if (heredoc->has_pattern_key && pattern_value_omitted(scanner, lexer))
        bind_local(&scanner->bindings, heredoc->pattern_key);
    array_erase(&scanner->open_heredocs, index);
    // A queued body inherits the previous terminator's unconsumed break, even for an empty label.
    if (queued) {
        Heredoc *next = array_get(&scanner->open_heredocs, index);
        next->mid_line = !continued;
        next->continuation = continued;
    }
    lexer->result_symbol = HEREDOC_BODY_END;
}

static inline bool scan_heredoc_content(Scanner *scanner, TSLexer *lexer) {
    uint32_t index = 0;
    while (index + 1 < scanner->open_heredocs.size && !array_get(&scanner->open_heredocs, index)->started) index++;
    Heredoc *heredoc = array_get(&scanner->open_heredocs, index);
    bool candidate = !heredoc->mid_line && lexer_position(lexer).column == 0;
    bool has_content = false;
    heredoc->mid_line = false;

    for (;;) {
        if (candidate) {
            if (scan_terminator(lexer, heredoc, array_get(&scanner->labels, heredoc->label), has_content)) {
                if (has_content) break;
                finish_heredoc(scanner, lexer, index, heredoc);
                return true;
            }
            if (lexer_position(lexer).column != 0) {
                has_content = true;
                lexer->mark_end(lexer);
            }
            candidate = false;
        }
        if (lexer->eof(lexer)) break;
        if (heredoc->allows_interpolation && lexer->lookahead == '\\') {
            Heredoc *nested = index ? scanner->open_heredocs.contents : NULL;
            heredoc->mid_line = !nested;
            if (!has_content) return scan_literal_continuation(lexer, nested);
            break;
        }
        if (heredoc->allows_interpolation && lexer->lookahead == '#') {
            lexer->mark_end(lexer);
            advance(lexer);
            if (lexer->lookahead == '{') {
                heredoc->mid_line = true;
                break;
            }
            if (scan_short_interpolation(lexer, has_content, HEREDOC_CONTENT)) {
                heredoc->mid_line = true;
                return true;
            }
        } else {
            if (index > 0 && (lexer->lookahead == '\r' || lexer->lookahead == '\n')) {
                if (has_content) break;
                return start_heredoc(scanner, scanner->open_heredocs.contents, lexer);
            }
            candidate = lexer->lookahead == '\n';
            advance(lexer);
        }
        has_content = true;
        lexer->mark_end(lexer);
    }
    lexer->result_symbol = HEREDOC_CONTENT;
    return has_content;
}

static inline bool scan_literal_content(Scanner *scanner, TSLexer *lexer, Heredoc *pending) {
    Literal *literal = array_back(&scanner->literal_stack);
    bool has_content = false;
    bool stop_on_space = literal->type == SYMBOL_ARRAY_START || literal->type == STRING_ARRAY_START;

    for (;;) {
        bool body = pending && (lexer->lookahead == '\n' || lexer->lookahead == '\r');
        if (body || (stop_on_space && is_ascii_space(lexer->lookahead))) {
            if (has_content) break;
            if (body) return start_heredoc(scanner, pending, lexer);
            // The scanner reads separators so that an escape starting a word stays in that word.
            lexer->mark_end(lexer);
            while (is_ascii_space(lexer->lookahead)) {
                if (pending && (lexer->lookahead == '\n' || lexer->lookahead == '\r'))
                    return start_heredoc(scanner, pending, lexer);
                advance(lexer);
            }
            lexer->mark_end(lexer);
            lexer->result_symbol = WORD_SEPARATOR;
            return true;
        }
        bool newline = literal->close_delimiter == '\n' || literal->close_delimiter == '\r';
        bool carriage = newline && lexer->lookahead == '\r';
        if (carriage) {
            lexer->mark_end(lexer);
            advance(lexer);
            if ((lexer->lookahead == '\n') != (literal->close_delimiter == '\n')) {
                has_content = true;
                continue;
            }
        }
        if (carriage || lexer->lookahead == literal->close_delimiter) {
            if (!carriage) lexer->mark_end(lexer);
            if (literal->nesting_depth == 1) {
                if (has_content) {
                    lexer->result_symbol = STRING_CONTENT;
                    return true;
                }
                if (literal->close_delimiter != '\r') advance(lexer);
                if (literal->type == REGEX_START) {
                    while (iswlower(lexer->lookahead)) advance(lexer);
                }
                lexer->mark_end(lexer);
                lexer->result_symbol = STRING_END;
                if (literal->may_be_label && lexer->lookahead == ':') {
                    advance(lexer);
                    if (lexer->lookahead != ':') lexer->result_symbol = LABEL_STRING_END;
                }
                array_pop(&scanner->literal_stack);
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
                lexer->result_symbol = STRING_CONTENT;
                return has_content;
            }
            if (scan_short_interpolation(lexer, has_content, STRING_CONTENT)) {
                return true;
            }
        } else if (lexer->lookahead == '\\') {
            if (literal->allows_interpolation) {
                if (has_content) break;
                return scan_literal_continuation(lexer, pending);
            }
            if (scan_continuation(lexer, pending, true) && pending) break;
        } else if (lexer->eof(lexer)) {
            advance(lexer);
            lexer->mark_end(lexer);
            return false;
        } else {
            advance(lexer);
        }

        has_content = true;
    }
    lexer->mark_end(lexer);
    lexer->result_symbol = STRING_CONTENT;
    return true;
}

static inline bool scan_numeric_suffix(TSLexer *lexer, const bool *valid_symbols) {
    TokenType suffix = lexer->lookahead == 'i' ? IMAGINARY_SUFFIX : RATIONAL_SUFFIX;
    advance(lexer);
    if (suffix == RATIONAL_SUFFIX && !lexer->is_at_included_range_start(lexer) && lexer->lookahead == 'i') {
        suffix = RATIONAL_IMAGINARY_SUFFIX;
        advance(lexer);
    }
    if (!valid_symbols[suffix] || (!lexer->is_at_included_range_start(lexer) && is_iden_char(lexer->lookahead))) {
        return false;
    }
    lexer->result_symbol = suffix;
    return true;
}

static bool opens_lambda_body(const Bindings *bindings, const bool *valid_symbols) {
    if (!valid_symbols[LAMBDA_BRACE]) return false;
    if (bindings->scope_count && (bindings->scopes[bindings->scope_count - 1] & BARE_LAMBDA)) return true;
    return !valid_symbols[BINARY_STAR] && !valid_symbols[SUBSHELL_START];
}

// An operator can follow a value that is left out (`foo a:`), but where a value can start, the source holds that value.
static const bool *expect_operand(const bool *valid_symbols, bool expected[NONE]) {
    // Unlike a string, a subshell can start only a value: `"a" "b"` is one string.
    if (!valid_symbols[SUBSHELL_START] || !valid_symbols[BINARY_STAR] || valid_symbols[COMMAND_START]) return valid_symbols;
    static const TokenType operators[] = {BINARY_SLASH, BINARY_STAR, BINARY_STAR_STAR, BINARY_MINUS, BINARY_PLUS,
                                          ELEMENT_REFERENCE_BRACKET, QUALIFIED_COLON};
    memcpy(expected, valid_symbols, NONE * sizeof *expected);
    for (size_t i = 0; i < sizeof operators / sizeof *operators; i++) expected[operators[i]] = false;
    return expected;
}

static inline bool scan(Scanner *scanner, TSLexer *lexer, const bool *valid_symbols) {
    bool expected[NONE];
    valid_symbols = expect_operand(valid_symbols, expected);
    bool raw_data = valid_symbols[UNINTERPRETED] && !valid_symbols[STRING_START];
    if (raw_data && scanner->open_heredocs.size == 0 && scanner->literal_stack.size == 0) {
        return false;
    }
    scanner->has_leading_whitespace = false;
    // All tokens are valid only during error recovery, where scopes are not tracked.
    bool error_recovery = valid_symbols[SCOPE_OPEN] && valid_symbols[SCOPE_CLOSE];
    Heredoc *pending = valid_symbols[HEREDOC_BODY_START] && scanner->open_heredocs.size > 0
                           ? &scanner->open_heredocs.contents[0] : NULL;
    if (pending && pending->started) pending = NULL;
    if (pending && (pending->mid_line || pending->continuation)) return start_heredoc(scanner, pending, lexer);

    bool declaration = !error_recovery && (valid_symbols[METHOD_SCOPE_OPEN] || valid_symbols[CLASS_SCOPE_OPEN]);
    if (!error_recovery && (valid_symbols[SCOPE_OPEN] || valid_symbols[BLOCK_SCOPE_OPEN] ||
        valid_symbols[LAMBDA_SCOPE_OPEN] || valid_symbols[SCOPE_CLOSE] || valid_symbols[ENDLESS_BODY_START] ||
        (valid_symbols[METHOD_SCOPE_OPEN] && !pending))) {
        return scan_scope_token(scanner, lexer, valid_symbols);
    }

    if (!valid_symbols[STRING_START]) {
        if ((valid_symbols[STRING_CONTENT] || valid_symbols[STRING_END]) && scanner->literal_stack.size > 0) {
            return scan_literal_content(scanner, lexer, pending);
        }
        if ((valid_symbols[HEREDOC_CONTENT] || valid_symbols[HEREDOC_BODY_END]) && scanner->open_heredocs.size > 0) {
            return scan_heredoc_content(scanner, lexer);
        }
    }

    if (!error_recovery && !lexer->is_at_included_range_start(lexer) &&
        ((lexer->lookahead == 'i' && valid_symbols[IMAGINARY_SUFFIX]) ||
         (lexer->lookahead == 'r' && (valid_symbols[RATIONAL_SUFFIX] || valid_symbols[RATIONAL_IMAGINARY_SUFFIX]))) &&
        lexer_position(lexer).column != 0) {
        return scan_numeric_suffix(lexer, valid_symbols);
    }

    lexer->result_symbol = NONE;
    OperandNewline operand_newline = {0};
    if (!scan_whitespace(scanner, lexer, valid_symbols, pending, &operand_newline)) return false;
    if (lexer->result_symbol != NONE) {
        if (lexer->result_symbol == LINE_BREAK) close_endless_scopes(scanner);
        return true;
    }

    if (declaration && lexer->lookahead != '#' && !(valid_symbols[CLASS_SCOPE_OPEN] && lexer->lookahead == '=')) return scan_scope_token(scanner, lexer, valid_symbols);
    switch (lexer->lookahead) {
        case '=':
        case '#':
            if (raw_data || !valid_symbols[LINE_COMMENT]) return false;
            if (lexer->lookahead == '=') {
                // After an optional operand (set flag:), the newline before rescue still ends the call.
                BindingTrivia token = scan_equals(scanner, lexer, valid_symbols[NO_LINE_BREAK]);
                if (token != INLINE_TRIVIA) return false;
            } else if (!scan_line_comment(lexer) && !error_recovery) return false;
            lexer->mark_end(lexer);
            lexer->result_symbol = LINE_COMMENT;
            return true;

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
            if (valid_symbols[SYMBOL_START] || valid_symbols[QUALIFIED_COLON] || valid_symbols[CONDITIONAL_COLON]) {
                Literal literal = {0};
                literal.type = SYMBOL_START;
                literal.nesting_depth = 1;
                advance(lexer);
                if (lexer->lookahead == ':') {
                    if (scanner->has_leading_whitespace && valid_symbols[SYMBOL_START]) return false;
                    return scan_qualification(lexer, valid_symbols);
                }
                if (valid_symbols[CONDITIONAL_COLON] && !error_recovery &&
                    (!valid_symbols[SYMBOL_START] || is_ascii_space(lexer->lookahead))) {
                    lexer->mark_end(lexer);
                    lexer->result_symbol = CONDITIONAL_COLON;
                    return true;
                }
                if (!valid_symbols[SYMBOL_START]) return false;

                switch (lexer->lookahead) {
                    case '"':
                    case '\'':
                        literal.open_delimiter = literal.close_delimiter = lexer->lookahead;
                        literal.allows_interpolation = lexer->lookahead == '"';
                        advance(lexer);
                        if (!can_open(scanner, lexer, false)) return true;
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

        case '/':
            if (valid_symbols[BINARY_SLASH] && !valid_symbols[REGEX_START]) {
                advance(lexer);
                lexer->result_symbol = BINARY_SLASH;
                return lexer->lookahead != '=';
            }
            break;

        case '[':
            // Treat a square bracket as an element reference if either:
            // * the bracket is not preceded by any whitespace
            // * an arbitrary expression is not valid at the current position.
            if (valid_symbols[ELEMENT_REFERENCE_BRACKET] &&
                (!scanner->has_leading_whitespace || !valid_symbols[SYMBOL_START])) {
                advance(lexer);
                lexer->result_symbol = ELEMENT_REFERENCE_BRACKET;
                return true;
            }
            break;

        default:
            break;
    }

    if (lexer->lookahead == '{' && !error_recovery && opens_lambda_body(&scanner->bindings, valid_symbols)) {
        advance(lexer);
        lexer->result_symbol = LAMBDA_BRACE;
        return true;
    }

    bool marker = valid_symbols[END_OF_SOURCE] && lexer->lookahead == '_' && lexer_position(lexer).column == 0;
    // Only a pattern, not a hash or an argument list, takes keys where no subshell can start.
    bool pattern_key = !error_recovery &&
                       (valid_symbols[BINDING_TARGET] || (valid_symbols[HASH_KEY_SYMBOL] && !valid_symbols[SUBSHELL_START]));
    bool names = marker || valid_symbols[LOCAL_VARIABLE] || valid_symbols[PARAMETER_BINDING] || pattern_key;
    if (!error_recovery && (names || operand_newline.crossed) &&
        (lexer->lookahead == '_' || (lexer->lookahead >= 'a' && lexer->lookahead <= 'z') || (lexer->lookahead > 0x7f && !ruby_unicode_uppercase(lexer->lookahead)))) {
        char word[MAX_KEYWORD_LENGTH + 1] = {0};
        uint32_t hash = scan_local_name(lexer, word);
        if (marker && !strcmp(word, "__END__") && lexer->get_column(lexer) == 7 &&
            (lexer->lookahead == '\n' || lexer->lookahead == '\r' || lexer->eof(lexer))) {
            lexer->mark_end(lexer);
            if (lexer->lookahead == '\r') {
                advance(lexer);
                if (lexer->lookahead != '\n') return false;
            }
            lexer->result_symbol = END_OF_SOURCE;
            return true;
        }
        lexer->mark_end(lexer);
        if (operand_newline.crossed && lexer->lookahead != '?' && lexer->lookahead != '!' && lexer->lookahead != ':' &&
            clause_keyword(word)) {
            lexer->mark_end_at(lexer, &operand_newline.end);
            lexer->result_symbol = LINE_BREAK;
            close_endless_scopes(scanner);
            return true;
        }
        if (!names) return scan_suffixed_word_rest(lexer, valid_symbols, IDENTIFIER_SUFFIX);
        if (valid_symbols[PARAMETER_BINDING]) {
            // Keywords that can follow where a parameter may start (`-> do`, `**nil`), unless they label a keyword
            // parameter (`do: nil`).
            if (lexer->lookahead != ':' && (strcmp(word, "do") == 0 || strcmp(word, "nil") == 0)) {
                return false;
            }
            bind_local(&scanner->bindings, hash);
            lexer->result_symbol = PARAMETER_BINDING;
            return true;
        }
        if (lexer->lookahead == ':' || lexer->lookahead == '!' || lexer->lookahead == '?') {
            // The internal lexer reads `defined?` where an operand can start.
            if (lexer->lookahead == '?' && valid_symbols[STRING_START] && !strcmp(word, "defined")) {
                advance(lexer);
                return lexer->lookahead == ':' && scan_suffixed_word_rest(lexer, valid_symbols, IDENTIFIER_SUFFIX);
            }
            // As in Ruby, a colon right after a local variable (`a ? b:c`) belongs to a conditional.
            if (lexer->lookahead == ':' && !valid_symbols[HASH_KEY_SYMBOL] && valid_symbols[LOCAL_VARIABLE] &&
                is_local(&scanner->bindings, hash)) {
                advance(lexer);
                lexer->result_symbol = LOCAL_VARIABLE;
                return lexer->lookahead != ':';
            }
            bool key = pattern_key && lexer->lookahead == ':';
            if (!scan_suffixed_word_rest(lexer, valid_symbols, IDENTIFIER_SUFFIX)) return false;
            if (key) bind_shorthand_key(scanner, lexer, hash);
            return true;
        }
        bool numbered = word[0] == '_' && word[1] >= '1' && word[1] <= '9' && !word[2];
        return !is_keyword(word) && scan_local_variable(scanner, lexer, hash, valid_symbols, pending != NULL, numbered);
    }

    if (((valid_symbols[HASH_KEY_SYMBOL] || valid_symbols[IDENTIFIER_SUFFIX]) &&
         (iswalpha(lexer->lookahead) || lexer->lookahead == '_' || lexer->lookahead > 0x7f)) ||
        (valid_symbols[CONSTANT_SUFFIX] && ruby_unicode_uppercase(lexer->lookahead))) {
        return scan_suffixed_word_rest(lexer, valid_symbols,
                                       ruby_unicode_uppercase(lexer->lookahead) ? CONSTANT_SUFFIX : IDENTIFIER_SUFFIX);
    }

    // Open delimiters for literals
    if (valid_symbols[STRING_START]) {
        Literal literal = {0};
        literal.nesting_depth = 1;

        if (lexer->lookahead == '<') {
            // As in Ruby, `<<` right after an operand (`list<<item`) or after one that takes no arguments (`"a" <<"b"`) is a
            // shift, not a heredoc.
            if (valid_symbols[BINARY_STAR] &&
                (!scanner->has_leading_whitespace || !valid_symbols[SPLAT_STAR])) {
                return false;
            }
            advance(lexer);
            if (lexer->lookahead != '<') {
                return false;
            }
            advance(lexer);

            Heredoc heredoc = {.depth = scanner->bindings.scope_count, .at_opener = scanner->bindings.local_count};
            if (lexer->lookahead == '-' || lexer->lookahead == '~') {
                advance(lexer);
                heredoc.end_word_indentation_allowed = true;
            }

            if (!scan_heredoc_word(scanner, lexer, &heredoc)) return false;
            if (!can_open(scanner, lexer, true)) return true;
            // A heredoc opened in the interpolation of a body being read (`#{<<~INNER}`) starts its body on the next line of
            // that body, before the rest of it.
            uint32_t pending = 0;
            while (pending < scanner->open_heredocs.size && !array_get(&scanner->open_heredocs, pending)->started) {
                pending++;
            }
            array_insert(&scanner->open_heredocs, pending, heredoc);
            lexer->result_symbol = HEREDOC_START;
            return true;
        }

        bool quoted = lexer->lookahead == '"' || lexer->lookahead == '\'';
        bool slash = lexer->lookahead == '/';
        if (scan_open_delimiter(scanner, lexer, &literal, valid_symbols)) {
            literal.may_be_label = quoted && valid_symbols[HASH_KEY_SYMBOL];
            if (!can_open(scanner, lexer, false)) return true;
            if (literal.type == STRING_START && pattern_key) {
                lexer->mark_end(lexer);
                uint32_t hash = 2166136261u;
                if (scan_quoted_key(lexer, literal, &hash) && lexer->lookahead == ':') {
                    advance(lexer);
                    bind_shorthand_key(scanner, lexer, hash);
                }
            }
            array_push(&scanner->literal_stack, literal);
            lexer->result_symbol = literal.type;
            return true;
        }
        lexer->result_symbol = BINARY_SLASH;
        return slash && valid_symbols[BINARY_SLASH] && lexer->lookahead != '=';
    }

    return false;
}

static uint32_t ascii_line_prefix(TSLexer *lexer);

static inline bool scan_line_comment(TSLexer *lexer) {
    advance(lexer);
    unsigned scalar_remaining = 0;
    while (!lexer->eof(lexer) && lexer->lookahead != '\n') {
        if (lexer->is_at_included_range_start(lexer)) {
            return true;
        }
        if (!scalar_remaining && lexer->lookahead < 128) {
            uint32_t length = ascii_line_prefix(lexer);
            if (length) {
                lexer->advance_units(lexer, length, 0, length);
                continue;
            }
            // Wasmtime always returns an empty view, but a native reader may just be between chunks.
            scalar_remaining = 32;
        }
        if (scalar_remaining) scalar_remaining--;
        advance(lexer);
    }
    return false;
}

static uint32_t ascii_line_prefix(TSLexer *lexer) {
    uint32_t count, size;
    const unsigned char *units = lexer->peek_units(lexer, &count, &size);
    if (!count) return 0;
    uint32_t length = 0;
    if (size == 1) {
        while (length < count && units[length] < 128 && units[length] != '\n') length++;
    } else {
        while (length < count) {
            uint16_t unit;
            memcpy(&unit, units + length * 2, sizeof unit);
            if (unit >= 128 || unit == '\n') break;
            length++;
        }
    }
    return length;
}

void *tree_sitter_ruby_external_scanner_create() {
    Scanner *scanner = ts_calloc(1, sizeof(Scanner));
    array_push(&scanner->outer_bindings, ((BindingRef){0}));
    return scanner;
}

bool tree_sitter_ruby_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
    Scanner *scanner = payload;
    if (!scan(scanner, lexer, valid_symbols)) return false;
    if (scanner->bindings.local_count == MAX_LOCALS && !valid_symbols[STATE_LIMIT]) lexer->result_symbol = STATE_LIMIT;
    return true;
}

unsigned tree_sitter_ruby_external_scanner_serialize(void *payload, char *buffer) {
    return serialize(payload, buffer);
}

void tree_sitter_ruby_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
    deserialize(payload, buffer, length);
}

void tree_sitter_ruby_external_scanner_destroy(void *payload) {
    Scanner *scanner = payload;
    for (uint32_t i = 0; i < scanner->labels.size; i++) array_delete(array_get(&scanner->labels, i));
    array_delete(&scanner->labels);
    array_delete(&scanner->snapshots);
    array_delete(&scanner->names);
    array_delete(&scanner->scope_starts);
    array_delete(&scanner->outer_bindings);
    array_delete(&scanner->literal_stack);
    array_delete(&scanner->open_heredocs);
    ts_free(payload);
}
