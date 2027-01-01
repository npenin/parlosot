# Architecture: layout, phases, flow

Part of the `compiler` agent guide. Start from `AGENTS.md` (the rules and commands); section numbers below are the ones used across the guide.

---

## 3. Directory map (what lives where)

```
src/
  cli.ts                     CLI entry: args, presets, config, runs the pipeline, writes .ll, calls llc/clang
  index.ts                   Public exports + llvmSerialize(module, loader)
  language-service.ts        Parse-only service used by the VS Code server (diagnostics + semantic tokens)
  llvm.d.ts                  Global declarations of native types (i32, u32, u8, …) for source files

  pipeline/                  ★ The generic phase/plugin engine (read this first)
    types.ts                 PhaseName, PipelineContext, PipelineRunResult, PhaseSupport, PhaseHolder, extendWalker
    runner.ts                PipelineRunner (runs phases in order), augmentResults
    plugin-registry.ts       PluginRegistry: finds the plugin(s) that can handle a node
    context.ts               DefaultPipelineContext, DefaultPipelineContextWithScope (scopes/variables)

  shared/
    extension-loader.ts      ExtensionLoader: registers plugins by phase, loads extensions from config/CLI
    extensions.ts            Extension metadata, Located/LocatedASTNode, CompilerExtension union
    operator-registry.ts     ★ OperatorRegistry + operatorPlugin(...)
    parser-plugin.ts         ParserPlugin / PostfixPlugin / CachedParserPlugin interfaces
    SemanticContext.ts       Context with getType/setType (WeakMap) used by type phases
    compile-to-llvm.ts       Helper used by tests: compiler.compile(...) + serialize
    import-cycle-tool.ts     buildImportGraph / renderImportTree (for --import-tree)
    (others)                 Small interfaces, some legacy

  parser/                    ★ Pratt parser
    parser.ts                StringCursor, ParseContext (mode stack), Parser (root of 'parse' phase)
    plugins/                 Expression-level parser plugins (number, identifier, infix, prefix, delimited, …)
    plugins/type/            Plugins for type positions (named types, generics, unions `|`, intersections `&`)
    plugins/type-definition/ Plugins for 'type-definition' mode
    expressions/             AST expression classes (BinaryExpression, CallExpression, …) + ExpressionType enum
    statements/index.ts      AST statement interfaces (IfStatement, FunctionDeclaration, ClassDeclaration, …)
    helpers/token.ts         Token class (keyword/symbol matching with a "follow" regex)
    helpers/block-plugin.ts  Base classes for `{ … }` blocks and delimited/string expressions
    types.ts                 SourcePosition/SourceSpan, Scope, VariableInfo, OwnershipState

  compiler/
    compiler.ts              Compiler class: builds options + computes the phase order; compile(source)
    types.ts                 CompilationTarget enum, CompilationOptions
    plugins/statements/      Statement parser plugins (if, while, for, function, class, import, export, …)
    plugins/ecmascript/      TS/ES-specific parser plugins (lambda, interface, type alias, comments, typeof…)
    plugins/ecmascript-base/ ★ Operator declaration arrays (number, boolean, u32, u8, i1, string) AND
                             the runtime source modules string.ts / uint8array.ts / number.ts
    plugins/serialize/       narrowKeyOf(expr): turns `x`, `x.y` into a key string for narrowing
    plugins/operators/*._ts  DEAD legacy operator classes (ignore)
    semantic/
      plugins/type-inference.ts         Root of the 'inferType' phase (TypeInferenceAnalyzer)
      plugins/type-inference/_types.ts  ★ The Type<Kind> union, Operator types, BuiltInTypes
      plugins/type-inference/_type-match.ts ★ Type algebra: typesEqual, isAssignableTo, findOverload, specialize*
      plugins/type-inference/_narrowing.ts  Narrowing helpers + comparison operators (===, !==, <, …)
      plugins/type-inference/_implicit-casts.ts  Inserts `<>` cast nodes
      plugins/type-inference/*.ts       One plugin per node kind (binary, call, member, class, if, …)
      plugins/resolve-import/root.ts    Root of 'resolveImport' phase; multi-file compilation
      plugins/resolve-import/_qualify-classes.ts  gives each class a name of its own in the compilation (two modules may declare `Node`)
      plugins/{expressions,parser,statements,operators}/  Generic "walker" plugins (traversal)
      ownership.ts, walkers/            Old ownership/lifetime/borrow analyzers: DEAD, see llvm/plugins/ownership/
    llvm/
      codeGenerator.ts       Root of 'emit' phase (LLVMCodeGenerator)
      codeGenContext.ts      LLVMCodeGenContext: SSA, labels, blocks, variables, name mangling
      lowering.ts            Root of 'llvm-lower' phase + lowering plugins
      emit-plugin.ts         LLVMEmitPlugin base class
      plugins/ownership/     `owned` code: modifier and operators (index), checks (analysis, `analysis/`, boundary), drops (llvm-backend.md 9.8)
      plugins/type-inference.ts + type-inference/  Root of 'llvmInferType' (semantic Type -> LLVM type)
      plugins/stdlib-usage.ts, string-usage.ts      Roots of 'llvm-stdlib-usage' / 'llvm-string-usage'
      plugins/stdlib-handler.ts   StandardLibraries table (std:libc, node:fs, …)
      plugins/{parser,expressions,statements,operators}/  Emit plugins (AST -> LLVM IR objects)

  llvm-adapter/
    llvm-ir-ast.ts           ★ LLVM IR as plain TS objects (LLVMIRModule, LLVMIRInstruction, LLVMIRType, …)
    ssa.ts                   Global SSA counter (nextSSA/resetSSA)
    serializer/              'llvm-serialize' phase: one render plugin per instruction kind -> text
    ir.ts                    Old string-based IR builder (legacy)

  extensions/                ★ Extension bundles (lists of plugin instances)
    base.ts, math.ts, logic.ts, core-statements.ts, typescript.ts, llvm.ts,
                             javascript.ts, decorators.ts, wasm-interop.ts, native-class.ts (empty shim), presets.ts
    rust/                    A subset of Rust with its own phases, byte-identical to rustc's debug builds (RUST_PLAN.md)

  stdlib/*.d.ts              Type declarations for libc and number brands
  test/                      node:test suites (+ test/turtle/: a toy "turtle graphics" DSL built from plugins)

vscode/extension, vscode/server   VS Code client + language server (uses language-service.ts)
examples/                          Sample .tsn programs (+ multi-file math/matrix/main example)
extensions/                        Example external extension, loaded with -e (int-divide.js: an operator; int-divide.tsn uses it)
docs/                              Older design docs (partly stale)
```


