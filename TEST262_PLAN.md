# test262 to 100 %

Status: **planned** (2026-12-10). The design decisions are taken (section 2); one sub-point of decision 5 is open.

## 1. Where it stands

The runner (`src/test/test262/run.ts`, stand-in harness `harness.tsn`) is on branch `test262` (worktree
`~/dev/compiler-test262`), not on `shapes`. Two partial runs exist, both from 2026-12-10:

| Run | Tests | Run (not skipped) | Pass | Score |
|---|---|---|---|---|
| `build/test262` (JSON, Math, Number, a few `language/` dirs) | 1386 | 959 | 139 | 14.5 % |
| `build/test262-array` (`built-ins/Array`) | 3089 | 2676 | 22 | 0.8 % |

Almost every failure is a **compile error**, not a wrong answer (808 of 820, and 2646 of 2676). The top causes:

| Cause | Count (both runs) | What it means |
|---|---|---|
| `Could not infer type` | 1107 | plain, unannotated JS is rejected instead of becoming a dynamic value |
| `No plugin handled the input (f / + / , / ; / $ / {)` | ~1000 | parser gaps: function expressions, unary `+`, comma, `$` in names, … |
| `Expected identifier or string literal as object key` | 569 | numeric and computed keys in object literals |
| `cannot access X on Number / Math / Array / JSON` | ~250 | missing built-in members and constructors as values |
| `assert_throws(..., function() {` | ~200 | function expressions passed as values |
| `Expected … after the catch variable`, `for` header, member name | ~120 | more parser gaps |

The runner also skips 30 % of what it collects: harness files it can't compile (`propertyHelper.js` alone is 5242
tests suite-wide), negative parse tests, `async`, `noStrict`, `module`.

### The whole suite (pinned submodule, 53 993 files)

| Area | Files | Notes |
|---|---|---|
| `language/` | 23 980 | 11 240 expressions, 9 452 statements |
| `built-ins/` | 23 902 | Temporal 4 626, Object 3 411, Array 3 089, RegExp 1 879, TypedArray(+ctors) 2 197 |
| `intl402/` | 3 421 | needs Unicode / CLDR data |
| `staging/` | 1 487 | proposals and imported engine tests; not part of the standard |
| `annexB/` | 1 086 | web-legacy semantics, `IsHTMLDDA` |

What the files need, beyond "a JS engine":

| Need | Files |
|---|---|
| negative **parse** tests (the compiler must reject with a `SyntaxError`) | 4 712 |
| `flags: async` (`$DONE`, job queue) | 5 616 |
| `flags: noStrict` (sloppy only) — and every unflagged test is run **twice**, strict and sloppy | 2 692 |
| `flags: module` + `dynamic-import` | 841 + 1 003 |
| `eval` / `Function(...)` (code compiled at run time) | 1 674 |
| `with` | 886 |
| Temporal | 6 774 |
| `$262.createRealm` (a second global object) | 284 |
| `detachArrayBuffer` | 335 |
| `$262.agent` (threads, `Atomics.wait`) | 112 |

Note: no shipping engine passes 100 % of the full tree including `staging/`; engines keep a list of known failures.

**Update 2026-12-15:** the whole suite was measured again: 5,349 of 101,775 (5.3%), 57 min. Results: `docs/test262/results.jsonl.gz` and
`summary.md`; the runner compiles through one long-lived compiler process per job (`compile-service.ts`, `cli --batch -`). Details and the top
categories are in ROADMAP section 4. Results page: `docs/test262/index.html`, data rebuilt with `pnpm test262:page`.

## 2. Decisions (all taken 2026-12-10)

1. **What "100 %" means.** Every test in `test/` except `staging/`, each run in every mode its flags ask for (strict
   and sloppy), at the pinned submodule commit. `intl402/` has its own score until Intl lands. The submodule is
   bumped on purpose, and the score is measured again after each bump.
2. **Plain JS compiles: `.js` only.** In `.js` input, a value whose type cannot be inferred is `any` (a `JSValue`,
   ECMAScript world) instead of an error. `.tsn` keeps the error.
3. **Pure ECMAScript parsing for `.js`.** The extension bundles leave the TS-only plugins out when the input is `.js`
   (no core edit, rule 4). Then `f<a>(b)` is two comparisons, `a as b` / `x!` / annotations are syntax errors, and
   the compiler reports JavaScript's early errors exactly.
