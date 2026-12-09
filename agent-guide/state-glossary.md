# State of the code and glossary

Part of the `compiler` agent guide. Start from `AGENTS.md` (the rules and commands); section numbers below are the ones used across the guide.

---

## 13. State of the code on 2026-11-12 (branch `move-narrowing-to-types`)

- The working tree has many uncommitted changes, and there is new untracked work: `src/compiler/llvm/plugins/operators/`, `_implicit-casts.ts`, `number.operators.ts`, `uint8array.ts`, `as-operator-emit.ts`.
- **`pnpm build` is clean** (0 errors), and **`examples/hello-world.tsn` compiles, links and runs** (`node dist/cli.js examples/hello-world.tsn -r` prints `Hello world`). It goes through the real `ECMAScriptString` runtime, without the C-string lowering shortcut.
- The test run shows **157 passed, 69 failed of 226**. More tests run than before because files that used to crash at import now load. No test that passed before is failing now. The remaining failures were already there:
  - many suites (`precedence`, `power-operator`, `class`, `for-loop-enhanced`, string integration) build a `Parser`/`Compiler` without an `OperatorRegistry` or without calling `loader.initializeOptions`. This shows up as `Cannot read properties of undefined (reading 'initializeParser')`, or as operators never parsing. Fix the test setup, not the compiler;
  - the string integration tests still expect the removed `__ecmascript_string_literal` helper (literals are now built inline as `ECMAScriptString` objects);
  - `ecmascript-string-cstring.test` expects `calloc(i32, i32)`, while the cstring conversion calls `calloc(i64, i64)` (`size_t`). The libc table in `stdlib-handler.ts` still declares the `i32` version. The two must be reconciled;
  - `Invalid typed array length` in the string ECMA-262 tests; `context.enterMode is not a function` in forced-parser dispatch; delimited look-ahead; tagged templates; two native-class tests; dynamic-import resolution.
- Known backend limits found while doing this: class getters/setters (`get length()`) are not emitted, so runtime code reads fields directly; object literals with methods are not emitted (`Math` in `number.ts` is a class with static methods); `for…in` emission is still a placeholder.
- When you get a task, first run `pnpm build`, then the relevant test file. Report the current pass/fail state and don't assume it.
- Known open design items:
  - narrowing on member chains, and invalidating narrowing on reassignment;
  - `.tsn` is not tried by import resolution;
  - the old lifetime and borrow phases are written but disabled (ownership was rewritten as `llvm/plugins/ownership/`, see `OWNERSHIP_PLAN.md` for what it does not do yet);
  - the `web` target only serializes the LLVM module and calls `wat2wasm` on it; there is no real WAT generator.


---

## 13a. Self-hosting status (2026-12-09, branch `shapes`, commit `718ce95`)

- **Fixed point reached.** The natively built compiler (stage 1) compiles the whole compiler to 391 IR files. A compiler built from
  that IR (stage 2) compiles it again to **the same 391 files** (0 differences). Test suite: 1116 tests, 0 failures, 6 todo.
- Driver: `tmp-selfhost-drv2/self.tsn` (untracked; arguments: input, output directory). Node equivalent: `node tmp-selfhost-drv2/self.mjs <input> <outDir>`.
  Stage 1: `node dist/cli.js tmp-selfhost-drv2/self.tsn -c compiler.config.json --arch arm64 -o <exe>`.
- **Stage 2 has no command.** It was linked by hand: the IR files in dependency order (Mach-O runs module initializers in link order:
  dependencies first, the root last), with the collector (`useCollectorAllocator`, `src/native/gc-shim.c`, `build/bdwgc-darwin-arm64/libgc.a`).
  Without the collector the process is killed; in another order it crashes at start. Neither is a compiler bug.
- **Cost:** stage 2 took about 30 minutes and 13.7 GB (built without optimization); stage 1 about 6 minutes. Not investigated.
- **Native output is not Node's output:** 306 of 391 files differ. Known causes: numbering, and bug 8 below. Not all accounted for.
- Bugs this found, now fixed (each with a test in `src/test/selfhost/`): a parameter left out before `...rest` was never passed
  (`splice(0)` removed part of the list); a cast removed by typing broke a second inference pass; `?.` and `??` on a number or boolean
  that may be absent; fields declared ahead without a type; string `<` `>`; spread of a specialized `Array`; a function-local alias
  hiding an exported interface; the event loop installed when `async.tsn` was only read for a type.
- Still open, not in 13b: the **same name in two modules** for functions and classes (the user wants it fixed properly, not worked around);
  `a?.b` on a number is boxed even when the source can never be absent; errors of a module imported only for types are not reported
  any more; `import.ts` inference turns load exceptions into warnings; `async` only at module top level; `A.prototype` is unsupported;
  a named recursive function expression cannot be typed; typing runtime modules twice fails in `uint8array.tsn`; no timeout on a test: one compile hung for hours (0% CPU, cause unknown), run
  `node --test --test-timeout=300000` to be safe.

---

## 13b. Open compiler bugs (LLVM backend, found 2026-12-07, not fixed)

Remove an entry when it is fixed, with a test.

1. `x?.replace(/re/, y)` with `x` absent still calls the RegExp runtime: segfault. Workaround: test `x` first, in a typed `string` local
   (see `typeName` in `llvm/plugins/ownership/ast.ts`).
2. A string held as `any` has no `replace` method natively ("replace is not a function"). Workaround: a typed `string` local.
3. `sum += map.get('n' + i)!` in a loop does not compile ("Global indexers are not implemented"). Workaround: the key in a local.
4. A boolean in a tuple or pair literal is stored as a number: `const p: [number, boolean][] = [[2, true]]` prints `[ [ 2, 1 ] ]`, and
   `new Map<number, boolean>(p).get(2)` reads `false`. Workaround: `set` each entry.
6. Two modules cannot declare exported functions with the same name: "duplicate symbol" at link time. (Classes can: the first module
   to declare `Node` keeps the name, the next gets `Node__<file>`; see `resolve-import/_qualify-classes.ts`. Not handled: a class reached
   through a re-export, `export { Node } from './b.js'`, nor `import * as ns` then `new ns.Node()`.)
7. A barrel's `export … from` still compiles and links the imported module. (`import type`, or an import whose names are all type-only, no longer does.)
8. **The natively built compiler does not clone `Set<T>` / `Map<K, V>`**: its programs get the erased classes, while the Node-built
   compiler gives them clones (`Set$String`). Compare the two on a program that uses a typed collection.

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
- **Script mode**: top-level code is wrapped in a generated `main` function.
