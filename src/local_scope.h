#ifndef TREE_SITTER_RUBY_LOCAL_SCOPE_H_
#define TREE_SITTER_RUBY_LOCAL_SCOPE_H_

#include "tree_sitter/array.h"

enum LocalNodeKind {
    NAME_PREFIX, BINDING_BRANCH, SCOPE_FRAME, BLOCK_FRAME,
    SNAPSHOT_BYTE, TARGET_LIST, TARGET_END, LOCAL_STATE, TARGET_STATE, OPERATOR_STATE, CAPTURE_LOCATION, CAPTURE_STATE, MATCH_SCOPE, BLOCK_MATCH_SCOPE,
    DEFINED_MATCH_SCOPE, BLOCK_DEFINED_MATCH_SCOPE
};

typedef struct {
    uint32_t left;
    uint32_t right;
    enum LocalNodeKind kind;
} LocalNode;

typedef struct {
    Array(LocalNode) nodes;
    Array(uint32_t) slots;
    uint32_t bindings;
    uint32_t scope;
    uint32_t targets;
    uint32_t capture;
    uint32_t binary_operator_position;
    bool before_binary_operator;
} LocalScopes;

static inline uint32_t local_node_hash(LocalNode node) {
    uint32_t hash = node.left * UINT32_C(0x9e3779b1) + node.right * UINT32_C(0x85ebca77) + node.kind;
    hash ^= hash >> 16;
    return hash * UINT32_C(0xc2b2ae3d);
}

static inline void index_local_node(LocalScopes *locals, uint32_t id) {
    uint32_t mask = locals->slots.size - 1;
    uint32_t slot = local_node_hash(*array_get(&locals->nodes, id - 1)) & mask;
    while (*array_get(&locals->slots, slot)) slot = (slot + 1) & mask;
    *array_get(&locals->slots, slot) = id;
}

// Parser branches restore snapshots by ID. Interning retains identical states when a branch reads a token again.
static uint32_t intern_local_node(LocalScopes *locals, enum LocalNodeKind kind, uint32_t left, uint32_t right) {
    if (locals->nodes.size >= locals->slots.size / 2) {
        uint32_t capacity = locals->slots.size ? locals->slots.size * 2 : 64;
        array_clear(&locals->slots);
        array_grow_by(&locals->slots, capacity);
        for (uint32_t id = 1; id <= locals->nodes.size; id++) index_local_node(locals, id);
    }
    LocalNode key = {.left = left, .right = right, .kind = kind};
    uint32_t mask = locals->slots.size - 1;
    uint32_t slot = local_node_hash(key) & mask;
    uint32_t id;
    while ((id = *array_get(&locals->slots, slot))) {
        LocalNode record = *array_get(&locals->nodes, id - 1);
        if (record.left == left && record.right == right && record.kind == kind) return id;
        slot = (slot + 1) & mask;
    }
    array_push(&locals->nodes, key);
    *array_get(&locals->slots, slot) = locals->nodes.size;
    return locals->nodes.size;
}

static bool local_is_bound(const LocalScopes *locals, uint32_t name) {
    uint32_t root = locals->bindings;
    for (unsigned bit = 0; root && bit < 32; bit++) {
        const LocalNode *node = array_get(&locals->nodes, root - 1);
        root = name & 1 ? node->right : node->left;
        name >>= 1;
    }
    return root != 0;
}

static uint32_t bind_local(LocalScopes *locals, uint32_t root, uint32_t name, unsigned depth) {
    if (depth == 32) return 1;
    LocalNode branch = root ? *array_get(&locals->nodes, root - 1) : (LocalNode){0};
    uint32_t *child = name & 1 ? &branch.right : &branch.left;
    *child = bind_local(locals, *child, name >> 1, depth + 1);
    return intern_local_node(locals, BINDING_BRANCH, branch.left, branch.right);
}

static void record_local_binding(LocalScopes *locals, uint32_t name) {
    if (local_is_bound(locals, name)) return;
    locals->bindings = bind_local(locals, locals->bindings, name, 0);
}