---

## 4. The core idea: phases and duck-typed plugins

### 4.1 Phases
A compile is a sequence of **phases**. Phase names are listed in `PhaseName` (`src/pipeline/types.ts`):

```
parse | resolveImport | inferType | llvm-lower | llvm-stdlib-usage | llvm-string-usage |
ownership | before-target | lifetime | borrow-checker | llvmInferType | emit | llvm-serialize | serialize | walk
```

`walk` is not a real phase. It is the name of the **generic traversal** that every phase can fall back on (see 4.3).

### 4.2 A plugin is any object with two methods named after a phase
For phase `X`, a plugin has:

```ts
can_X(node, context, root, previous?, minPrecedence?): boolean   // "can I handle this node?"
X(node, context, root, previous?, minPrecedence?): PipelineRunResult<Output>   // "handle it"
```

Examples: `can_parse` / `parse`, `can_inferType` / `inferType`, `can_emit` / `emit`, `'can_llvm-lower'` / `'llvm-lower'`. Names with a dash must be written as string keys.

`ExtensionLoader.registerPlugin` (`src/shared/extensions/extension-loader.ts`) walks the plugin's prototype chain, finds every method that starts with `can_`, and files the plugin under each such phase. A single object can therefore join several phases. Parser plugins usually also implement `can_walk` / `walk`.

The `root` argument (also called `composer` or `walker` in the code) is the phase's root plugin. **Recurse into children by calling `root.<phase>(child, context, root)`**, or `root.walk(child, context, root)`. Never call a child plugin directly.