4. **Code built at run time (`eval`, `new Function`, `$262.evalScript`): the user picks.** Both back ends are built,
   on top of the self-hosted compiler embedded in the program:
   - a tree-walking **interpreter** written in `.tsn`: small binaries, slower code from `eval`;
   - an **LLVM ORC JIT**: faster code from `eval`, links libLLVM.
   A config key and CLI flag choose the back end (e.g. `--eval interpreter|jit|none`). `none` means the program
   cannot call `eval` and does not link the compiler. A function containing a direct `eval` keeps its variables in
   a dynamic scope object, which is decided at compile time. test262 is run with both back ends; the interpreter
   comes first.
5. **Map / Set: the native ones become JavaScript-compliant.** There is a single `Map` and a single `Set`, and they
   follow the spec everywhere: any key or value, SameValueZero, insertion order kept while the collection is
   changed during iteration, `size`, iterators, subclassing (`class M extends Map`), `Map.groupBy`, set methods.
   *Still open:* subclassing and own properties (`m.foo = 1`) need a prototype, but native classes have no header
   today. This needs settling when phase E reaches Map/Set: either a header for these two classes, or a `JSNative`
   wrapper made only when one enters the ECMAScript world as an object.
6. **Intl and Temporal data: our own tables, in `owned` `.tsn` code.** No ICU. Unicode (properties, normalization,
   case mapping), CLDR (locales, plural rules, number and date patterns, collation) and IANA tz data are turned into
   generated tables by a script that reads the published source files (added as submodules, per the third-party rule).
   `Intl` and `Temporal` are written in the dialect, as `owned` code, and they read those tables. The same Unicode
   tables also serve RegExp property escapes (`\p{…}`) and `String.prototype.normalize`.
7. **Realms: intrinsics are reached through a realm pointer** from phase B on. A second realm or an agent's realm is
   then not a rewrite in phase H.

## 3. Phases

Each phase ends with a full run, and `src/test/test262/passing.txt` (the passing test ids) is updated and committed,
so a later change that turns a pass into a fail is seen (`--compare`). Counts are files in the suite that mostly
depend on the phase, to order the work, not exact gains.

### Phase 0 — measure the whole suite (runner work) — done on branch `test262` (not committed)

- [x] `shapes` merged into `test262` (worktree `~/dev/compiler-test262`); one call fixed after the merge
  (`module-scheduler.ts`: a parsed hook gets the target when a module is adopted).
- [x] Each test runs in the modes its flags ask for (strict = `"use strict";` first in the body, sloppy = as is);
  ids are `file (strict)` / `file (sloppy)`. `noStrict` tests are no longer skipped.
- [x] Score = pass / all tests including skipped (the 100 % number); run score = pass / tests not skipped.
- [x] `--compare` / `--update-baseline` against `src/test/test262/passing.txt`; `--shard k/n`; `--smoke` (every 25th
  file) and `pnpm test262:smoke`. With no path, the whole suite but `staging/` runs.
- [x] First full run (2026-12-10, 3 h 21 min, 4 jobs): 101 777 tests (files × modes), **1 172 pass = 1.2 %**
  (run score 2.0 %); 56 313 compile errors, 43 913 skipped, 319 fail, 60 crash. `passing.txt` holds the 1 172.
  By area: language 560 / 45 818, built-ins 588 / 47 506, annexB 14 / 1 377, intl402 0 / 6 842.
  Top causes: `Could not infer type` 18 506; parser gaps (`function` expressions 8 865, `class` 3 926, `{` 1 767,
  delimiters 2 216, …); function expressions as arguments ~5 200; skipped: `async` 10 739, `propertyHelper.js`
  8 806, negative parse 8 720, `temporalHelpers.js` 5 636.
- Moved to phase A: running tests **at script top level**. A program with no `main` does not link today, so
  top-level statements must become the program's entry point first.
- Moved to phase B: the **real harness files** (they need properties on functions) and dropping the `assert.X(` →
  `assert_X(` rewrite.

### Phase A — accept plain JavaScript (decisions 2, 3) — unblocks almost everything

Done so far (branch `test262`, tests in `src/test/selfhost/javascript-syntax.test.ts`):

- [x] `var`: function-scoped and hoisted (`var-hoisting.ts`, a parsed-module hook): one untyped `let` per name at the
  start of the function, each `var x = v` an assignment; `for (var …)` heads and destructuring too.
- [x] `+` with an `any` operand decides at run time (`Value.add`): text or a sum. Operators got `acceptsArguments`,
  a type-time gate, so this overload only competes when an operand is `any` / `unknown`.
