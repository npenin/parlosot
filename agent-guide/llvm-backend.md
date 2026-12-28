# LLVM backend

Part of the `compiler` agent guide. Start from `AGENTS.md` (the rules and commands); section numbers below are the ones used across the guide.

---

## 9. LLVM backend

### 9.1 `llvm-lower` (`src/compiler/llvm/lowering.ts`)
An AST-to-AST rewrite. `LLVMGenericLoweringWalker` (precedence 0) visits every child node and replaces it with whatever the walk returns. More specific plugins have higher precedence. For example, `LLVMStdlibCStringLoweringPlugin` turns a string literal passed to `puts` into a raw C-string constant. `LLVMStringConcatLoweringPlugin` (precedence 3, registered in `src/extensions/llvm.ts`) joins a `concat` of the string class, found by its marker, whose arguments are all string constants or such concats (`"a" + "b" + "c"`), into one `ConstantExpression`; a concatenation with anything else still calls the runtime (`src/test/string-concat-lowering.test.ts`).

### 9.2 `llvm-stdlib-usage`
Records which `std:*` functions are used, so that emit can declare them.

### 9.3 `llvm-string-usage` and the self-hosted runtime
If the program uses strings, this phase **adds imports at the top of the program** for `ECMAScriptString` (from `src/compiler/plugins/ecmascript-base/string.ts`) and `Uint8Array` (from `uint8array.ts`), aliased `#ECMAScriptString` and `#Uint8Array`. Those files are ordinary source files in this language (they use `u32`, `ptr`, `calloc`), and the compiler compiles them like any imported module. That is where root-level outputs such as `src_compiler_plugins_ecmascript-base_string.ll` come from.

The same TypeScript class is also used at compile time as a **marker value**: string `+` is replaced with a call whose `source` is `ConstantExpression(ECMAScriptString)`.

### 9.4 `llvmInferType` (`src/compiler/llvm/plugins/type-inference*`)
Converts each node's semantic `Type` (read from `executedPhases.inferType`) into a `{kind:'native', native: LLVMIRType}`, using `lowerSemanticType` / `getInferredLLVMType` in `type-inference/inferred-type.ts`. A class becomes `ptr` to `%class.<Name>`, and a native struct is also passed by pointer. Emit reads these types through `LLVMCodeGenContext.getType(expr)`, which returns the raw `LLVMIRType`.

### 9.5 `emit` (`src/compiler/llvm/codeGenerator.ts`, `codeGenContext.ts`, `plugins/**`)
- The output is **plain objects**, not text: `LLVMIRModule { functions, globals, … }` → `LLVMIRFunction { blocks }` → `LLVMIRBasicBlock { label, instructions }` → `LLVMIRInstruction` (`binop`, `icmp`, `fcmp`, `alloca`, `load`, `store`, `call`, `ret`, `br`, `condbr`, `phi`, `cast`, `gep`, `select`, `switch`, …). The types are in `src/llvm-adapter/llvm-ir-ast.ts`.
- A value is `{kind:'ssa', name, type}`, `{kind:'var', name, type}` (a global, `@name`), or a constant `{kind:'const-int'|'const-float'|'const-bool'|'const-string'|'const-null', …}`.
- Top-level variables: in a module they are globals (`isModuleLevel`), initialised before `main`. In a script (a `.js` entry file with no `main`) they are locals of the generated `main`, except those a function, closure or class uses: `script-globals.ts` registers these as globals (`@script.N.name`) before anything is emitted, and their declaration stores the value in the order of the statements.
- An emit plugin extends `LLVMEmitPlugin`, implements `can_emit` (check `context.currentPhase === 'emit'` and the node shape), and implements `emit`. That method:
  - emits the children with `walker.emit(child, context, walker)`;
  - checks `isValue(result.output)`;
  - pushes instructions onto `context.currentBlock!.instructions`;
  - returns `context.pass({kind:'ssa', name, type})`.
- `LLVMCodeGenContext` helpers:
  - `nextSSA()` and `nextLabel(prefix)`;
  - `currentBlock` and `createFunction(name, retType, ...params)`;
  - `enterScope` / `exitScope` (entering a scope also selects or creates its basic block);
  - `getVariableSSA(name)` and `lookupVariable`;
  - `pushLoopLabels(break, continue)` for loops;
  - `mangleName`, `registerImportMapping` and `resolveName`;
  - `registerClassFields`;
  - `getType(expr)`.
- **Script mode** (`options.isScript`, default `true`): if the program has no function named `entryPoint` (`main`), the generator wraps the top-level code in `define i32 @main()` and adds `ret i32 0`. `ModuleScheduler` turns it on only for the file given to the compiler when that is a `.js` file: a `.tsn` or `.ts` program with no `main` does not link.
- `resetSSA()` runs at the start of each program, and `emit` puts the outer value back when it ends. The SSA counter is a module-level global (`src/llvm-adapter/ssa.ts`): whatever brings another module in during a module's lowering must not move it, or the text depends on whether that module was compiled or came from the module cache (5.5 in `architecture.md`).

A variable a closure captures lives in a 16-byte cell on the heap. If the closure comes before the declaration, `later-storage.ts` makes the cell at the start of the block; where the variable may be read too early (`early-reach.ts`), byte 8 of the cell, or a global for a top-level variable, says whether the declaration has run. The flag that keeps this, and the check that reads it, are in `early-check.ts`.