### 4.3 Root plugins, `PhaseHolder`, and dispatch order
- Each phase needs exactly **one root plugin**: an object with `readonly phaseRoot = '<phase>'`. `PipelineRunner` calls `root.createContext?.(...)`, then `root.initialize(loader)`, then `root[phase](artifact, ctx, root)`, then `root.finalize?.(ctx)`.
- Most roots extend **`PhaseHolder`** (`src/pipeline/types.ts`). `PhaseHolder.walk(node, …)`:
  1. tries `pluginOverrideRegistry` first (plugins the root registers itself in `firstTimeInitialize`);
  2. otherwise tries `pluginRegistry` (every plugin the loader has for this phase, **plus every `walk` plugin**);
  3. calls the matched plugin's `<phase>` method if it has one, otherwise its generic `walk`.
- `PluginRegistry.walker` (`src/pipeline/plugin-registry.ts`) decides what happens when several plugins match. The one with the highest numeric **`precedence`** property wins. If there is still a tie, a plugin with a phase-specific `can_<phase>` beats a plugin that only has `can_walk`. Anything else is reported as the error **"Multiple plugins matched"**. If nothing matches you get "No plugin handled …".

> Because `walk` plugins join every phase as fallbacks, a node kind with no dedicated plugin for a phase is still traversed through its generic `walk`. That is how, for example, the `resolveImport` phase reaches nested calls.

### 4.4 `extendWalker` helper (the usual way to write a phase plugin)
```ts
export class MyPlugin extends extendWalker('inferType',
    (node): node is Located & IfStatement => 'statementKind' in node && node.statementKind === 'if',  // can_inferType
    function (node, context, root) { /* … */ return context; },                                     // inferType
    { precedence: 0 } /* optional extra prototype props */) {}
```
`extendWalker(phase, can, run, proto?)` returns a constructor whose prototype holds `can_<phase>` and `<phase>`.

### 4.5 Results and errors (`PipelineRunResult` / `PipelineContext`)
Every handler returns a `PipelineRunResult<T>`:

```ts
{ success, canContinue, output?, diagnostics: PipelineDiagnostic[], executedPhases }
```

The context object is itself a result. Its main methods are:
- `context.pass(output)` → success carrying an output.
- `context.reportRecoverableError(msg, span?)` → sets `success = false` but compilation goes on. Use it for user errors.
- `context.reportUnrecoverableError(msg, span?)` → also sets `canContinue = false`.
- `reportWarning`, and `…WithCode(code, msg, span)` variants of all three.
- `augmentResults(target, other)` (`src/pipeline/runner.ts`) merges success flags and diagnostics. **Always `augmentResults(context, childResult)`** after recursing, or child errors are lost.
- `context.executedPhases.<phase>` gives you the context left by an earlier phase. For example, emit reads types from `executedPhases.llvmInferType`.

Return `context` (not `context.pass(x)`) when a handler has nothing new to output. The runner then keeps the previous artifact.


---

## 5. End-to-end flow (what happens when you run the CLI)

```
cli.ts main()
 ├─ parseArgs; auto-detect ./compiler.config.json
 ├─ runPipeline():
 │   ├─ loader = new ExtensionLoader()
 │   ├─ loadExtensionPreset(preset)           (none by default; full → Base, Math, Logic, CoreStatements, TypeScript, + LLVM)
 │   ├─ loader.loadFromConfig / loadFromCLI   (dynamic import of extension modules)
 │   ├─ compiler = new Compiler({...loader.options, ...options})   → computes options.phases (see 5.1)
 │   ├─ parser = new Parser(compiler.options); loader.registerPlugin(parser)   → Parser is the 'parse' root
 │   ├─ loader.initializeOptions(options)     → every operatorPlugin registers its operators into options.operators
 │   └─ result = ImportResolverAnalyzer.importModule(absPath, options)   → runs PipelineRunner on the file
 ├─ llvmSerialize(result.output.ir, loader)   → LLVM IR text (the 'llvm-serialize' phase, run separately)
 └─ write out.ll (+ one .ll per imported module); for x64/arm64/-r: llc → .o, clang/musl-gcc → executable
```

