# Plan: compile the compiler with itself (to LLVM)

> The open tasks of this plan are tracked in `ROADMAP.md` (sections 1, 4 and 5). Its ladder and "NEXT" list below are out of date: the fixed point was reached on 2026-12-09.

Branch: `self-host-llvm` (from `move-narrowing-to-types`). Written 2026-11-12, trimmed 2026-11-16, cleaned up 2026-11-27.

**This file holds only what is pending.** Finished work, with the how and why, is in `SELF_HOST_DONE.md`
(the old progress log, verbatim; the milestones 1-7 and the rung 9/10 status notes are at its end). When an item here is fixed: delete it here, add a dated entry there.

## Scope
Full self-host = a JS-ish runtime in LLVM. Done as a ladder; each rung = one small compiled program + one test.

## Ladder status
- 0 baseline, 1 `number`, 2 core values, 3 arrays/Map/Set, 4 native classes, 5 closures, 6 objects/interfaces/destructuring,
  7 exceptions, 8 host IO shims (`node:path`, `node:fs`, `node:process`): DONE.
- 9 compile compiler modules: the parser graph and the extension graph compile, link and run natively (milestones 1-7 in the done log).
- 10 stage-2 bootstrap: IN PROGRESS. As of 2026-12-02 the natively compiled compiler compiles the whole compiler (406 modules, `tmp-selfhost-drv2/full.tsn`) in about an hour
  with the collector, and 381 of the 406 IR files equal Node's once the counters that depend on compile order are normalised (`python3 tmp-selfhost-drv2/compare.py <node-dir> <native-dir>`).
  Left: the remaining differing files (typing a call's result more loosely or tightly than Node: `Map.get`, `readIdentifier`), then link the IR the native compiler wrote
  for the driver into a stage 2 (`TSN_IR_OVERRIDE=<dir> node dist/cli-stage2.js ...`, a local patch of the built CLI that is not in the repository), run it, and compare stage 2 and stage 3.

## Per-rung rule
Add a failing probe in `src/test/selfhost/`, fix the compiler, keep all tests green, `pnpm build` with zero `error TS`.
Design rule: the core knows no runtime types; behavior = config + dialect (`.tsn`) classes (rule 13 of `AGENTS.md`).
Before each commit: `pnpm build` (zero `error TS`), `pnpm test`; end commit messages with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Direction (user decisions)
- The compiler must still self-compile. No V8/Bun/QuickJS, no AssemblyScript replacement. REUSE existing classes/libraries instead of re-inventing them.
- Order: (1) clear walls by source edits / small compiler fixes; (2) a generic extern-library mechanism: PCRE2 behind `regexp.tsn`, libc / Ryu for number formatting;
  (3) generics audit (native generics PARTIAL, see below); (4) maybe reuse AssemblyScript collections.
- Only NON-native (plain) classes get prototype-style bases.
- Do not delete root build artifacts (`out.ll`, `*.o`, `a.out`, `src_*.ll`): AGENTS.md rule 12.
- The runtime (`Proxy`, dynamic calls, async core) is pulled in ONLY by the `typescript` extension (`compiler/typescript`), never by the core.

## NEXT (in order)
1. DONE 2026-11-30 (`parseProgram` on `hello-world.tsn` read from a file, driver `tmp-selfhost-drv2/hello.tsn`).
2. DONE 2026-11-30: the natively compiled compiler runs every phase through `emit` on `hello-world.tsn` and its runtime modules and reports `compiled` (driver `tmp-selfhost-drv2/full.tsn`,
   `N=full sh tmp-selfhost-drv2/err.sh`; `sh tmp-selfhost-drv2/dbg.sh` also runs it in lldb; Node twin `full.mjs`; `tm.tsn` is a 90 s driver for the type-matching modules).
   DONE 2026-11-30: the native compiler serializes its result and all five `.ll` files (hello-world and the four runtime modules) are byte-identical to what the Node driver writes
   (`tmp-selfhost-drv2/{node,native}-ir/`). NOW: the native binary is slow (about a minute for hello-world, `--no-gc`, no `-O`). It crashed intermittently before the
   last fix; eight runs in a row finished after it (not proven fixed). Then: build it with the collector, drive it through the CLI path, and have it compile itself.
   Run the semantic phases natively (inference, then llvm). Expect new walls in indexed access on boxed `any` (a general `Value.indexAt`: tag 8 array -> element box, tag 3 string -> charAt, object -> property by key; `member-emit.ts` ~371).
3. Extern-library mechanism (PCRE2, Ryu), generics audit.

## Driver and debugging recipes
- Host compile of a driver graph: `sh tmp-selfhost-drv2/err.sh` (builds, compiles `hello.tsn` with `--no-gc`, prints the first errors and the bad IR). GC builds need `vendor/bdwgc`. Run in the background (wait on its pid). Drivers sit inside the repo so relative imports resolve; they are untracked.
- Run with `lldb -b -o run ./drv` (stdout is buffered). Fresh per-module IR is `tmp-selfhost-drv2/.._src_*.ll` after a `-t x64` run (the `src_*.ll` beside them are stale).
- Native crashes are mostly box-versus-raw slot mismatches: look at what the WRITER knew (object literal contextual type, `pass<T>` through an interface) before the reader. lldb batch scripts + `image lookup -a` on the frame-pointer chain.
- Read `PipelineRunResult.output` through `const holder: any = result; holder.output as X` (a typed read is a raw slot, the field holds a tagged box).
- `rm -rf dist tsconfig.tsbuildinfo` before trusting a probe after hand-patching `dist` (`tsc` is incremental; leftover `console.error` in `dist` breaks tests that grep output). Failures of an imported function are usually cascades: fix roots first (a module with its own error exports nothing).
- Value-import cycles: use an SCC script over non-`import type` imports (`--import-tree` over-reports).

## Pending: known gaps found by the probes (worked around in the compiler's source, not fixed)
- Found 2026-11-30, silent miscompiles: reading a method through an interface-typed value does not find a class field (`plugin-registry` `phaseRoot`); a narrowing by `instanceof` stays on the
  variable afterwards (`parseProgram`); `Array.isArray` is static (true for a missing array); a computed key in a spread literal; `Number(x)`, `findLast`, `at` on some arrays.
- Silent miscompiles found with `resolveImport`: a computed read `o[key]` on an `any` compiles to pointer arithmetic (llc rejects it); `for..of` over an `unknown` cast to `unknown[]`
  does not look at how the array stores its elements (index an `any` instead); a field typed `string` reads whatever object is stored (only `===` / `!==` check it).
- Indexed-access types (`ParseContext['tokens']` written before the class, `FunctionType<any>['parameters']`) are not resolved natively: array methods are then looked up as on an `any` (worked around with named types).
- `new Set([x])` / `new Map([[k, v]])` (no iterable constructor argument); iterator helpers (`.values().map(...)` on Map/Set, `Object.entries(...).map`).
- `typeof x === 'function'` on an `any` value (`typeof` is static: no run-time tags).
- ~~A TypeScript `this:` parameter on a function expression is compiled as a real parameter, shifting every argument (silent).~~ Fixed 2026-12-13: the signature parser drops it.
  Still open: `this` is not typed or bound by the annotation; in a `function` inside a class method it is the method's `this`, like in an arrow (silent).
- The native `RegExp` has no backreferences: `\\1` silently matches the digit (`NATIVE_DIRECTIVE` rewritten without one).
- A string held as `any` has no `replace` / `replaceAll` (runtime `AnyMembers.onString` throws).
- In typed storage `null` and `undefined` are the same empty pointer, so `x === null` is true for a missing value (it made every class without a base skip inference).
- ~~`puts(c ? 'literal' : text)` (and a nested ternary with `??`) passes the string object itself to `puts`.~~ 2026-12-13: did not reproduce on native arm64, tests in `src/test/selfhost/string-ternary.test.ts`; the self-hosted build, x64 and wasm were not re-checked.
- `new Map(pairs)` without type arguments, with the pairs written `as const`, still compares string keys by pointer.
- FIXED 2026-12-13: a string-keyed `Map` / `Set` asked for a number (`string | number` key) read it as a string and crashed. `get` / `has` / `delete` now find nothing, and an integer passed where the key type of the call is `number` or `string` goes in as a number (`numberForSlot`; a `Map<number, ..>` asked with an `i32` used to miss).
  Still open: `add` / `set` with a number on a non-empty string-keyed collection crashes.
- Callbacks returning a non-boolean where a boolean is wanted are coerced only for arrows typed by their callee (`p => p.name`); a named function or an arrow with every parameter annotated is not.
- A `new Map()` nested in a literal typed by an unimported interface may get no key type (compiler property maps now spell `<PropertyKey, any>`).
- FIXED 2026-12-13: `export const n = 8` imported inside an import cycle was read as a double while the module stores an integer. The declaration pass (`_declare.ts`) now gives a `const` its literal type, as the inference does.
- Inside an import cycle, an unannotated `export const` with a boolean, negative or computed initializer (`true`, `-4`, `2 + 3`) is reported as "does not export"; annotate its type.
- FIXED 2026-12-14: `-r` with an absolute `-o` path ran `.//abs/path` and failed with exit 127 (`src/test/cli-run.test.ts`).
  Still open: a native build whose `-o` path has a space fails at link (unquoted paths in the toolchain commands of `cli.ts`).
- Destructuring defaults (`{x = 1}`) and a call spread into non-rest parameters (rest parameters are handled since 2026-11-30).
- `X ?? []` on arrays of a generic reads `never` (cast workaround in `_type-match.ts`; other `?? []` sites may hit it).
- Indexed access on a boxed `any` / `class.Value` ("Indexed access is not supported on class.Value"): needs `Value.indexAt`.
- Exported module-level names share ONE symbol namespace (link errors on duplicates; per-module mangling to do). Fixed 2026-12-13: `export { f }` exports `f`, and `export const f = (..) => ..` is callable from another module (`src/test/export-forms.test.ts`). Still open: an exported arrow `const` seen through a re-export crashes, and `export { g as h }` / `export default g` cannot be imported. 2026-12-14: re-exported arrows, `export { g as h }` and `export default f` / `export default function f` are importable; still open: renamed or default classes, `export default <expression>`, and exported variables sharing one symbol namespace.
- A class is not a value in the dialect (`instanceof` search used instead).
- `class` METHOD: `if (p !== undefined && p > 5) return ..;` with an optional `p` fails in emit ("void vs i32"); worked around in `member-plugin.ts`.
- `depth = 0` then `depth > 4` in a function without annotation: 'Unable to determine result type for >' (annotate `depth: number = 0`).
- ~~`cond ? 'none' : this.esc` with `esc: string | undefined` prints garbage (ternary of a string and a `string | undefined`).~~ 2026-12-13: did not reproduce on native arm64, tests in `src/test/selfhost/string-ternary.test.ts`; the self-hosted build, x64 and wasm were not re-checked.
- `switch` on a double fails in LLVM; no switch-based narrowing; template literals lower to `ECMAScriptString.concat`.
- Runtime `any` gaps: an array literal passed straight to an `any[]` parameter does not box its elements; `Tables[name]` with `name: keyof typeof Tables` crashes at run time (worked around in `getStandardLibrary`, test `record-from-table.test.ts`); `if (typeof o.name === 'string')` on `o: { name?: unknown }` declares `JSObject.get` twice in emit (clang error).
- Older probe walls not re-verified since the parser probe passed (re-check before trusting): `pipeline/plugin-registry.ts` for-of over `Iterable<..> | undefined` (arrays, Sets, Maps, generators share no runtime tag: design decision), `shared/extension-loader.ts:110` async `fs.readFile`, `core-renderer.ts:35` spread of an optional iterator, `import-cycle-tool.ts:60`, `compiler/plugins/ecmascript/llvm.ts:80` ('new' property), `runtime-declare.ts:20`, `delete` as an expression value, anonymous objects have no `constructor`.
- Not yet tested: real `extendWalker` plugin users natively; the base function's constructor body does not run on `new`.
- Native generics PARTIAL: `_monomorphize.ts` clones a same-module, non-exported `native class Box<T>` per explicit type-argument list. Not done: `new Box(5)` without explicit args, exported/imported templates (stay erased), generic methods/functions, plain (non-native) generic classes.

- A regexp cache inside `regexp.tsn`: a class there named `RegExp` in a type position resolves to the built-in one; a module-level array of a class declared in the same file reads
  its elements as `Value` until cast.
- ~~`puts` of a nested conditional's result prints garbage.~~ 2026-12-13: did not reproduce on native arm64, tests in `src/test/selfhost/string-ternary.test.ts`; the self-hosted build, x64 and wasm were not re-checked.
- Speed: after the 2026-12-01 fixes the native parse of the whole compiler is still far slower than Node's; the remaining time is the collector and `RegExp.run`
  (whitespace and comments are skipped again on every parser backtrack).

- Out of range, an array of numbers or booleans still reads whatever sits past the elements (reference elements read `undefined` since 2026-12-01).
  The runtime's own modules are not checked.

## Pending: ECMAScript runtime
- Dynamic calls are handled by the runtime (`emitDynamicCall`), `Proxy` / `Reflect` exist (see done log). Not done: `Proxy` `apply` / `construct` (needs callable exotic objects), `for..in` on plain objects, `getOwnPropertyDescriptor` / `defineProperty` / `getPrototypeOf` / `setPrototypeOf` / `isExtensible` / `preventExtensions` traps, `Proxy.revocable`, symbol keys, typed (non-`unknown`) records behind a proxy. Values cross proxy hooks as tagged boxes: a typed record `{[k: string]: string}` reads a box as a raw slot; `Record<string, unknown>` loses its type arguments before emit (spell it `{ [key: string]: unknown }`).
- Async core (needed later for file parsing and performance: async `node:fs/promises`, parallel parse): design before the loader wall (`extension-loader.ts` `fs.readFile`).
- Library gaps: `Symbol`, `Buffer`, `Object.keys` on class instances, process APIs (`env`, `platform`, `stdout.write`: add to `hostGlobals`), `readdirSync/statSync/mkdirSync` (`Module fs does not export stat`), `URL`, `matchAll`, float parse in `Number(x)`, a real `JSON` (placeholder returns `"<json>"`), `Object.entries` typing on class instances.

5. Progress is measured by `src/test/conformance/` (`pnpm build && pnpm conformance`): one small program per feature, compared with Node.
   Failing cases carry `known` in `cases.ts`; delete it when you fix one. Add a case before working on a new feature.

## Pending: language / backend gaps

- A function value declared `(context, ...args)` but implemented with fixed parameters receives the operands packed into one array, whether the caller spreads or not (worked
  around by calling the `parse` hooks through `parser/plugins/parse-hooks.ts`). Other rest-declared phase hooks may have the same problem.
- `Exclude<..>` / `Extract<..>` as a return type is not a string natively: lowering drops the alias's arguments (a function returning `Exclude<'a' | 'b', 'b'>` comes out `void`, an
  arrow returns a `JSObject` signature), and the checker's own `Exclude` over string literals gives `never`. The fix belongs in the type checker. Worked around in `irKind`.
