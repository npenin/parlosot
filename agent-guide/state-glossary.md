# State of the code and glossary

> Open bugs from sections 13, 13a and 13b are also listed in `ROADMAP.md` (sections 1, 2 and 5). Remove an entry from both when it is fixed.

Part of the `compiler` agent guide. Start from `AGENTS.md` (the rules and commands); section numbers below are the ones used across the guide.

---

## 13. State of the code (history, superseded by 13a)

The 2026-11-12 snapshot (branch `move-narrowing-to-types`: 157 of 226 tests passing, many suites missing an `OperatorRegistry`,
getters/setters and object literals with methods not emitted) no longer describes the code. Current state: see 13a.
Still-open design items from then:

- narrowing on member chains, and invalidating narrowing on reassignment;
- the old lifetime and borrow phases are written but disabled (ownership was rewritten as `llvm/plugins/ownership/`, see `OWNERSHIP_PLAN.md`).

When you get a task, run `pnpm build`, then the relevant test file, and report the real pass/fail state; don't assume it.

---

## 13a. Self-hosting status (2026-12-09, branch `shapes`, commit `718ce95`)

- **Fixed point reached.** The natively built compiler (stage 1) compiles the whole compiler to 391 IR files. A compiler built from
  that IR (stage 2) compiles it again to **the same 391 files** (0 differences). Test suite (checked 2026-12-09, `pnpm build` 0 `error TS`): 1123 tests, 1117 pass, 0 fail, 6 todo (after the 2026-12-09 fixes in 13b).
- Driver: `tmp-selfhost-drv2/self.tsn` (untracked; arguments: input, output directory). Node equivalent: `node tmp-selfhost-drv2/self.mjs <input> <outDir>`.
  Stage 1: `node dist/cli.js tmp-selfhost-drv2/self.tsn -c compiler.config.json --arch arm64 -o <exe>`.
- **Stage 2 has no command.** It was linked by hand: the IR files in dependency order (Mach-O runs module initializers in link order:
  dependencies first, the root last), with the collector (`useCollectorAllocator`, `src/native/gc-shim.c`, `build/bdwgc-darwin-arm64/libgc.a`).
  Without the collector the process is killed; in another order it crashes at start. Neither is a compiler bug.
- **Cost:** stage 2 took about 30 minutes and 13.7 GB (built without optimization); stage 1 about 6 minutes. Not investigated.
- **Native output is not Node's output:** 306 of 391 files differ (2026-12-09: 2 of 392 now, see bug 8 below). Not all accounted for.
- Bugs this found, now fixed (each with a test in `src/test/selfhost/`): a parameter left out before `...rest` was never passed
  (`splice(0)` removed part of the list); a cast removed by typing broke a second inference pass; `?.` and `??` on a number or boolean
  that may be absent; fields declared ahead without a type; string `<` `>`; spread of a specialized `Array`; a function-local alias
  hiding an exported interface; the event loop installed when `async.tsn` was only read for a type.
- Still open, not in 13b: 
  `a?.b` on a number is boxed even when the source can never be absent; errors of a module imported only for types are not reported
  any more; `import.ts` inference turns load exceptions into warnings; `async` only at module top level;
  a named recursive function expression cannot be typed; typing runtime modules twice fails in `uint8array.tsn`; one compile once hung for hours (0% CPU, cause unknown). Since 2026-12-13 the
  test scripts stop a hang (see `AGENTS.md` section 2), so the next one will name its test.

---

## 13b. Open compiler bugs (LLVM backend, found 2026-12-07, not fixed)

Remove an entry when it is fixed, with a test.

1. A barrel (an `index` module that only re-exports: `export { x } from './m.js'`) still compiles and links the imported module, even when nothing it exports is used. (`import type`, or an
   import whose names are all type-only, no longer does.) A limitation until tree shaking is implemented.