static bool is_match_scope(enum LocalNodeKind kind) {
    return kind == MATCH_SCOPE || kind == BLOCK_MATCH_SCOPE || kind == DEFINED_MATCH_SCOPE ||
           kind == BLOCK_DEFINED_MATCH_SCOPE;
}

static bool scope_has_numbered_parameters(const LocalScopes *locals) {
    if (!locals->scope) return false;
    enum LocalNodeKind kind = array_get(&locals->nodes, locals->scope - 1)->kind;
    return kind == BLOCK_FRAME || kind == BLOCK_MATCH_SCOPE || kind == BLOCK_DEFINED_MATCH_SCOPE;
}

static void enter_local_scope(LocalScopes *locals, bool inherit) {
    locals->scope = intern_local_node(locals, inherit ? BLOCK_FRAME : SCOPE_FRAME, locals->scope, locals->bindings);
    if (!inherit) locals->bindings = 0;
}

static void leave_local_scope(LocalScopes *locals) {
    if (!locals->scope) return;
    LocalNode scope = *array_get(&locals->nodes, locals->scope - 1);
    if (is_match_scope(scope.kind)) {
        for (uint32_t id = scope.right; id;) {
            LocalNode capture = *array_get(&locals->nodes, id - 1);
            record_local_binding(locals, capture.right);
            id = capture.left;
        }
    } else {
        locals->bindings = scope.right;
    }
    locals->scope = scope.left;
}

static uint32_t snapshot_local_state(LocalScopes *locals) {
    uint32_t id = 0;
    if (locals->scope || locals->bindings) id = intern_local_node(locals, LOCAL_STATE, locals->scope, locals->bindings);
    if (locals->capture) id = intern_local_node(locals, CAPTURE_STATE, id, locals->capture);
    if (locals->targets) id = intern_local_node(locals, TARGET_STATE, id, locals->targets);
    if (locals->before_binary_operator) id = intern_local_node(locals, OPERATOR_STATE, id, locals->binary_operator_position);
    return id;
}

static void restore_local_state(LocalScopes *locals, uint32_t id) {
    locals->scope = 0;
    locals->bindings = 0;
    locals->targets = 0;
    locals->capture = 0;
    locals->before_binary_operator = false;
    while (id) {
        LocalNode node = *array_get(&locals->nodes, id - 1);
        if (node.kind == LOCAL_STATE) {
            locals->scope = node.left;
            locals->bindings = node.right;
            break;
        }
        if (node.kind == CAPTURE_STATE) {
            locals->capture = node.right;
        } else if (node.kind == TARGET_STATE) {
            locals->targets = node.right;
        } else {
            locals->before_binary_operator = true;
            locals->binary_operator_position = node.right;
        }
        id = node.left;
    }
}

// Staged targets hang from a TARGET_END node holding the byte offset just past their list's `=` or `in`.
static uint32_t staged_targets_end(const LocalScopes *locals) {
    uint32_t id = locals->targets;
    while (id) {
        LocalNode node = *array_get(&locals->nodes, id - 1);
        if (node.kind == TARGET_END) return node.right;
        id = node.left;
    }
    return 0;
}

static void stage_local_target(LocalScopes *locals, uint32_t name, uint32_t list_end) {
    uint32_t previous = locals->targets && staged_targets_end(locals) == list_end
        ? locals->targets
        : intern_local_node(locals, TARGET_END, 0, list_end);
    locals->targets = intern_local_node(locals, TARGET_LIST, previous, name);
}

// Binds the staged targets only when they belong to the list whose `=` or `in` ends at `position`.
static void commit_local_targets(LocalScopes *locals, uint32_t position) {
    if (staged_targets_end(locals) == position) {
        for (uint32_t id = locals->targets; id;) {
            LocalNode target = *array_get(&locals->nodes, id - 1);
            if (target.kind == TARGET_LIST) record_local_binding(locals, target.right);
            id = target.left;
        }
    }
    locals->targets = 0;
}

#endif