- An instance method of a class imported into a runtime module is declared without `this`, so its arguments are checked against shifted parameters (worked around with the static
  `JSObject.define`).
- Boxed values (decided and done for objects): `Value` is NaN-boxed (offset variant, layout in `value.tsn`) and every `JSObject` property slot holds one.
  STILL RAW: array / collection elements (`o.a[1]` through `any` reads garbage), closure arguments of dynamic calls (`Value.rawSlot`; hence the transitional
  rule "a bare pointer reads as an object"), generic `T` slots. `Record<string, i32>` through `Object.values` yields double bits. No GC; a conservative one
  would need custom marking for tagged pointers. Box / unbox are calls into `value.tsn`, the only holder of the layout; `-O` inlines them (link time optimization), a build without it pays them.
- `any`: `puts(v)` right after a narrowing to string needs a temp; reads of `Array<union>` elements untagged.
- Contextual type for object literals in `const x: T = {..}`, `return {..}`, assignments to union-typed fields, class field initializers (calls, `as`, `satisfies`, rest args and typed stores are done); object-literal arguments of CALLS still lack it.
- Classes: abstract methods, interfaces as runtime values, static accessors, getters on static members, interop typed `Foo` <-> struct.
- Plain objects: dynamic keys on class instances, `o[k] += 1`, number keys, property order guarantees.
- Closures: `this` capture in arrow functions inside methods, mutated captured *parameters*, `arguments`, `const f = obj.method; f()` passes null `this`,
  calling a field typed by a generic function alias (`q.can(n)`), `async`.
