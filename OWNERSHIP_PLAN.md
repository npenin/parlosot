# Ownership extension plan

> Open tasks are tracked in `ROADMAP.md` (section 6); this file keeps the details.

Status tracker for the `ownership` extension: Rust-style ownership keywords that let native classes be freed deterministically, with no GC.

Branch at time of writing: `self-host-llvm`. Written 2026-11-25.
Update the checkboxes and the "Decision log" as work lands.

---

## 1. Goal

Add ownership to the LLVM backend (D9), opt-in per declaration through `owned`, introducing ownership keywords (`move`, `borrow`, `clone`, `drop`, plus the existing `readonly`). A compile-time analysis checks them and the backend inserts `free` calls. Native-class instances are then released deterministically.

Constraints from `AGENTS.md`:
- Rule 4: no core edits (`compiler.ts`, `parser.ts`, `runner.ts`). Everything is a plugin or operator declaration registered in the extension bundle.
- Rule 5: operators are data (`Operator` objects registered with `operatorPlugin(...)`).
- Rule 8: every `enterScope(node)` is matched by `exitScope(node)`, LIFO.
- Rule 9: narrowing and ownership info is produced locally by the operator's hook. There is no central pattern-matcher.
- Rule 13: the core knows no runtime types. Drop behaviour comes from configuration plus dialect (`.tsn`) code.

## 2. Context

- `native class` is built into the core. `src/extensions/native-class.ts` is only a shim. Modifiers are registered with `parser.registerScopedModifier`.
- There is no GC in the code. Native instances are `calloc`'d and never freed. Plain `class` instances are `JSObject`s.
- Scope of this extension: native-class instances (and `ptr` allocations). Plain classes and `ECMAScriptString` are unchanged.

## 3. Decisions

| # | Decision | Status |
|---|---|---|
| D1 | **Scope modifier, like `async`/`await`.** A modifier on the enclosing declaration (`owned function`, `owned class`, `owned` method) turns ownership checking on for that scope. There is no file directive and no global mode. | **decided** (spelling `owned` confirmed) |
| D2 | **Full lifetimes from the start**, with no named lifetime parameters. A returned borrow states which parameters it depends on, inline in the type: `borrow(x, y) readonly T`. Dependencies are tracked per value by flow-sensitive analysis. Borrows may be stored in fields and returned. | **decided** (option C, user choice) |
| D3 | **Ownership is independent of native vs. plain.** `owned class` works for both native structs and plain `JSObject` classes. Dropping an owned `JSObject` drops its declared owned fields, then frees its own property storage. It never frees the prototype, which belongs to the program (`static`). The only boundary is owned vs. non-owned code (D6), plus the restrictions in section 4 ("Owned JSObjects"). | **decided** (dynamic writes: see section 4) |
| D4 | **`copy` is user-visible, as a declaration modifier.** `owned copy native class Vec2 { x: f32; y: f32 }`. Primitives, `ptr` and shared `borrow readonly T` are implicitly copy. `borrow T` is never copy. A `copy` class needs only copy fields and no `drop()`, applies to `native` classes only, and is copied bitwise instead of moved. See section 4 ("Copy types"). | **decided** (spelling `copy` confirmed) |
| D6 | **`owned` is contagious, like `async`.** Only owned code may call owned code. Non-owned code reaches owned code through `Lend<T>`, the equivalent of a `Promise`. See section 4 ("The owned boundary and `Lend<T>`"). | **decided** (direction), `Lend` API is a proposal |
| D7 | **A bare use moves.** In an owned scope, using a non-copy object by value (`let b = a`, `f(a)`, `return a`) moves it; writing `move` is optional. Comparisons, conditions and field access only look at it. (User choice, 2026-11-26.) | **decided** |
| D8 | **The borrow of `this` is inferred.** A method that writes through `this`, or calls something that does, borrows it exclusively; otherwise readonly. (User choice, 2026-11-26.) | **decided** |
| D10 | **Destructible classes have one owner, enforced.** For a class with `drop()` or owned fields, what could create a second pointer is an error, not a silent leak. Other classes keep leaking when unsure. (User choice, 2026-11-27.) | **decided** |
| D9 | **Ownership is part of the LLVM extension.** A garbage-collected target (JavaScript, MSIL) has no use for it. Code in `src/compiler/llvm/plugins/ownership/`, registered by `createLLVMExtension`. (User, 2026-11-27.) | **decided** |
| D11 | **Shared ownership is a trusted `Shared<T>` class**, reference counted and released automatically, with read-only access; copying was the alternative. (User choice, 2026-11-29.) Not implemented: task 7f. | **decided** |
| D12 | **Module globals can own values**; assigning one destroys the previous value. The alternative was passing one state object around. (User choice, 2026-11-29.) Not implemented: task 7c. | **decided** |
| D5 | **No `&` operator.** Words only. `borrow readonly` is a shared read-only borrow and plain `borrow` is an exclusive mutable one. The safe form is the longer one, and `readonly` is an existing keyword. (Decided by the user: `&` clashes with bitwise-and. The `readonly` swap was decided on 2026-11-26.) | **decided** |

## 4. Surface syntax

| Syntax | Meaning |
|---|---|
| `let a = new Vec()` | `a` owns the value. It is dropped at scope exit. |
| `let b = move a` | Ownership moves to `b`. Any later use of `a` is a compile error. |
| `f(move a)` | The callee takes ownership. |
| `borrow readonly a` | Shared, read-only borrow. |
| `borrow a` | Exclusive, mutable borrow. |
| `p: borrow readonly Vec` | Parameter type: shared borrow. |
| `p: borrow Vec` | Parameter type: exclusive borrow. |
| `clone a` | Explicit deep copy. |
| `drop a` | Early free. |
| `drop()` method on a class | Custom destructor hook, called before fields are dropped and the memory is freed. |