- [x] `function () {}` as an expression; number keys in object literals (`{ 0: a }`).
- [x] Class expressions (`class-expression.ts`): declared just before their statement; `var C = class [Name] {}` is
  declared as `C`. A statement starting with `class` is always a declaration.
- [x] Classes declared inside a function (`local-classes.ts`): moved to module level under a unique name when they use
  nothing of the function. Every call then shares one class (ECMAScript makes a new one per evaluation).
- [ ] A local class that uses its function's variables (needs a closure environment for classes).
- [x] Script mode for a `.js` entry file (its top-level statements are the program); the runner does not use it yet.
  - [x] 2026-12-22: statements after a function, class, block, `if`, loop or `try` were lost, and `main` had no `ret`. `exitScope`
    goes back to the block of the enclosing scope, and the program's was not the one in `main`; now it is (`codeGenerator.ts`).
    Tests: `src/test/selfhost/js-entry-point.test.ts`. Functions see the
    top-level variables of a script since 2026-12-22 (`script-globals.ts`, `script-globals.test.ts`). Left: the temporal dead zone, `globalThis`,
    and a top-level `var` of an imported `.js` module (`ROADMAP.md`).
- First smoke run after `var`, `+`, `function(`, number keys, class expressions: 125 / 4 073 pass (3.1 %, baseline
  share 1.2 %), 0 regressions, 72 newly passing.
- [x] Class members: `static {}` blocks, `;` elements, bare fields, string / number / constant computed names;
  static fields that use their own class are inferred after its methods; `static get` on a known class.
- [x] Object literals: constant computed keys and computed method names. `*` methods parse but report
  "not supported yet" (phase E).
- [x] Object literals: `get` / `set` (2026-12-13), lowered onto accessor properties with the object as `this` (on `shapes`, 60190632); a computed
  key that is a plain variable (`{ [k]: v }`) is its value, not the name `k`. Smoke: 231 / 4 073, 0 regressions.
- [x] Function declarations inside functions and blocks (`function-hoisting.ts`, a parsed-module hook): each becomes a
  `const` closure at the start of its statement list, callees first.
- [x] In `.js` modules a parameter or variable the inference cannot type is `any` (`_javascript.ts`); `.tsn` still errors.
- [x] The runner writes each test as its own `tN.js` module importing the stand-in harness (`harness.tsn`, exported);
  `main.tsn` runs them. Tests still run inside a function, not at script top level.
- Smoke after these: 142 / 4 073 (3.5 %), 0 regressions; the baseline (`passing.txt`) holds 1 261 ids.
- Known, pre-existing: a function without a return annotation looks `void` to a module that imports it (todo test).
- [x] `isNaN` / `isFinite` take any value (ToNumber at run time, `Value.isNaNOf` / `isFiniteOf`); a built-in global called
  by name calls the runtime function its type names. Unboxing an `any` to a number is ToNumber (`"3" * 2` is 6).
- [x] `Symbol` (decision of 2026-12-11): a native class in `value.tsn`, boxed with tag 12; `typeof` "symbol"; each symbol
  names properties by a unique key text, a well-known one by the dialect's name (`Symbol.iterator` is `__iterator`, so
  `[Symbol.iterator]` members keep working); `Symbol.for` / `keyFor`, `description`. Writes through an `any` with a
  runtime key (`o[k] = v`) go to `AnyMembers.write` (plain objects and function properties; arrays not yet).
  Still missing: symbol keys hidden from `Object.keys` / `for-in`, `getOwnPropertySymbols`, TypeError on `sym + ""`.
- [x] Parser: parameter patterns with defaults inside (`([a = 1, { b = 2 }] = [])`); the comma operator in parentheses,
  expression statements and `for` updates (`parser/helpers/sequence.ts`); string line continuations; a function
  declaration ends at its `}` (`function f() {}\n[1].map(..)`); a concise lambda body is an expression.
  Smoke: 160 / 4 073, 0 regressions.
- [x] Unary `+` (ToNumber); `$` and `\u` escapes in identifiers; every numeric literal form (`0..toString()`, `.5`, `5.`,
  `0B`/`0O`/`0X`, legacy octal); `for (k in o)` / `for ([a, b] of xs)` / `for (o.p of xs)` heads; destructuring assignment
  as a statement (`[a, b] = [b, a];`, `({ p } = o);`, with defaults, rest and member targets). Smoke: 194 / 4 073,
  0 regressions.
