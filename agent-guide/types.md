# Type system, narrowing, classes

Part of the `compiler` agent guide. Start from `AGENTS.md` (the rules and commands); section numbers below are the ones used across the guide.

---

## 8. Type system and type inference (phase `inferType`)

### 8.1 `Type<Kind>` (`_types.ts`)
`Kind` is the backend's native type. For LLVM it is `LLVMIRType`. The union of kinds is:

`primitive` (`number`, `string`, `boolean`, `void`, `undefined`, `null`, `never`, `unknown`, `any`, `bigint`, `regex`) · `literal` · `native` (wraps an LLVM type, e.g. `u32`) · `object` · `function` · `class` · `typeParam` · `generic` · `union` · `intersection` · `tuple` · `enum` · `typeRef` (unresolved reference, optional `base` / `typeArgs` / `modulePath`) · `conditional` · `infer` · `narrow` · `predicate`.

`BuiltInTypes` contains `string`, `number`, `u32`, `i32`, `u8`, `ptr`, `Exclude`, `Uint8Array`, `Math`, `true`/`false`, … Every entry is registered as a variable in the program scope at the start of `inferType`.

### 8.2 Type algebra (`_type-match.ts`, about 2000 lines)
Reuse these functions; don't reimplement them:
- `typesEqual(a, b)` and `isAssignableTo(src, target)`: structural, function parameters are contravariant.
- A type parameter belongs to the declaration that has it. `bindTypeParams` (`_bind-type-params.ts`) turns every reference to one into a `typeParam`
  right after parsing, so a `typeRef` is never a type parameter: test the kind, not the name. It also names a parameter whose values are held as
  tagged boxes `T$box`; a constrained one of a plain class or function is decided by its first reader, whichever phase (`_object-constraints.ts`).
- `findOverload(funcs, ...argTypes)`: filters by arity, scores each argument with `MatchScore` (`Incompatible=-1`, `Coercion=0`, `Subtype=1`, `Exact=2`), and breaks ties by preferring fewer type parameters.
- `substituteTypeParams`, `specializeClass`, `specializeFunction`, `specializeTypeRef`, `specializeGeneric`: these use **cycle-safe caches**. In a long-lived process (watch mode, language server), call `clearSpecializationCaches()`. If a fix seems to have no effect, suspect a stale cache before you suspect the fix.
- `unionOf`, `excludeFromUnion`, `pickFromUnion`, conditional-type evaluation including `infer`, and `formatType(t)` for error messages.
- `isImplicitlyConvertible` / `findCastOperator`: look up `implicit` operators with the symbol `'<>'` (user-defined conversions).

### 8.3 Context and plugins
`TypeInferenceContext` (created in `TypeInferenceAnalyzer.createContext`) extends `SemanticContext`. It provides:
- `getType(node)` / `setType(node, type)`: a `WeakMap` keyed by node identity. **If you replace a node, set the type on the new node.**
- `enterScope(node)` / `exitScope(node)`, `registerVariable({name, type, mutable, exported})`, `lookupVariable(name)`.
- `findOverload(locNode, funcs, ...argExprs)`, `resolveGeneric(fn, ...args)`, `modules`, `operators`, `functionStack` (used by `await` to check for an `async` function).

The per-node plugins are registered in `firstTimeInitialize` (override registry). They live in `src/compiler/semantic/plugins/type-inference/`: variable-declaration, function-declaration, block, return, call, **binary**, unary, ternary, assignment, spread, member, constant, class, enum, parameter, lambda, new, instantiate, for, **if**, type-expression, operator.

**What the binary-expression plugin does** (`binary.ts`; the pattern other plugins copy):
1. Infer the left operand.
2. If the operator has `shortCircuit`, apply the left operand's narrowing facts while inferring the right operand. When the right parameter's `parsingMode` is `type`, the right side is a type rather than an expression.
3. Pick the operator with `findOverload`, then resolve generics with `resolveGeneric`.
4. Insert implicit casts with `insertImplicitCast`. It wraps an operand in `UnaryExpression(op '<>')` carrying `overloads=[castOp]`.
5. Call `narrow` and combine its facts with the operands' facts.
6. If the operator has `replace`, return the **replacement node** with its type set. Otherwise call `setType(expression, returnType)`.

Declarations used before they are written: `_pending.ts` infers a top-level variable, class or function on demand, `_later-in-list.ts` a variable of a block or of a function body that a closure before it names. What was inferred early is remembered per phase (`wasInferredEarly`), not on the node: the backend's own inference still has to walk it.

