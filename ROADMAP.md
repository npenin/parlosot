# Roadmap

Consolidated open task list, written 2026-12-11 on branch `shapes` (arrays and pointers brought up to date 2026-12-12). Details, history and the reasons stay in the source files
named after each section (`→ FILE §`); this file only lists what is left. When a task is done, tick it here and record it in
its source file as before.

Done tasks were left out, as were tasks that are obsolete. See "Sources" at the end.

---

## 1. Self-host (stage 2 and beyond)

→ `agent-guide/state-glossary.md` §13a, `SELF_HOST_PLAN.md`

The fixed point was reached on 2026-12-09. The Node-built and native-built compilers write the same IR for all 396 files (2026-12-10).

- [x] Native `psot` from `src/cli.ts` (2026-12-14): `pnpm build:native` (entry `src/cli-native.ts`, driver `src/cli/driver.ts`, built-in extensions linked in), `pnpm bench:native`. It writes IR and executables; no JavaScript target, no external extensions. The I/O is still blocking calls behind settled promises (§4).
- [ ] Native `psot` is slower than Node: hello-world to IR takes 5.4 s, 3.1 s built with `-O`, Node 1.1 to 1.3 s (median of 5, M-series, 2026-12-14). Profiled 2026-12-14 (`tsn -O`, before the fixes below): parse 22 %, type inference 20 %, LLVM type inference 16 %, emit 19 %, writing the IR 13 %; allocation and collection about 28 % of the samples, but turning collection off saves only 7 %.
  - [x] `declareExport` memo (2026-12-15): the `exports` proxy of a module (`lazyExports`, `_declare.ts`) declared a class again on every read of a name it did not hold (118,332,311 calls in a self-compile for 312,318 distinct names; 31 % of the native samples). It now keeps what it declared, by program. Node self-compile of `src/cli-native.ts`, same IR: 305 s to 183 s. Native warm hello-world: 1.25 s to 1.25 s (326 distinct names only), IR identical on the five examples (`tsn-base` against `tsn-memo`, built from the same tree).
  - [x] Literal string concatenation lowering enabled (2026-12-15): `LLVMStringConcatLoweringPlugin` was left out of `src/extensions/llvm.ts` since its first commit (31c25e8a, comment "until runtime string lowering is ready", no other reason in the history). It joins `"a" + "b" + "c"` into one constant (nested concats too); hello-world's `main` goes from 6 allocations to a `puts` of a constant (IR 96 → 38 lines). Tests: `string-concat-lowering.test.ts`; `ecmascript-string-cstring.test.ts` updated (2 allocation pairs, no `concat2`).
  - [ ] Reading a cache entry without a reviver (tag paths stored next to the IR, `formatVersion` 4) was tried and dropped (2026-12-15): same IR on the five examples and a green suite, but warm hello-world with `psot-O` is 1.44 s median against 1.46 s (7 alternating runs, noise ±0.1 s). The reviver is not the cost; `JSON.parse` of the multi-megabyte text is. What is left to try needs a format change: keep the IR text of a runtime module unparsed (a function summary for `boxSignatures` and a separate file for the IR), parsed only when `boxSignatures` rewrites it.
  - [ ] Leave out of native programs the functions they never reach (proposed 2026-12-25): the runtime modules are linked whole. Tried on macOS with
    `-Wl,-dead_strip` at `d312114a`; the four programs ran correctly. Bytes: hello 368,208 to 117,992, a `Map` 555,152 to 254,888, an `any`
    531,248 to 340,104, a `Uint8Array` 529,920 to 230,168. (Without it a small addition can cost 16 KB, the size of a page: hello grew from 350,800
    to 368,208 for 2.2 KB of code.) To check: module initialisers, the collector's roots, `--object`, `-g`, `--no-gc`, the self-compiled compiler,
    and Linux (`--gc-sections` needs one section per function).
  - [ ] Lazy `js-object.tsn` (dropped by decision, 2026-12-15): hello-world loads it though it reaches none of its code. Two triggers: (1) `injectJSObjectIfNeeded` (`string-usage.ts`) counts any relative import as importing another module, and the implicit `ecmascript-array` / `typed-array` imports are relative; skipping imports that resolve into the runtime directory fixes it (a small patch, tested, not kept). (2) `Value.lengthOf` in `value.tsn` reads `object["length"]`, which loads `js-object` while `value.tsn` is emitted; fixing it means moving that branch to `any-members.tsn` or a hook, and `Value.lengthOf` was not to be touched. Potential: about 20% of the runtime IR (236 KB of 1.15 MB, 142 front-end parses), roughly 0.2 s of 1.4 s warm hello-world with `psot-O`. Programs with a class, object literal or interface need it anyway.
  - [ ] Native `psot` cannot compile a program that imports `node:fs/promises` with a cold module cache (`--no-cache`, or after `dist` was rebuilt): `Fatal error: unshift is not a function`, exit 1, no diagnostic with a position (found 2026-12-15 while timing the self-compile; also on `build/psot-fkold`, so older than the last commits; Node compiles the same program). A warm cache hides it (io.tsn's code comes from the cache). Probably a dynamic `unshift` on something that is not an `ECMAScriptArray`.
  - [x] `[...path, index]` with `path: (string | number)[]` and `index: number` emitted `bitcast double to ptr` (`llc` refused it): the appended element of a spread literal skipped the slot conversion a literal without a spread has (`array-emit.ts`; `spread-mixed-array.test.ts`). Found when the module cache tried to build one this way.
  - [x] Cast operator lookup cached, lazy sets and maps in type matching, plugins without a handler skipped: 5.09 s to 4.31 s with `-O`, same IR (`0dfb7ecf`).
  - [x] A string made at run time was four allocations (typed array, `ArrayBuffer`, bytes, object); it is now one block (`ECMAScriptString.alloc`: the 16 bytes of the object, the bytes, a NUL; `data` points inside, no layout change). Migrated: `concat`, `concat2`, `byteRange` (so `slice`, `trim`, `split`), `repeat`, case mapping, `fromCharCode`, `fromBytes` (C strings: property names, `os`, `process`, `Proxy` keys, `Error`), the JSON reader, number to string, `inspect`. hello-world with `-O`: CPU 1.69 s to 1.40 s (-17 %), same IR for hello-world, math, ownership and hello-libc (2026-12-15, design: `string-allocations-design.md` in the notes folder; `src/test/selfhost/string-one-block.test.ts`).
  - [ ] Strings still made from a `Uint8Array` (`node-fs*`, `node-url`, the append block of a long `+=`, which keeps a separate `data`): left on the old constructor.
  - [ ] The `buffer` getter of a string costs six allocations (`RegExp` called it for every match: 16.7 M of 61.7 M allocations on hello-world, about 2 % of the CPU; since 2026-12-23 it reads `data` / `byteLength`). A getter over one `ArrayBuffer.over` view would help the other callers.
  - [x] `ObjectRuntime.fromKey` (a property name as a string): the string is kept per name address in a bounded direct-mapped table (4096 entries, `JSObject.nameString`), like `keyCopy`. hello-world with `-O`: allocations 42.97 M to 40.88 M, CPU 1.30 s to 1.25 s, same IR (2026-12-15). A hit is only about one call in five (the names are many); a bigger or two-way table is untried. Lifetime: a name is a literal or a `keyCopy` and never changes; the table is scanned, so the name is not freed or reused while its entry holds it. `src/test/selfhost/from-key-cache.test.ts`. A string cast to `ptr` gives its text and a cast through `unknown` boxes it (low bit set): `ECMAScriptString.rawAddress()` is the address of the object itself.
  - [x] `string + any` (`puts('a:' + o.alpha)`) gave an empty line or a raw byte: an `any` passed where a C string is taken was unboxed to the string object, not to its bytes. `Value.toCString` (used by `unboxValue` for C string and byte-pointer targets) returns the bytes of a string and what `toPointer` gave for anything else (2026-12-15, older than 77cd4dea: on c7375ea5 it printed `\x03`). Test `src/test/selfhost/string-plus-any.test.ts`. The result of `string + any` is still typed `any` (the dynamic `+` wins over the string one): a static `string` would drop the box.
  - [x] A file that did not name the class a member gives (`text.buffer` is a `TypedArray$u8`, the file imports `Uint8Array` or nothing) lost its type: `bytes.length` read `undefined`, `bytes[0]` crashed, no error. `getMember` looked the name up in the file's scope and in the exports of the modules, found nothing, and answered `any`; it now falls back to the compilation's record of the class (`member.ts`, `lookupRegisteredClass`; `src/test/selfhost/buffer-member-type.test.ts`, both with and without the import). The workaround in `inspect.tsn` (`const bytes: Uint8Array = ...`) can go.
  - [x] A local named like a parameter (`text` inside `function span(text: string)`) gave `multiple definition of local value named 'text'` in the LLVM IR: the declaration reused the parameter's slot name. It is now `Cannot redeclare block-scoped variable 'text': it is a parameter of the function` (`variable-declaration-emit.ts`; `src/test/selfhost/redeclared-local.test.ts`; shadowing in a nested block stays legal). Two `const a` in one scope still compile (the scopes of the inference and of the emit are not strict enough to tell them from two sequential `for (let i ...)` loops): not reported.
  - [x] Lookup of a property by a computed name (`plugin[key]`): every access made a new copy of the name, so the shape cache, keyed by pointer, never answered. The runtime now keeps 4096 copies by content (`JSObject.keyCopy`): on hello-world 12.7 million misses to 250,000, 3.7 % fewer instructions, CPU 1.66 s to 1.56 s with `-O` (math 1.70 to 1.60, ownership 1.78 to 1.70), same IR (2026-12-15).
  - [x] Results of a known size are built with that room (`ECMAScriptArray.withRoom`: `map`, `slice`, `concat`, `values`, `entries`, `Object.keys`, `Map` / `Set` iteration, one copy of the entries less). A program of `Map` loops and `map` calls: CPU 0.83 s to 0.59 s, 24 % fewer instructions. The compiler itself: no measurable gain (0.2 to 0.3 % fewer instructions, same IR, 2026-12-15).
  - [ ] `for (const [key, value] of map)` still builds one array per entry (reading the slots directly is a change of `for-emit`), and arrays grown by `push` are still reallocated.
  - [ ] Writing the IR walks every node through the plugin dispatch and joins small strings.
- [ ] Natively `Date.now()` has a resolution of one second (`date.tsn` uses `time`), so the phase timestamps of native `psot` say little.
- [ ] `writeFileSync` writes one byte at a time (`fputc`).
- [x] Natively `push` with two or more arguments on the result of `map` or `slice` crashed (`const a = list.map(v => v); a.push('d', 'e')`): when the module had not declared `push` yet, it was declared from the typing surface, whose rest parameter has the element type, and the call turned the array of arguments into a string (a null pointer). A method taking `...rest` is now declared as compiled (2026-12-15, `src/test/selfhost/push-many-on-result.test.ts`).
- [x] Native `psot` crashed (SIGBUS) on `examples/ownership.tsn` (2026-12-14: `c ? [] : xs.map(…)` was a union of two arrays; fixed with two narrowing bugs behind it, a `throw` guard and `a !== b` taking `a` for `undefined`). Its IR is now the same as Node's.
- [x] A closure returning nothing (`n => { puts('x'); }`, a named `void` function) gave a truthy value where `V | undefined` was expected, so the self-built compiler wrote `ret i32 undefined` in an array destructor. Every closure entry now returns a slot, null for `void` (2026-12-14, `src/test/selfhost/closure-void-return.test.ts`; `selfhost:check` matches on `examples/ownership.tsn` again). wasm not run with this test.
- [ ] Natively a typed `string | undefined | null` cannot tell `null` from `undefined` (both are a null pointer): `value === undefined` is true of `null`.
- [ ] `map` over a union of arrays of different element types passes boxed values to the callback while the array holds plain ones (`c ? strings : objects`).
- [x] `pnpm build:native` broke on main (2b3602e2: `src/cli/driver.ts` imported `node:readline`, which has no native module). `--batch -` now reads standard input with `fs.readSync` (new in native `node:fs`), so Node and native share one path; `src/test/native-imports.test.ts` fails when a file reachable from `src/cli-native.ts` imports a `node:` module with no native implementation. `build:native` (and `-O`) build again, native `psot` gives Node's IR for hello-world, also through `--batch -`. It checks imports only: another unsupported construct (here `await` inside `?:`) still shows up only when the native build runs.
- [x] Native: `push` of another numeric type into a `number[]` stored the integer's bits (`indexOf` found nothing, the value printed `NaN`): the element of `push(...items: T)` with `T = number` was not recognised, so nothing converted it (`restElementSemantic`; `src/test/selfhost/array-push-converts.test.ts`). `driver.ts` uses a plain `number[]` again.
- [ ] `fill` does not compile on a `number[]`: `const k: number[] = [0]; k.fill(1);` fails with "cannot access fill on Array" (seen 2026-12-16).
- [x] `examples/hello-libc.tsn` IR of native `psot` differs from Node's in one file (the `selfhost:check` item below). The same since 2026-12-27.
- [ ] Native `psot` finds the runtime sources (`src/`) and its caches at the paths they had when it was built (`import.meta.url` is resolved at compile time): it can be copied, but not used without that checkout.
- [ ] Gaps met while building it, not needed by the build (2026-12-14): a program cannot construct `TypeError`; `for (x of await f())` fails ('__source1' across 'yield'); an enum used as a value other than by `Object.keys` / `values` / `entries` writes invalid IR; spreading `map ?? []` in a program that never constructs a `Map` fails to link; `structuredClone` does not handle typed arrays, `ArrayBuffer`, `RegExp` or errors; the `JSON.stringify` replacer is a function only (no key list, no `this`).
- [x] The compiler compiles itself again and runs (2026-12-14). `pnpm selfhost:check` (`tools/selfhost-check/`) compares the IR of the native-built and the Node-built driver.
- [x] `selfhost:check`: `examples/hello-libc.tsn` differs (an argument of `TypedArray$u8.slice` is `%class.Value*` natively, `double` on Node). `examples/ownership.tsn` matches again (2026-12-14). `hello-libc` too: `same` on `3e2c5c99` (2026-12-27), so the check now requires it.
- [ ] The self-compiled compiler took about 5x Node's time on hello-world (29 s against 5.5 s, built without `-O`, machine busy; 2026-12-14). Parse is 1.6% of a self-compile on Node, emit 70%.
- [ ] Native gaps (2026-12-14): an unannotated arrow parameter in an object literal property typed by an interface prints empty; `known.path + known.imports.length` with `known` from `??=` leaves `_toString` undefined at link; `+` with an `any`'s `length` fails inference; `>>` on an `Int32Array` element has no overload; `new BigInt64Array(4)` fails inference.
- [ ] Later goal (user): a more dynamic compiler that accepts extensions at run time, native `psot` included (today `StaticExtensionLoader` refuses them; replace its `loadExtension`).
- [ ] Native `psot` stops on inference gaps in the JavaScript backend: `javascript/plugins/expressions/constant.ts:14` (`value.toString(radix)`), `member.ts:21` and `new.ts:37` (`'value' in x.member ? x.member.value : …`), 7 statement plugins ("signature of method 'statement'"). Decided (user, 2026-12-14): ship native `psot` without the JavaScript target first (`-t compiler/javascript` gives a clear error), fix these later, no source rewrites around them.
- [ ] Assigning a static field of an imported class generates invalid IR (`bitcast i32 @EventLoop`).
- [ ] Resolving a promise with a `native` class instance crashes (`instanceof` reads a header it does not have).
- [ ] A top-level function named like a C function a linked module declares (`mkdir`, `access`, `write`) is called in its place.
- [ ] Native output: a dynamic (`any`) value passed to a `cstring` parameter (`puts(x)`) prints empty.
- [ ] Native output: `const n: number = system('exit 3')` (a C `i32` result into a `number`) reads 0; through `as i32` first it is right.
- [ ] A class imported from another module: `'x:' + value.field` fails "could not determine type of toString on native" (an interface works).
- [ ] A real command to build stage 2. Today the IR files are linked by hand, in dependency order, with the collector.
- [ ] Stage 2 build cost: about 30 min and 13.7 GB without optimization. Profile it.
- [ ] Native parse speed: the collector and `RegExp.run` dominate. Whitespace and comments are skipped again on every backtrack.
- [ ] `a?.b` on a number is boxed even when the source can never be absent.
- [ ] Errors of a module that is imported only for types are no longer reported.
- [ ] `import.ts` inference turns load exceptions into warnings.
- [x] `async` works only at module top level (2026-12-14: arrows and nested functions too, and `await` inside `switch`).
- [x] `await` in the operand of `&&`, `||`, `??` or `?:` that may not run (2026-12-16: written as an `if` around a local, `generator-lowering.ts` `choose`; `src/test/selfhost/await-in-choice.test.ts`). `driver.ts` uses the plain `?:` again.
- [ ] `await` in a `case` value is refused.
- [ ] The value awaited from an `async` class method is `any` (annotate it), and so is a `then` callback's parameter; an `any` then meets the `cstring` bug above.
- [ ] A class cannot extend a runtime array: `extends Array` does not resolve, and in `extends ECMAScriptArray<T>`, `this[i]` fails "Cannot set type".
  - [ ] `class Loud extends Set<number> {}` compiles and then fails to link (`_Set.__ctor`, `_Set.__proto`), and so does `extends Map` (seen 2026-12-28). One design for subclasses of all the collections, `Array` included.
- [x] `A.prototype` is unsupported: it works since a plain class is a value (2026-12-16).
- [ ] A named recursive function expression cannot be typed.
- [ ] Typing runtime modules twice fails in `uint8array.tsn`.
- [ ] Some compiler files fail to compile alone (module order).
- [x] Add a per-test timeout: one compile hung for hours at 0% CPU, cause unknown (2026-12-13: `src/test/support/hang-guard.ts`; the cause of that hang is still unknown).
  - [x] One cause found and avoided (2026-12-17, node 25.7): a Node deadlock in `process.exit`. `DisposePlatform` joins the V8
    worker threads while a background baseline compile waits for the main thread to collect garbage. The CLI no longer calls
    it: `runCli` returns the code and the entry points set `process.exitCode` (`cli-exit-code.test.ts`); the native entry,
    which has no `process.exitCode`, calls `process.exit` at the end. 3,000 rejected compiles, 12 at a time: 7 hung before, 0
    after. The bug itself is Node's (not reported): other callers of `process.exit` can still meet it.
  - [ ] The `TypedArray` methods added for `i32[]` are compiled by every program (the string runtime uses `TypedArray<u8>`):
    about 12% more compile CPU time and 45 MB more memory for a small program (measured on a rejected one, cache warm). This
    is what made the deadlock above frequent.
- [x] Module cache can make a second compile differ (`typed-array.ll changed when compiled again`, 2026-12-13): the SSA counter is global, so the temporaries of a module that loads another while it is lowered went on from the other's end when that one was compiled, and not when it came from the cache. A cache with a dependency's entry but not its user's (a killed build) showed it. `emit` now puts the counter back; `module-cache.test.ts` removes each entry in turn.
- [x] `pnpm test` could hang (2026-12-13): the `node --test` parent loops in `#drainRawBuffer` when a test process's output ends inside a report message. `--test-force-exit` does it when the process exits with output still in the pipe (reproduced with a failing test and a busy parent, node 25.7); hand-written bytes reproduce it every time (node 24.0.2 and 25.7). The scripts now use `src/test/support/run-tests.ts` (one process per file, no pipe, no `--test`); `run-tests.test.ts` covers it. Not reported to Node. `test:watch` still uses `node --test`.
- [ ] The self-compile comparison (compiler outputs of the native-built and the Node-built compiler) is not part of the test suite.

## 2. Open compiler bugs (LLVM backend)

→ `agent-guide/state-glossary.md` §13b

- [x] A closure could not use a `const` or a `let` of its block, or of one around it, declared after it (2026-12-28): "Could not infer type", or invalid IR for a function with a written signature. Such a declaration is now inferred when the closure names it (`_later-in-list.ts`), and its storage is made at the start of the block, each time it runs (`later-storage.ts`). In `.js`, a `function` or an arrow above a top-level `const f = v => ..` it calls compiles too, and so do functions held by a variable that call themselves or each other (`recursive-bindings.ts`).
    - Read or assigned before its declaration has run, such a variable is a `ReferenceError`, at the top level too, where it was a crash. The check is emitted only where what runs before the declaration can reach the variable by name (`early-reach.ts`): not in the usual layout of functions, then constants, then calls. Examples and samples give the same IR.
    - [ ] A direct use before the declaration, without a closure (`f(c); const c = 1;`), is a compile error ("Could not infer type"), where JavaScript throws a `ReferenceError`.
    - [ ] A `let f: () => void;` called before anything is assigned to it crashes in `.ts` (`tsc` refuses it). In `.js` it is an error that can be caught.
- [ ] `[...g()]`, the spread of a call of a typed generator, crashes; `for..of` over it works (seen 2026-12-28).
- [ ] A statement that starts with a call of a function named `set` or `get` (`set();`) does not parse (seen 2026-12-28).
- [x] The value of `a ??= b`, `a ||= b` and `a &&= b` was typed from both operands, not as what `a` holds (2026-12-28): `(o.list ??= []).push(x)` did not compile where `list` is `T[] | undefined` or `T[] | null`, nor `(o.n ??= 3) * 2`, and `o.n &&= 5` gave `true` or `1`. It is now of the type of `a` (`_stored-value.ts`). Tests: `src/test/selfhost/logical-assign-value.test.ts`.
- [x] Inside an import cycle, a function or a class that a module re-exports (`export { f } from './leaf.js'`) was not found when `leaf` was not parsed yet: a function has another name in the linked program (`leaf_f`), which the importer reads in `leaf` (2026-12-28). It is parsed then (`exporting-module.ts`). Tests: `src/test/selfhost/reexport-in-cycle.test.ts`.
- [x] Inside an import cycle, `function f() {} export { f }` (or `f as g`, or a `const` that holds a function) was not found by a module that asks for it before the one that lists it is typed (2026-12-28, `_listed-export.ts`). Tests: `src/test/selfhost/listed-export-in-cycle.test.ts`.
    - [ ] A class exported under another name (`class Shape {} export { Shape as Made }`) cannot be made by an importer, in a cycle or not: "Unable to infer return type for call expression Made".
- [ ] A replaced `set` / `add` is refused ("is not called for what a collection is made from yet") where a collection is made from an iterator the program wrote: its steps and the calls have to alternate. Arrays and built-in collections are right (2026-12-28).
- [ ] `early-reach.ts` also finds names inside the inferred types of a statement: a top-level `text` declared after `new Set(..)` gets a check it does not need. Harmless, one read of a flag per use in a function (seen 2026-12-28).
- [ ] The module cache (`build/module-cache`) is never pruned: it should drop the entries of other compiler builds, or have a size limit. It had reached 41 GB in one worktree (2026-12-28).
- [ ] `String(xs)` of an `any[]` does not link: `_ECMAScriptArray.toString` is undefined (seen 2026-12-28).
- [ ] An optional function property called right after it is assigned (`o.f = x => x + 1; o.f(2)`), or where it is assigned (`(o.f ??= g)(2)`): "Unable to infer return type for call expression" (seen 2026-12-28). `const f = o.f ??= g; f(2)` works.
- [ ] `new Float64Array([1, 2, 3]).map(v => v * 2)` does not compile (`OverloadNotFoundError`, operands `native double` and `number=2`; seen 2026-12-13).
- [x] `xs.sort((a, b) => a.n - b.n)` with `i32` operands left the array unsorted (2026-12-14). Fixed 2026-12-20: an arrow expected to return `number` returns one.
- [ ] A named function returning `i32` passed where `(a, b) => number` is expected (`q.sort(cmp)`) still leaves the array unsorted, with no error: the function value is read as returning a `number` (2026-12-20).
- [ ] `n < "9"` with `n: any` crashes the program (the string operator overload takes the `any` as a string; also before 2026-12-20).
- [x] SILENT WRONG RESULT: `const n: any = s.indexOf("b")` gave `undefined`, `const f: any = xs.indexOf(2)` gave `true`, and calculating with one gave `NaN` or a crash: the number or
  boolean of a built-in call was not boxed in a variable declared `any` or `unknown` (2026-12-27, `src/test/selfhost/any-from-call.test.ts`).
- [ ] An `any` holding a number, given to a `string`, crashes the program: `const v: any = 5; const s: string = v; console.log(s.length)` (2026-12-27; TypeScript allows it, Node gives `undefined`).
- [ ] SILENT WRONG RESULT: an `any` holding a text, given to a `number`, becomes `NaN` (`const v: any = "ab"; const n: number = v; console.log(n)`; Node prints `ab`), and given to a
  `number[]` it is a list of length 0 (2026-12-27).
- [ ] `delete o.x` is read only as a statement: `const gone = delete o.x;` does not parse (2026-12-27).
- [ ] A named function expression stored in a variable of the same name does not compile: `let named = function named() { return 1; };`, "Failed to emit the initializer of
  variable" (2026-12-27; also as a default value). Nor does assigning to a function declaration (`function f() {} f = g;`, "Cannot assign to unknown variable 'f'").
- [ ] What is absent prints as another value: `maybe?.indexOf(1)` without an array is `NaN` (Node: `undefined`), `/x/.exec("y")` is `undefined` (Node: `null`); `s.at(9)` is typed
  `string`, not `string | undefined` (2026-12-27).
- [x] Closures were called through a type that is not theirs (2026-12-23, `src/test/closure-signature.test.ts`): a call passed 6 arguments or more, the
  entry of a closure declared only its own. Undefined behaviour that native code survives; in WebAssembly every callback trapped (`null function or
  function signature mismatch`), and natively a parameter after the 6th (the 8th through `any`) that the call left out read garbage. Now one
  signature for all (`closureSignature`, `closure-entry.ts`): the environment, 6 arguments, and a table of those after them.
- [x] `sort` was an insertion sort, twice: about n²/4 comparisons (2026-12-24, `src/test/selfhost/array-sort.test.ts`). Now one stable merge sort
  (`array-sort.tsn`, runs of 12 elements), for typed arrays and for arrays held as `any` (`any-sort.tsn`): 20,000 mixed numbers took 100,511,604
  comparisons, now 286,286. It sorts a copy, so a comparator that throws leaves the array as it was and one that changes its length loses nothing.
  The default order converts each element to text once. CPU of the sort alone, 200,000 numbers: 42 s before (16.6 s with `-O`), now 0.08 s (0.04 s);
  0.16 s (0.11 s) when held as `any`; Node 0.03 s. `hello-world` grows by 320 bytes.
- [ ] `i32[]` (`TypedArray`) has no `sort` (`cannot access sort on TypedArray$i32`).
- [x] A type parameter named like a class of the program broke it (2026-12-23, `src/test/selfhost/type-parameter-scope.test.ts`): `class Holder<Item>`
  next to `class Item` did not compile, and `new Holder<number>(5).value` was `NaN` next to a `class Box<T extends Shape>`. Marking the parameters of a
  plain class (`markBoxedGenerics`) followed the inference context kept on the class out of it, and renamed the `T` of every module.
- [x] A plain generic class whose parameter is not named like a runtime one (`class Box<Elem>`), used from a module it imports itself, did not compile
  when the class was reached first: until the class was inferred, its parameter was only an unknown name (2026-12-23,
  `src/test/selfhost/type-parameter-cycle.test.ts`). Every reference is now bound to the parameter it names right after parsing
  (`_bind-type-params.ts`).
  For a bisect: 05188f51 and f0de25f2, the first two commits of that change, do not compile the compiler itself; b70c7b14 does.
- [ ] A parameter typed `X & any` is compiled as an object, where TypeScript reads `any`: a string passed there only survives because `tagStrings`
  (`string-tags.ts`) tags it. Two uses are left in the compiler's own sources, both in `checkMove` (2026-12-24). With `X & any` read as `any`, the
  `JSObject` case of `tagStrings` can go: nothing else reached it, in 10 programs and a self-compile.
- [ ] `checkMove` (`ownership-utils.ts`) passes the error code as the location: `addOwnershipError(context, message, 'E0382')` where the third
  parameter is `loc` and the fourth `code`, so these two diagnostics have neither (2026-12-24; `any` in the type of `loc` hides it).
- [x] A top-level function without a written return type, called above its declaration, was typed `void` there (2026-12-25, `_pending.ts`,
  `src/test/selfhost/later-functions.test.ts`): "Expected return value to be an SSA value", or no overload for `void + number`. The call now infers it first.
  - [ ] Functions that call themselves or each other without a return type still see `void` (`function fact(n: number) { .. return n * fact(n - 1); }`: no overload
    for `number * void`). TypeScript often asks for the type there too; the error should ask for it as well.
- [ ] A global used in a runtime source (`crypto` in a `.tsn` file of `ecmascript-base/`; its `.ts` files get the globals since 2026-12-27), where no host global is imported (`global-imports.ts`), gives "cannot infer the type of the
  receiver 'crypto'". The error should say that the global is not provided in that file. Only `pnpm selfhost:check` meets it: Node has the global.
- [ ] A function of a `.js` module without a return type, called across an import cycle: "Unable to infer return type for call expression". It could be `any` there.
- [ ] A function of a `.js` module that only returns `null` (`const f = () => null`) gives `undefined`, printed as `0` when nothing says otherwise.
- [ ] A string joined with an `&&` of two comparisons to `undefined` does not compile: `function f(a?: string): string { return 'r ' + (a !== undefined
  && undefined !== a); }`, "could not determine type of toString on narrow". Two plain booleans work. Older: also on main 68adebd2 (2026-12-24).
- [ ] The language has no import for its side effects only (`import './x.js'`: "Expected 'from' keyword"), so the sources of the compiler cannot use
  one (2026-12-23).
- [x] `[2, 3].reduce((a, b) => a + b, 0)` gave 2 instead of 5, with no error, in a program that declares its own `interface U`: the built-in Array
  methods named their type parameters by reference, which found the program's (2026-12-23, `src/test/selfhost/type-parameter-scope.test.ts`).
- [ ] An optional `number` in an array literal is no longer `undefined`: `function two(a: number, b?: number): string { return [a, b].map(x => x ===
  undefined ? 'u' : 'v').join(''); }` gives `vv` for `two(1)`, Node gives `vu` (2026-12-23).
- [ ] An exported `native class Box<T> { v: T; constructor(v: T); put(item: T): T }`, used in another module with `number`, `string`, `boolean` and
  `number[]`, fails in `llc` ("base element of getelementptr must be sized"), without any import cycle (2026-12-23; which argument does it is not known).
- [ ] A member of a generic class can keep the bare type parameter `T`, depending on module order (`emitAssignment`).
- [x] In a runtime module, the members of a class could become `any` with no error, depending on the order of the classes (2026-12-22): a class mentioned above its declaration is inferred early, and a class declared between the two was not known yet to the bodies that name it in a type (`cache as PropertyCache`). `declareFromAnyModule` (`_declare.ts`) skipped every runtime module, the one being inferred included; it now asks that one first. (In a program's own modules the class was found, but a name two modules declare could be read from the wrong one.) `src/test/selfhost/class-order-inference.test.ts`.
- [x] `getMember` answered `any`, silently, for a named type it cannot resolve. It now warns, once per place (decided 2026-12-22; `warnUnknownMembers` in `member.ts`, `src/test/selfhost/unknown-member-warning.test.ts`), but not for a type parameter or in plain JavaScript. The CLI prints the warnings of imported modules too; it only printed those of the entry module.
- [ ] Types whose members inference does not know, 47 warnings when the compiler compiles its own source (2026-12-22, all in `.ts` files): `ReturnType<..>` 24, `Omit<..>` 18, `SupportedWalk` 2, `ParserPluginConstructor` 2, `BinaryOperatorEmit` 1.
- [ ] A barrel module that only re-exports still compiles and links what it re-exports (needs tree shaking).
- [ ] Classes reached through a re-export or through `import * as ns` / `new ns.Node()` are not renamed (`_qualify-classes.ts`). Neither are exported functions reached that way.
- [ ] A native-built compiler call to the erased `Map.get` has a `%class.JSObject*` result and no bitcast (15 IR files differed on 2026-12-09; `convertResult` in `erasure.ts`). Re-check after the 12-10 fix.
- [ ] An array of an ECMAScript class (`[new ParameterExpression(..)]`) is stamped `opaqueSlots` (9), so its objects get wrapped as `JSNative` when read as `any`.

## 3. Values: JSValue, generics, arrays

→ `JSVALUE_REFACTOR_PLAN.md`, `DYNAMIC_CALL_PLAN.md`, `VALUES_AND_GC.md`

JSValue refactor (steps 1 to 4 are done; step 5 is partly done):
- [x] Step 3: remove the string header (011c57d, 2026-12-06). A kind-2 `Map` / `Set` key is text when its slot tag says so (`KeyIndex.isText`), which was the way out; no call-site tagging or typing of the 109 sites was needed. The compiler compiles itself natively again (2026-12-14).
- [ ] Step 5: native integers and booleans in slots (waits on the native/ECMAScript split); `Map` / `Set` / `RegExp` elements need `JSNative` on store.
- [ ] Step 7: replace the `if (tag === ..)` chains of `value.tsn` with a generated per-kind dispatch (a "kind operators" plan is still to write).

Generics (C# style):
- [ ] Decide step (c) for generic classes other than `Map` / `Set`: share only the pass-through members, adopt the C# rule (members of `T` only through `extends`), or keep one copy per type.
- [ ] Step (d): remove the remaining `Map` / `Set` name checks (re-checked 2026-12-15: still in `new.ts`, `call.ts`, `instantiate.ts`, `string-usage.ts` and `extensions/typescript.ts`; none left in `_implicit-casts.ts` or `extensions/llvm.ts`).
- [ ] Generic iterator classes (`SetIterator<T>`), once step (c) covers all generic classes.
- [ ] Native generics: `new Box(5)` without explicit type arguments, generic methods and functions, plain (non-native) generic classes.
- [ ] Rebase or redo the unmerged local branch `shapes-constraints` (commit `26d4f466`): the C# constraint rule for generic classes, `Array.isArray` as a
  value, `Set` / `Map` `forEach`, `flat`, `Object.hasOwnProperty`.

Native arrays as `TypedArray<T>`:
- [x] `ptr[]` is a `TypedArray<ptr>`; the runtime's growing lists are `ECMAScriptArray<ptr>`.
- [x] Indexing a variable declared `ECMAScriptArray<i32>` / `Array<i32>` reads the element type.
- [ ] Delete `kind`, `stampArray` and `array-kinds.ts` (needs the step 5 items above).
- [x] `TypedArray` methods (`at`, `slice`, `subarray`, `set`, `map`, `forEach`, `indexOf`, `includes`, `reverse`); `Uint8Array` is `TypedArray<u8>`.
- [x] Indexer syntax (`[index: number]: T;` in a class body); the emitters still recognise the `TypedArray` struct by name.
- [x] A negative index is reported signed; a `number` index above 2^31 needs no cast.
- [x] `private` and `protected` are enforced, in generic method copies too.

No pointers in the language (→ `SPAN_PLAN.md`):
- [x] 1. Value types: `struct`.
- [x] 2. `ArrayBuffer` owns memory; typed arrays are views over one (`Int8Array` .. `Float64Array`).
- [x] 3. The C boundary: typed arrays as buffers, `FILE` handles, `std:unsafe` (`Pointer`, `slice`); raw-memory functions are the runtime's alone.
- [ ] 4. C strings (property names, the other `char*` uses) become `Uint8Array` views.
- [ ] 5. Identity hash and function references, instead of addresses and function pointers.
- [ ] 6. `JSValue` without pointers: the word operations of `value.tsn` become compiler-provided operations.
- [ ] 7. Delete `ptr` and `RawPointer<T>` (user code can still write `ptr`; `lib:` header bindings type pointers as `ptr`).
- [ ] Gaps of 1 to 3: `a.b.c.x = 1` and a struct field of an ECMAScript object are written to a copy; `null` for a struct and `===` on
  structs are not refused; `DataView`, `BigInt64Array`; `number` lengths and offsets in the view constructors.

Encoding and memory:
- [ ] Keep `null` apart from `undefined` in typed storage (a `null` type through inference and lowering).
- [ ] Symbol (tag 12) and BigInt (tag 14) are done. Still open: `i64` / `u64` boxed as BigInt
  or kept out of boxed storage.
- [ ] Remove the bare-pointer rule and `Value.rawSlot` (uniform closure entry).
- [ ] Out-of-range reads of number and boolean arrays (and a generic `v?: T` holding a number) give garbage or `NaN`.
- [ ] GC: `GC_malloc_atomic` for byte buffers; verify Linux and x86_64; musl builds do not collect.
- [x] Decide inlining: compiler-emitted (the property cache check at each site, and `inline` functions copied into the calling
  module for LLVM to inline under `-O`).
- [ ] Store numbers so that a property read or write needs no conversion, if it still shows in profiles after the inline
  `Value` conversions.

## 4. ECMAScript runtime and test262

→ `TEST262_PLAN.md`, `SELF_HOST_PLAN.md` "Pending: ECMAScript runtime"

Full run on 2026-12-20 (e6f6b7bd): **8,577 (8.4%)**, run score 14.8%; 5,150 fail, 43,015 compile errors, 1,112 crashes, 8 timeouts; 27 min on 4 jobs,
no hang. Against 12-17 (d4fd5a90: 6,947), 1,638 tests pass now and 8 stopped passing (`Array/prototype/sort/S15.4.4.11_A2.1_T3.js`, `A2.2_T1`–`T3`):
they passed only because `a[i]` with a `var` index read `undefined` (f9db1274). `passing.txt` not updated: 4 of its 1,350 tests still fail, the same
as on 12-17. Crash top frames (lldb, one test per program, 1,110 of 1,112): `JSObject.set` 638, a frame with no symbol (jump to a data address) 189,
of which 176 were under `JSObject.set` on 12-17; test code and lambdas 69, `Promise` 48, `ECMAScriptArray` 33. lldb needs its stdin closed
(`</dev/null`), or it hangs when started from Node.

- [x] `a.sort(compare)` left an array of strings unchanged (2026-12-20). Two causes: an arrow returning `c ? -1 : 1` was lowered as `i32` while the caller read a `number`, and `<`, `>`, `<=`, `>=` on two `any` values converted both to numbers (`Value.order` now compares two strings by text). `undefined` elements also go last without reaching the comparator. `Array/prototype/sort`: 14 → 18 pass, none lost.
- [x] ToString of an object held as `any` ignored its `toString` (2026-12-22, `src/test/selfhost/object-to-primitive.test.ts`). Conversions of an `any`
  follow ToPrimitive (`Value.toPrimitive`): `[Symbol.toPrimitive]`, then `toString` / `valueOf` in the order of the hint, else a `TypeError`. Used by
  `String(o)`, templates, `+`, `Number(o)`, `<`, `BigInt(o)`, property keys, `join` and the default `sort()`. `S15.4.4.11_A2.1_T3`, `A2.2_T3` and
  `bug_596_1` pass. Counts in `TEST262_PLAN.md`, phase B.
  - [ ] Still not as JavaScript:
    - `==` between an object and a primitive converts nothing (`o == 'text'`), nor do two primitives of different types.
    - An object typed by its class or interface: `'' + o` asks for `toString` first, `valueOf` never.
    - `String(error)` is the message alone (JavaScript: `Error: message`); a `Date`, a RegExp and a function held as `any` give no real text.
    - A symbol in `sym + ""` or as a template part gives its text, not a `TypeError`.
  - [ ] Seen on the way, already on `main`:
    - An array literal of an `any` and a number is a `number[]`: `[o, 1].join('-')` gives `NaN-1`, `[1, undefined, o].join()` `1,undefined,NaN`.
    - [x] A `.js` closure inside a function that reads a top-level `var` (2026-12-22, see "Script-mode top-level variables" in section 5).
    - `null` returned by a function called through an `any` arrives as `undefined`.
    - `.tsn`: `const s: any = Symbol('s'); String(s)` gives `[object Object]` (a BigInt too); the same in `.js` is right.
- [ ] `join` on an `any[]` holding `undefined` prints `undefined` (JavaScript prints nothing); an array literal with a hole (`[3, , 1]`) does not compile.
- [x] Runner outcomes (2026-12-17, `src/test/test262/execution.ts`). Main cause of `no result printed`: a compiled program's `process.argv` has no
  script name, so `argv[2]` never saw the restart index and every restart began at test 0. The program now reads the last argument; the tests that did
  not report run again in a fresh process (a test is blamed only when it was the first to run there; a program that dies before reaching it is rebuilt
  with that test alone); result lines that hold `\r`, U+2028 or U+2029 are read. On the 1,180 files (2,321 tests) recorded as crash or timeout, 25
  per program gives 436 pass, 553 fail, 1,324 crashes, 8 timeouts; one per program 436, 551, 1,324, 10. The two that differ
  (`String/prototype/repeat/count-is-infinity-throws.js`) are slow: a batch program may run 60 s, a test alone 12 s. Over the recorded run that is
  6,614 pass and 1,324 crashes (the 1,354 of 12-16 less the 30 unread failures). Whole suite not re-run, `docs/test262/` unchanged.
- [ ] A compiled program's `process.argv` is `[program, arg1, ...]`; Node's is `[node, script, arg1, ...]`, so `process.argv.slice(2)` drops the first
  argument (seen 2026-12-17, not fixed).
- [x] Property get/set through `any` on a function, array, RegExp or primitive crashed (`var f = function(){}; f.x = 1`) (2026-12-20,
  built-ins-as-values stages 0 and 1). Functions, arrays, RegExps, `Map`, `Set`, `Date` and errors take own properties (writes, `[k] =`, `delete`,
  `Object.defineProperty`, descriptors, `keys`, `in`); arrays, RegExps, `Map` and `Set` have a lazy `props` field (+8 bytes); a primitive throws a
  `TypeError`; other native objects and native-world types get nothing. A built-in method read as a value and `parseInt` / `parseFloat` taken
  as values are errors until stage 2.
  - [ ] Not as JavaScript: an array element cannot be deleted or made read-only (refused: no holes, no per-element attributes); `freeze` / `seal`
    leave an array as it is (also its new properties); `getOwnPropertyNames` of an array lacks `length`; a function reading `this.length` /
    `this[i]` with an array as `this` gets `undefined`; a method of `Object.prototype` read on a statically typed object gives `undefined`.
  - [ ] Seen on the way, unchanged: on an `any`, `regexp.test(..)` is "not a function" and `exec(..).index` is `undefined`; `class M extends
    Map {}` in `.js` does not link (`_Map.__ctor`); `e.name` on a caught `Error` is a compile error.
  - [ ] Seen on the way: `RegExp(x)` without `new`, `x` not typed `RegExp`, leaves out the constructor's `flags` argument and can crash
    (test262 `built-ins/RegExp/call_with_regexp_match_falsy.js`, which failed earlier before).
  - Measured on the 1,703 test262 files with a crash, a timeout or an `Array` / `RegExp` / `Object` / `Function` / collection / `Date` / error
    failure (3,295 runs): crash 1,112 → 222, pass 4 → 317, no test stopped passing. Whole suite not re-run.
- [x] An omitted or `undefined` string argument of a `String` / `RegExp` built-in was a null pointer (`new RegExp()`, `''.indexOf()`) (2026-12-17). In
  `.js` it reads as in JavaScript, and a non-string passed where a string is taken is converted (a symbol throws `TypeError`). In `.tsn` an omitted
  required method argument is an error (class and string receivers; not constructors). On the 2,270 tests recorded as crash: 463 pass, 665 fail, 1,138
  crash, 4 timeouts; of the 210 whose backtrace ended in string / RegExp code: 51 pass, 119 fail, 40 still crash. (Measured with `main` d3766d83
  merged, so other changes since the recorded run count too.) Whole suite not re-run.
- [ ] `.tsn`: a number, boolean, object or function passed where a string is taken should be a compile error (decided, not committed). The inference
  errors it met when compiling the compiler are fixed (`keyof typeof`, two `typeof` narrowings). Keeping the guarded type after
  `if (typeof x !== 'string') x = ..` (`parser.ts`) is not: a first fix broke a boolean default parameter and emitted invalid IR, and was reverted. Left: the runtime types must
  accept `new RegExp(regExp, flags)` (`parser.ts`). (The function replacer of `replace` / `replaceAll` in `class-member-utils.ts` is accepted since 2026-12-25.)
- [x] A function as the replacement of `replace` / `replaceAll` (2026-12-25, `string-replacer.tsn`, `src/test/selfhost/replace-function-*.test.ts`):
  string and RegExp patterns, receiver typed `string` or held as `any`, function written in place, named or held as `any`. test262 `replace` and
  `replaceAll`: 19 to 33 of 198 pass (15 new, 1 lost: `S15.5.4.11_A12.js` passed only because its function was never called; it compares the function's
  `this` with the top-level `this`, which is `undefined` in the runner instead of the global object).
  - [ ] Left: no groups object (the engine has no named groups); a `...rest` replacer with more than 5 groups throws (a call through a value passes 8
    arguments at most); a replacer that returns `null` gives `undefined`; `arguments` in a function expression does not compile; `x['replace'](..)` with a
    name known at run time only does not go to the replacer.
  - [ ] Seen on the way, with text as the replacement: a RegExp pattern does nothing when the receiver or the pattern is held as `any`; `$&` is not
    expanded with a string pattern; `'abc'.replaceAll('', '-')` changes nothing; `replaceAll` with a RegExp that is not global replaces once
    instead of throwing `TypeError`.
- [ ] A `RegExp` passed to `new RegExp` is not copied.
- [ ] The layout of a native class depends on what was inferred before it: `computeVirtualSlots` (`type-inference/class.ts`) gives a base class its hidden
  vtable field only if a subclass is already loaded, so modules can disagree on the fields of `ECMAScriptArray`. Seen 2026-12-25:
  a program whose first import is `regexp.tsn` crashes on `push`; so does one with a class that extends `ECMAScriptArray`. That second one also
  leaves its runtime modules in `build/module-cache`, whose key does not name the program's classes: every later program that uses `push` crashes until the
  cache is deleted.
- [ ] An arrow given to a function whose type is an alias (`type Run = (f: Test) => boolean`; `pick()(x => ..)`, `m.run(x => ..)`) does not learn the types of its
  parameters: they are `any`, and reading a member of a native object through them throws. A class field of such a type cannot be called. Older than 2026-12-27.
- [ ] `x.follow ? x.follow.source : ''` does not compile where `follow?: RegExp | undefined` is a property of an object type written in place. Older than 2026-12-27.
- [ ] `structuredClone([s])[0].size` is 0 for a `Set` or a `Map` in a cloned array (`structuredClone(s)` and `structuredClone({ s })` are right). Older than 2026-12-27.
- [ ] Two top-level `for (let i ..)` loops in one `.ts` file do not compile: "redefinition of global '@i'". Older than 2026-12-27.
- [ ] `e.name` of a caught `TypeError` read through `any` is `undefined`, and `String(e)` lacks the "TypeError: " in front. Older than 2026-12-27.
- [ ] A `.js` script with a function named `main` does not compile (`invalid redefinition of function 'main'`).
- [ ] The test262 runner hung once on the crashed paths (2026-12-17, before the merge of d3766d83): batch 92 of 93 done at 179 s, then 1 h 50 min at 0 %
  CPU; the 600 s compile timeout did not fire. The test was not identified: a second run after the merge finished in 229 s.
- [ ] A class named inside its own method breaks `new C()` (`var v; class C { m() { v = C; } }`); 642 tests stop on the same message, not all checked to be this cause.

Score on 2026-12-15, whole suite (strict and sloppy, no `staging/`, 101,775 tests): **5,349 (5.3%)**; run score 9.2% (58 K not skipped);
2,719 fail, 48,697 compile errors, 1,093 crashes, 4 timeouts, 43,913 skipped. 57 min on 4 jobs (about 33 ms per test wall,
59 ms per test that ran). Data: `docs/test262/results.jsonl.gz` (one line per test: path, mode, outcome, category, detail, ms),
`docs/test262/summary.md`. Before: 1,172 of 101,777 (1.2%) on 2026-12-10.
Biggest categories (tests): `Could not infer type` 24,975; skip `flag async` 10,739; skip harness `propertyHelper.js` 8,806; skip negative parse 8,720;
skip harness `temporalHelpers.js` 5,636; skip `testTypedArray.js` 3,312; `cannot access prototype on Array` 2,829; skip `flag module` 1,658;
`opt: global variable reference must have pointer type` 1,262; skip `isConstructor.js` 1,200; skip `regExpUtils.js` 1,148; crash `no result printed` 918;
`Failed to find overload` 882; `Unable to infer return type for call expression String` 818; `Cannot resolve base class` 788;
`Unable to infer return type for call expression C` 561; fail `hasOwnProperty is not a function` 525; parse `No plugin handled the input ([)` 476.
- [x] Runner `--batch` (2026-12-15): `run.ts` compiles through one long-lived `cli --batch -` process per job (`compile-service.ts`; the CLI reads
  program lines from stdin), so the runtime is compiled once per job. `built-ins/Math`: 28 s against 65 s, same outcomes. `--spawn` is the old
  path; `--every N`, `--data`, `--deadline`, `--compile-timeout` added. `pnpm test262:equivalence` compares both paths on 216 files (identical).
- [x] Results page (2026-12-15): `docs/test262/index.html` (score, history graph, directory table, failure categories, per-test browser; the list is read from `results.jsonl.gz` in the browser). `pnpm test262:page` (`tools/test262-page.mjs`) rebuilds `data.js` and appends to `history.json` after a `run.ts --data` run.

- [x] "Could not infer type", first round (2026-12-16). Re-run one test at a time, many of the 24,975 were another test's error: `run.ts` gave every
  culprit of a batch the batch's first message (fixed). Fixed gaps: a nested or named function sees its own name (`.js`); every declaration of a `for`
  initializer is in the loop's scope; `new TypeError()` is typed; the other standard error classes exist; `a op= b` with a value only known at run
  time is typed like `a = a op b`; `this` in a static member is the declaring class. On the 25,379 test runs that had
  been recorded with that error: "Could not infer type" 18,792 → 15,467, pass 173 → 288, run and fail 146 → 222, crash 19 → 23, no pass lost.
  Most of the rest that moved now stop on classes as values (1,286 `llc` "global variable reference must have pointer type"). Whole suite not re-run.
  Left on purpose: names that are declared nowhere or are meant not to resolve (about 250 tests). Still missing: built-ins (Temporal, `eval`, Intl,
  `DataView`, `Function`, `$262`, `SharedArrayBuffer`, `Iterator`), `arguments`, `with`, dynamic `import`, `super` in object literals, `using`.
- [x] Classes and constructors as values (2026-12-16). A plain class is a value: a function whose properties are the statics and the prototype, typed
  `typeof A`. `new` and `instanceof` work on values; calling a class value without `new` is a `TypeError` (the class closure only throws, so no
  dynamic call pays a test). A native class used as a value is a compile error. Functions and classes have `name` and `length`; a named function has
  one value per module. `src/test/selfhost/class-values.test.ts`.
- [x] Inherited static members (2026-12-16): `Derived.describe()` resolves to the declaring class. `this` there is the *declaring* class, where
  JavaScript gives the class the call went through (accepted; `src/test/selfhost/static-this.test.ts` shows it).
- [x] `super` in a static member (2026-12-25): `super.m(..)`, `super.x` and `super.getter` are the parent's static members, inherited ones included, in methods,
  accessors, arrows, static fields and blocks, plain and native classes. `super` is renamed to the parent before inference, as `this` is to the
  declaring class (`_static-receivers.ts`). Refused: no parent, `super()`, a parent member that is only an instance one, a parameter or variable
  named like the parent, `super.x = ..` (JavaScript writes to the class the member runs for). Also fixed: a static method named like an
  inherited instance method did not link (`B.m$static`), one hidden by an instance method of a class between got that method's type, and
  `const f = A.m` took the instance method of the same name. test262, 307 files on `super` and static members: pass 18 → 24, none lost.
  `src/test/selfhost/static-super*.test.ts`.
  - [ ] Gaps seen on the way, all there without `super` too: `A.m()` where `m` is only an instance method compiles and calls it; `A[key]` with a key known at
    run time is "Cannot set type"; a class static block that assigns an unannotated static field in `.js` is "Could not determine the type of property";
    `[...B.gen()][0]` on a generator crashes in `.js`; `class B extends ns.A` does not resolve; a parameter named like the class hides what `this` means in a
    static member; `super.x` (not a call) in an instance method is "Could not infer type for 'super'";
    `super` in a class that extends nothing is refused where JavaScript reads `Function.prototype` / `Object.prototype`.
- [x] Built-ins as values, stage 2 (2026-12-20): `Math`, `JSON`, `Reflect`, `parseInt`, `parseFloat`, `isNaN`, `isFinite`, `Number`, `Object`,
  `Function`, `Array`, `String`, `Boolean`, `Symbol`, `BigInt`, `RegExp`, `Map`, `Set`, `WeakMap`, `WeakSet` and their statics are values (dialect
  intrinsics, built on first use, one per program); `constructor`, `instanceof`, run-time `call` / `apply` / `bind`. Written calls compile as before;
  in `.tsn` a built-in is a value only where `any` / `unknown` is expected. `src/test/selfhost/builtins-as-values.test.ts`. Not done: prototype
  objects and their methods (stages 3, 4), overrides, wrappers, descriptors.
  - [x] `Object.prototype` and `Function.prototype` are objects (2026-12-25), built by the program that writes them, with their methods as values that take
    any receiver. A function whose `this` is an `any` is handed the value itself by `call` / `apply` / `bind` (`null`, a `Map`, a `RegExp`), `apply` takes
    an array-like, and `Object.defineProperty` / `getOwnPropertyDescriptor` take a symbol key. `src/test/selfhost/builtin-prototypes.test.ts`.
  - [x] `Object.prototype` ends the prototype chains (2026-12-25), once the program has it, so what is added to it, changed in it or deleted from it is
    seen; not for `Object.create(null)`. `Object.getPrototypeOf` of a plain object, a class instance, a prototype and a function; a built-in under
    another name (`const O = Object; O.prototype`). `src/test/selfhost/prototype-chain-end.test.ts`.
  - [x] `Array.prototype` is an object (2026-12-25): the methods that only read take any value with a length, as ECMAScript defines them (missing elements
    are skipped, `length` up to 2^53 - 1); `Object.getPrototypeOf` of an array; a method the program adds to it is found by an array held as `any`. Arrays
    held as `any` got `lastIndexOf`, `splice`, `unshift`, `flatMap`, `entries`, the start position of `indexOf` / `includes` and the callbacks' `this`.
    `src/test/selfhost/array-prototype.test.ts`, `any-array-methods.test.ts`. The methods that write (`push`, `pop`, `shift`, `unshift`, `splice`, `reverse`, `sort`) change such a
    value in place, with the `length` they set, and throw where a write is refused: `array-prototype-writes.test.ts`.
  - [x] `String.prototype`, `Number.prototype`, `Boolean.prototype`, `Symbol.prototype` and `BigInt.prototype` are objects (2026-12-25): the string methods
    convert any receiver but `undefined` and `null`, the others take a value of their own kind only; `Object.getPrototypeOf` of a primitive; a method the
    program adds is found by a primitive held as `any`. A string held as `any` got `at`, `charCodeAt`, `codePointAt`, `lastIndexOf`, `padStart`, `padEnd`, the
    position of `indexOf` / `includes` / `startsWith` / `endsWith` and the limit of `split`. `src/test/selfhost/string-prototype.test.ts`,
    `primitive-prototypes.test.ts`, `any-string-methods.test.ts`. Refused by name: `localeCompare`, `normalize`, `substr`, `isWellFormed`, `toWellFormed`,
    `toLocaleLowerCase` / `UpperCase`, `toFixed`, `toExponential`, `toPrecision`, `toLocaleString` of a number or a BigInt.
  - [x] `Map.prototype`, `Set.prototype`, `WeakMap.prototype` and `WeakSet.prototype` are objects (2026-12-25, `prototype-collections.tsn`,
    `src/test/selfhost/collection-prototypes.test.ts`): `size` is a getter, a receiver of another kind is a TypeError, `Object.getPrototypeOf`, methods the program adds;
    `forEach` and the `entries` of a `Set` on one held as `any`. Refused by name: `union`, `intersection` and the other set methods. A `WeakMap` held as `any` is no `Map` any more,
    nor a `WeakSet` a `Set` (`weak-collections.test.ts`); their keys may still be primitives, and they still hold their keys.
  - [x] `RegExp.prototype` is an object (2026-12-25, `prototype-regexp.tsn`, `src/test/selfhost/regexp-prototype.test.ts`): `source`, `flags`, `global`, `ignoreCase`,
    `multiline` and `sticky` are getters, `test`, `toString` and `flags` take any object, `exec` a RegExp only. A RegExp held as `any` has these members at all
    (`any-regexp.test.ts`): `r.source` was `undefined`, `r.exec` no function and `String(r)` `[object Object]`. Refused by name: `compile`, `dotAll`, `hasIndices`, `unicode`,
    `unicodeSets` (the flags `s d u v` are read but do nothing).
  - [ ] Its limits: `RegExp.prototype[Symbol.match]`, `matchAll`, `replace`, `search`, `split` are `undefined`; `m.input` of a typed `exec` result does not compile (only `index` does);
    a function that returns an object or `null` hands over `undefined` for `null` through `any`, so an `exec` that returns `undefined` counts as no match instead of a TypeError.
  - [x] A method read off a value held as `any` (`m.get`, `[].push`, `"a".trim`) is the one of its prototype, for a program that names that prototype
    somewhere (2026-12-25, `src/test/selfhost/instance-method-values.test.ts`); any other program still gets the refusal by name.
  - [x] `forEach` of a `Map` or a `Set` skipped an entry when its callback deleted one, typed and through `any` (2026-12-25, `collection-walk.tsn`,
    `src/test/selfhost/collection-each-changes.test.ts`): entries get numbers at the first removal after a walk, and a walk finds its place by them (`entry-order.tsn`).
  - [x] `for..of` over a `Map` or a `Set`, or over its `keys()`, `values()` or `entries()` written in the loop, walked a copy: it visited deleted entries and missed added ones.
    It walks the collection itself, typed, through `any` and in a generator (2026-12-25, `collection-loop.ts`, `collection-walk.tsn`,
    `src/test/selfhost/for-of-collection-changes.test.ts`). A loop left early leaves nothing behind.
  - [x] An iterator kept in a variable (`const it = m.keys()`), a `keys()` called on an `any`, and a spread took a copy: see the iterator object below (2026-12-28).
  - [ ] In `.js`, `const m = new Map(); m.set('a', 1); m.forEach((v, k) => { if (v < 3) .. })` does not compile ("Failed to find overload" for `<`): the callback's
    parameters keep the type parameters `V` and `K` of an untyped `new Map()`. The same for `new Map([[1, 1]])` without type arguments, also in `.tsn`:
    `for (const [k, v] of m) console.log(v + 1)`.
  - [x] `new Map(x)`, `new Set(x)` and the weak ones take any iterable (2026-12-25, `collection-argument.ts`, `AnyIteration.list` / `pairs`,
    `src/test/selfhost/collection-from-iterable.test.ts`): whatever was no array crashed, and a string gave an empty set. A TypeError for what is not iterable and for an entry that
    is no object, which also closes the iterator. A `set` / `add` the program put in the prototype is not called: said with an error once the prototype was replaced.
  - [ ] `[...x]` crashes in the same way when `x` is an `any` that holds no array, a string or a generator: `AnyIteration.list` gives what it needs.
  - [x] On macOS each `try` cost about 3,500 instructions, and 6,900 when it threw: `setjmp` saves the signal mask with a system call. Native outputs (executables, `--object`) now use
    `_setjmp` / `_longjmp` (2026-12-25, `src/shared/exception-jumps.ts`, `src/test/exception-jumps.test.ts`): about 830 and 900. The driver renames both in the IR text of every module, as
    it does for the collector's allocator, so WebAssembly (where they are imports from `env`) and the IR written without `--arch` keep `setjmp` / `longjmp`.
    Not run: Linux, glibc and musl (both provide the pair).
  - [x] The `finally` of a `try` did not run when its `catch` body threw, and one that always returns did not compile without a `catch` (2026-12-25, `try-emit.ts`,
    `src/test/selfhost/catch-throws-finally.test.ts`).
  - [x] With `-O`, a local changed inside a `try` had its old value in `catch`, in `finally` and after, and a loop that tries again never ended (2026-12-25,
    `src/compiler/llvm/jump-safe-slots.ts`, `src/test/jump-safe-slots.test.ts`, `src/test/selfhost/try-locals-optimized.test.ts`, `try-optimized-ir.test.ts`): the address of each slot
    written under a handler and read after the jump goes to an empty `asm`, so LLVM has it in memory at each call. Not run: Linux (`llc` accepts the code for x64 and arm64, glibc and
    musl), and a `throw` in WebAssembly, where the host cannot come back into `setjmp` (no `throw` works there; a `try` that does not throw does).
  - [ ] `calloc`, `malloc` and `realloc` are declared with 32 bit sizes, which is not their C signature. LLVM therefore does not know them, and that alone keeps the fields assigned in a
    `try` of an object the function allocates itself (a `'use native'` class, `--no-gc -O`). Once the declarations are corrected those fields need the same care as the locals:
    `try-locals-optimized.test.ts` then prints `lost`.
  - [ ] An `--object` whose program makes an `Error` (`throw new Error("x")`) crashes when a C program calls it (macOS; `throw "x"` works): a runtime module's initialiser
    (`TypedArray$u8.constructor`, called before `main`) reads what another one has not set yet. Two such objects do not link together either: each defines the runtime.
  - [x] A typed `Map` or `Set` of more than 8 entries lost entries for its typed lookups after a `set`, `add`, `delete` or `clear` through `any` (2026-12-25,
    `src/test/selfhost/collection-any-writes.test.ts`).
  - [x] The getter and the setter in a descriptor are the functions of the program (2026-12-25, `accessors.tsn`, `src/test/selfhost/descriptor-accessors.test.ts`): the
    same at each read, with their `this` under `call` / `apply`, and may be given again where the property cannot change. Copying the descriptor of an object
    literal's getter to another object crashed. `this` in a function of a descriptor written in the call is an `any` (`membersThis`, as `ThisType<any>` in
    TypeScript): on an array it was `undefined`.
  - [ ] Seen on the way: a BigInt has no radix; `String.prototype == ''` and `Number.prototype == 0` are false; an array of built-in constructors (`[Number, Symbol]`) is typed as
    an array of their instances, so `prototype` is not found on its elements; the functions of the built-ins have a `prototype` (`String.prototype.concat.prototype`), where JavaScript
    has none; `trim` leaves Unicode spaces and line separators; `'ß'.toUpperCase()` and the final sigma of `toLowerCase`; `$\`` in a replacement; a symbol
    given as an argument where a string or a number is taken does not throw.
  - [ ] Its limits: it is a plain object (`Array.isArray(Array.prototype)` is false);
    `values`, `entries` and `[Symbol.iterator]` give arrays, not iterators; on a typed array a clear error; no `Symbol.species`; with more than 8 arguments
    through `call` an error. `flat`, `fill` and the others the runtime lacks are refused by name.
  - [ ] Seen on the way, older: writing a new numeric or symbol key on a `const` object literal in `.js` (`const o = { length: 1 }; o[0] = 1`) does not
    compile; `t[0]` on a typed array held as `any` reads `undefined`, and writing it throws; `for..in` and `Object.keys` list keys in the order they were
    added, where JavaScript lists index keys first; a typed array method with its second argument (`[1, 2].indexOf(2, 1)`, `[1].map(f, self)`) does not compile
    ("Missing parameter type 1"), only through `any` does it.
  - [x] A call on a value of a known type sees the method the program put in, or deleted from, a built-in prototype (2026-12-27): arrays, text, numbers, booleans,
    regular expressions, typed arrays, `Map`, `Set`, `WeakMap`, `WeakSet`. In `.ts` and `.tsn` a result that does not fit the type is a `TypeError`; in `.js` it is
    taken as it is. `'use native'` files call the methods of the class. A program that reaches no built-in prototype has no test and keeps its types: every module is
    searched while imports are resolved, before inference. `replaced-typed-calls.test.ts`, `replaced-collection-calls.test.ts`, `replaced-method-any-result.test.ts`,
    `typed-calls-without-prototype.test.ts` (all in `src/test/selfhost/`).
    Measured in instructions against 3e2c5c99. With the test: `samples/bench` at most +1.9%; loops that do little but `at` +13% (`-O`: +16%), `charCodeAt` +6% (+9%),
    `push` / `pop` +13% (+13%); a loop of `new Map` -19% (-17%), its instances share a table of methods. The compiler itself: about +0.25%, +908 KB (+6.2%).
    Without the test: no change of speed; +1.2 to 1.4 KB, and with a `Map` +2.4 KB (`-O`: +18.9 KB).
  - [ ] What still does not see a replaced method: the statics (`Math.max = f`), and `extends Array`, which does not compile.
  - [x] The calls JavaScript makes that are not written see it too (2026-12-28), in a program that reaches a built-in prototype: `for..of`, `...x`, `const [a] = x`,
    `Array.from(x)`, `new Set(x)`, `new Map(x)`, templates, `String(x)`, `+` and `join`, on values of a known type and on an `any`. In `.ts` and `.tsn` an element that does not fit the
    type is a `TypeError`; `.js` takes whatever the iterator gives. `replaced-implicit-calls-typed.test.ts`, `replaced-implicit-calls-any.test.ts` (in `src/test/selfhost/`).
  - [x] Only a program that can replace an iterator pays for the walks (2026-12-28, `iterator-reach.ts`): it names `iterator` other than for a method of a class without a base or
    for `x[Symbol.iterator]` called or read, or gets `Symbol`, a constructor or the prototype of an iterator into a place where a name worked out at run time can read or write
    it. The others cost what they did. One that can (instructions, `-O`, loops that do nothing else): destructuring 2 numbers 2.3 times in `.ts` and 55 times in `.js`, `for..of` over 2
    elements +37% and 12.5 times, over a long array +43% and 0% (accepted by the user, 2026-12-28).
    The rule counts on what `replaced-iterator-reach.test.ts` pins: `x['constr' + 'uctor']` is `undefined`, nothing copies the iterator of a class, `extends Array`,
    `Object.defineProperties` and `Reflect.defineProperty` do not compile. A step that changes one of these has to look at the rule again (methods read as values, `extends Array`).
  - [ ] Its limits: leaving a loop early (`break`, `return`) does not call the `return` of the iterator (nor does it on any `any`); a nested pattern (`[[a], [b]] = x`) takes all the
    elements of the outer one before it reads the inner one; a tuple of more than 10 elements is read as it is; `.js` keeps the type of a variable: `let t = 0; t += x` with a text in `x` is `NaN`.
  - [x] One iterator object for `Map` and `Set` (2026-12-28, `collection-iterator.tsn`): `keys()`, `values()`, `entries()` and `x[Symbol.iterator]()` give it whether the collection has a
    known type or is held as an `any`, and it can be held as an `any` itself. It walks the collection, so it sees what is added and removed, and stays finished once it is. In `.js` a
    replaced `keys()` gives what the function returns, and a member the iterator does not have (`.length`) reads as on an `any`; in `.ts` a result that is no such iterator is a `TypeError`
    that says so. The table of its members is linked only where a module calls one of those methods on an `any` or makes a value of an iterator (`member-tables.ts`).
    `src/test/selfhost/collection-iterator-*.test.ts`, `replaced-js-collection-iterators.test.ts`.
  - [ ] Its limits: `IterableIterator<T>` (and `Iterator<T>`, `Iterable<T>`) as the type of one crashes when it is used, as it did before: `MapIterator<T>` and `SetIterator<T>` work.
    The type is the one of a generator, which has another representation: a design comes first. `map` and `filter` run at once, and `map` from numbers to text gives `NaN` (from native integers, a wrong number);
    it prints as `[object]`; `m?.entries() ?? []` walks a copy; `entries()` of a `Set` of known type does not compile; `[1][Symbol.iterator]()` and `c[Symbol.iterator]()` on
    an instance of a class of the program do not compile; a method called by a computed name (`m[k]()`) fails on every native object held as an `any`.
    Arrays, strings, typed arrays and `matchAll` still give arrays: the next step.
  - [ ] Older, for every native object: a cast to `any` written inline loses the members (`(bytes as any).length` is `undefined`, `(map.keys() as any).next()` throws "next is not a
    function"), where `const v: any = x` keeps them. The inference drops the cast and retypes its operand (`replace` of `as`, `extensions/typescript.ts`); keeping it for native objects
    adds a wrapper to each `x as unknown as T`: to be designed.
  - [ ] Seen on the way, older: `xs[0]()` with `xs: any` and an index written as a number throws "0 is not a function"; `xs[i]()` works.
  - [ ] "A member it does not have reads as on an `any`" holds for the class registered with `missingReadsAsAny` only: every built-in should do so in `.js`.
  - [x] A native object returned by a function called as an `any` lost its members, and `typeof` said `symbol` (2026-12-28): `(() => new ArrayBuffer(8)) as any`, a method, a function
    held under a looser type. The function says which class it returns, and the module registers the members of that class when it starts. `returned-native-object.test.ts`.
  - [ ] Seen on the way, older: `x > 'A'` with `x: any` crashes; `o + ''` with `o` of an object type does not compile in `.ts`; `Array.from(set)` with an `any` throws
    in a program that reaches no prototype; `Number([3])`, and `this.k = 1` in a class that declares no field `k`, do not compile in `.js`; `[...map.keys()]` in `.js` crashes;
    `const copy = a; copy.push(3);` on one line does not parse.
    `const { [k]: a } = o` reads the member named `k`; `Object.assign(Array.prototype, { *[Symbol.iterator]() {} })` does not replace the iterator; a replaced `next` of the iterator of an
    array has no effect on a loop. The text `'__iterator'` as a key is taken for `Symbol.iterator`.
  - [ ] A property of a program whose name starts with `__` is not listed by `Object.keys`, `Object.entries` or `JSON.stringify`: the runtime keeps such names for itself (`_types.ts` and
    `collection-loop.ts` declare theirs one by one for that reason). `tools/selfhost-check` compares no program that loops over a `Map`.
  - [ ] Other ways to a built-in prototype give an error: `o.constructor.prototype` and `o.__proto__` with `o: any` holding an array (when it runs),
    `Reflect.getPrototypeOf` and `xs.__proto__` (does not compile). Older than 2026-12-27.
  - [x] The compiler itself no longer counts as a program that reaches a prototype (2026-12-28, `prototype-reach.ts`): a member named `getPrototypeOf` read from something else
    than `Object` is no call, and a prototype that only goes to a variable used as a condition or as an argument of `Object.getOwnPropertyNames` / `Object.getPrototypeOf`
    cannot be changed. Anything else counts. `typed-calls-without-prototype.test.ts`. When `Object.getOwnPropertyNames = f` works, writing it must count too, and so must
    a member `getPrototypeOf` of an alias of `Object` if it ever gives the prototype of a built-in (today it throws).
  - [ ] Not yet: the prototypes of the typed arrays, `ArrayBuffer`, `Date`, `Promise` and the errors; `Object.getPrototypeOf` of such an object and of a class that extends another
    (a clear error), and, in `.tsn`, of an object typed as one it gives nothing instead of `Object.prototype` when the program does not write that;
    `Object.prototype.toString` gives `Object` for a typed array and a promise; `__proto__`,
    `__defineGetter__` and the like are refused by name.
  - [x] An array literal of mixed values keeps what each element is (2026-12-25): `[1, Math][1]`, `[/a/, 1][0] instanceof RegExp`, also spread into one.
    `src/test/selfhost/mixed-array-values.test.ts`.
  - [x] A `[key, value]` literal inside another literal (`new Map<string, RegExp>([["k", /a/]])`) is the tuple declared there: each position is stored as it
    is read (2026-12-25, `src/test/selfhost/nested-tuple-literals.test.ts`).
  - [x] Labels in a tuple type (`[name: string, value: number][]`) are read and left out (2026-12-28, `src/test/selfhost/labelled-tuples.test.ts`).
  - [x] `o[key](args)` that finds no function throws a `TypeError` after its arguments, as `o.name(args)` does (2026-12-28, `computed-call-missing.test.ts`); it gave `undefined`.
    `o[key]?.()` gives `undefined` only when nothing is there, `o?.[key]()` skips an absent object. So a method JavaScript has but that cannot be read as a value yet
    (`r[Symbol.match]('abc')`, `m[k]()` on a native object held as an `any`) throws now too: it will work with the methods read as values.
  - [ ] Seen on the way, older: `o.name?.(x)` with `o: any` throws "name is not a function" where nothing is there (`o[key]?.(x)` is right); `o?.[key]?.(x)` does not compile;
    `r[key](x)` on a variable typed as a native object does not compile ("only supported on plain objects").
  - [ ] A cast that says something false about a native object is not checked: `map.values() as unknown as number[]` and `/a/ as unknown as number[]` are read as an array,
    which stops the program or gives wrong elements (JavaScript walks the first and throws on the second). It should be a `TypeError` where the value is no array.
  - [ ] Found with it, older: `type P = [string, number]; const p: P = ['a', 1]` gives IR that `llc` refuses (the tuple written at the variable, or in an array,
    works); `[string, number?]` does not parse; a literal given to `[string, ...number[]]` or `[string, number | undefined]`, and a rest parameter
    typed as a tuple (`...r: [string, number]`), give IR that `llc` refuses.
  - [ ] Found with it, older: `u ??= [["k", set]]` on an `undefined` array of tuples stops the program; `pairs[0]![1]` where the tuple has a name
    (`type Pair = [string, Set<string>]`) is read as `any` with a warning; `new C().list[0]` does not compile ("cannot be invoked without 'new'");
    `concat([["c"]])` on an array written `Array<string[]>` does not compile (`string[][]` does).
  - [ ] A native object (`RegExp`, `Map`, `Set`, `Symbol`) stored as its own type and read through a union is a plain object there: a `RegExp[]` (or `[/a/]`)
    passed or returned as `(string | RegExp)[]`, `a.push(...regexps)`, `f(...regexps)` into `any[]`, `concat`, a `Map<string, string | RegExp>` value.
    To decide by the user, with the open question of structural collections (a `Set<string>[]` given as `Has[]`), which is close to it. Options:
    - A. Convert where the type changes (parameters, returns, `push(...xs)`, `concat`, collection values). Arrays of one type cost nothing; every such
      place must be found, and each conversion of an array is O(n). It copies the array: a later `push` on the converted one is not seen by the original.
    - B. Every native object stored in a slot says what it is (`JSVALUE_REFACTOR_PLAN.md`, steps 5 and 6). Covers all cases and keeps one array; each
      store of a native object in an array of one type then makes a wrapper, and each read goes through it.
    - C. Leave it: the value reads as a plain object, without an error.
  - [x] A `const` or `let` that holds an untyped `[]` in `.js` is an `any` (2026-12-25): its methods and elements did not compile.
    `src/test/selfhost/untyped-empty-array.test.ts`.
  - [x] `[1].concat(x)` where `x` is no array, or an `any` that may be none, appends it (2026-12-25). In `.js` the result of such a call is an `any`.
  - [x] A class method read through an `any` and run with `call`, `apply` or `bind` had no `this` and crashed (2026-12-25).
  - [x] `for..of` over an `any` (2026-12-25): arrays, strings, `Map`, `Set`, typed arrays, objects with `[Symbol.iterator]()`; anything else throws a
    TypeError (`any-iteration.tsn`). A `Map` or `Set` is walked while it changes, as in the typed loops.
  - [x] A write past the end of an array (`const a = [1]; a[1] = 2`) makes it longer (2026-12-25), in `.tsn` too; it was lost, or written outside the memory
    of the array. Every write compares the index with the length. A gap reads as `undefined` (NaN where a number is wanted); elements that cannot be
    `undefined` (booleans, structs) allow no gap: a TypeError. `src/test/selfhost/array-writes-past-end.test.ts`.
  - [ ] A negative index: JavaScript stores `a[-1] = x` as a property named `-1`; here a write to it is a RangeError, as is an index of
    268435456 or more (arrays are dense).
  - [ ] A `Map` or `Set` that was walked and is then used as a queue costs 26% to 30% more instructions (1 and 10 live entries, without `-O`): each removal also shifts the numbers of the
    entries (`entry-order.tsn`). Not shifting the list when the first entry goes would lower it. Collections never walked, or never deleted from, pay nothing.
  - [ ] Older: `const m: any = make()` (or `make() as any`) where `make` returns a `Map` or a `Set`: the call is emitted as if it returned an `any`, so the value is not wrapped and
    `m.size` is `undefined`. Through a typed variable, a later assignment or an argument it is right.
  - [ ] Older: a `Map` held as `any` that is used as a queue (`q.set(i, i); q.delete(i - 1)`) keeps about 150 bytes a round, with the collector and without a loop
    over it (137 MB after 900,000 rounds). A typed one stays at 3 MB.
  - [ ] With `-O` the check of a write (`array-grow.ts`) costs 12.9% more cycles on `for (i < n) a[i] = i + r`, whose body is ten instructions (`439ebed6` to `0ae4183b`, medians of 7 runs:
    10.93 to 12.33 billion cycles); 0% to 1.3% on three other loops, and a bubble sort takes 10% less. A length kept in a register would leave 4.6%, marking the slow call `cold` gives nothing.
  - [ ] An idea to lower it, not built: check once before the loop, and run a loop without checks when the whole range is inside the array, the checked one otherwise. More code for each loop.
  - [ ] Tell LLVM (`!tbaa`) that an element never overlaps an array's own length and data pointer: 41% fewer cycles on that loop (10.92 to 6.42 billion, it is vectorized). Measured on
    the loop without the check only, by editing its IR; with the check inside the loop it gains nothing there, so it goes with the entry above.
  - [ ] Older: `console.log(a[7])` past the end of a `number[]` prints `NaN`, and `join` writes `undefined` for a missing element, where JavaScript writes nothing.
  - [x] `new Uint8Array(x)` where `x` is no length and no buffer (2026-12-25, `typed-array-argument.ts`, `typed-array-source.tsn`, `src/test/selfhost/typed-array-sources.test.ts`): an
    array was read as a buffer, a `Set` crashed, and another typed array shared its memory. The elements of an array, a typed array, an iterable or an object with a `length` are copied
    and converted, typed and through `any`; a negative length held as `any` is a RangeError.
  - [ ] Seen on the way, older: an `Int8Array` takes 8 bytes for each element and reads `undefined` (`RawPointer<i8>` is `i8*`, the compiler's pointer to anything); `Uint8Array.from` /
    `.of` do not compile; a negative length typed as a number is no RangeError; there is no `BigInt64Array`; `[..."ab"]` was empty (done, `any-spread.ts`).
  - [x] `2 * x` with `x` held as `any` read it as an integer (0 for 0.5), as did `/`, `-` and `%` with a whole number on the left (2026-12-25, `scalar.ts`, `any-arithmetic.test.ts`).
    A BigInt held as `any` beside a number is a TypeError (`numeric-operand.tsn`), at no cost for a number.
  - [ ] Older: two BigInts both held as `any` are computed as numbers, and so are `x++` and `-x` of one: `typeof (a * b)` is `number`, and digits are lost above 2^53.
  - [x] In JavaScript, `f('x', ...[1, 2])` and `f('x', 1)` with `function f(...a)` gave wrong values or did not build: an unwritten rest parameter was
    typed as one `any`, and is an `any[]` now (`_unwritten-parameter.ts`, 2026-12-25).
  - [x] `f(...x)` and `o.f(...x)` with `f` or `o` held as `any` passed the array as one argument (`AnyMembers.spread`; at most 8 arguments, as `apply`).
  - [x] In JavaScript, a spread into parameters that are no rest gave wrong values (`k(...[1, 2])` with `function k(x, y)` gave x = `1,2`): the
    arguments go in one list the parameters read (`spread-into-parameters.ts`, 2026-12-25). Typed code still refuses it with an error.
  - [x] `f.apply(..)`, and `f.call(o)` / `f.bind(..)` that need `this`, did not build with `f` of the same `.js` file: the runtime does them.
  - [ ] These built-ins do not build when called with a spread: `String.fromCharCode(...[65, 66])`, `Math.pow(...[2, 3])`, `[1, 2, 3].slice(...[1])`,
    `new Date(...[2020, 1])`. (`Math.max`, `split`, `indexOf` and `concat` do.)
  - [ ] `call`, `apply` and `bind` through the runtime are slow and allocate (2026-12-25, `-O`, instructions per turn of a loop; a direct call is 459):
    `t.call(o, i)` with `t` reading `this` 2,606, `f.apply(o, [i])` 2,367, `b(i)` with `b = f.bind(o)` 1,800; the same on a function held as `any`
    2,276 and 2,347. The peak is 240 to 270 MB over a million calls (2 MB for direct calls), all of it garbage that dies at once. `f.call(o, i)`
    is direct when `f` is declared at the top of the file and does not read `this`; nested functions and function expressions are not covered.
  - [ ] A function held as `any` has no `name` / `length`, so a bound one has `length` 0 and the name `bound `.
  - [ ] Older: a value typed by an alias of numbers is not seen as a number: `type D = number; (d: D) => d * 2` is "Failed to find overload", and `String(d)` does not link. An alias of texts works, and so do the types written in place.
  - [x] `Uint8Array`, the six other typed arrays that work, and `ArrayBuffer` are values with a prototype (2026-12-25, `intrinsic-typed-arrays.tsn`, `prototype-typed-arrays.tsn`, `any-typed-array-prototypes.test.ts`):
    `new C(3)`, `instanceof`, `x.constructor`, `Object.getPrototypeOf`, and the constructor and prototype they all inherit from.
  - [ ] Left out: `ArrayBuffer.isView(x)` and `Uint8Array.from` / `.of` called by name, `Uint8Array(3)` without `new` (does not compile instead of a TypeError), and `Int8Array`, `Uint8ClampedArray`,
    `BigInt64Array`, `BigUint64Array` as values (test262's `testTypedArray.js` names them all).
  - [ ] Older: `new (f(x))(8)` and a variable named `abstract` do not compile in JavaScript.
  - [ ] Older: a function called through `any` accepts any native object where it declares a native class: `size(b: ArrayBuffer)` given a `Token` reads the wrong memory (prints 0) with no
    error. A function records each parameter as 4 bits, "a native object" (`AnyMembers.argument`); it has to record which class.
  - [ ] An `ArrayBuffer` read out of an `ArrayBuffer[]` held as `any` has neither its members nor its names, and `new Uint8Array` of it is a TypeError: such an array does not say what it holds.
  - [ ] Older: reading past the end of an array of structs stops the program (a null address), and such an array held as `any` does not say what it holds:
    `u[0] as Point` reads wrong, and a write of anything is accepted.
  - [x] `yield` or `await` inside a `for..of` over an `any` that is no array or string gave `undefined` without end: walked as in a plain loop (2026-12-25).
  - [ ] Iteration, older: `break` out of a loop does not call the `return` of the iterator, typed or not; closures made in the body share one loop variable
    (`for (const n of xs) fs.push(() => n)`); `for..of` over a value typed `string` does not compile.
  - [ ] Seen on the way, older: `new Uint8Array([250, 5])` (and the other typed arrays) reads the array as if it were an `ArrayBuffer`;
    `if (++i > 4)` does not compile (`++` is given the comparison).
  - [ ] Seen on the way, older: `typeof this` in a function written in an object literal is always `object`; `this.x` there with an `undefined` receiver crashes.
  - [ ] Gaps: `new Number` / `new String` / `new Boolean` through the value throw; `WeakMap` / `WeakSet` values make and match plain `Map` / `Set`;
    `Number` and `String` as direct callbacks (`map(Number)`) stay a compile error; a function read through `any` with more than 8 arguments
    cannot be `call`ed / `apply`ed; a user function read through `any` has no `name` / `length` (a bound one is named `bound `).
  - [ ] A program that reads `.constructor` of an `any` value links every constructor intrinsic: about +89 KB and +3 s of compile time.
  - [x] A `...rest` function passed as a typed callback (2026-12-25; `[5].map(f)` gave `undefined`, `[1].map(Math.max)` crashed): a call through a
    type without a rest parameter reads the closure's flags and packs the arguments (`statements/closure-rest.ts`); an inline `(...a) => ..` no
    longer takes the type of the callback's first parameter; `Math.max` and static methods as values carry the flag. `src/test/selfhost/rest-callback.test.ts`.
  - [ ] Seen on the way, already on `main`: the callbacks of the typed array methods never get the array, their last argument (`[5].map((...a) => a.length)`
    gives 2, not 3); a function of single parameters called through a `...rest` type (`const g: (...xs: number[]) => number = (a, b) => a + b`) gets
    the packed array as its first; spread into
    a call of an `any` function (`h(...list)`) passes the wrong arguments; `[1, 2, undefined].join()` prints `undefined`; `{ add: function add() {} }`
    does not compile.
- [x] A `.js` module with a top-level function or class *and* top-level statements (or an entry point) emits `main` without a terminator (seen
  2026-12-16, fixed 2026-12-22: `main`'s body is the program scope's block; `src/test/selfhost/js-entry-point.test.ts`). Statements next to a `main`
  function run before it, at module initialisation.
- [ ] Smaller gaps seen 2026-12-16: a function value with native integer parameters does not work through an `any` call (`const g: any = (y: i32) => y;
  g(7)` gives 0); `x instanceof obj.C` reads `obj.C` as a type; methods named `ctor` or `prototype` may collide with the class's globals; nothing
  checks the type of an assigned value (`const c: string = 5` compiles), so `typeof A` against `A` is only checked where types are otherwise checked.
- [ ] `var list = [1]; list[0] = 5` in `.js`: "Indexed assignment is not supported on this value".
- [x] Merge `shapes` into `test262` (descriptors, accessors, `TypeError`, `inline` functions).
- [x] Merge `test262` back into `shapes` (2026-12-13).
- [ ] Re-check the `built-ins/Array` subset run (before 2026-12-13): 22 of 2,676 passed. The main compile errors were untyped JS inference, `function` as an
  object property value, numeric object keys, and `assert.throws(TypeError, ..)` (a constructor as a value). Some may be fixed since.

- [ ] Phase A, plain JavaScript. Left: top-level statements as the entry point in the runner; `.js`
  parsed without the TypeScript plugins; harness files compile unmodified;
  unknown globals (`Function`, `ArrayBuffer`, `globalThis`, `eval`);
  a `.js` catch
  parameter is not `any` (`e.name` cannot be typed); `this` in plain functions; non-ASCII
  letters in identifiers; `#x in o`; destructuring assignment used as a value; `"4" - 1` (no operator for a string).
  - [x] Generators below the top level (2026-12-20): `function*` nested in functions and blocks (declarations and expressions, with
    captures), `*m()` in classes (instance, static, `[Symbol.iterator]`) and object literals. The generator's class is declared at the top
    level of its module; a `.tsn` element type is kept (local classes too). Tests: `src/test/selfhost/nested-generators.test.ts`. The
    5,093 test262 runs that failed on these (2,618 files) now give 1,225 pass, 905 fail, 16 crash, 2,947 compile errors.
  - [ ] `async function*` is refused with a clear error (836 of those runs).
  - [ ] `yield` used as an expression (`x = yield`): "Could not infer type for 'yield'" (565 runs).
  - [ ] A generator that iterates itself (`yield* walk()` in `walk`) does not type, at any level.
  - [ ] A running generator that calls its own `next()` crashes instead of throwing `TypeError` (16 runs).
  - [ ] Generator objects have no prototype: no iterator helpers (`map`, `find`, ..), `GeneratorPrototype`, `instanceof`.
  - [ ] `for-of` over an `any` value (so a generator held in a `var`) is not supported.
  - [ ] A `.js` method reading a field only the constructor assigns: "cannot access v on Box" (reduced 2026-12-25). Shortest program:
    `class Box { constructor(v) { this.v = v; } get() { return this.v; } }`. The order of the two and what is assigned (`v`, `2`) make no difference;
    declaring the field without a type (`v;`) gives "Could not determine the type of property 'v'" instead.
  - [x] `made[key]` on a class instance in `.js`, `key` known at run time: "Cannot set type" (2026-12-25, `src/test/selfhost/computed-key-on-instance.test.ts`).
  - [ ] `made[key]()` there: "cannot access undefined on A".
  - [ ] `new class { .. }` crashes the compiler (`instantiate.ts`, "reading 'name'"; 14 runs).
  - [x] Local classes that capture (2026-12-17). Each evaluation of the declaration makes a new class; the constructor and methods are
    closures over the function's variables (`src/compiler/llvm/plugins/statements/captured-class.ts`). Classes that capture nothing are
    still moved to the module. Tests: `src/test/selfhost/captured-classes.test.ts`. The 642 test262 runs that failed on such a class went
    from 0 to 94 pass (20 fail, 528 compile errors).
    - `native` and `owned` classes cannot be declared in a function at all (parse error "Multiple plugins matched"), so they cannot capture.
    - `super()` inside an arrow in the constructor of a class whose base captures does not compile.
  - [ ] Found while measuring the runs above; all of them also happen without any captured variable:
    - A getter that returns nothing, read through an instance: internal TypeError in `convertResult`.
    - Field initializers of a derived class run before `super()`.
    - A static and an instance accessor of the same name: the types keep one of them, so a typed read of the other fails ("Unable to find the
      static getter"), and untyped code finds only one (classes that capture define both).
    - A static method called through a value typed `any` throws "Uncaught exception".
    - `new a[0]()` and `x instanceof a[0]` do not compile.
  - [x] Destructuring and unannotated parameters of class methods and constructors (2026-12-17). The method signature had no type for a
    parameter without an annotation ("Unable to determine the signature of method"), and a constructor parameter could not be a pattern.
    In `.js` every unannotated parameter of a method or constructor is `any`, whatever its default. A literal passed to `new` is built as
    the constructor's parameter says (`new C([1, 2])` for `i32[]` read the second element as 0). Tests:
    `src/test/selfhost/class-method-destructuring.test.ts`. The 920 test262 runs (460 files) that failed on the signature went from 0 to
    774 pass (118 fail, 28 compile errors: `[,]` elisions in a default, more arguments than parameters).
  - [ ] Seen on the way, all outside class methods, not fixed:
    - Fixed (2026-12-17): arrays read wrongly by `i32[]`. An unannotated literal of native numbers is an `i32[]`; `number[]` /
      `Array<i32>` where `i32[]` is read, and the reverse, is a compile error (a generic `g<T>(a: T[])` is compiled once over slots,
      so it refuses an `i32[]` too); `...v: i32[]` is built as a typed array; `i32[]` has `for-of`, spread, `filter`, `join`,
      `reduce`, `toString` and `console.log`. Tests: `src/test/selfhost/native-arrays.test.ts`.
    - [ ] Left there, not fixed:
      - A generic `g<T>(a: T[])` cannot take an `i32[]` (it would have to be compiled per element type).
      - Generic `at<T>(a: T[]): T` given a slot array of native elements returns 0 to the caller (the raw slot is read as a value).
      - `[1.5, ...a]` with native `a` gives `undefined` for the spread elements.
      - `i8` is not a type name the compiler knows (`(0 - 1) as i8` fails: "cannot be converted to ptr"), although `llvm.d.ts` declares it.
      - In a runtime class, `"" + (this.data[i] as number)` with `this.data[i]: T` fails to compile ("Expected argument 0 ...").
      - `i32[] + ""` (the array on the left) has no overload; `x.length` / `x[0]` on an `any` holding an `i32[]` give `undefined`.
      - [x] An `any` holding an `Array` converted to "[object Object]" as text (2026-12-22, `object-to-primitive.test.ts`): it is its elements joined.
    - A top-level `.js` function types a parameter by its default: `function f(x = 1)` called as `f('s')` does not compile, and
      `function m([x] = [])` emits `alloca void`.
    - A `.js` class needs its fields declared with a value (`this.sum = 1` alone: "cannot access sum"; `sum;`: no type).
  - [x] Object-literal `get` / `set` (`this` in them is typed `any`).
  - [x] `this` in an object-literal method (`{ f() { return this.n; } }`) is the literal, as in TypeScript; in a function expression it is the
    literal when the function is a property value, else `any`; `function f(this: T)` types it (2026-12-15). A call as `o.f()` leaves the
    receiver in the closure ABI's `__tsn_this` slot (closure flag 4 marks a function that reads it); a call without receiver sees `undefined`.
    Not done: `ThisType<T>`; a declared function reading `this` with no `this:` annotation is still the error "Could not infer type for 'this'" in
    `.tsn` (`any` in `.js`); constructor functions (`function G() { this.x = 1 }` with `new G()`); `this` through `bind`; a non-object `this`.
  - [x] `var`, dynamic `+`, function and class expressions, classes and functions declared inside functions.
  - [x] Class and object members (static blocks, computed and literal names), parameter pattern defaults, comma,
    unary `+`, `$` and `\u` escapes, every numeric literal form, `for` heads with existing targets, destructuring assignment.
  - [x] Untyped values in `.js` are `any`; `isNaN` / `isFinite`; `Symbol`; `BigInt` (arithmetic other than `+` on two
    values that are both only `any` still works on doubles).
  - [ ] `BigInt`: `asIntN` / `asUintN`, `toString(radix)`; division by zero and a negative exponent throw `TypeError`
    (should be `RangeError`).
- [x] `Object.prototype` methods callable on values (2026-12-17): `hasOwnProperty`, `propertyIsEnumerable`, `isPrototypeOf`, `valueOf`,
  `toLocaleString` and `toString` are built-in members in `any-members.tsn`; a function the object holds under the name is called first. A
  plain-object member its static type does not declare is checked at run time (it segfaulted, and `toString` printed `[object Object]` over an
  object's own). On the 758 runs that failed with "`hasOwnProperty` is not a function": 570 pass, 188 fail, only these runs re-run.
  - [ ] The rest of the 188: getter / setter identity through `getOwnPropertyDescriptor`; `Date.prototype` members are not own properties; keys
    that need ToPrimitive (`new Number(123)`; an object with `toString` works since 2026-12-22); the `var` index bug below.
  - [ ] Still not as JavaScript: reading the methods as values (`Object.prototype.hasOwnProperty.call`, `typeof o.toString`: built-ins as
    values); `Object.create(null)` has them too (no `Object.prototype` on the chain); a function's `length` / `name` are not own properties;
    `toLocaleString` of a number or an array; `f.hasOwnProperty(..)` on a statically typed function is a compile error;
    `toString()`, `String(o)` and `'' + o` on an instance typed as a class without a `toString` ignore the one a subclass has (static dispatch;
    held as `any`, they find it since 2026-12-22, `object-to-primitive.test.ts`).
  - [x] `a[i]` with a key known only at run time (a `var` index is `any`; 2026-12-17): the box was taken to hold a plain object, so arrays and
    strings read `undefined` and writes threw. Reads, writes (also `a[0] = 5` on an `any`) and calls `fns[i]()` now ask the value what it
    holds (`AnyMembers.readByKey` / `writeByKey`; a write past the end fills with `undefined`, there are no holes). Also in `.tsn` on `any`.
    Tests: `src/test/selfhost/dynamic-index.test.ts`.
    test262, only the 756 runs picked for it (failed or crashed and index with their own `var`, plus the `ident-name-*` failures), against the
    commit before: pass 12 to 64, crash 498 to 438, fail 246 to 254, no pass lost; the 24 `ident-name-*` failures pass.
  - [ ] Seen on the way, not fixed:
    - `fns[0]()` (a constant index) on an `any` array: "0 is not a function".
    - A `var` with a type annotation in `.tsn` is hoisted without it, so it is `any` (`var n: i32 = 1; n = 'x'` compiles).
    - In a runtime module, `x < a || y > (b)` is parsed as a generic call.
  - [x] A `.js` program with a function declaration and a top-level statement calling it emits `@main` without `ret` (`llc` refuses it).
    Fixed 2026-12-22, same cause as the entry above; `src/test/selfhost/js-entry-point.test.ts`.
- [ ] Phase B, object model: prototype chains, own-key order, functions as objects (`length`, `name`, `call` / `apply` / `bind`, `arguments`), symbol keys hidden from key listings and `getOwnPropertySymbols` (`Symbol` itself is done), the abstract operations, shortest round-trip number to string, intrinsics through a realm pointer.
  - [x] Descriptors and accessors (on `shapes`): property attributes in shapes, accessor slots, `Object.defineProperty` /
    `getOwnPropertyDescriptor` / `getOwnPropertyNames` / `freeze` / `seal` / `preventExtensions`, `TypeError` on refused writes.
  - [x] A getter or setter given to `defineProperty` gets `this` (`any`; 2026-12-15, `userGetter` / `userSetter` hand the receiver over with `tsn_set_this`).
  - [x] `getOwnPropertyDescriptor(..).get` of a class accessor can be called with `.call` / `.apply` (2026-12-15: `call` / `apply` on a function known only at run time, `AnyMembers.onFunction`, at most three arguments; `bind` on an `any` function is still missing).
  - [x] `console.log` prints `[Getter]` / `[Setter]` / `[Getter/Setter]` for an accessor instead of calling it (2026-12-15, `inspect.tsn`).
- [ ] Phase C, language semantics (destructuring, classes, generators, TDZ, per-iteration bindings, async and a microtask queue, …).
- [ ] Phase D, early errors as `SyntaxError` (can run in parallel with C).
- [ ] Phase E, built-ins as dialect classes (Object → Error → Array → String → … → Temporal → Atomics). Map and Set become fully compliant; decide header or `JSNative` for them.
- [ ] Phase F: `eval` / `new Function` behind `--eval` (interpreter first, then an ORC JIT).
- [ ] Phase G: modules, dynamic `import()`, top-level await.
- [ ] Phase H: host hooks (`$262`, realms, agents).
- [ ] Phase I: annexB and intl402 (own CLDR, Unicode and tz tables as submodules).
- [ ] Proxy: `apply` / `construct`, the remaining traps, `Proxy.revocable`, typed records behind a proxy.
- [x] Async core, I/O half (2026-12-14): `node:fs/promises` and `spawn` non-blocking, written in the dialect (`io.tsn`, `io-darwin`/`linux` pairs). Run on macOS arm64 only. Left: output streams of `spawn`; directory listing on x86_64 macOS (`opendir$INODE64`); an explicit compile error on wasm; the I/O code stays on the collector (user decision 2026-12-14; limits in §6).
- [ ] Parallelism: profile first (user, 2026-12-14); parallel parse dropped for now (parse is 1.6% of a self-compile), parallel emit with forked processes may be proposed after the profile.
- [ ] Library gaps: `Buffer`, `URL`, `matchAll`, a real `JSON`, `process.env` / `platform` / `stdout.write`, `readdirSync` / `statSync` / `mkdirSync`, float parse in `Number(x)`.
- [ ] RegExp: backreferences, named groups, lookbehind, unicode classes. (The `(a*)*` empty-loop guard: done 2026-12-23.)
  - The objects of a pattern share one matcher and its `slots` (`regexp-cache.tsn`): code that calls a function between two matches must first read all it
    needs from the match (`string-replacer.tsn` collects the results of `exec`, which are copies).
  - [ ] Differences from Node seen on 2026-12-23, left as they were: `search` ignores the `y` flag; `.` accepts U+2028 and U+2029; `split` with a
    pattern that matches the empty string does not split into characters, and leaves out the groups; `replace` and `match` put `lastIndex`
    back instead of updating it as JavaScript does.
- [ ] Typing gaps met in the RegExp work (2026-12-23): a type named only in the annotation of a variable (`const bytes: Uint8Array = text.buffer`, no
  `new Uint8Array` in the file) is not imported implicitly (`resolve-import/global-imports.ts` counts parameters only), so `.length` is read as
  `any`: a warning, then a wrong number; `x += y` with two `u32` has no overload (`x = x + y` works).

## 5. Language and backend gaps (probes of 2026-11-30)

→ `SELF_HOST_PLAN.md` "Pending: known gaps" and "Pending: language / backend gaps"

Most of these were found before the fixed point and **have not been re-checked since**. Write a failing test before fixing one;
drop it here if it already passes.

- [ ] A method read through an interface-typed value does not find a class field. An `instanceof` narrowing stays on the variable afterwards.
- [ ] `Array.isArray` is static. `typeof x === 'function'` on an `any` is static.
- [ ] A computed key in a spread literal; destructuring defaults; in typed code, a call spread into non-rest parameters.
- [ ] `o[key]` on an `any` compiles to pointer arithmetic; indexed access on a boxed `any` needs `Value.indexAt`.
- [ ] Indexed-access types (`X['tokens']`) are not resolved natively.
- [ ] `new Set([x])` / `new Map([[k, v]])` with iterable arguments; iterator helpers on Map, Set and `Object.entries`.
- [x] A `this:` parameter on a function expression shifts every argument (2026-12-13: it is type-only in every signature).
- [ ] A `function` inside a class method that uses `this` reads the method's `this`, like an arrow (silent; JavaScript does not), with or without a `this:` annotation.
  Outside a method it gives "Could not infer type for 'this'". A `this:` annotation neither types `this` nor binds it to the object of the call.
- [ ] In typed storage, `null` and `undefined` are the same (`x === null` is true for a missing value).
- [x] `(x as any).y` is still typed as the class of `x` ("cannot access y on P"). (`any` matched the marker parameter of the `x!` overload of `as`, so the cast was read as `x!`; 2026-12-13, `src/test/as-cast.test.ts`)
- [x] `-r` with an absolute `-o` path runs `.//abs/path` and fails with "No such file or directory" (exit 127). (2026-12-14, `src/test/cli-run.test.ts`)
- [ ] A native build whose `-o` path has a space fails at link: the toolchain commands in `cli.ts` are shell strings with unquoted paths.
- [x] A ternary of string literals or `string | undefined` passed to `puts`, or printed, gives garbage. (2026-12-13: did not reproduce on native arm64, tests in `src/test/selfhost/string-ternary.test.ts`; the self-hosted build, x64 and wasm were not re-checked.)
- [x] A string-keyed `Map` / `Set` asked for a number crashes. (2026-12-13: `get` / `has` / `delete` find nothing, integer types included; `src/test/selfhost/collection-number-key.test.ts`)
- [ ] `add` / `set` with a number on a non-empty string-keyed `Map` / `Set` crashes.
- [ ] Callbacks returning a non-boolean are coerced only for arrows typed by their callee.
- [x] An `export const n = 8` imported inside a cycle is read as a double.
- [ ] Inside an import cycle, an unannotated `export const` with a boolean, negative or computed initializer (`true`, `-4`, `2 + 3`) is reported as "does not export" when the module that exports it is reached first (checked 2026-12-23: right in the other order); annotate its type.
- [ ] A function without a return annotation looks `void` to a module that imports it (`todo` test in `javascript-syntax.test.ts`).
- [ ] A pattern default over an empty array fails type checking (`let [[x] = [4]] = []`, `[m = 4] = []`).
- [ ] `X ?? []` on arrays of a generic reads `never`.
- [x] A list export `export { f }` of an unexported function becomes internal. `export const f = () => ..` is not callable from another module. (2026-12-13: a listed function or variable is exported like `export function` / `export const`; `export const` arrows were already callable; `src/test/export-forms.test.ts`)
- [x] An exported arrow `const` imported through a re-export (`export { f } from`, `export * from`) crashes (SIGBUS): the importer calls the global as a function. (2026-12-14: an imported name is followed to the module that declares it, `resolve-import/export-origin.ts`; `src/test/export-forms.test.ts`)
- [x] A renamed list export (`export { g as h }`) cannot be imported under its new name. `export default g` of a local function fails to compile when imported. (2026-12-14: also `export default function f`, whose body was dropped by both backends. A listed plain `function f` is now the symbol `<module>_f` on LLVM, as `export function f` is.)
- [ ] Exported classes under another name: `export { C as D }` and `export default class C` imported as `E` do not compile (probed 2026-12-14). Renamed exports of types and generics are untested.
- [ ] `export default <expression>` (`export default 42;`) does not parse.
- [ ] A variable called `inline` does not parse where it starts an expression (`if (inline && ..)`): the word is taken for the `inline function` keyword.
- [ ] Exported `const` / `let` symbols are not named after their module: two modules that declare an exported `v` do not link (`duplicate symbol`), even when one is exported as `w`.
- [ ] A class is not a value in the dialect.
- [ ] `switch` on a double; switch-based narrowing.
- [ ] A rest-declared function value implemented with fixed parameters gets its arguments packed into one array.
- [ ] `Exclude<..>` / `Extract<..>` as a return type (fix belongs in the type checker).
- [ ] An instance method of a class imported into a runtime module is declared without `this`.
- [ ] Contextual type for object-literal arguments of calls.
- [ ] Classes: abstract methods, interfaces as runtime values, static accessors.
- [ ] Plain objects: dynamic keys on class instances, `o[k] += 1`, number keys, property order.
- [ ] Closures: `this` in arrows inside methods, mutated captured parameters, `arguments`, `const f = obj.method; f()`, calling a field typed by a generic function alias.
- [ ] Exceptions: `catch (e)` is always `Error`; `e.name`; stack traces.
- [ ] Arrays: `indexOf` / `lastIndexOf` compare by identity; a `reduce` returning a string element from `""`.
- [ ] Map / Set: `forEach`, WeakMap, iteration beyond `for..of`.
- [x] Strings: empty string is truthy; the `substring()` length bug; `u32.toString()`; `toString()` on a number in an imported module (2026-12-13; only `&&` still needed a fix, see `SELF_HOST_PLAN.md`).
- [x] `||=` / `&&=` follow JavaScript, and `a || b` / `a && b` on numbers give an operand instead of a boolean (2026-12-13; the compound is `a || (a = b)`; `src/test/logical-assign.test.ts`). Not tested on `owned` targets.
- [x] `+=` and the other compound assignments, `++` / `--` and `??=` evaluate the target's object and key once, and `??=` only assigns a nullish target (2026-12-14; a `held` reference node, `parser/expressions/held-reference-expression.ts`). The binary emit plugin and the binary type inference no longer branch on operator names: the hooks are in the operator definitions (`compiler/plugins/operator-emit/`, `operator-types/`). Left: the `as` / `satisfies` check in `semantic/plugins/type-inference/binary.ts`.
- [ ] `typed[i] += n` on a `Uint8Array` fails with "Could not infer type for binary expression '+'" (`typed[i] = typed[i] + n` works).
- [ ] `++` on an element of an `inline id: i32[4]` field fails with "Failed to find overload".
- [ ] In an array of `struct` values, `points[0].x = 4` writes to a copy: it then reads 0.
- [ ] `holders[0].p.x = 4` (a `struct` field of a native class held in an array) emits invalid LLVM IR.
- [ ] `a && b` of unlike types (`n && "x"` with `n === 0`) is `undefined`, not `a`.
- [ ] `toString()` is missing on `i64` / `u64`, and `toString(radix)` on every number (compile error).
- [ ] `switch (true)` with non-constant `case` expressions (`case !s:`) emits invalid IR.
- [ ] Overloads: `u32` vs `number` is ambiguous (`i < arr.length`); add a tie-break in `findOverload`.
- [x] Script-mode top-level variables are visible to functions, closures and class methods (2026-12-22, `compiler/llvm/script-globals.ts`): those
  that a function uses are globals, given their value where they are declared; the others stay locals of the generated `main`. The variable of a
  `for (let n = ..)` no longer replaces an outer `n` after the loop, in scripts and in functions. Tests: `src/test/selfhost/script-globals.test.ts`.
  - [ ] No temporal dead zone: a `let` / `const` read by a function before its declaration ran gives `undefined` (0 for a number), not a `ReferenceError`.
  - [ ] `globalThis` is not known, so a top-level `var` is no property of it.
  - [ ] A top-level `var` with a value, in a `.js` module that is imported or has its own `main`, does not compile ("Cannot assign this value to the
    assignment target"): `var w = 'w'; export function show() { console.log(w); }`. The module's global is an `i32`; a script takes the inferred type.
  - [x] A native `Map` given where a structural type is expected (`{ has(name: string): boolean }`) works (2026-12-23): a `Map`, a `Set`, an
    array or a string is held as a value that says what it is, and its members are found as those of an `any` are. A regular expression, a typed
    array, an instance of a `native class` and a number are refused, with their place; through `any` they are a `TypeError`. A method an object does
    not have is a `TypeError` too, not a crash. `structural.tsn`, `_structural.ts`, `structural-emit.ts`; tests: `src/test/selfhost/structural-*.test.ts`.
    - [ ] What holds or gives such values is refused with its place, as nothing converts it there (`src/test/selfhost/structural-indirect.test.ts`): with
      `type Has = { has(n: string): boolean }`, a `Set<string>[]` as a `Has[]`, a function or method giving a set as one giving a `Has`, a callback
      `(x: Has) => ..` where sets are passed, a set as the `T` of `<T extends Has>`. Making them work is open: conversion on read, or one copy per class.
    - [x] After `class Box<T extends Shape> { .. }`, `class Holder<T> { value: T; .. }` read its values as objects: `new Holder<number>(5).value` was
      `NaN` (2026-12-23, `src/test/selfhost/type-parameter-scope.test.ts`; a `Holder<Set<string>>` works there too).
    - [x] A member found by `in` can be iterated: `'k' in value` narrows a union (`_property-fact.ts`), as a fact of the operator's own `narrow` hook.
    - [ ] Older: `'a' in new C()`, with `class C { a?: number }`, is false for a field that was given no value; in Node it is true.
    - [x] A call that gives nothing is `undefined` as an operand of `&&`, `||`, `??` or a branch of `?:` (`void-value.ts`), as in `return n && note(n);`.
    - [ ] Older: `const r = note();`, with `note(): void`, does not compile ("Variable initializer of 'r' did not produce a value"); in Node `r` is `undefined`.
    - [ ] Older: an indexed type with a number is read as an array of that fixed length, as `u8[33]` is (`array-plugin.ts`): `typeof (x as Parameters<typeof f>[1])`,
      with `function f(a: string, b: number)` and `x: unknown = 3`, is `object`. A cast to such a type is therefore not checked for native values (`isUnresolvedIndex`).
    - [x] `[2, 3].reduce((a, b) => a + b, 0)` was 2 in a program that declares its own `interface U` (2026-12-24, same test).
    - [ ] Older, SILENT WRONG RESULT: an array variable stored in an `any[][]` keeps the element kind it was built with. `const b = [true, false]; const g: any[][] = [];
      g.push(b); g[0].push("a"); g[0][0] = "b"; const x: any = g;`: `typeof x[0][0]` and `typeof x[0][2]` are `boolean`, `string` in Node. (A literal pushed there is right.)
    - [ ] `undefined` held as `any`, given where an object type is declared, crashes when a member is read (older): `const v: any = undefined; look(v)`.
      So do `0` and `false`, held as absent. Node throws a `TypeError`.
    - [ ] A number held as `any` has no members where an object type is declared: `{ toFixed(n: number): string }` is a `TypeError`, Node calls it.
    - [x] A native object held as `any` knows the names of its members (2026-12-24, `native-names.tsn`): with `native class Token { value: string }`,
      `(token as any).absent` is `undefined` and `'value' in token` is true, as in Node; `(token as any).value` is a `TypeError`, as nothing can read it there.
    - [ ] Since this change, `new Proxy(target, {})` with an array or a boolean as `target` can be refused at compile time ("cannot stand for"), where
      it compiled and then failed or crashed: 10 results of test262 (8 `fail`, 2 `crash`, in `built-ins/Proxy` and
      `built-ins/Array/prototype/concat/is-concat-spreadable-proxy.js`), none that passed (2026-12-24). An array is a valid target in JavaScript.
    - [ ] A native object, a `Map` or a `Set` stored in a `Map<.., any>` or a `Set<any>` is stored without what it is (`Value.toSlot`, so that keys keep their
      identity). With `const m = new Map<string, any>(); m.set('k', new Set<string>(['a']))`, `(m.get('k') as Has).has('a')` is a `TypeError`; in Node it is true.
    - [ ] An element of a `Token[]` read as `any` has no known names: `(tokens as any)[0].value` is `undefined`, not a `TypeError` (older).
      Through an object type it is the other way round: a member the class does NOT have is a `TypeError` where Node gives `undefined`, as the names are not known
      (`refuseUnknown`, structural.tsn). `native class Leaf { type = "leaf" }`, `class Plain { kids: Leaf[] }`: `const r = p as Record<string, unknown>;
      (r['kids'] as unknown[]).forEach(k => (k as Record<string, unknown>)['source'])` throws; the same for a value out of a `Map<string, any>`; a field, or an
      array literal passed directly, is right. It broke the self-compiled compiler once (2026-12-25, `_static-receivers.ts`); code that walks the AST loops over `Object.keys`.
    - [ ] `Object.keys` and `JSON.stringify` find nothing in a native object (older).
    - [x] A getter or a setter declared in an interface is a property of it: the parser left them out, so `in` took such an interface out of a union.
    - [ ] `===` between two equal strings held as `{ length: number }` compares their addresses.
    - [x] `forEach` of a `Map` held as `any` or as an object type is found (2026-12-25): `const m: any = new Map([['z', 1]]); m.forEach(..)`.
    - [ ] The absent result of an optional call in an array literal is not `undefined` (older): `const r = [p.a?.(), p.b?.()]; r[1] === undefined` is
      false when `p` has no `b`.
  - [ ] Seen on the way, all older: a function named `set` cannot be called at the start of a statement (parse error); `fs[0]()` on an array of
    functions and `[].join('-')` on an untyped empty array do not compile; `const fact = n => n <= 1 ? 1 : n * fact(n - 1)` is not inferred.
- [ ] Array-typed public fields of imported classes (`r.caps[0]`).
- [ ] Wide natives (i128 / u128): box with a warning.
- [ ] Core cleanup: `lowerSemanticType` special-cases `String`; `string-usage.ts` injects `#Map` / `#Set` / `#RegExp`; `MapClassType` / `SetClassType` / `ArrayClassType` in `_types.ts`.
- [ ] The implicit `ECMAScriptArray` import is skipped for in-memory snippets. Runtime files need `uint8array` imported before `string`.
- [ ] Narrowing on member chains; invalidating a narrowing on reassignment (`state-glossary.md` §13).
- [ ] `.tsn` is not tried by import resolution (§13).

## 6. Ownership

→ `OWNERSHIP_PLAN.md` §6

Stages 0 to 6 are done.

- [ ] Ownership attribute on types.
- [ ] Warning for a leaked `Lend` (never released, passed on or returned).
- [ ] Closure capture by move: needs a decision (closures are never freed).
- [x] Arrays of owned values: `T[]` owns its destructible elements (2026-12-14, stage 7d, callbacks included; `src/test/ownership-arrays.test.ts`).
- [x] 7a. Cross-module checks and destructors (2026-12-14). Left: `Lend` callbacks and `OwnedMap` stay per module.
- [ ] 7b. Recursive types (`next: Node | null`).
- [ ] 7c. Owned module globals: what happens at exit, and moving out of a global.
- [ ] 7d, rest: owned `Text`, `Buffer`, `Arena`; iteration on `OwnedMap`; `T[][]`; callbacks that read `this` or other objects of their scope; free the array `filter` returns and the ones `flatMap` empties (they leak with `--no-gc`).
- [ ] The wasm3 tests look for DialDeck at `../../../../dialdeck`, which resolves from `.claude/worktrees/<name>` only: elsewhere, the main checkout included, 9 tests are skipped without a word.
- [ ] 7e. `take` / swap out of an owned field.
- [ ] 7f. `Shared<T>`, and a handle on one part of a value (`dj_sub`).
- [x] 7g. Hand an owned value to C and back (2026-12-14: `owned native function`, tests and docs).
- [ ] 7g, rest: C calling owned callbacks.
- [ ] What keeps the I/O code from being `owned` (probed 2026-12-14; the user chose to leave it on the collector):
  - [ ] Code that is not `owned` cannot call owned code or create an owned object, and user code calls every `node:fs`, `node:fs/promises` and `spawn` function.
  - [ ] `Lend.run`, the only bridge, takes a parameterless owned function (lambdas refused): no path or buffer can be passed.
  - [ ] No owned local in an `async` function, even one not live across `await` (nor a `borrow` parameter across it). The diagnostics ("needs a value where it is declared", "cannot be shared here") point at 1:0.
  - [ ] A module-level `Job[]` cannot take ownership ("cannot be given away here").
  - [ ] A closure cannot capture an owned value (same decision as for callbacks).
- [ ] 7h. Borrow limits: a field borrowed alone, values holding borrows returned or stored, methods with inheritance or overloading.
- [ ] 7i. Strict (freestanding) mode: what ownership cannot follow is an error.
- [ ] Remove the dead `OwnershipAnalyzer` / `lifetime` / `borrow-checker` scaffolding (ask before editing `llvm.ts`).

## 7. External libraries (C and Rust)

→ `EXTERNAL_DEPS_PLAN.md` §4–5

- [ ] Run the `cbindgen` path for Rust crates.
- [ ] `llvm.d.ts` and editor typings for `lib:` imports and the new types.
- [ ] Self-host: `src/ffi/` needs `node:child_process`.
- [ ] Check the operators of `i16 u16 f32 f64` and their struct fields (`u64` and `i64` have theirs since `inline` functions;
  their struct fields are not checked).
- [ ] A function stored in a variable or a field is a closure, not a C function pointer.
- [ ] `"x" as ptr` returns the string object, not the characters.
- [ ] Memory held only by a C library is not scanned by the collector.

## 8. DialDeck (C to TSN)

→ `DIALDECK_PLAN.md` §4. Second goal, now that the self-host is done. `examples/dialdeck/` holds early demos only.

- [ ] Update the plan to match `EXTERNAL_DEPS_PLAN.md` (`native function`, `lib:` imports instead of `declare function` and `.d.tsn`).
- [ ] Phase 0: baseline tests on the C code (`json`, `caps`, `store`, `input`, `eink`).
- [ ] The `cardprog` test (`src/test/ffi/cardprog-imports.test.ts`) locates `~/dev/dialdeck` relative to the checkout, so it is silently skipped from
  `~/dev/compiler`. `wasm-interop.test.ts` and `wasm3-harness.ts` in the same folder use the same relative path.
- [ ] Phase 1: C interop (C string literals, `sizeof`, C function pointers, layout asserts).
- [ ] Phase 2: one object per module, `--freestanding`, fixed-size arrays and constant initializers.
- [ ] Phase 2b: ownership ready (section 6, stage 7) and a leak check on every native test.
- [ ] Phase 3: port `caps`, `json` and `store`. This is the go / no-go review.
- [ ] Phase 4: wasm32 and Android targets.
- [ ] Phase 5: port the rest (logic, protocol, UI, VM glue). Generate the LVGL bindings.
- [ ] Phase 6: delete the C compatibility layers.
- [ ] Usability: `i32 + 1` without `as i32` (G8).

## 9. Facets

→ `FACETS_PLAN.md` "Milestones". Designed, not started.

- [ ] 1. Fixed facets, native (`facet`, `can`, `embeds`, `self`, `requires`, construction, perspectives).
- [ ] 2. Interfaces (`implements` with a real check, one provider per interface, interface-typed values).
- [ ] 3. Compile-time extensions (`extend`, program-wide coherence).
- [ ] 4. Run-time attach (`dynamic`, facet table, `as?`).
- [ ] 5. ECMAScript side (interface calls through shapes).
- [ ] Settle before the milestone that needs it: an orphan rule, associated types, default methods, operators.

## 10. Tooling, performance and other ideas

→ former `TODO.md`, `agent-guide/state-glossary.md` §13

- [ ] Handle exports to change visibility.
- [ ] Symbols.
- [ ] Non-ECMAScript runtime modules (`AnyMembers`, `ObjectRuntime`, …).
- [ ] `native` and `owned` as decorators for TypeScript compatibility (imported from a fake module?).
- [ ] Move compiler code to `.tsn` step by step, to use the dialect (`owned` and `native` classes).
- [x] Pure (deterministic) functions; only pure functions can be inlined: `inline function` / `static inline`, checked on the
  IR (`llvm/inline-check.ts`), with `bitcast<T>(x)` to read bits.
  - [ ] Allow reading fields of parameters (`o.x`), if a helper needs it.
  - [ ] Unoptimized builds (`llc`) do not inline: they call the local copy. The JavaScript backend neither inlines nor checks.
  - [ ] Editors reject `inline` in `.tsn` files (it is not TypeScript).
  - [ ] Document `inline` and `bitcast` in `agent-guide/`.
- [ ] More performance work. Property reads and writes are cached inline (4 inline slots per object).
  - [x] A benchmark baseline, native psot against Node (2026-12-15, `samples/bench/`, `pnpm bench`, `src/test/bench-runner.test.ts`): 11 workloads with the names of J8's `benchv8` (fib, loop, objects, array, sort, string, closures, classes, collections, json, regexp), one checksum on every engine, shortest of N runs. First numbers (macOS arm64, start-up taken off, tsn / tsn-O against Node): fib 1.1x / 1.1x, array 1.7x / 1.1x, collections 2.3x / 1.5x, string 2.8x / 1.8x, closures 3.0x / 2.3x, json 5.3x / 3.7x, regexp 7.1x / 4.2x, objects 14x / 12x, loop 15x / 9.4x, classes 15x / 9.7x, sort 83x / 32x.
  - [x] `Array.prototype.sort` with a comparison function was quadratic natively: 20000 numbers 0.4 s, 200000 numbers 38 s (15 s with `-O`), Node 0.08 s. Fixed 2026-12-24: see "`sort` was an insertion sort" above.
  - [ ] `RegExp` speed (queued 2026-12-23). The `regexp` workload with 2M tests and `-O`: 1.19 s of CPU, Node 0.29 s with its start-up; building the
    strings alone takes 0.34 s. In a profile `RegExp.run` has about 30 % of the samples and memory (collector, clearing, constructors) about 40 %.
    - [x] Step 1, allocations (2026-12-23): the matcher reads the bytes of the string, `test` makes no result, `replace`, `split` and `match` work on
      positions.
    - [x] Step 2, the engine (2026-12-23): `u32` instructions and positions, an explicit backtrack stack instead of recursive calls, a loop for a repeat
      of one character or class, a table for ASCII classes. Repeated groups start each round empty, a round that matches nothing ends the repeat and
      `{n,}?` is lazy, as in Node (`regexp-against-node.test.ts`: a table of patterns and 600 random ones).
    - Measured with `-O`, start-up included, before / step 1 / step 2 / Node, in billions of instructions (`/usr/bin/time -l`, least of 8 runs, stable to
      about 1 % on a loaded machine; CPU time is not, its seconds in brackets were taken at load 56 to 88): the workload with 2M tests
      11.4 / 7.9 / 6.6 / 3.6 (1.12 / 0.79 / 0.62 / 0.33 s), of which its strings alone 2.6 (Node 1.5); one string tested 8.9 / 4.4 / 3.6 / 1.4; no match
      4.3 / 0.8 / 0.7 / 1.0; `exec` and `replace` 20.6 / 17.4 / 13.6 / 3.2. The executable grows by 3 KB (469,496 to 472,616 bytes).
    - [ ] Idea: a table of the bytes a match can start with, to skip the other starts.
    - [ ] Step 3, to be designed: compile a literal pattern, known at compile time, to a native function instead of interpreting it.
  - [ ] Idea (2026-12-23): find pure functions automatically and compile them as native functions: machine types, no boxing, no `any`, where the
    types allow it. Today a function is only checked for purity when it is marked `inline` (`llvm/inline-check.ts`); that check could be the start.
    To settle: which `number` values may become integers, and what a call from ECMAScript code converts.
  - [ ] A plain numeric loop (`loop` workload, 20M iterations of `%` and `*`) is 15x Node (9x with `-O`); `objects` and `classes` are 14x to 15x. Causes not looked into.
  - [ ] A constructor's `this.x = ..` adds a property, so it always misses the inline check and calls the runtime.
  - [ ] Shapes and their transitions are never freed (weak transitions or pruning). **Not worth doing for now** (2026-12-15, shapes created, counted with temporary counters): each of the 11 bench workloads makes 10 to 24; native `psot` compiling `hello-world` makes 3,476 (2,696 shared through transitions), about 1 MB of a 324 MB heap at an estimated 300 B each (size not measured). Not measured: a test262 sample, and how many are reachable only through transitions.
- [ ] Documentation website (`docs/*.html` exists; keep it current).
  - [x] It showed only the first test262 subset: `docs/status.html` now gives the whole-suite run of 2026-12-15 and links the results page.
- [ ] Support APE (Actually Portable Executable, <https://jart.dev/ape.html>): one native binary that runs on several
  operating systems and architectures, for compiled programs and possibly native `psot` itself (wished, 2026-12-20;
  not designed).
- [x] The CLI `--help` says the default preset is `full`; it is `none`.
- [ ] A test run that is interrupted or killed leaves its `tmp-*` directories in the repository root (not in `.gitignore`), and a hung child's own children (`llc`, `clang`) are not killed with it.

---

## 11. Plugin architecture: a language is only an extension

Checked by `src/test/architecture/` (AGENTS.md rule 14). Violations on 2026-12-20 (`*.baseline.json`):

- [ ] Core imports of generic or language code: 61 (21 type-only). `llvm-adapter/` 36 (35 are serializer files importing their own plugin base), `shared/` 12, `parser/` 7, top-level `compiler/` 6.
- [ ] Runtime names in core and generic code: 1120 literals in 126 files. `compiler/semantic/` 584 (type inference knows TypeScript), `compiler/llvm/` 308, `parser/` 88, `compiler/plugins/` 57, `llvm-adapter/` 43, `compiler/javascript/` 26, the rest 14.
- [ ] Files over 500 lines (AGENTS.md rule 15): 42 on 2026-12-23 (43 before `ownership/analysis.ts` was split), listed with their size in `sizes.baseline.json`; the test refuses new ones and any growth. Split them one at a time, each in a commit that changes no behaviour, then `pnpm architecture:shrink`, until the list is empty. Largest: `_type-match.ts` 2,209, `call-emit.ts` 1,769, `js-object.tsn` 1,625, `type-inference/call.ts` 1,327, `cli/driver.ts` 1,266.
- [ ] `src/test/ownership-arrays.test.ts` took between 7 and 17 minutes depending on the load of the machine, for a limit of 15 minutes a file
  (`PSOT_TEST_FILE_TIMEOUT`): under load the runner kills it. Split it, or compile its programs together (2026-12-24).

Gaps found by the toy second language (`toy-language.test.ts`):

- [ ] The public entry points (`compiler`, `compiler/llvm`) do not export the plugin interfaces: `ParserPlugin`, `ParseContext`, `StringCursor`, `Token`, `LLVMEmitPlugin`, `LLVMCodeGenContext`, the LLVM IR types (the toy says `any`; its test is marked todo).
- [ ] No entry point gives the LLVM backend alone: the toy filters the emit root and the renderers out of `createLLVMExtension('full')`, which also imports every TypeScript emit plugin.
- [ ] Rust (`src/extensions/rust/`, RUST_PLAN.md): feature parity with `rustc` 1.97.1 (decided 2026-12-21), stages P0 (measure with `vendor/rust/tests/ui`) to P5; and the gaps of the architecture it found.
- [ ] `Parser.parseProgram` with no block comment pair (`setComments(line, [])`) builds an empty regex that matches everywhere: parsing never ends (out of memory). The toy declares a pair to avoid it.

---

## Sources

| File | Status |
|---|---|
| `TODO.md` | merged into section 10, then deleted |
| `SELF_HOST_PLAN.md` | sections 1, 4, 5. Its ladder and "NEXT" list are out of date (the fixed point was reached) |
| `SELF_HOST_DONE.md` | history only, no open tasks |
| `agent-guide/state-glossary.md` | sections 1, 2, 5 |
| `JSVALUE_REFACTOR_PLAN.md`, `DYNAMIC_CALL_PLAN.md`, `VALUES_AND_GC.md` | section 3 |
| `SPAN_PLAN.md` | section 3 |
| `TEST262_PLAN.md` | section 4 |
| `OWNERSHIP_PLAN.md` | section 6 |
| `EXTERNAL_DEPS_PLAN.md` | section 7 |
| `DIALDECK_PLAN.md` | section 8 |
| `FACETS_PLAN.md` | section 9 |
| `COMPLETION_CHECKLIST.md`, `docs/architecture-multi-file.md`, `docs/implementation-guide.md`, `docs/plugin-migration-progress.md` | **deleted** 2026-12-11 (obsolete design; their open boxes were done or replaced). Still in git history |
| `PROJECT_SUMMARY.md`, `CHEAT_SHEET.md`, `QUICK_REFERENCE.md`, `NAME_MANGLING*.md`, `GENERATOR_PLUGIN_REFACTORING.md`, `claude-memory.md`, other `docs/*.md` | no task lists (old designs, AGENTS.md rule 11) |
- [x] `Map` / `Set` iterators (`values()`, `keys()`, `entries()`, added 2026-12-14) walked a copy, and a receiver typed `any` gave an array (2026-12-28; what is left is listed with "One iterator object" above).
- [ ] A type written `import('./x.js').V` as a type argument (`new Map<object, import('./x.js').V>()`): reading the value's fields gives garbage or an `llc` error.
- [ ] An array handed out by a `Set<string>` / `Map<string, …>` keeps its strings tagged: mixed with a plain `string[]` (`c ? set.values().toArray() : items`), the plain one is misread.