### 9.6 `llvm-serialize` (`src/llvm-adapter/serializer/`)
`LLVMNodeRenderEngine` dispatches each node to a render plugin, one per node kind (`RetRenderPlugin`, `CallRenderPlugin`, …), which mostly extend `BaseInstructionRenderPlugin('<kind>')`. `renderType` maps `u8/u16/u32/u64` → `i8/i16/i32/i64` and `cstring` → `i8*`. It renders typed pointers (`i8*`), not opaque `ptr`. If you add a new instruction kind, add **both** the type in `llvm-ir-ast.ts` and a render plugin registered in `createInstructionRenderPlugins()` (`src/extensions/llvm.ts`).

### 9.7 Native output (`cli.ts`)
With `--arch x64` / `arm64` (or `-r`, for this machine) the CLI writes `out.ll`, plus one `.ll` per imported module named after its relative path with `/` replaced by `_`. It then runs `llc -filetype=obj -mtriple=<arch>-apple-macos|…-linux-gnu|…-linux-musl` and links with `clang` (or `musl-gcc`, Linux only) into `-o` (default `a.out`) **in the current directory**. With `--arch any` the triple is `wasm64-unknown-unknown`, `wasm-ld` links into `out.wasm`, there is no collector, and C functions are imports from `env`. Without `--arch` and `-r` only the `.ll` files are written.

### 9.8 Ownership (`src/compiler/llvm/plugins/ownership/`)
Part of the LLVM extension, because a garbage-collected target has no use for it. `owned` is a scope modifier; inside it `move`, `borrow`, `borrow readonly`, `clone` and `drop` are operators. Design and decisions: `OWNERSHIP_PLAN.md`. Example: `examples/ownership.tsn`.
- `analysis.ts` (phase `ownership`) checks moves and borrows, and only **marks** the AST: `ownershipDrop`, `ownershipUse`, `ownershipRelease`, `ownershipReleaseField`, `ownershipClone` (plus `ownershipGlue`), and `ownershipDestroy` on classes. `boundary.ts` keeps non-owned code out of owned code.
- `analysis.ts` is only the entry point. Before the functions are followed, `declarations.ts` reads the module, with `class-info.ts` (what is known of a class), `destructible.ts`, `followed-methods.ts`, `copy-class.ts` and `borrow-fields.ts`. The body of each function is then followed by the files of `analysis/`:
  - Start: `function-analysis.ts` builds the parts below for one function and runs them; `parameters.ts` says what its parameters and `this` hold.
  - State owners, each the only one to change its part: `current-state.ts` (moves and loans at the current point; `state.ts` has the data, and how two paths join), `flow.ts` (branches, loops, jumps, blocks), `locals.ts` (the names followed), `diagnostics.ts` (one error per node), `marks.ts` (what is written on the AST).
  - Questions, which evaluate nothing: `places.ts` (what an expression names), `callback-signatures.ts`, `return-sources.ts`, `declared-names.ts`; `messages.ts` has the parts of a message.
  - Rules: `uses.ts` (what a use of a local does), `lending.ts` (borrowing a place), `clones.ts`, `writes.ts`, `field-values.ts`, `reference-bindings.ts` and `value-bindings.ts` (giving a local a reference or a value), `argument-passing.ts`, `callback-check.ts`, `kept-outside.ts`, `unknown-receiver.ts`.
  - Evaluation, by kind of code: `statements.ts`, `element-loops.ts`, `returns.ts`, `assignments.ts`, `expressions.ts`, `members.ts`, `looks.ts` (only looked at), `values.ts` (value taken), `new-values.ts`, `choices.ts`, `references.ts`, `calls.ts`, `call-evaluation.ts`, `arguments.ts`. These files reach one another through the five methods of `Evaluation` (`evaluation.ts`), so none imports another in a circle.
- `drops.ts` turns the marks into IR from the emit plugins: `free`, or `C.__drop` / `C.__clone` written with the class. `context.dropScopes` holds what each scope releases; `return`, `break` and `continue` emit them.
- A release may be emitted for a local that was moved out: the move stores null, and `free` and `__drop` ignore null.
- Classes with `drop()` or owned fields have exactly one owner (anything else is an error). Other classes are not freed when they might be shared.
- One module is checked at a time, after reading the declarations of the modules it imports (`readDeclarations`): their owned classes and functions count as its own. Without `owned`, `copy` or borrow fields, here or imported, the pass does nothing. `Lend` callbacks and `OwnedMap` do not cross modules.
- `Lend<T>` (`ecmascript-base/lend.tsn`) is how other code holds owned values. It is trusted code known by name: `lend.ts` reads the names the generics rewrite gives its calls (`Lend$$run$T`, `Lend$T$$with$R`), `boundary.ts` enforces its rules, and `emitLendRelease` adds the destructor of `T` to `Lend$T.release`.
- C is reached through `owned native function f(…): T;` (stage 7g). Nothing checks the C side: a `borrow` parameter lends the object (C must not keep the pointer), a plain parameter gives it to C (no destructor runs), and a returned object is ours to destroy, so it must come from the C allocator `free` accepts.
- `OwnedMap<K, V>` (`ecmascript-base/owned-map.tsn`) is trusted in the same way (`owned-map.ts`): its methods are followed by name, and the backend writes the body of its `discard(value)`.