### Lifetimes (dependency syntax, no named lifetimes)

No `'a` (single quotes are string literals in the `typescript` extension) and no lifetime generics. A borrow in a return type says which parameters it is borrowed from, by name:

```ts
owned function first(v: borrow readonly Vec, n: u32): borrow readonly Vec { ... }                    // elided: one borrow parameter
owned function longest(x: borrow readonly Vec, y: borrow readonly Vec): borrow(x, y) readonly Vec { ... }     // result may borrow from x or y
owned function pick(x: borrow readonly Vec, y: borrow readonly Vec): borrow(x) Vec { ... }       // only from x
owned class View { src: borrow readonly Vec; }                                               // a borrow stored in a field
```

- **Parameters** take plain `borrow readonly T` / `borrow T`. Each parameter is its own region, and nothing is written.
- **Return types** take `borrow readonly T`, or `borrow(p1, p2, ...) readonly T` when the dependency is not obvious. `this` is allowed in the list: `borrow(this) readonly T`. The exclusive form is `borrow(x) T`, and the shared form is `borrow(x) readonly T`.
- **Elision:** exactly one borrow parameter (or a method with `this`) means the result depends on it. With several candidates and no list, it is an error, asking for the explicit form.
- **`borrow(static) readonly T`** means the borrow lasts for the whole program (for example a borrowed literal).
- **Checking:** the body must return a borrow that depends only on the listed parameters. Anything else is an error ("returns a borrow of a local").
- **Calls:** the result of a call depends on the arguments passed for the listed parameters, so the caller's analysis keeps those arguments borrowed while the result is live.
- **Fields and classes:** a class with a borrow field has no parameters to write. Each value of it carries a dependency set (what it was built from). `new View(borrow readonly v)` makes the value depend on `v`. While it is live, `v` cannot be moved, dropped or mutably borrowed. This works like Swift's non-escapable types.
- **Not expressible in v1:** two fields that must share one region, and outlives bounds between regions. Add named regions later only if a program needs them.
- No region parameters exist in the type system, so generics and monomorphization (`_monomorphize.ts`) are untouched. The dependency sets live in the analysis, not in the types. (Still to confirm in stage 0.)

### The owned boundary and `Lend<T>`

Same colouring as `async`/`await`:

| Caller | Callee | Allowed |
|---|---|---|
| owned | owned | yes: `move`, `borrow`, `clone` all work |
| owned | non-owned | yes, with copy values only (primitives, `ptr`, `copy` classes) and `Lend<T>` |
| non-owned | owned | **no**, a direct call is a compile error |
| non-owned | via `Lend<T>` | yes, see below |

`Lend<T>` is a dialect class (`.tsn`, rule 13), not core. It is an opaque handle that owns a `T` on behalf of non-owned code. Non-owned code can store it, pass it around and return it, but it cannot read or alias the `T` inside. Only owned code can open it.

```ts
// owned side
owned function makeVec(): Vec { ... }
owned function sum(v: borrow readonly Vec): i32 { ... }

// non-owned side
let h: Lend<Vec> = Lend.run(makeVec);          // call owned code, get a handle (like calling an async function)
let n: Lend<i32> = h.with(sum);                // run an owned callback on a borrow of the inside
h.release();                                    // drop the Vec now (or let `using` / scope-end do it)
```

Proposed API (to confirm):
- `Lend.run(f: owned (...args) => R, ...copyArgs): Lend<R>`: invoke owned code from non-owned code. Arguments must be copy or `Lend`.
- `lend.with(f: owned (borrow readonly T) => R): Lend<R>`: run an owned callback on a shared borrow. `withMut` for an exclusive `borrow`.
- `lend.take(): T`: only callable from owned code, moves the value out and consumes the handle.
- `lend.release()`: drops `T` now. A handle that is never released leaks, as today (there is no GC). Decided: the leak is allowed but the compiler emits a **warning** when it can identify one (a `Lend` local that is never released, passed on, or returned). Non-owned code is not fully analysed, so this is best-effort. A `using` scope can release a handle automatically.
- `lend(move x)`: from owned code, wrap an owned value into a handle to give to non-owned code. Valid in the reverse direction too.

Rules:
- `T` in `Lend<T>` must be owned (or `copy`). A `Lend` of a borrow is an error, because non-owned code could keep it past the owner's lifetime. `Lend<borrow(static) readonly T>` is allowed.
- A `Lend` is itself an owned-like value inside owned code (it must be moved, released or lent on, not silently dropped).
- Entry point: `owned function main()` is allowed, and the runtime may call it. Entry points and exports are the one place where non-owned runtime code calls owned code directly.
- Calls to `std:libc` and other external functions count as non-owned: copy values and `ptr` only.
- Decided: no exception for copy-only calls. Non-owned code always goes through `Lend`, so the colouring never leaks.
- Open: callbacks. A non-owned function passing a non-owned closure into an owned function must not be allowed to smuggle an owned value out, so owned functions only accept `owned` callbacks.

### Copy types

```ts
owned copy native class Vec2 { x: f32; y: f32; }
let a = new Vec2(1, 2);
let b = a;      // copies, a stays usable
```