- [x] `BigInt` (decision of 2026-12-12): an arbitrary-precision class (`bigint.tsn`), boxed with tag 14; literals, the
  operators (`bigint.operators.ts`, rewritten into calls), `typeof`, equality, `BigInt(x)`. Smoke: 200 / 4 073.
  Missing: `asIntN` / `asUintN`, `toString(radix)`, `TypeError` / `RangeError` classes, arithmetic other than `+` between
  two BigInts that are both only `any`, `+=` of a BigInt to a string. Still to do: BigInt literals (needs a BigInt value type), `$262`, nested pattern
  defaults in `let` and destructuring assignment of `[]` (`let [[x] = [4]] = []`, `[m = 4] = []` fail type checking), non-ASCII
  letters in identifiers, `#x in o`, destructuring assignment as an expression (`a = [b] = v`).

Still to do:

- Parser: `var a, b;`, `$` and Unicode escapes in identifiers, function expressions, arrow functions everywhere, comma
  operator, unary `+ - ~ ! void delete typeof`, numeric/string/computed/shorthand keys, getters/setters in literals,
  `catch` without a binding, labels, `do … while`, `for (;;)`/`for in`/`for of` with every head form, ASI,
  regex-literal vs division, all numeric literal forms (hex, octal, binary, separators, legacy octal in sloppy),
  template literals, line terminators and the Unicode white space set.
- Top-level statements are the program's entry point (no `main` needed); the runner then runs tests at script top
  level, one script per test, so `var` / function declarations / `this` are global.
- `this` in plain functions (needs a receiver in the calling convention; with phase B's function objects).
- Arithmetic on a string-typed operand (`"4" - 1`: no overload yet).
- Unknown globals: `Function`, `ArrayBuffer`, `globalThis` (realm), `eval` (phase F), `Temporal`/`Intl` (phase I); the
  error constructors (`TypeError`, `RangeError`, …) are being reworked in `error.tsn` by the other session.
- Goal: `assert.js`, `sta.js`, `compareArray.js`, `propertyHelper.js`, `isConstructor.js`, `fnGlobalObject.js`,
  `nativeErrors.js` compile unmodified, and the runner includes them as test262 ships them.

### Phase B — the ECMAScript object model (~5 000 `propertyHelper` tests plus most of `built-ins/`)

> **Merged from `shapes` (2026-12-12):** property attributes, accessor properties, descriptor validation, the `Object.*`
> functions and `TypeError` are now in this branch. Smoke after the merge: 227 / 4 073, 0 regressions.

> **ToPrimitive of values held as `any` (2026-12-22, `src/test/selfhost/object-to-primitive.test.ts`):** `String(o)`, templates, `+`, `Number(o)`,
> `<`, `BigInt(o)`, property keys, `join` and the default `sort()` call the object's `[Symbol.toPrimitive]`, `toString` and `valueOf` in the order
> of the hint (`Value.toPrimitive`, `JSObject.toPrimitive`). Measured on 250 paths, 1,611 runs (`built-ins/String` constructor, `addition`,
> `Array/prototype/{sort,join,toString}`, `Number`, `BigInt`, `Object/prototype/to*String`, `less-than`, `equals`, `template-literal` and others):
> 452 -> 516 pass, 179 -> 115 fail, none lost; 832 compile errors, 146 skips and 2 crashes as before.
> `sort` 18 -> 24 pass, `built-ins/String` constructor 60 -> 62, `addition` 24 -> 26, `String/prototype/{concat,indexOf}` 26 -> 32.
> What is still not as JavaScript is listed in `ROADMAP.md` under this date.

- Property descriptors (writable / enumerable / configurable, accessors), `[[Prototype]]` chains, own-key order
  (integer keys, strings, symbols), `delete`, `in`, non-extensible / sealed / frozen objects.
- Functions are objects: properties on functions, `length` / `name` / `prototype`, constructors as values,
  `new.target`, `this` binding rules, `call` / `apply` / `bind`, `arguments` (mapped in sloppy mode).
- `Symbol` and the well-known symbols (`iterator`, `toPrimitive`, `toStringTag`, `species`, `hasInstance`, …).
- Abstract operations used everywhere: `ToPrimitive`, `ToNumber`, `ToString`, `ToPropertyKey`, `ToLength`,
  `SameValue(Zero)`, `IsCallable`, `IsConstructor`, `OrdinaryHasInstance`; Number-to-string must be the shortest
  round-trip form (spec 6.1.6.1.20).
- Intrinsics are reached through the realm (decision 7).

### Phase C — language semantics (`language/`, ~24 000)

In order of test count: destructuring (6 679), classes incl. public/private/static fields and methods, accessors,
static blocks (~12 000 across features), generators (4 137), default parameters, spread/rest, `Symbol.iterator`
protocol with `return()` on early exit, computed names, optional chaining, `??`/`??=`/`&&=`/`||=`, `**`, tagged
templates, TDZ for `let`/`const`/`class`, a fresh binding per loop iteration, block-level functions, `switch`
fall-through, `try`/`finally` completion values, labelled `break`/`continue`, getters/setters, sloppy-mode rules
(implicit globals, `this` = global, non-strict `arguments`). Then `async`/`await`, async generators and `for await`
(4 981 + 710) with a microtask queue and `$DONE` / `asyncHelpers.js` (5 616 async-flagged tests).

### Phase D — early errors (4 712 negative parse tests, 34 resolution)

The parser reports JavaScript's early errors as `SyntaxError` (duplicate lexical names, `let let`, strict-only
reserved words, invalid assignment targets, `break` outside a loop, octal escapes in strict code, `super` / `new.target`
/ `await` / `yield` placement, regex flag and pattern errors, …). The runner then runs negative tests: pass = the
compile fails with the expected error type and no program is produced.
This phase can run in parallel with C: it touches validation, not code generation.

