# Compiler Project Summary

**Last Updated**: February 8, 2026

## Project Overview

This is an **extensible, multi-target compiler** written in TypeScript that compiles a custom language to multiple backends (LLVM IR, WebAssembly, x64/ARM64 natives). It's built on a plugin-based architecture allowing flexible language extensions without modifying core compiler code.

---

## Core Architecture

### Compilation Pipeline

```
Source Code → Parser → AST → Semantic Analysis → Code Generation → Target Output
```

### Main Components

#### 1. Parser (`src/parser/`)
- Tokenizes and parses expressions using a plugin system
- Handles expression types: numbers, strings, identifiers, calls, lambdas, member access, ternary operators, etc.
- Uses `StringCursor` for character-by-character traversal
- Plugin-based: operators with precedence/associativity, expressions with custom parse logic

#### 2. Compiler (`src/compiler/compiler.ts`)
- Orchestrates parsing, semantic analysis, and code generation
- Manages scope stack and type mappings throughout compilation
- Integrates expression parsing with statement handling
- Supports multiple compilation targets via `CompilationTarget` enum

#### 3. Type System (`src/compiler/types.ts`)
- **TypeKind enum**: Primitive, Function, Struct, Array, Reference, Pointer, Generic, Void, Never, Unknown
- **CompilerType interface**: All types with LLVM IR mapping (`llvmType` property)
- **VariableInfo**: Tracks variables with types, scopes, external flags, ownership states

#### 4. LLVM Adapter (`src/llvm-adapter/`)
- **IRModule**: Represents compilation unit with functions, external declarations, globals
- **IRBlock**: Accumulates LLVM instructions
- **IRFunction**: Wraps function definitions with blocks
- **SSA counter**: Generates unique register names (`%0`, `%1`, etc.)

#### 5. Code Generation (`src/compiler/codegen/` and `src/compiler/llvm/`)
- **LLVMCodeGenContextImpl**: Maintains state during IR generation
- **Visitor Pattern**: `LLVMExpressionVisitor`, `LLVMStatementVisitor` traverse AST nodes
- LLVM-specific emit plugins live under `src/compiler/llvm/plugins/`

---

## Plugin System

The compiler is highly extensible through **five plugin types**:

### 1. Expression Plugins (`src/parser/plugins/`)
- Parse custom expression types
- Extend `ParserPlugin` base
- Implement `parse()` method to recognize patterns

### 2. Operator Plugins (`src/compiler/plugins/operators/`)
- Define binary, unary, or ternary operators
- Specify precedence and associativity
- Example: `~/` operator in `extensions/int-divide.js`

### 3. Statement Plugins (`src/compiler/plugins/statements/`)
- Parse statements: `if`, `while`, `for`, function declarations, variable declarations, imports, exports, etc.
- Extend `StatementPlugin` interface
- 18 built-in statement types available

### 4. LLVM Emit Plugins (`src/compiler/llvm/plugins/`)
- Emit LLVM IR for expressions, operators, and statements
- Implement `LLVMEmitPlugin` (alias for `EmitPlugin` specialized to LLVM)
- Registered through the LLVM extension only when the target is LLVM/x64/arm64

### 5. Semantic Analyzers (`src/compiler/semantic/`)
- Type inference, ownership analysis, scope checking
- Implement `SemanticAnalyzer` interface
- Run in different phases (pre-parse, post-parse, post-semantic)

### 6. Code Generators
- Generate target-specific code (LLVM IR, WebAssembly, native)
- Implement visitor pattern for AST traversal

---

## Multi-File Compilation & Name Mangling

### The Problem

When multiple files export functions with the same name, LLVM linker errors occur:
```
error: Symbol '@add' multiply defined!
```

Example:
```typescript
// math.ts
export function add(a: i32, b: i32): i32 { return a + b; }

// matrix.ts
export function add(scale: i32): i32 { return scale * 2; }
```

Both compile to `define i32 @add(...)` → **collision**

### The Solution: Name Mangling

Automatically prefix function names with their module:
- `add` from `math.ts` → `math_ts_add`
- `add` from `matrix.ts` → `matrix_ts_add`

### How It Works

1. **Parse imports**: `import { add as mathAdd } from './math'`
2. **Create mappings**: `mathAdd` → `math_ts_add`
3. **Generate IR with mangled names**: `declare i32 @math_ts_add(...)`
4. **Link modules**: `llvm-link math.ll matrix.ll main.ll -o combined.ll`

### Key Implementation Details

**Files involved**:
- `LLVMCodeGenContextImpl` in `src/compiler/codegen/llvm-context.ts`
  - Maintains `importMappings` (local name → mangled name)
  - Tracks `currentModule` for mangling
  - Methods: `mangleName()`, `registerImportMapping()`, `resolveName()`
  
- `ImportDeclarationPlugin` in `src/compiler/plugins/statements/import-declaration.ts`
  - Registers external symbols via name mangling
  - Emits LLVM declarations automatically

- `IRModule` in `src/llvm-adapter/ir.ts`
  - Tracks external declarations with source module metadata
  - Emits declarations with source comments

### Multi-File Compilation Steps

```bash
# Step 1: Compile each file
compiler math.ts -o math.ll
compiler matrix.ts -o matrix.ll
compiler main.ts -o main.ll

# Step 2: Link modules
llvm-link math.ll matrix.ll main.ll -o combined.ll

# Step 3: Generate executable
llc combined.ll -o executable
./executable
```

---

## Supported Compilation Targets