### 8.4 Narrowing (current design on this branch)
Narrowing information **travels inside the type**, as `{ kind:'narrow', of: <real type>, facts: NarrowingFact[] }`. A fact is `{ key, whenTrue, whenFalse }`. The helpers are in `_narrowing.ts`:
- `wrapNarrow(of, facts)` builds the wrapper, and returns `of` unchanged when there are no facts.
- `widen(t)` gets the real value type back.
- `factsOf(t)` gets the facts.
- `absenceFact`, `instanceOfFact`, `predicateFact` and `invertFacts` (for `!`) build facts.
- `applyFacts(ctx, node, facts, 'whenTrue'|'whenFalse')` opens a scope for `node` and re-registers each key with its narrowed type. **The caller must call `ctx.exitScope(node)` afterwards.**
- `narrowKeyOf(expr)` (`src/compiler/plugins/serialize/`) turns `x` into the key `"x"`.
- The `if` plugin applies `whenTrue` to the then-branch and `whenFalse` to the else-branch. When a guard clause always exits (the then-branch always terminates), it applies `whenFalse` to the code that follows.
- The old queue API, `addUpcomingFact` / `takeUpcomingFact`, still exists on the context but is being replaced. Use `NarrowType`.
- Not done yet: narrowing on member chains (`x.y.z`) and invalidating narrowing when a variable is reassigned.


---

### 8.5 Native values held as an object type (`_structural.ts`)
- An object type is a `JSObject` pointer to the backend. A `Map`, an array or a string is not one, so **every place that stores a value into a declared type must call `markHeldStructurally(expression, target, context)`** (`insertImplicitCast` and `contextualizeObjectLiteral` do). It only notes the target of the node (`heldAs`, and the type beside it, `_own-types.ts`).
- The LLVM emitter looks at the note once the node is emitted (`heldStructurally`, `structural-emit.ts`): it converts the value (`Structural.hold`) or refuses it. Which native classes are accepted is registered by the extension (`registerStructuralClass`). The JavaScript backend ignores the note.
- What a value *holds or gives* (the elements of an array, a function's result, a callback's parameter, the `T` of `<T extends Shape>`) is not converted. `partsReadAsObjects` walks both types while their names still resolve and notes those parts beside the node (`unconvertedParts`); the emitter refuses the node when one of them is no object. A `Set<string>[]` is therefore not assignable to a `Shape[]`: convert the elements one by one.
- An instance of any other native class can still come through `any`. Its wrapper holds the names of its class's members, one constant per class, emitted where an instance is first boxed (`native-names-emit.ts`, `native-names.tsn`): a member it does not have reads as `undefined`, one it has is a `TypeError`, never a silent wrong value. `in` answers from the same names.
- At run time a member an object does not have is asked of `ForeignMembers` (`foreign-members.tsn`), whose answers `structural.tsn` installs with the first value it holds: a program that never does this links none of it.

## 13b. Two kinds of class (decided 2026-11-13)

- **`native class Foo`** (or any class in a file starting with the directive `'use native';`): fixed LLVM struct,
  base fields as prefix, vtable dispatch, accessors compiled as methods, static properties as globals, generics
  erased to `i8*` slots. Code: `semantic/.../class.ts` (`ClassType.native = true`), `llvm/plugins/statements/class-declaration-emit.ts`,
  `statements/vtable.ts`, `erasure.ts`. The runtime (`ecmascript-base/*.ts|*.tsn`: string, Uint8Array, Map/Set, JSObject,
  number) is native.
- **plain `class Foo`**: ECMAScript semantics. Instance = `JSObject` (js-object.tsn) with a prototype chain; methods live on
  `Foo.__proto()`, statics on `Foo.__ctor()`; member access is a run-time lookup. Code: `statements/plain-class.ts`
  and the `plain*` branches in member-emit / call-emit / binary-emit / instantiate-emit. `ClassType.native === false`.
- Monomorphization (`semantic/.../_monomorphize.ts`): generic native classes are cloned per type argument list before
  inference. Generic functions and native-class methods that erasure would break (a callback parameter over `T`, or a use
  of `Box<T>`) are cloned at their call sites during inference (`_generic-calls.ts`); a method becomes a free function
  taking `this` (static dispatch). They need a written return type. Callbacks typed through a function-type alias are
  not detected. Generic *functions*, and template methods of a class that is not generic: same module and non-exported only.
- Imported generic classes: an exported generic class written `export native class` (or listed in `export { }`) is
  instantiated by each module that uses it, from the declaring module's AST (`_templates.ts`, which reads it without
  changing it; the module loader and the added imports come from `templateHost` in `type-inference.ts`).
  - Clones keep the same name everywhere (`Lend$Vec`) and are emitted `linkonce_odr`, so the linker keeps one copy and
    values pass between modules. Template-method clones stay `internal`.
  - A module that only receives a `Lend$Vec` (never imports `Lend`) clones it too when it calls a template method on it
    (`monomorphicOrigin` on the clone).
  - What a template uses of its own module (its imports, its exports, its other templates) is imported into the
    instantiating module; a non-exported helper is an error.
  - The erased class is dropped unless its own module still names it bare. `new Lend(v)` always infers the arguments.
  - In a `'use native'` file (the runtime: `Map`, `Set`, the array class) exported generic classes stay erased
    (`modifiers.nativeByDirective`).
  - Limits: clones are told apart by the *names* of their type arguments (two modules with different classes called
    `Vec` would share `Lend$Vec`); `Box.staticMember` written inside a generic class does not resolve (also in one
    module); a generic *exported function* over `Box<T>` is still erased; a template imported back through an import
    cycle may not be seen.
- Never mix them: a plain class's instances are never read through a struct layout. See SELF_HOST_PLAN.md for details and gaps.