2. Fixed (2026-12-10): after the `incremental-build` merge (`36a24eb`) the natively built compiler threw while compiling the compiler.
   Cause: calls on a shared `Map` reached through a ternary, a `Map | undefined`, or an alias (`type ModuleCounters = Map<string, number>`)
   skipped the boxing, so `nextInModule` repeated labels. Fixed in `ternary.ts` and LLVM `type-inference/call.ts`, tests in
   `shared-collection-receivers.test.ts`. The Node- and native-built compilers now write the same IR for all 396 files.
   It broke again with later commits and was restored (2026-12-11, 399 files identical): `Object.keys` / `entries` skip a name starting
   with `__` (`JSObject.isInternal`), so the compiler's own tables must not use such names (`tsn_process_argc`, `tsn_toNumber`; a Map's
   `__iterator` is set apart); the natively compiled compiler has no `BigInt`, `structuredClone` or `Number.isSafeInteger` of its own
   (`wrapInteger`, `exactIntegerText`, `cloneIR`); and what it compiles must type: a call of a `x is T` function narrows, an alias of an
   alias keeps its arguments across modules. **Whoever adds code to `src/` should run the native self-compile** (`tmp-selfhost-drv2`,
   `agent-guide/architecture.md`): the suite passes without it.
3. Classes through a re-export (`export { Node } from './b.js'`), and `import * as ns` then `new ns.Node()`, are not handled by the
   same-name renaming (`resolve-import/_qualify-classes.ts`); neither are exported functions reached that way.

Fixed on 2026-12-09, each with a test in `src/test/selfhost/`: `x?.replace(/re/, y)` with `x` absent (`optional-regex-replace`); `replace` /
`replaceAll` on a string held as `any` (`any-string-replace`); `sum += f('n' + i)` (`compound-assign-concat`); a boolean next to a number in an
array literal (`boolean-in-tuple-literal`); two modules exporting a function of the same name (`same-name-functions`; an exported function
has the symbol `<module file name>_<name>` for every top-level function in the LLVM target (not `main`, `native` functions or the runtime's); the JavaScript output keeps the source names).

Fixed on 2026-12-22 (`class-order-inference.test.ts`): members read as `any` because of the order of the classes in a runtime module. A name
used as a value before its declaration (`Owner.ask()`) makes inference type that class at once, bodies included (`_pending.ts`). A name used
as a type (`x as Cache`) does not: `getMember` looks it up in scope, then asks `declareFromAnyModule` for its declaration, then answers `any`,
which is meant for type parameters. `declareFromAnyModule` skipped the runtime modules, so it also skipped the module being inferred when that
was one. It now starts with that module (`moduleProgram`). That also stops a file from getting another module's declaration of a name
both declare (`type Walker` in `_generic-calls.ts` was read as the one of `ast-walker-plugin.ts`). `getMember` still answers `any` for a name nothing declares, now with a
warning (`unknown-member-warning.test.ts`).

## 14. Glossary

- **Phase**: one pass of the pipeline, identified by a `PhaseName`.
- **Plugin**: an object with `can_<phase>` and `<phase>` methods, and/or `can_walk` and `walk`.
- **Root / composer / walker**: the single plugin with `phaseRoot = <phase>`. It dispatches nodes to the other plugins and is passed to every handler for recursion.
- **Override registry**: plugins a root registers itself. They are checked before the loader's plugins.
- **Extension**: a named bundle of plugins, optionally with a phase list.
- **Operator**: a data declaration (function type plus parse metadata) stored in `OperatorRegistry`. It is not a class.
- **Mode**: the parser's current context (`expressions`, `statements`, `type`, …). Plugins gate on it.
- **Located**: a node with `loc: { start, end }` (`SourcePosition` = line, column, offset, source).
- **`statementKind` / `type`**: the discriminator on statements (`'if'`, `'program'`, …) and on expressions (`ExpressionType`: `'binary'`, `'call'`, `'member'`, `'param'` = identifier, `'const'` = literal, …).
- **NarrowType**: a type wrapper that carries narrowing facts for `true`/`false` outcomes.
- **Script mode**: top-level code is wrapped in a generated `main` function. From the CLI only the `.js` file given to the compiler runs this way; a `.tsn` or `.ts` program needs a `main`, or it does not link.