### Phase E — built-ins (`built-ins/`, ~24 000)

Written as dialect classes (`.tsn`, rule 13: no per-type emitters in the core). Rough order by test count and by what
other built-ins need first: Object & Function → Error types → Array (and its generic algorithms on array-likes) →
String → Number / Math / Boolean → Symbol → JSON → Iterator protocol and iterator helpers → Map / Set / WeakMap / WeakSet
(decision 5) and set methods → Promise → Reflect / Proxy (every internal method must go through the trap mechanism,
so Proxy belongs right after phase B's object model is stable) → ArrayBuffer / TypedArray / DataView incl. resizable
and detach → BigInt (arbitrary precision; literals, mixed-type errors) → RegExp (a spec-exact backtracking engine with
`u`/`v` flags, named groups, lookbehind, modifiers, Unicode property escapes from Unicode data) → Date (exact
parsing/formatting rules, local time zone) → WeakRef / FinalizationRegistry (bdwgc finalizers) →
`DisposableStack` / `using` → Temporal (6 774, on generated tz tables: decision 6) → Atomics / SharedArrayBuffer.

### Phase F — run-time code (decision 4: interpreter first, then JIT; ~1 700 `eval`/`Function`, 886 `with`, 31 `evalScript`)

Embed the compiler behind the `--eval` choice, then `eval` (direct and indirect), `Function` / `GeneratorFunction` / `AsyncFunction`
constructors, `with`, global declaration instantiation rules for scripts and eval code.

### Phase G — modules (841 module + 1 003 dynamic import + top-level await, import attributes, `import defer`,
source-phase imports)

Module records, linking and cycles, live bindings, namespace objects, `import()` with a promise, TLA ordering. The
runner compiles each module test with its `_FIXTURE` files.

### Phase H — host hooks (decision 7)

`$262.createRealm` / `global` / `gc` / `detachArrayBuffer` / `evalScript`, `cross-realm` behaviour (284), agents and
`Atomics.wait`/`notify` with real threads (112), `IsHTMLDDA` (annexB).

### Phase I — `annexB/` and `intl402/`

annexB: legacy octal, HTML comments, `__proto__`, `escape`/`unescape`, `RegExp` legacy features, block functions in
sloppy mode, `String.prototype` HTML methods. intl402 (3 421): `Intl.*` in owned `.tsn` on generated CLDR tables (decision 6).

## 4. Order and parallel tracks

```
0 ─► A ─► B ─┬─► C ──► F ─► G ─► H ─► I
             ├─► D   (parallel, parser only)
             └─► E   (parallel per built-in, after B)
```

A and B are serial and come first: until plain JS compiles and objects behave as JS objects, every other score stays
near zero. After B, D and individual built-ins in E are independent and can be worked in separate sessions/worktrees.

## 5. Risks

- **Performance of the typed world.** Making unannotated code `any` must not slow down `.tsn` programs that are
  annotated; the `fib(35)` and self-host timings are the check.
- **Ownership and native classes** must keep working where JS semantics now apply; the conformance and example tests
  stay green after each phase.
- **Binary size** once the compiler is embedded (phase F) and the Unicode/CLDR/tz tables are added (phases E, I): only linked when used (`--eval none` for no compiler).
- **Moving target:** test262 adds hundreds of tests a month; 100 % is held at a pinned commit.