### 5.1 How the phase order is computed (`src/compiler/compiler.ts` constructor)
- Each extension may declare `phases: [{ name, enabled }]`. The constructor builds a dependency graph from the order inside each extension's list, topologically sorts it, always puts `parse` first and `emit` last, and inserts `resolveImport` before `inferType` if it is missing.
- If no extension declares phases, the fallback is `['parse','inferType','emit']`.
- The LLVM extension (`src/extensions/llvm.ts`) declares this order. Disabled phases are dropped:

  **`parse → resolveImport → inferType → ownership → before-target → llvm-lower → llvm-stdlib-usage → llvm-string-usage → llvmInferType → emit`**

  `lifetime` and `borrow-checker` are declared but `enabled: false`. `before-target` is an anchor between analyses and the backend, with nothing of its own.
- `llvm-serialize` is **not** part of this list. `llvmSerialize()` in `src/index.ts` (or `compileToLLVM` in tests) calls it afterwards.

### 5.2 Root plugin for each phase
| Phase | Root class | File | Registered by |
|---|---|---|---|
| parse | `Parser` | `src/parser/parser.ts` | `cli.ts` / tests (`loader.registerPlugin(parser)`) |
| resolveImport | `ImportResolverAnalyzer` | `src/compiler/semantic/plugins/resolve-import/root.ts` | TypeScriptExtension |
| inferType | `TypeInferenceAnalyzer` (semantic) | `src/compiler/semantic/plugins/type-inference.ts` | TypeScriptExtension |
| ownership | `OwnershipPhaseRoot` | `src/compiler/llvm/plugins/ownership/index.ts` | LLVM extension |
| llvm-lower | `LLVMLoweringAnalyzer` | `src/compiler/llvm/lowering.ts` | LLVM extension |
| llvm-stdlib-usage | `LLVMStdlibUsageAnalyzer` | `src/compiler/llvm/plugins/stdlib-usage.ts` | LLVM extension |
| llvm-string-usage | `LLVMStringUsageAnalyzer` | `src/compiler/llvm/plugins/string-usage.ts` | LLVM extension |
| llvmInferType | `TypeInferenceAnalyzer` (LLVM) | `src/compiler/llvm/plugins/type-inference.ts` | LLVM extension |
| emit | `LLVMCodeGenerator` | `src/compiler/llvm/codeGenerator.ts` | LLVM extension |
| llvm-serialize | `LLVMNodeRenderEngine` | `src/llvm-adapter/serializer/core-renderer.ts` | LLVM extension |

⚠️ **Two different classes are both named `TypeInferenceAnalyzer`.** One is the semantic `inferType` root and the other is the LLVM `llvmInferType` root. Check the import path before you use either.

### 5.3 Multi-file compilation (`resolveImport`)
- `options.compiledModules` is a `Map<absolutePath, PipelineRunResult<CompiledModuleInfo>>`. `CompiledModuleInfo` is `{ program, exports, imports, ir?, lastPhase? }`. It is shared by every module, and the parser stores the parsed `program` in it.
- `ImportResolverAnalyzer.resolveImport` does the following:
  1. collects imports from `import` declarations, `export … from`, `import('x')` calls and module-qualified `typeRef`s;
  2. brings each imported module **up to and including `resolveImport`** (`ModuleScheduler.advance`).
- The later phases are run on demand by **`ModuleScheduler`** (`src/compiler/module-scheduler.ts`), which owns the module table. Nothing is sorted beforehand: a phase declares in its extension's `phases` what the runtime (non-type-only) imports of a module must have reached before it runs on that module (`imports: 'last'` on `inferType` for LLVM, on `emit` for JavaScript), and the scheduler advances them first.
- **Import cycles are allowed.** A module whose pipeline is already running is skipped, not waited for and not started again, so inside a cycle a module may see only the declarations of another one. `--import-tree` still reports cycles (exit code 1).
- `importModule(path, options)` brings a module to the last phase; it returns the record of the table if that is already done. Pseudo-modules listed in `StandardLibraries` (`std:libc`, `node:fs`, …) get a synthesized program made of exported function declarations.
- At the start of `inferType`, imported names are registered as variables whose type is `{ kind:'typeRef', modulePath, name }`. They are resolved later through `context.modules.get(path).output.exports[name]`.
- Exports are recorded when an `exported` variable is registered (`registerVariable` in the semantic `createContext`).
- ⚠️ **Path resolution** (`resolveImportPath`): a relative path loses its `.js`, then the extensions **`.tsn`, `.ts`, `.js`, `.lang`** are tried in that order, then `<path>-<platform>.tsn` (`io-darwin.tsn`); otherwise it falls back to `.ts`. So `./math` and `./math.js` both find `math.tsn`, and a `.tsn` file wins over a `.ts` file of the same name.
- Emit-time **name mangling**: `LLVMCodeGenContext.mangleName(name, source)` builds `<source path with non-word chars → '_'>_<name>`. `ImportDeclarationEmitPlugin` registers `local → mangled` mappings, and `resolveName()` applies them. Names from the standard library are never mangled.