- `copy` is a scoped modifier like `owned`, registered with `registerScopedModifier('copy', 'class')`.
- Implicitly copy: primitives (`i32`, `u8`, `f32`, ...), `ptr`, and shared `borrow readonly T`.
- Never copy: `borrow T` (two copies would break exclusivity), plain `JSObject` classes (heap objects cannot be copied bitwise), and any class without `copy`.
- A `copy` class must be `native`, every field must be copy, and it must not define `drop()` (a copy would be dropped twice).
- A copy value owns nothing: it is never freed and has no drop glue. Using it by value copies it. `move` on it is allowed and behaves as a copy.
- Copy is not inferred from fields. Adding a non-copy field to a `copy` class is an error at the class, not at its uses.

### Owned JSObjects

An `owned class` that is not `native` is a plain class: its instances are `JSObject`s with a prototype chain. Ownership applies to it the same way (`move`, `borrow`, `clone`, drop at scope exit). Restrictions, because ownership breaks wherever something can alias or retain the object unseen:

1. **Non-owned code.** An owned object cannot be moved into non-owned code. A borrow may only be passed to an `owned` callee, since non-owned code cannot be checked for retention. (Same boundary as D6.)
2. **Dynamic properties.** Drop glue is generated from declared fields. Inside an owned scope, `obj[k] = v` with an owned `v` is an error, because the property has no static type. Reads and writes of copy values stay allowed. Decided: no run-time ownership tags. The use case is covered by a dedicated owned map class (generic over the value type, written in the dialect, with drop glue that drops its values), so an owned `OwnedMap<K, V>` is a stage 5 item.
3. **Closures and `this`.** Capturing an owned object counts as a use. It must be captured by `move` or by borrow. A method call on an owned object borrows `this`.
4. **Prototype mutation.** Assigning `__proto__` or replacing prototype members at run time is an error in an owned scope.

The prototype is shared by all instances. It is never dropped by an instance.

### Opting in (async/await philosophy)

```ts
owned function build(): i32 { let v = new Vec(); consume(move v); return 0 as i32; }
owned class Buffer { ... }          // every method is an owned scope; instances are owned values
class Foo { owned run(): void {} }  // a single method
```

- The `owned` modifier is registered with `parser.registerScopedModifier('owned', 'function', 'class', 'method', ...)`, the same mechanism as `native`.
- `move`, `borrow`, `clone` and `drop` are contextual (`readonly` already exists as a class-property modifier and keeps its meaning elsewhere): they only parse as ownership operators inside an `owned` scope, as `await` does inside `async`. Elsewhere they stay ordinary identifiers, so existing code is unaffected.
- Inside an `owned` scope, native-class locals are owned and dropped at scope exit. Outside, nothing changes (no drops, no checks).
- Nested functions and lambdas inherit `owned` from the enclosing scope unless they say otherwise (to confirm, see D6).
- `owned class`: the class gets drop glue (drops owned fields, then calls `drop()`), and its methods are owned scopes.

## 5. Design

1. **Parse.** Prefix operators (`move`, `borrow`, `clone`, `drop`) declared as data. Type-position forms: `borrow readonly T`, `borrow T`, and in return types `borrow(p, ...) readonly T` and `borrow(p, ...) T`.
2. **Types.** An `ownership` attribute on the inferred type: `owned`, `ref` or `refMut`. Each operator's `narrow` hook produces its own info (rule 9).
3. **Ownership analysis.** Walks after `inferType`: per-variable move state through control flow, plus region inference. Each borrow gets a region (a set of program points where it is live, computed from uses, so it is non-lexical). Reports use-after-move, conflicting borrows, moves out of a borrow, and a borrow that outlives its owner. Each value carries a dependency set (the owners it borrows from). Function bodies are checked against the `borrow(...)` list in their return type, and a call's result depends on the arguments passed for the listed parameters. Records the drop set per scope. To check: whether this is a new phase (recipe 11.3 in `agent-guide/extensions-recipes.md`) or an `extendWalker` plugin.
4. **Lowering.**
   - Emit drops at scope exit, in reverse declaration order. Also emit them on `return`, `break` and `continue` for the scopes being left.
   - A moved-out variable is not dropped.
   - A conditionally moved variable gets a runtime drop flag.
   - Drop order: user `drop()`, then owned fields, then `free` (from `std:libc`).
5. **Diagnostics.** Rust-style messages that point at the move site and at the later use.

## 6. Progress

### Stage 0: groundwork (done 2026-11-25, findings in section 8)
- [x] Phases: how declared and run.
- [x] Scope enter/exit hooks in the emit context, and where early exits are emitted.
- [x] Existing `async` / contextual keyword machinery.
- [x] How native and plain instances are allocated.
- [x] All open decisions settled (see the decision log).
- [ ] Still unverified (check while doing the stage that needs it): see "Unverified" in section 8.

### Stage 1: skeleton
- [x] `src/extensions/ownership.ts` with metadata and `OwnedModifierPlugin` (registers the modifier only).
- [x] Add the `./ownership` entry to the `exports` map in `package.json` and export it from `src/extensions/index.ts`.
- [x] Register the `owned` modifier on function, class and method scopes. Parsing works and everything is a no-op. (`function-declaration.ts` now passes `parser.modifiersByScope.get('function')` to `parseModifiers` and sets `isOwned` on the node. `FunctionSignature.isOwned` added.)
- [x] Register `move`/`borrow`/`clone`/`drop` (and `borrow readonly`) as contextual operators, only active inside an `owned` scope. (2026-11-26: operators are data in the parsing mode `owned-expressions`; `OwnedOperatorPlugin` extends `PrefixPlugin`; declaration plugins mark body parsing with `src/shared/modifier-scope.ts`. Each one evaluates to its operand for now. Limits: an operand must follow after whitespace, so `drop (x)` is still a call; `borrow readonly` takes exactly one space; nested functions inherit `owned`. Arrow functions with `owned` of their own are not handled. Type-position `borrow` is stage 4.)
- [x] Parse test (`src/test/ownership-parse.test.ts`, 4 tests: function, class and method, identifier use, rejected without the extension).
- [x] Phase ordering check (2026-11-26): see section 8.2. A second extension can place `ownership` anywhere, by declaring the neighbouring phases. Pinned between `inferType` and the `before-target` anchor, no backend phase named. Test: `src/test/ownership-phase.test.ts`.
- [x] Minimal root plugin `OwnershipPhaseRoot` (pass-through), so the phase runs end to end.