| Target | Output | Purpose |
|--------|--------|---------|
| `LLVM_IR` | Human-readable LLVM intermediate representation | Debugging, analysis |
| `X64` | Native x86_64 executable | Production Linux/macOS |
| `ARM64` | Native ARM64 executable | Apple Silicon, embedded |
| `Web` | WebAssembly (WAT format) | Browser execution |

---

## Key Conventions & Patterns

### Plugin Registration

```typescript
// Expression plugins
BaseExpressionPlugins.register();

// Operator plugins (binary operators with precedence)
registerBuiltinOperators();

// Statement plugins
registerBuiltinStatementPlugins();

// LLVM emit plugins + LLVM semantic analyzers are registered by the LLVM extension
// only when target is LLVM/x64/arm64 and a preset is used.
```

The `main.ts` entry point handles initialization. Extensions loaded via CLI/config are registered dynamically.
Preset filtering is plugin-based: plugins can declare which presets they belong to, and the loader filters by preset.

### Creating Custom Plugins

All plugins extend base classes and implement specific interfaces:

- **Expression plugins**: Extend `ParserPlugin` with `parse()` method
- **Infix operators**: Extend `InfixPlugin` with precedence and associativity
- **Statement plugins**: Extend `StatementPlugin` with statement parsing logic

See `extensions/int-divide.js` for a complete example implementing a `~/` (integer division) operator.

### TypeScript Module System

- Uses ES modules (`"type": "module"` in package.json)
- All imports must include `.js` extension (even for `.ts` files)
- Compiled output goes to `dist/` directory
- `tsconfig.json` uses `"module": "nodenext"` and strict type checking

### Testing Patterns

Tests follow this structure:
1. Register all required plugins (expressions, operators, statements, analyzers)
2. Create a `Compiler` instance with options
3. Parse and compile source code
4. Assert on compilation results or generated IR

Example from `e2e-compiler.test.ts`:
```typescript
BaseExpressionPlugins.register();
registerBuiltinOperators();
const compiler = new Compiler({ target: CompilationTarget.LLVM_IR });
const result = compiler.compile(source);
assert(result.success);
```

### Extension Development

When creating extensions:
1. Export a plugin class that extends the appropriate base
2. Include a `metadata` object with name, version, description
3. Implement the required methods (`parse()` for statements, `getToken()` for expressions)
4. For operators, implement `codeGen()` to emit LLVM IR

Extensions are compiled separately and loaded at runtime. See the `extensions/` directory for examples.

### Scope and Variable Management

The compiler maintains a scope stack during semantic analysis:
- Each scope tracks variables, their types, and ownership states
- The `Compiler` class manages `scopeStack` and `typeMap`
- Variable SSA mappings stored in `variableSSAMap`

When working with semantic analysis or code generation, always use the compiler's scope methods to maintain consistency.

### SSA & Code Generation

- SSA registers auto-assigned via `nextSSA()` counter
- Scope stack tracks variables and their types
- `variableSSAMap` links variable names to SSA registers
- Context tracks current compilation block for instruction emission

---

## Build and Test

### Available Commands

```bash
# Build TypeScript to dist/
pnpm build

# Run all tests
pnpm test

# Run tests in watch mode
pnpm test:watch

# Run a single test file (after building)
node --enable-source-maps --test dist/test/e2e-compiler.test.js
```

**Important**: Always run `pnpm build` before testing since tests run against compiled JavaScript in `dist/`, not TypeScript source.

### CLI Usage

```bash
# Basic compilation
compiler source.lang

# Specify output
compiler source.lang -o output.ll

# Select target
compiler source.lang -t x64 -o executable

# Enable optimizations and debug info
compiler source.lang -O -g

# Load extensions and run
compiler source.lang -e ./extension.js -r
```

See `main.ts` for full CLI implementation details.

---

## Architecture Flow Diagram

```
Source Code
    ↓
Parser (with expression plugins)
    ↓
AST (expression + statement nodes)
    ↓
Semantic Analysis (type inference, ownership, scope)
    ↓
Code Generation (visitor pattern)
    - LLVMExpressionVisitor
    - LLVMStatementVisitor
    - LLVMCodeGenContext (manages SSA, variables, labels)
    ↓
IR Builder (IRModule, IRBlock, IRFunction)
    ↓
LLVM IR Text Output
    ↓
Target-Specific Backend
    - LLVM IR: Direct output
    - X64/ARM64: llc compiler
    - WebAssembly: wasm translator
```

---

## Key Insight: The Plugin Architecture

The compiler's power comes from **decoupled plugin registration**. Instead of hardcoding language features:

- **Operators** are registered with precedence tables
- **Statements** are independently parseable
- **Semantic passes** run in priority order
- **Code generators** implement visitor pattern

This allows adding features via:
- **CLI extensions**: `compiler input.lang -e ./power-operator.js`
- **Config file**: `compiler.config.json` with extensions array
- **Dynamic loading**: Plugins loaded at runtime, not compile-time

Extensions inherit from base classes and plug into the existing registration system—no core compiler modification needed.

---

## Project Structure Summary

```
/src
  /compiler           # Core compiler orchestration
    /codegen         # Code generation (visitors, context)
    /llvm            # LLVM emit plugins and LLVM-specific wiring
    /plugins         # Statement and operator parser plugins
    /semantic        # Type inference, ownership analysis
  /parser            # Expression parsing with plugins
    /expressions     # Expression AST node types
    /plugins         # Expression plugins
  /llvm-adapter      # LLVM IR builder (IRModule, IRBlock, SSA)
  /stdlib            # Standard library type definitions
  /extensions        # Built-in extensions and preset definitions

/extensions          # Custom extension examples
/examples           # Multi-file compilation examples
/test               # Test suites
/docs               # Architecture and implementation guides
```