### 5.4 Several programs in one process (`CompileSession`, `cli --batch`)
- `CompileSession` (`src/compiler/compile-session.ts`) compiles many programs against one copy of the modules they share (the runtime, `isRuntimeSource`). The shared modules live in a module table of their own; each program gets a new table that **adopts** a shared record the first time it asks for it (`ModuleScheduler.adoptFrom`), together with every module that record's own compile loaded (the scheduler records those loads per module).
- A shareable module no program needed yet is compiled by the program that needs it, then compiled again into the shared table before the next program, **in the order that program loaded them**. A module's IR can depend on the modules compiled before it (an imported generic method declared from a class not yet emitted lowers `T` through by-name registries), so the order matters; in this order the output is byte-identical to a process of its own (checked on all conformance cases).
- **Global state** that lives outside module tables (the class registry, specialization caches, foreign functions, ...) is registered with `registerCompilationState` (`src/pipeline/compilation-state.ts`) and put back before each program. A new module-level `Map`/`Set`/`let` that inference or emit fills must be registered too, or programs of a batch see each other's entries.
- **Numbering inside a module** (labels, `$d`/`$f`/`$p` temporaries, initializer priorities) goes through `nextInModule(name)` (`src/pipeline/module-counters.ts`): each module counts from zero, whatever was compiled before. Do not add a global counter that ends up in emitted names.
- `cli --batch <file>`: one JSON array of arguments per line (`source`, `-o`, `--arch`, `--log <file>`, ...); prints one `psot-batch {...}` line per program. The CLI also adopts the shared modules that define a symbol a program declares (`BatchState.completeLinks`), copies a shared module's IR before `boxSignatures` would change it, and serializes shared modules once. `pnpm conformance` builds its cases this way (`PSOT_CONFORMANCE_BATCH=0`: one CLI per case).

### 5.5 The code of the runtime modules, kept across builds (`build/module-cache`)
- `ModuleScheduler.registerModuleCache(cache)` (a `ModuleCache`): for a module the cache `handles`, the phases after `resumesAfter` (for the CLI: everything after `inferType`, i.e. ownership .. emit) come from the cache when it holds the module's key. The front end always runs: the program's own modules need the runtime's types and AST.
- What the late phases did besides their output is kept and done again on a hit (`ModuleEffects`): the modules they loaded, the module's `imports` after them, and what they added to **persistent state** (`registerPersistentState` in `compilation-state.ts`; today only the foreign functions, the one registry emit writes). A new registry that a late phase writes and another module reads must be registered as persistent, or a cache hit loses it.
- The CLI's cache (`src/shared/module-cache.ts`, `DiskModuleCache`) keys an entry on the compiler (every `dist/**/*.js` by size and date), the configuration and extensions, and the **runtime modules loaded so far, in order, with their source hashes** (see 5.4 for why order counts). The program's own modules are not in the key: the runtime compiles the same whatever the program (checked on all conformance cases). A module must also compile the same whether the modules it loads are compiled or taken from the cache (a killed build leaves any part of it): `module-cache.test.ts` removes each entry in turn. `PSOT_VERIFY_MODULE_CACHE=1` compiles everything anyway and fails when an entry differs; `PSOT_MODULE_CACHE_DIR` moves the cache; `--no-cache` turns it (and the object cache) off.
- An entry also keeps the module's `.ll` text: the CLI writes it as is unless `boxSignatures` changes the module (`boxesRuntimeModule`), and the object cache then finds its `.o`.