### Stage 2: scope-end drops
- [ ] Ownership attribute on types. (Not needed for drops; do it with moves in stage 3.)
- [x] Emit `free` for owned locals at scope exit, including on `return`, `break` and `continue`. (2026-11-26)
  - The analysis (now `src/compiler/semantic/ownership-analysis.ts`) marks declarations (`ownershipDrop`) in the `ownership` phase; `llvm/plugins/statements/drops.ts` emits the calls. The statement emit plugins call it directly instead of being overridden (section 8.4): it is a no-op when nothing is marked.
  - **Conservative until borrows exist:** only locals of a class declared in the same module that this function created. Stage 3 replaced the first escape check (see below for what still leaks).
  - Assumes a constructor does not keep `this`. Imported classes, inherited fields and exceptions leak.
- [x] IR test: `free` appears at scope end and on early return (`src/test/ownership-drop.test.ts`, with a native run).

### Stage 3: moves
- [x] `copy` modifier: parse, field and `drop()` checks, copy-on-use semantics instead of move. (2026-11-26. Fields must be numbers, booleans or `ptr`: a field of another copy class is rejected for now, as the bitwise copy would share it.)
- [x] `move` operator and the use-after-move error. A bare by-value use (`let b = a`, `f(a)`, `return a`) is an implicit move (D7).
- [x] Drop flags for conditional moves. (The slot is set to null on a move, and `free(null)` does nothing.)
- [x] Tests for loops, branches and early return (`src/test/ownership-move.test.ts`).
- Analysis: `src/compiler/semantic/ownership-analysis.ts` (replaces `drop-analysis.ts`). `drop a` as a statement frees early.
- Limits: a moved-in parameter or a call result is never freed (non-owned callers are not excluded until the stage 5 contagion check). A method call, closure, `borrow` or `clone` stops the release. Shadowed names are not checked. A local from a call is checked only if its type is declared. Reading a copy-class value out of a field does not copy it. Imported classes are not checked.

### Stage 4: borrows and lifetimes
- [x] 4a. `borrow readonly` / `borrow` operators and parameter types. Region inference within one function (non-lexical). Exclusivity rule. Error on moving out of a borrow. (2026-11-26, `src/test/ownership-borrow.test.ts`)
  - Parameter types parse in `variable-declaration.ts` (only inside `owned`): the declared type stays `T`, the parameter records `borrow`.
  - No region sets: a conflicting use of an owner invalidates the references to it, and the error is reported at the next use of the reference. This accepts the same programs as non-lexical lifetimes, but points at the later use, not at the conflict (4e).
  - A borrow goes to a `let`, an assignment, or a `borrow` parameter of an owned function of the same module. Storing or returning one is an error until 4b / 4c.
  - Not yet (4d): borrowing a borrow into a `let`, a method call on a reference (an error on a borrow parameter), two-phase borrows. A method call on an owner counts as a change.
  - An owner that was only borrowed is still freed.
  - Limits: `borrow` of a field is not tracked (the owner just leaks); `let r: borrow T;` without a value is not a reference; a reference to a `copy` class aliases like any other, and is copied when passed by value.
- [x] 4b. `borrow(x, y) readonly T` in return types: parse, elision, checking a body against the list, dependency propagation through calls. Returning borrows. (2026-11-26, `src/test/ownership-return-borrow.test.ts`)
  - Parse: `src/shared/borrow-syntax.ts`, recorded as `returnBorrow` on the declaration.
  - A body may only return references into the listed `borrow` parameters. A call's result borrows what was borrowed for those parameters; it can be held, passed on, read, or (if exclusive) written. `c ? borrow a : borrow b` is a reference to either.
  - A shared result from an exclusive argument leaves the owner readable (more permissive than Rust, still safe: nothing can write while it is used).
  - Not yet: `borrow(this)` and methods returning a borrow (4d), `borrow(static)`, borrowing a field, imported functions, taking a copy-class result by value.
- [x] 4c. Borrows in fields (`owned class View { src: borrow readonly Vec }`): per-value dependency sets, and drop-check (a value holding a borrow must not outlive its owner). (2026-11-26, `src/test/ownership-borrow-field.test.ts`)
  - `owned native class` only. Each borrow field is set by a top-level `this.f = <borrow parameter>` of the constructor, and nowhere else.
  - A new instance depends on what was borrowed for those parameters. The dependency follows moves between locals, references to the value, reads of the field and borrows returned from it. The field is not freed with the value.
  - A value holding borrows can only be kept in a local or lent. Passing, returning or storing it is an error for now.
  - Coarse: one dependency set per value, treated as exclusive if any field is. A method call on such a value keeps what it borrows from being freed.
  - Not yet: parameter-property fields (`constructor(public src: borrow T)`), plain classes, non-`owned` code constructing these classes.