- Exceptions: `catch (e)` always typed `Error`, `e.name`, stack traces.
- Arrays: `indexOf/lastIndexOf` on strings compare slots by identity (only the `indexOf/includes` desugar is correct); `sort` default order (comparator is required);
  `join` is a `reduce` desugar; OPEN BUG: a lambda returning a bare string element in `reduce` with `""` initial returns garbage (element `String` vs accumulator `string`).
- Map/Set: iteration protocol beyond `for..of`, `forEach`, WeakMap; missing key reads as null slot.
- Wide natives (i128/u128) wider than a slot: box with a warning (not done).
- Strings (done, `src/test/selfhost/string-truthiness.test.ts`): the empty string is falsy in conditions (`__truthy`), `substring()`,
  `u32.toString()` and `toString()` on a number in an imported module behave as in JavaScript; `a && b` now keeps a falsy `a` when the
  result can hold it. `||=` / `&&=` and the values of `a || b` / `a && b` on numbers were fixed on 2026-12-13. Compound assignments and `??=` evaluate their target once since 2026-12-14. Left: `a && b` of unlike types, `toString()` on 64-bit integers and `toString(radix)` (see `ROADMAP.md`).
- Overloads: `u32` vs `number` operands give AmbiguousOverloadError (`i < arr.length`); cast for now, tie-break in `findOverload` later.
- Script-mode top-level variables are stack locals of `main` (not visible to functions).
- Array-typed public fields of imported classes (`r.caps[0]`) fail with "No typeRef base specified".
- RegExp: back-references, named groups, lookbehind, unicode classes, `(a*)*` empty-loop guard.
- Core cleanup still hardcoded: `lowerSemanticType` special-cases `String`; `string-usage.ts` injects `#Map`/`#Set`/`#RegExp` by scanning;
  `MapClassType`/`SetClassType`/`ArrayClassType` typing surfaces in `_types.ts` (move to `registerImplicitImport` + adoption).
- Imports: the implicit `ECMAScriptArray` import is skipped for in-memory snippets (no module graph); runtime files need `uint8array` imported before `string`.