- [x] 4d. Reborrows, two-phase borrows (`v.push(v.len())`), borrows through `this`. (2026-11-26, `src/test/ownership-reborrow.test.ts`)
  - `borrow r` of a reference makes a child: using the child leaves `r` usable; a conflicting use of `r` or of the owner ends the child. `borrow a.field` (a field holding a native object) borrows all of `a`.
  - A method borrows `this`, exclusively when its body needs it (D8). `borrow(this)` in return types; elided when there is no `borrow` parameter. A followed method cannot keep `this`, so calling it no longer stops the owner from being freed.
  - Behaviour change: such a method that stores, captures or returns `this` (without a `borrow` return type) is now an error.
  - Two-phase: the receiver is only reserved while the arguments are evaluated. An argument may read it, not change or move it. Method receivers only.
  - Followed methods: `owned` instance methods of native classes of the same module, without inheritance, overloading or `async`. Any other call keeps the old behaviour (the owner leaks; an error on a borrow parameter). A method of a field (`this.name.toString()`) is allowed and counts as changing the object.
  - Limits: no disjoint field borrows. A field value taken without `borrow` (`return this.child`, `f(a.child)`) is not tracked, which stage 5 must close before owned fields are dropped. Constructors are still assumed not to keep `this`.
- [x] 4e. Diagnostics that name the owners involved and the conflicting points. (2026-11-27, `src/test/ownership-diagnostics.test.ts`)
  - After the first line, a message lists where the reference was made, where it was ended (and through which other reference) and ends at the use; a move says how the value left. A conflict from an earlier turn of a loop says so.
  - `drop` is now reported as `dropped`, not `moved`.
  - Limits: the extra points are lines of the message text (the diagnostic has one location). After a join of two paths, only one of the conflicts is described.

### Stage 5: fields, `drop()`, `clone`, closures

**5a. The owned boundary** (done 2026-11-27, `src/test/ownership-boundary.test.ts`)
- [x] Contagion check: a non-owned scope calling an `owned` function is an error. Owned calling non-owned only with copy values or `Lend`.
  - Non-owned code cannot name an owned function, create an instance of an owned class, or call an owned method (`src/compiler/semantic/ownership-boundary.ts`).
  - Owned code cannot give a non-copy native instance (a local or a `new`) to a non-owned function of the module or to `std:libc`.
- [x] Entry point exception: `owned function main`.
- Limits: (imported owned functions and classes are recognised since 7a.) Without types in non-owned code, a receiver's class comes from its declared type or from `new`. Non-owned constructors and methods, closures, array literals and fields (`f(a.child)`) can still be given owned values: the value is then never freed.

**5b. `Lend`** (done 2026-11-27 after merging cross-module generics, `src/test/ownership-lend.test.ts`)
- [x] `Lend<T>` dialect class (`ecmascript-base/lend.tsn`, available by name): `run`, `of` (the proposed `lend(move x)`), `with`, `withMut`, `take`, `release`. Opaque to code that is not owned. The class is trusted and known by name to `ownership/lend.ts`. Callbacks are owned functions of the module, given by name; on an owned `T` their parameter is `borrow readonly T` (`with`) or `borrow T` (`withMut`). `release()` destroys a destructible `T`; using an emptied handle aborts.
  - Differs from the proposal: `run` takes no arguments for the callback; there is no `using`. A `T` that is not destructible is never freed, and neither is the handle.
  - Limits: `private` is not enforced by the type checker and the receiver's class is only known from a local, a declared type or a chain, so a handle kept in a field or an array can be reached into. Checks are per module: a `T` declared in another module is not destroyed by `release()`.
- [ ] Warning for an identifiable leaked `Lend` (never released, passed on or returned).

**5c. Destruction** (done 2026-11-27, `src/test/ownership-destroy.test.ts`)
- [x] Owned fields are dropped recursively. A field is owned when its type is an `owned native class`.
- [x] User `drop()` hook: no parameter, no result, runs before the owned fields and `free`.
- A class with `drop()` or owned fields, and the classes of those fields, are destructible: exactly one owner, anything that may keep a second pointer is an error (D10). Their by-value parameters and results are destroyed too. An owned field is read through `borrow`, never taken out; assigning it destroys the previous object. Backend: `C.__drop(this)`, null-safe.
- Limits: no way to take an object out of a field (no `take` or swap, so a list cannot be unlinked). No inheritance. Values in a `for` initializer or a `case` clause are never destroyed, nor on a thrown exception. A recursive owned structure is destroyed recursively (deep lists use stack).

**5d. `clone`, closures, arrays**
- [x] `clone`. (2026-11-27, `src/test/ownership-clone.test.ts`) The class's `clone()` when it has one, else a copy of the bits with owned fields cloned in turn (`C.__clone`). A class with `drop()`, or an owned field that cannot be cloned, needs its own `clone()`. Fields that are not owned are shared by the copy. Not yet: values holding borrows. Cloning a null instance of a class without destructor crashes.
- [ ] Closure capture by move. Needs a decision: closures are never freed today, so a destructible value moved into one would never be destroyed. It takes closures that own their captures and are destroyed like values.
- [ ] Arrays of owned values. `ECMAScriptArray` is never freed and its elements are untyped slots; an owned container (a dialect class with drop glue) needs generic classes and functions to be monomorphized (see 5b).

**5e. Plain classes**
- [x] Owned plain classes (2026-11-27, `src/test/ownership-plain.test.ts`). Instances are followed like native ones; `C.__drop` runs `drop()`, destroys owned fields, then `JSObject.release` frees the property tables and the object, never the prototype. Same rules (D10) and `drop()` support as native classes. `clone` needs the class's own `clone()`. Limits: values boxed into slots are not freed; the runtime `push` leaks a temporary array on each new property (not an ownership matter).
- [x] Dynamic owned writes and prototype mutation: nothing to add. The type checker already rejects `a[k] = v`, undeclared properties, `__proto__` and `prototype` writes on a typed plain instance. Writes through an `any` view are not followed (the value escapes, so it is not freed).
- [x] `OwnedMap<K, V>` dialect class (2026-11-27, `ecmascript-base/owned-map.tsn`, available by name, `src/test/ownership-map.test.ts`): `set`, `get` / `getMut` (borrows of the map), `take`, `remove`, `has`, `size`. `V` is an owned, non-copy class, which becomes destructible; the map has one owner and destroys its values. Trusted like `Lend`, known to `ownership/owned-map.ts`. Limits: linear lookup; `get` of a missing key is null, unchecked; no iteration; per module.

### Stage 6: docs
- [x] Update `agent-guide/extensions-recipes.md` (section 10 table). Also `architecture.md` (phase list) and `llvm-backend.md` (new section 9.8). (2026-11-27)
- [x] Add `examples/ownership.tsn`.
- [x] Update `AGENTS.md` if a new rule is needed. No new rule; one line about `owned`.

### Stage 7: what DialDeck needs (`DIALDECK_PLAN.md`, added 2026-11-29)

"Probe" means a small program run on 2026-11-29 with a `dist` built before `ea81543` and `c8da6b0`, which both touch
ownership: reproduce it with a failing test before fixing. "Limit" means it is already recorded in stage 4 or 5.
Each task is done when the correct program runs without a leak and each misuse is a compile error.

- [x] 7a. Cross-module checks and destructors (done 2026-12-14, `src/test/ownership-modules.test.ts`). The checks read the declarations of imported modules before their own: owned classes (which have one owner, which methods change `this`, constructors) and owned functions, through re-exports too. Left: `Lend` callbacks must still be functions of the same module; `OwnedMap` stays per module.
- [ ] 7b. Recursive types. Probe: with a `next: Node | null` field, only the head is freed, with no error.
- [ ] 7c. Owned module globals (D12): assigning destroys the previous value. Probe: `current = new Doc()` is an error. Still to design: whether anything is destroyed at exit, and moving a value out of a global (7e).
- [x] 7d. `T[]` owns its destructible elements (user's decision, replaces `List<T>`; `src/test/ownership-arrays.test.ts`). Done 2026-12-14: literal, `push`, assignment of an element or of the array, move and borrow of the array, borrow of an element (`xs[i]`, `at`), `for ... of`, destruction, `pop` / `shift` / `unshift` / `splice` / `reverse` / `clone`; native and plain classes, imported or not, and as an owned field (`items: T[]` makes `T` and the holder destructible). Callback methods (`forEach`, `some`, `every`, `find`, `findIndex`, `map`, `flatMap`, `filter`, `reduce`, `sort`, and `indexOf` / `includes`): the callback is written there or is an `owned` function, is lent the elements (`(p: borrow T)` for exclusive) and captures copy values only; `filter` gives a readonly array borrowing from the source. Gaps: a callback cannot read `this` or any other object of its scope; the array `filter` returns, and the emptied arrays a `flatMap` callback returns, are never freed (the collector takes them; they leak with `--no-gc`). Left: `T[][]` (refused);  Writing past the end of an array is as undefined as for any native array.
- [ ] 7d, rest of the earlier plan: owned `List<T>` (and `Text`, `Buffer`, `Arena` dialect classes); iteration on `OwnedMap`. Probe: `items.push(new Item())` is an error. Limit (5d, 5e).
- [ ] 7e. Take a value out of an owned field (`take` / swap). Limit (5c).
- [ ] 7f. Shared ownership (D11): a trusted `Shared<T>` dialect class. `clone` adds a holder, the last release destroys `T`; holders get `borrow readonly` only. Also a handle that keeps the whole value alive while pointing at one part of it (DialDeck's `dj_sub`): how it is written is not designed, and 7h limits apply to it.
- [x] 7g. Hand an owned value to C and back (done 2026-12-14, `src/test/ownership-native.test.ts`): `owned native function`, as it already behaved. A `borrow` parameter: C does not keep the pointer. A plain parameter: ownership goes to C. A returned object: handed back, destroyed by the compiler. No new syntax. Left: C calling owned callbacks, not designed (`Lend` does not cover it).
- [ ] 7h. Borrow limits: a field borrowed on its own; a value holding borrows returned or stored; methods with inheritance or overloading. Limit (4a to 4d).
- [ ] 7i. Strict mode (freestanding): whatever ownership cannot follow is a compile error, not a leak.

Closure capture by move (5d) stays open but does not block DialDeck: its callbacks are plain functions with `user_data`.

## 7. Testing approach

Follow section 12 of `agent-guide/extensions-recipes.md`: end-to-end through the CLI with a temporary `.tsn` file inside the repo, then regex assertions on the `.ll` output. Error cases assert on the diagnostic text. Always run `pnpm build` first and check for zero `error TS` lines.

## 8. Findings from the code reading (stage 0)

Read on 2026-11-25. File paths are relative to the repo root.

### 8.1 There is already (dead) ownership scaffolding
- `PhaseName` (`src/pipeline/types.ts:11-13`) already contains `'ownership'`, `'lifetime'` and `'borrow-checker'`. `createLLVMExtension` (`src/extensions/llvm.ts:280-282`) lists all three as `enabled: false` and registers `OwnershipAnalyzer`, `LifetimeAnalyzer` and `BorrowChecker` (lines 297-299).
- The code is `src/compiler/semantic/ownership.ts` (248 lines), `walkers/lifetime.ts` (159) and `walkers/ownership/*.ts` (about 10 small walkers). `OwnershipState` (`Owned`, `Moved`, `Borrowed`, `MutablyBorrowed`, `Dropped`) is in `src/parser/types.ts:128`, and `registerVariable` in `src/pipeline/context.ts:148` already initialises `ownership`, `lifetime`, `borrowCount` and `mutableBorrowed`.
- It is a first draft, not something to extend:
  - It is syntactic and not flow-sensitive. `checkMove` flips a flag on the variable and nothing merges state across branches or loops.
  - It matches `&` and `&mut` unary operators, which are rejected by D5.
  - `BorrowChecker` clears all borrow state at the end of each block.
  - It has no tests, and it is `enabled: false` in the LLVM extension.
- **Decision:** do not build on these files. The new analysis lives in the extension and replaces them. Reuse the names (`ownership`, `lifetime`, `borrow-checker` phases, `OwnershipState`) where they fit, and once the extension works, remove the dead classes from `llvm.ts` so there are not two ownership systems. Removing them means editing `llvm.ts`, which is core-adjacent, so ask before doing it.

### 8.2 Phases
- A phase is a name in `PhaseName` plus a root plugin (a `PhaseHolder` subclass, as `OwnershipAnalyzer` is) with `can_<phase>` and `<phase>` methods. Each extension can contribute `phases: [{ name, enabled, imports? }]`. `ExtensionLoader.phaseConfig` merges them, and `compiler.ts` assembles the list.
- The current order in `llvm.ts` is `resolveImport, inferType, llvm-lower, llvm-stdlib-usage, llvm-string-usage, [ownership, lifetime, borrow-checker], llvmInferType, emit`. So the three phases already sit after `inferType` and `llvm-lower`, and before `llvmInferType` and `emit`. That is the right place: types are known, and the drop set can be computed before emit.
- **Decision:** one new phase is enough. Put the move, borrow and dependency analysis in `ownership`, and use `lifetime` and `borrow-checker` only if the logic grows enough to split. To start with, reuse the existing `ownership` slot.
- **Checked (2026-11-26).** `compiler.ts` builds the phase list by merging each extension's `phases` array as a topological order: only *consecutive* pairs become edges, and only entries with `enabled: true` count. So the `enabled: false` entries in `llvm.ts` are ignored and do not conflict with a second extension declaring `ownership`. Ties between phases with no edge are broken by registration order, which is fragile: declaring only `[inferType, ownership, emit]` put `ownership` after `llvmInferType` when loaded last.
- **Decision (user, 2026-11-26): no dependency on a target phase.** A shared no-op anchor phase `before-target` (`src/shared/before-target-phase.ts`, added to `PhaseName`) separates target-independent analyses from backends:
  - ownership declares `[inferType, ownership, before-target]`;
  - the LLVM extension declares `[inferType, before-target, llvm-lower, ...]`, so `llvm-lower` is placed after the anchor.
  - Result: `parse > resolveImport > inferType > ownership > before-target > llvm-lower > llvm-stdlib-usage > llvm-string-usage > llvmInferType > emit`. Without ownership, `before-target` sits right after `inferType`. Without a backend there is no `llvm-*` phase at all. The order does not depend on registration order (tested).
- **The anchor's root.** A phase needs exactly one root plugin (rule 7) or the run fails. `BeforeTargetPhaseRoot` (pass-through) is registered by the **base** extension, which is always loaded, so it exists whichever of ownership or a backend lists the phase, and never twice. It is inert unless an extension lists `before-target`.
- **Consequences.** (a) The analysis sees the user's AST before lowering. (b) Stage 2 can register `free` before `llvm-stdlib-usage` runs. (c) Any future backend only has to start after `before-target`. (d) Every LLVM compile now runs one extra no-op phase (full suite on a clean copy: 513 of 513 pass). (e) `llvm.ts` gained one line, which is outside the ownership extension.

### 8.3 Contextual keywords: there is no existing machinery
- `async` is only a modifier (`parseModifiers` with `customModifiers`, `class-member-utils.ts`) and `AwaitToken` is registered as a global keyword. Nothing makes `await` valid only inside `async`.
- `ParseContext` (`src/parser/parser.ts:436`) has a mode stack (`enterMode` / `exitMode` / `currentMode`), plus `originalMode`. Modes are strings checked by plugins (`'expressions'`, `'statements'`, `'type-definition'`, `'exports'`).
- **Decision:** the extension adds a flag to the parse context itself, without editing `ParseContext` (rule 4): either a wrapper plugin around function/class/method parsing that pushes and pops an `owned` marker on a stack kept in the extension, or a mode string `owned` stacked above the real mode. The first is safer, because plugins compare `currentMode` for equality and a new mode would hide `expressions` from them. Checking this against the parse of a function body is the first job of stage 1.
- `registerScopedModifier('owned', 'function', ...)` takes scope names. The existing names seen are `'class-method'` and `'class'`. The function scope name must be found in `function-declaration.ts` (it calls `parseModifiers(view, context)` without custom modifiers, so the `function` scope may need a plugin of its own to read `owned`). This is the main parser risk.

### 8.4 Emit: scopes and early exits
- `LLVMCodeGenContext.enterScope` and `exitScope` (`src/compiler/llvm/codeGenContext.ts:130-160`) create and restore a basic block per scope. `block-emit.ts:18` and `function-declaration-emit.ts:85,195` call them with the body node, in LIFO order (rule 8 holds).
- `loopLabels` (`codeGenContext.ts:118`) is a stack of `{ breakLabel, continueLabel }`. `break-emit.ts`, `continue-emit.ts` and `return-emit.ts` emit the jumps and the `ret`.
- **Decision:** emit drops by wrapping, not by editing the core emit plugins: register override plugins for `block`, `return`, `break`, `continue` and function-body emit (same pattern as `pluginOverrideRegistry` for the existing analyzers) that, when the scope is owned, emit the drop calls for the scopes being left, before the terminator. The drop set per scope comes from `executedPhases.ownership`.
- `try-emit.ts` uses landing pads (`LandingPadRenderPlugin`, `ResumeRenderPlugin`). A drop on the exception path is a stage 5 or later concern. For v1, an owned scope containing `try` can leak on a throw, or can be rejected. To decide when reaching stage 5.

### 8.5 Allocation
- Native instances are allocated with `calloc` (`src/compiler/llvm/plugins/parser/instantiate-emit.ts:172`). Drop glue calls `free` on that pointer, via `std:libc` (`stdlib-handler.ts`).
- Plain-class instances are `JSObject`s (`src/compiler/plugins/ecmascript-base/js-object.tsn`, 231 lines) created through `plain-class.ts` (432 lines). I did not trace their allocation or their property storage layout, so owned plain classes (stage 5) need that read first.
- There is no GC today, so a drop is a pure addition. Nothing else frees these objects, so there is no double-free risk with existing code.

### 8.6 Dependency sets and generics
- Dependency sets live in the ownership phase as a side table keyed by AST node and variable, not on `Type`. `_monomorphize.ts` was not touched by this reading, and nothing in the design needs it. That keeps the earlier claim ("generics untouched") on solid ground, **provided** the analysis runs on already-monomorphized or erased code. It runs after `inferType` and `llvm-lower`, so this should hold, but it is not verified for generic `owned` classes (`Box<T>` where `T` is owned). Stage 5 must test it.

### Unverified (check in the stage that needs it)
- The scope name to use for `owned function` and whether `FunctionDeclarationPlugin` can read a custom modifier (stage 1).
- How `try` and exceptions interact with drops (stage 5).
- Plain-class (`JSObject`) allocation and property storage, for drop glue (stage 5).
- Generic `owned` classes under monomorphization (stage 5).

## 9. Decision log

- 2026-11-25: D1 decided. No `'use ownership'` directive. Ownership is switched on by a scope modifier (`owned`) on function/class/method, like `async`. Ownership keywords become contextual. Added D6 (owned/non-owned boundary).
- 2026-11-25: D2 decided. Full lifetimes now, not lexical-only. Stage 4 split into 4a to 4e. Lifetime syntax cannot use `'a` (single quotes are string literals), so proposal is `<life a>` and `borrow<a> T`.
- 2026-11-25: Lifetime syntax decided (option C): inline `borrow(x, y) readonly T` in return types, no named lifetimes, no `<life a>`. Dependency sets are tracked per value in the analysis.
- 2026-11-25: D3 decided. Ownership is independent of native vs. plain, so owned `JSObject`s are allowed. Restrictions: owned/non-owned boundary, no dynamic owned writes, closure capture counts as a use, no prototype mutation.
- 2026-11-25: D4 decided. `copy` is user-visible: a declaration modifier on native classes, with field and `drop()` checks. Primitives, `ptr` and shared borrows are implicitly copy.
- 2026-11-25: D6 decided (direction). `owned` is contagious like `async`. Non-owned code reaches owned code only through `Lend<T>`, a dialect class that works like a `Promise`. Supersedes the earlier "non-owned caller leaks" proposal.
- 2026-11-25: Confirmed spellings `owned` and `copy`. Dynamic owned writes are an error; an `OwnedMap<K, V>` class covers the use case. No copy-only direct calls into owned code: always `Lend`.
- 2026-11-25: `Lend` API confirmed as proposed. An unreleased `Lend` leaks, with a best-effort compiler warning.
- 2026-11-25: Stage 0 reading done. Found dead ownership scaffolding (disabled phases and analyzers). Decision: replace it, do not extend it, and ask before removing it from `llvm.ts`. Contextual keywords need a new mechanism (none exists). Drops are emitted through override plugins.
- 2026-11-25: D5 decided. No `&` operator. Use `borrow` and `borrow mut`. (Superseded by the 2026-11-26 entry below.)
- 2026-11-26: D7 decided (user). A bare by-value use of a non-copy object is an implicit move, not an error.
- 2026-11-27: D10 decided (user). Errors, not leaks, for classes that need destruction.
- 2026-11-27: D9 decided (user). Ownership moves into the LLVM extension; there is no `compiler/ownership` extension any more, and `src/compiler/semantic/ownership-*.ts` paths in the notes above are now under `src/compiler/llvm/plugins/ownership/`. The dead `OwnershipAnalyzer` is no longer registered (its file is still there). `before-target` stays, though nothing depends on it from another extension now.
- 2026-11-26: D8 decided (user). Whether a method borrows `this` exclusively or readonly is inferred from its body; nothing is written on the method.
- 2026-11-26: Borrow syntax swapped (user): `borrow readonly` is the shared read-only borrow and plain `borrow` is the exclusive mutable one. The `mut` keyword is dropped. `borrow readonly T` is implicitly copy, `borrow T` never is. The safe form is the longer, explicit one.
- 2026-11-26: Phase ordering settled, then revised at the user's request: no dependency on a target phase. New no-op anchor phase `before-target` (root in the base extension). ownership sits between `inferType` and it; `llvm-lower` is placed after it in `llvm.ts`. The extension no longer requires LLVM.
