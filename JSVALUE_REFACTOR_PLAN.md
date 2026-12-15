# Refactoring plan: the JSValue says what a value is

> Open tasks are tracked in `ROADMAP.md` (section 3); this file keeps the details.

Status (2026-12-11): steps 1 to 4 done, 5 and 6 partly done, 7 not started. Native arrays are `TypedArray<T>`, with checked indexes and private storage.
**Where we stand** and **Task list** follow the decisions; everything after them is the log, oldest first.
Builds on DYNAMIC_CALL_PLAN.md (two worlds, JSC-like words).

## Decisions

- Two kinds of slot. **Native** slots hold the plain typed value (no tag, no header, no check). **ECMAScript** slots are `JSValue`,
  always. Crossing between them is one explicit conversion (`JSNative`).
- The kind of a value is carried by the `JSValue`, not by a field hard coded in the object (`ECMAScriptString` becomes a plain class).
- `JSValue` stays one 64-bit word and never allocates: the kind of a pointer sits in its low 4 bits (allocations are 16-byte aligned;
  the collector recognizes interior pointers, `ALL_INTERIOR_POINTERS`).
- Value-level kinds are the ECMAScript runtime's own, not user types: string, symbol, bigint, object, plus function, array and
  `JSNative` (7 of about 15). `Map`, `Set`, `RegExp` move under `JSNative`, which records which one. User classes and literals are
  "object": shape and prototype say the rest.
- Traits (to be designed): a trait implementation lives outside the type; the runtime picks it by kind
  (`traits[kind] -> typeof, truthy, equals, toString, get, set`). Shapes play that role one level below, for objects.

Unchanged words: `0` undefined, `2` null, `6` / `7` false / true, top 16 bits >= 2 a number (double + 2^49).

Later decisions (the user's; details in the log):

- **Generics (2026-12-07, 12-09):** what does not depend on `T` exists once; what does follows C#: one copy per value type, one shared copy for
  all reference types. A string put into a slot is boxed in a `JSValue`, so strings are a reference type.
- **Iteration (2026-12-07):** `for..of` and spread go through `Iterable` (`[Symbol.iterator]()`), not through class names.
- **Native arrays (2026-12-09):** `T[]` of a native `T` (`i8`..`u64`, `f32`, `f64`) is `TypedArray<T>`: fixed length, raw elements, no `push`.
  `number[]` and `boolean[]` stay `ECMAScriptArray`. A growable array of native values is written `ECMAScriptArray<T>`.
  `const a: u32[] = [1, 2]` is a `TypedArray<u32>`, with no casts.
- **`any` is a JSValue (2026-12-10):** a `TypedArray` held in one is indexed only after an explicit cast, `(v as i32[])[1]`.
- **Indexes (2026-12-10):** a `TypedArray` takes `u8`, `u16`, `u32` or `number` (unboxed to an integer). A signed index is a compile error; it needs
  a cast to an unsigned type.
- **Bounds (2026-12-10):** every `TypedArray` index is checked. Out of range, the program prints a message and exits with 1, like an uncaught C#
  `IndexOutOfRangeException`.
- **`Pointer<T>` (2026-12-10):** avoid it. Memory holding `T`s is a `TypedArray<T>`. `Pointer<T>` lives only as `TypedArray`'s private `data`.
- **No pointers (2026-12-11):** `ptr` and `Pointer<T>` leave the language, the runtime included; memory follows ECMAScript: an
  `ArrayBuffer` owns it, typed arrays are views over one; C functions take handles and typed arrays. Its own plan: SPAN_PLAN.md.
- **Visibility (2026-12-10, 12-11):** `private` and `protected` are enforced by the compiler.
- **Third-party source (2026-12-10):** it comes in as a git submodule (`vendor/bdwgc`), never as a copy.

## Where we stand (2026-12-11)

| Step | State |
|---|---|
| 1. Tag strings | done (40c058c) |
| 2. Find the leaks | done (dcc7574) |
| 3. Remove the string header | done (011c57d). The log entry "tried, not committed" was overtaken the same day |
| 4. Drop the `Uint8Array` wrapper | done (4bad930) |
| 5. Strict ECMAScript slots | partly done. Numbers, plain objects, functions, arrays and strings carry no slot code. Native integers, booleans and `Map` / `Set` / `RegExp` elements still do |
| 6. Native storage | `Set` / `Map`: one shared copy for reference types, clones only for value types (4107baa). Arrays: native `T[]` is `TypedArray<T>`, with literals, index rules, bounds checks and private `data` (up to 27cc016) |
| 7. Traits | not started, not designed |

What changed since the last summary in this file:
- `private` is enforced (27cc016).
- `protected` is enforced (3e59fa6): from the class and its subclasses, through `super` or an instance of the using class.
- A generic method's copy sees its class, so a static generic method uses private and protected members (424e54d).
- The small native array fixes: a `number` index of a `TypedArray` is converted to 64 bits (above 2^31 it is a large index, not a
  negative one), and the out-of-range message prints the index signed (`index -1`). `Pointer<T>` is a native class with a numeric index,
  so a signed index on it is a compile error too. A copy of a runtime class keeps the runtime's representations in any module
  (`runtimeScalar`, set by the monomorphizer and read by `inferred-type.ts`): an optional `number` parameter is a raw `double` in every
  module's copy of the method, so the copies agree (`TypedArray.slice` / `subarray` take `end?: number` again).
- A class body declares what indexing gives, `[index: number]: T;` as in TypeScript (`class-index-signature.ts`). `TypedArray` declares
  it, and inference reads it instead of the class name (`typedArrayElement`, `member.ts`): a native class with a numeric index follows the
  native array rules. Still by name: the emitters recognise the `TypedArray` struct (`isTypedArrayStruct`) and its literal (`array-emit.ts`).
- `Uint8Array` is `TypedArray<u8>` under its ECMAScript name (decided 2026-12-11, user): `uint8array.tsn` is
  `export const Uint8Array = TypedArray<u8>`, an instantiation expression as TypeScript writes it. Byte arrays follow the `TypedArray` rules
  (user's choice): the runtime's `get(i)` / `set(i, v)` became indexes, checked like any. Gone: `Uint8ArrayClassType`, the `class.Uint8Array`
  cases of `member-emit.ts` / `binary-emit.ts` / `call-emit.ts`, the indexer hack of `class.ts`, the string plugin's `#Uint8Array` import.
  How the name works:
  - an instantiation expression is the delimited operator `'<,>'` (`call-plugin.ts`), which applies only when what follows the `>` cannot
    continue an expression (the new `after` option of delimited operators); the name carries the `typeArgs`, and the monomorphizer writes it
    as the copy (`TypedArray$u8`);
  - a `const` that names a native class this way emits nothing (`variable-declaration-emit.ts`); `new` on it builds the class (`instantiate.ts`);
  - an importer reads `const NAME = Template<args>` from the template tables (`instantiations`, `_templates.ts`) and the monomorphizer writes
    `NAME` as the copy, as a type and in `new` (the import becomes type-only);
  - `Uint8Array` is an implicit import that runtime modules get too (`inRuntime`): `string.ts` names it without importing it;
  - when two delimited operators remain (`f<T>(x)` and `f<T>`), the one with the most delimiters wins (`delimited-plugin.ts`).
- `Pointer<T> + n` (`n` a `u8`, `u16` or `u32`) is the pointer `n` elements further (decided 2026-12-11, user): an operator declaration
  (`pointerOffsetOperators`, `ptr.ts`) whose `emit` hook makes the `getelementptr`. Binary operators can now carry an `emit` hook as unary ones do
  (`binary-emit.ts`) and a `resultIsLeft` flag (the result has the left operand's own type, `binary.ts`). Overload matching binds `Pointer<T>`
  against a reference that names its class only through its base (`_type-match.ts`).
- `subarray` is a view over the same elements (`isView`: `release()` leaves them to their owner); its indexes are checked against its own length.
- `TypedArray` has `at`, `slice`, `set`, `map`, `forEach`, `indexOf`, `includes` and `reverse`, besides `fill` (`typed-array-methods.test.ts`).
  `at` and `set` outside the array end the program like an index. `slice` bounds follow ECMAScript: negative ones count from the end.
- `ptr[]` is a `TypedArray<ptr>` like the other native element types. The runtime's growing lists of raw pointers (`keys`, `names`, `open`,
  the `zeroedSlots` / `cached*` caches, in `js-object.tsn`, `inspect.tsn`, `proxy.tsn`) are written `ECMAScriptArray<ptr>`.
- Indexing a variable declared `ECMAScriptArray<i32>` or `Array<i32>` reads an `i32`, with a constant or a variable index.
- The last full suite had 1152 tests: all pass but 7 `todo`. Native IR equals Node's on `gt sc p1 pu mini u1 mm`.

## Task list

In order. **(decision)** marks a task that needs the user's choice before any code.

Strict slots (step 5), then the cleanup:

1. Native integers are raw in `ECMAScriptArray` slots. Box them like numbers. What blocked it, the runtime's raw pointer lists, is now `ECMAScriptArray<ptr>`: decide whether `ptr` elements stay raw there.
2. Booleans (slot code 4) get a self-describing word. `Map` / `Set` / `RegExp` elements get a `JSNative` on store.
3. An array of an ECMAScript class (`[new ParameterExpression(..)]`) is still stamped `opaqueSlots` (9). Read as `any`, its objects are wrapped
    as native ones.
4. Delete `kind`, `stampArray` and `array-kinds.ts` (needs 1 to 3).
5. Functions and arrays: move their kind from the header into the `JSValue` tag (after 4).

Generics:

6. Iteration through `Iterable`: remove the `templateOf(...) === 'Map' / 'Set'` checks (`new.ts`, `call.ts`, `instantiate.ts`, `for-statement.ts`,
    `_implicit-casts.ts`, `string-usage.ts`, `extensions/llvm.ts`).
7. Share the `T`-independent members of `Set` / `Map` (step (b)). It needs `inspect.tsn` to read their layout after the vtable word.
8. **(decision)** One shared copy for reference types in generic classes other than the collections (`Box<T>`, `Lend<T>`), whose bodies are
    duck-typed. The choices (studied 2026-12-08):
    - (1) share only pass-through members;
    - (2) the C# rule: members of `T` only through `extends`;
    - (3) keep one copy per type.

Native compiler parity:

9. Bug 8 (`agent-guide/state-glossary.md`): 2 of 392 IR files of the whole compiler differ between the native and the Node build
    (`infix-plugin.ts`, `_type-match.ts`).

Step 7:

10. **(decision)** Design traits: one dispatch per kind replacing the `if (tag === ..)` chains of `value.tsn`.

## Log

## Why more than boxing changes

Today a string or object goes into a slot (generic `T`, collection entry, property) as its bare pointer, and `boxValue`
(`llvm/value-emit.ts`) reinterprets a slot as a value with no static type. Only the header saves it. A string in a slot must
therefore be a tagged `JSValue`.

## Steps (each: tests, native driver build, compare its IR; commit)

1. **Tag strings, keep the header.** Tag in `llvm/plugins/slots.ts` (`toSlot`), `value-emit.ts` (`boxValue`), `value.tsn`
   (`fromPointer` for tag 3); untag in `fromSlot`, `unboxValue`, `toPointer`, `rawSlot`, `toSlot`; `tagOf` reads the tag first.
   Null / undefined strings stay the null word (tag only a non-null pointer; untag by clearing bit 0, harmless for objects).
2. **Find the leaks.** `tagOf` reports every untagged pointer whose header is 3. Audit casts through `ptr` in the runtime
   (`collections.tsn`, `json.tsn`, `inspect.tsn`, `any-members.tsn`, `object-runtime.tsn`, `node-*.tsn`); `--check-values` helps.
   Also compiler-made values: string literal cache (`string-emit.ts`), array element kinds (`array-kinds.ts`).
3. **Remove the string header.** `ECMAScriptString { strLength, buffer }`. Replace the header tests in `string.ts`
   (`equals`, `isText`, `notEquals`): slots typed `string` that hold other objects (a node's `type`) must be typed honestly.
4. **Drop the `Uint8Array` wrapper** inside strings: `{ strLength, byteLength, data }`. Layout is hard coded in `string-emit.ts`
   and `operators/ecmascript-string-cstring.ts`.
5. **Strict ECMAScript slots**: arrays and functions get their tags; `stampArray` / element `kind` codes go away for ECMAScript arrays.
6. **Native storage**: native generics and collections get typed slots of their own, apart from `JSValue`.
7. **Traits**: replace the `if (tag === ..)` chains of `value.tsn` by one dispatch per kind.

## Step 1: done (2026-12-05)

- The listed helpers were not enough: `llvm-lower` removes `x as string`, and a ternary may yield a box where a string is
  expected, with no instruction in either case. `llvm/string-tags.ts` converts wherever a slot or a `Value*` meets a typed
  string.
- Left for step 3: an object that is no string but sits in a slot typed `string` is tagged too.
- Checked on 237fad0: 1073 tests pass, none fail; the natively built `self.tsn` writes IR equal to Node's for `gt`, `sc`, `p1`,
  `pu`, `mini`, `u1` and `mm`. On 6c2c9e9 the same 150 tests fail with and without step 1 (`-t arm64` is no longer a target),
  and the native build has not been redone there.

## Step 2: done (2026-12-06)

Found with a temporary report in `tagOf` (a `puts` where the header of an untagged pointer is 3), on the tests and on the
natively built compiler. The report is gone again; the header test still covers what it did not reach (it did not compile
the whole compiler natively).

- `Value.rawSlot`, `Value.toSlot`, `AnyMembers.argument` and unboxing into a `JSValue` handed out bare strings.
- A tag is cleared only where a `string` is wanted. Reading a slot as another object type keeps it (`Value.toObject`):
  narrowing may infer the wrong object type (`[key, child]` of `Object.entries`, in `_monomorphize.ts`, comes out as an
  array), and a value boxed again from there could not be given its tag back.
- In an import cycle a module may declare a type parameter of an imported generic as `JSObject*` while the definition takes a
  box (`PhaseHolder.constructor`, `walker`). A `string` cast to `JSObject*` is tagged, which covers strings; the mismatched
  declarations themselves are not fixed.

## Step 3: done (011c57d, 2026-12-06). First tried and not committed; the text below is that attempt and its way out

Done in the working tree (1082 tests pass, the natively built `self.tsn` writes IR equal to Node's for `gt`, `sc`, `p1`, `pu`,
`mini`, `u1` and `mm`): `ECMAScriptString { strLength, buffer }` without header (`string.ts`, `string-emit.ts`, `object-header.ts`),
`equals` / `notEquals` / `isText` without the header test, `tagOf` without header 3, `KeyIndex.isText` (collections) asking the tag,
`Value.toText` and a checked `untagSlot` so a `string` place that holds an object reads as `undefined`, and `string-tags.ts` taking
a method's parameters from the call (a declaration has no `this`).

**It breaks the natively built compiler on the whole compiler** (`self.tsn` as input): `'super.walk' is not defined on
PhaseHolder`, the module fails, 224 files are written instead of 407. Cause: `Map` / `Set` built without a known key type get
kind 2 ("may be text": 109 sites in the compiler, `new Set(list.map(m => m.name))` for `ClassType.ownMethods` among them). Kind 2
told a string from another key by its header. Without it, only a tagged string is text. But a caller that sees `Set<string>`
(the field is typed so) passes the bare pointer, since the declaration it calls is specialized (`Set.has(String*)`) while the
body is generic over raw slots. The bare string is then compared as an object, by address. Node-built code does not show it (the
types are known there, kind is 1); only the inference gaps of the natively compiled compiler do.

Ways out (what was done: `KeyIndex.isText` asks the slot tag, so kind 2 needs none of these; the compiler builds itself natively again). The three considered: tag a string argument and untag a string result of the `Map` / `Set` methods at the call (the iteration
paths, `forEach` callbacks and the `keys()` arrays then need the same); or do step 6 (native storage) first, so that a typed
collection and an `any` collection are different things; or give kind 2 collections a typed constructor argument at the 109 sites.

## Pitfalls already met on this branch

- A layout change that misses one emitter can break only the natively compiled compiler while all tests pass (array `capacity` and
  the inline `push`). Always build `tmp-selfhost-drv2/self.tsn` and run it on `tmp-selfhost-drv2/gt.tsn`.
- A closure operand in `||` boxes, which can make a runtime module compile another in the middle of itself.
- Runtime class names are global: a runtime class must not use a name a program could (`Shape`).
- (2026-12-10) A literal of a union element type (`members: [left, right]` in `union-plugin.ts`) was always stamped `opaqueSlots` (9). Read through
  a JSValue, `Value.element` then wrapped its plain objects as native ones (`JSNative`), and `AnyMembers.read` found no property on them: in the
  natively built compiler `withoutAbsent` saw no `kind`, so `x!` on a union was not narrowed. Now the stamp is written only when an element is a
  bare word (`slotSpeaksForItself`, array-kinds.ts). Still open: an array of an ECMAScript class (`[new ParameterExpression(..)]`) lowers to a
  struct pointer and is stamped 9 too (`slotKind`), so its objects are wrapped the same way when read as `any`.

## Step 4: done (2026-12-06)

- `ECMAScriptString` is `{ strLength, byteLength, data }` (16 bytes, no `Uint8Array` wrapper). The constructor still takes a
  `Uint8Array` and keeps its `address()` and `length`; `string-emit.ts` and `ecmascript-string-cstring.ts` use the new fields.
- `buffer` stays as a getter (a view made at each call, `Uint8Array.over`, declared in `_types.ts`, `llvm.d.ts`, `uint8array.tsn`);
  code that walks a string should read `data` and `byteLength` (done in `string.ts`, `collections.tsn`, `proxy.tsn`; regexp, json,
  inspect, number-string, node-fs still use the getter).
- Checked: 1083 tests pass, IR of the native compiler equals Node's on 7 programs, native full compile 407 files, no diagnostics.

## Step 5: partly done (2026-12-07)

Done: an array only records what its slots hold (`array-kinds.ts`, `arrayKindsNeeded`) where a slot is not a value that says what it is
itself. Arrays of numbers, plain objects, functions and arrays (of those) carry no code any more, and `stampArray` is not called for them.
Test: `array-slots-self-describing.test.ts`.

Still needed, with what blocks each (tried, reverted):
- **Native integers (8 to 32 bits)** are raw in slots. Boxing them as numbers in `slots.ts` passes the tests, but the natively built compiler
  then fails at its first import (`record.output` reads `undefined`). Native runtime code holds raw integers in slots (hash buckets
  `u32[]` filled by `calloc`, `cachedAnswers`, `SlotTable` casts). An empty slot has to read as 0 too. This is the native / ECMAScript
  split of step 6: do it there.
- **Strings** in a typed `string[]`: done (2026-12-09). Stores already go through `toSlot` (tagged), so `arrayKindsNeeded` no longer asks for
  a code for strings. Test: `array-slots-self-describing.test.ts` (push, concat, map). 1119 tests pass; native IR equals Node's for
  `gt sc p1 pu mini u1`; `mm` differs as before (bug 8).
- **Booleans** (kind 4) are read from the low word; **`Map` / `Set` / `RegExp`** elements are bare and need `JSNative` on store.
- Functions and arrays keep their header (4/5/8): moving their tag into the pointer is only worth it once headers are not read elsewhere.
- Dropping the codes also drops a check: a typed array seen as `any` refuses a value of another type in `push`; with no code it accepts it.

## Step 6: `Set` done (2026-12-07)

**Superseded (user, 2026-12-09):** native storage does not clone per type; it behaves as C# (see 'Generics design' below): one copy per value
type, one shared copy for all reference types. The per-type clones below are the interim state; replacing them, and the array class, is
the generics session's work (`collections.tsn`, `_monomorphize.ts`, `_templates.ts`, `_split-template.ts`). The array class follows the same
rule, not a clone per type.

Old decision (user, 2026-12-07): clone the runtime `Map`, `Set` and array class per type argument list, as exported `native` generics already
are (`_templates.ts`, `Lend$Vec`); `any` collections keep the `JSValue` version.

`Set` is a template: implicit import (`extensions/llvm.ts`), `export native class Set<T>` (`collections.tsn`). A `Set<string>` is
`Set$String`; its own `as JSValue` / `as T` tag and untag, so typed callers and the slots agree.
- `templateOf(name)`: a clone is a `Set` (box tag, hidden constructor arguments, `for..of`, `Array.from`, spread, `new Set(set)`).
- A clone's `ClassType` has `templateName` / `cloneTypeArgs` (not `appliedTypeArgs`, which marks a specialization).
- `new Set()` takes the clone of the place it goes to; with nothing to go by it is built erased (the erased class stays).
- `values()` returns the slots as they are (strings tagged), so the array can also be read as `any`.

What making it a template broke when the compiler compiled itself, all fixed: type arguments of a class reached by module path
(`member.ts`); template imports lost when a module of an import cycle is inferred again (`Monomorphizer.relink`); three places the dialect
needed an explicit type (`collections.tsn` constructor, `javascript/modules.ts`, `javascript/type-printer.ts`); `typeName`
(`ownership/ast.ts`) calling `replace` on an `any`.

Found on the way, not fixed: `x?.replace(/re/, y)` with `x` absent calls the RegExp runtime anyway (segfault); `replace` is not among the
methods of a string held as `any`.

Next: `Map`, then the array class. The hidden `kind` / `shape` arguments and `keyShape` stay until then (clones still use them).

## Step 6: `Map` works under Node only, not committed (2026-12-07); done 2026-12-09 (5b1c539, 4107baa)

`Map` is a template like `Set`. `get` returns `V | undefined`; `keys` / `values` / `entries` return the slots as they are.
A module that only meets a clone declares it with the erased class's layout (`collectionLayout`, `member-emit.ts`). A type argument that
is not a plain name (`T['kind']`) keeps the erased class. The JavaScript backend entered the native build, so its clashing names changed.

**Blocks the commit:** the natively built compiler links, but fails compiling itself (206 of 407 files). First diagnostics:
"could not determine type of length on native" (45:38), "cannot access constructorNode on Array" (189:172). Not diagnosed. To check
first: two modules with a different type of the same name (`Node`) mangle to one clone, and `linkonce_odr` keeps only one.
One of the seven IR comparisons (`mm`) differs too, because of the next point.

Not done: the natively built compiler clones neither `Set` nor `Map` (true since the `Set` step; bug 8 in `agent-guide/state-glossary.md`).
Then the array class, and the hidden `kind` / `shape` arguments.

## Generics design (user, 2026-12-07): erase what does not depend on `T`, C# mode for what does

For every generic class (not only `Map` / `Set`; no class names in the core):

1. A method, field or accessor that does not depend on a type parameter exists once, shared by all instantiations. "Depends" includes
   indirectly: calling a dependent member, or using `T` in the body, not only in the signature.
2. A dependent one follows C#: its own copy for each value type (`number`, `boolean`, native integers), one shared copy for all
   reference types (strings, objects, arrays, functions).
3. What the shared reference copy must know about the actual type (how to compare, how to print) is passed at run time and kept in the
   object, as the `kind` / `shape` arguments do today.

Follows from 1: shared code reads fields at fixed offsets, so the independent fields come first in the layout, then the dependent ones.

Steps: (a) classify the members of a template; (b) emit the independent ones once, under the template's name; (c) name clones by
representation (value type, or "reference") instead of by type name; (d) drop the `Map` / `Set` special cases where this replaces them.

**Step (c) studied (2026-12-08), not implemented, needs a decision.** The dialect's templates are duck-typed (like C++): a body may
use anything the actual `T` has. One copy for all reference types is only valid for members that merely store, pass and return `T`.
Those compile to a few instructions each (checked on `Box<A>` / `Box<B>` / `Box<string>`: identical but for type names, three copies
in the binary). C# can share everything else because a body only uses what the constraint of `T` declares. Choices: (1) share only
the pass-through members; (2) adopt the C# rule (members of `T` only through `extends`, comparison and printing passed at run time);
(3) keep one copy per type.

**Iteration (user, 2026-12-07):** `for..of` and spread follow the JavaScript semantics, through `Iterable` (`[Symbol.iterator]()`).
This is how step (d) removes the `Map` / `Set` name checks: `collections.tsn` declares how its classes are walked.

## The array class, C#-style (user decision 2026-12-09): analysis, not started in code

Decision: value-type arrays (`number`, `boolean`, `i8`..`u64`, `f32`/`f64`) store **raw elements** and get **their own copy of the class**;
reference-type arrays (string, objects, arrays, functions) keep **one shared copy** (JSValue slots, self-describing). An `any` view
learns the element type from the header tag of the copy, so the `kind` field and `stampArray` go.

State today: there is one erased `ECMAScriptArray` (23 methods in `ecmascript-array.tsn`), one LLVM struct (`class.ECMAScriptArray`) for every
`T[]`; the element type exists only in the semantic type, and typed emitters convert at the boundary (`loadElement` / `storeElement` with
`toSlot` / `fromSlot`, `array-emit.ts`). Everything assumes 8-byte slots: `slotAddress` (array-emit, `binary-emit.ts:632`), the inline `push` and
resize, `capacity * 8` in `ecmascript-array.tsn`, `box-storage.ts`, literals, rest arguments, `for-emit.ts`, and the runtime that reads
`this as ptr as JSValue[]` (`value.tsn` `element`, `json`, `inspect`, `any-members`).

Stages (each: tests first, native compare, commit):
1. **Seam.** One `elementStride(type)` / typed `slotAddress(..., elementType)`; every emitter and `capacity * 8` goes through it (all 8: no
   behavior change).
2. **Per value type struct.** The LLVM type of a value-type array is its own struct name (`class.ECMAScriptArray$i32`), with its own
   `boxTagOfStruct` so `any` can read it; reference types keep `class.ECMAScriptArray`. `arrayStructName()` users that match by prefix
   (`value-emit.ts:53`, `call-emit.ts:199`) need the variants.
3. **The copy.** `ECMAScriptArray<T>` becomes a template cloned only for value types (the `specializeClass` rule of the generics session:
   clone when every type argument is a value type), bodies read raw `T` elements through a ptr helper instead of `JSValue[]`.
4. **Readers of `any`.** `Value.element`, json, inspect, any-members dispatch on the header tag of the copy; `kind`, `stampArray`,
   `array-kinds.ts` go. This is what unblocks native integers and booleans in step 5.
Depends on the generics session's `specializeClass` rule (branch `claude/inspiring-wu-28288e`, not merged here); stage 1 does not.

## Generics design, implemented for `Set` / `Map` (2026-12-09)

User decision (2026-12-09): a string put into a slot is implicitly boxed in a `JSValue`, "the same mode as previously defined", so strings
are not a representation of their own: they follow the reference types.

- **(c) done for the collections.** A class that is told at run time what its slots hold (`hiddenConstructorArgumentsOf`: the `kind` /
  `shape` arguments, i.e. choice 3 of the design, "passed at run time and kept in the object") has one copy for every reference type: the
  erased class itself (`Set`, `Map`), whose call sites box and unbox. A clone exists only when every type argument is a value type
  (`number`, `boolean`, `bigint`, `i8`..`f64`), and is named by it (`Set$number`, `Map$number$boolean`). `Set<string>`, `Set<Foo>`,
  `Map<string, Foo>` share `Set` / `Map`. Mixed arguments (`Map<string, number>`) take the erased class too (the value is boxed by the
  call site). Rule in `Monomorphizer.specializeClass` (`_monomorphize.ts`). Other generic classes (`Box<T>`, `Lend<T>`) are unchanged: still
  one clone per type argument list, because their bodies are duck-typed and choice (2) (members of `T` only through `extends`) is not
  enforced for them.
- **No typed clone view was needed.** Callers keep `string` for `T` because the erased class is typed through its type arguments
  (`class Map<String, number>`), as before the 12-07 step. Two typing fixes came with it: a method returning `Map<K, V>` keeps its type
  arguments as a reference (`m.set(a, b).set(c, d)` boxed the second call's arguments wrongly; `call.ts`), and a member of an alias to a
  generic class (`type Table = Map<string, V>`) is bound with the alias's arguments (`member.ts`).
- **Native compiler.** The natively built compiler never cloned anything (not only `Set` / `Map`): `new Box<number>(..)` was not matched in
  `Monomorphizer.rewrite` because `value.source === null` is false there (a `null` field reads `undefined`). Now `!value.source`.
  The Node-built and the natively built compiler give the same IR on programs using `Set<number>`, `Set<string>`, `Map<string, Foo>`,
  `Map<number, boolean>`, an alias to `Map`, `Box<number>` / `Box<string>`.
- **Member tables and `Iterable` (2026-12-10, user decision).** No runtime file copies the layout of `Map` / `Set` any more:
  - A native object made a value (`JSNative`, value.tsn) carries the member table registered for its tag (`NativeMembers`: names, getters,
    adapters `(target, args: any[]) => any`). collections.tsn registers the tables of `Map` (10) and `Set` (11) at program start (module
    initializers); their adapters read and write the slots through the shapes (the shapes stay). `console.log` walks a native object through
    its `size` and `__iterator`, the members of `any` (`w.get(k)`, `u.size`) call the table: `onMap` / `onSet` / `AnyMap` / `AnySet` /
    `MapSlots` / `SetSlots` are gone, the slot helpers they shared are `SlotValues` (value.tsn).
  - `for..of` over a native class iterates what its `[Symbol.iterator]()` (`__iterator`) returns, an array: `Map` its `entries()`, `Set` its
    `values()` (for-statement.ts no longer names them). Generic iterator classes (`SetIterator<T>`) were tried: the shared copy of a generic
    class other than `Map` / `Set` hands its `T` to callers unconverted (a field or getter typed `T` reads as an untyped value), so they wait for
    step (c) for all generic classes.
  - With nothing reading their layout, `Map` / `Set` are split like other generic classes (`Map$shared`, step (b)); the exemption in
    `_templates.ts` is gone.
  - Typing: a written `Map<..>` / `Set<..>` resolves to the built-in surface of `_types.ts`; a member it does not list is looked up on the
    registered runtime class (`member.ts`), so runtime code reaches the runtime members. The surface declares `__iterator`.
  - Fixed on the way: a native base class whose subclasses are `export class .. extends` had no vtable word while they had one (`class.ts`);
    a class declared `type opaque` when first named and defined later in the module was declared twice (`ModuleRenderPlugin.ts`).
- **(d) partly.** Cloning no longer depends on a collection name; the `templateOf(...) === 'Map' / 'Set'` checks in `new.ts`, `call.ts`,
  `instantiate.ts`, `_implicit-casts.ts`, `string-usage.ts` and the registrations in `extensions/llvm.ts` are still there (they handle typed
  copies, `Array.from`, `new Set(set)`, not the cloning). `for-statement.ts` no longer names them.
- **Open:** whole-compiler comparison (`tmp-selfhost-drv2/self.tsn`): 392 IR files each, 377 identical, 15 differ. In those, the natively
  built compiler calls the erased `Map.get` (declared `i8*`) with a `%class.JSObject*` result type and no bitcast, where the Node-built one
  returns `i8*` and bitcasts: the native one is the wrong one (type mismatch in the IR). Cause not found (`convertResult` in `erasure.ts`
  is the place to look). Also the native compile of the compiler took 27 minutes (stage 1 build 75 s); not measured before the change.

**Stage 1 done (2026-12-09):** `storesRaw(type)` (`array-emit.ts`) is the one decision point; `sizeOfElement`, `slotAddress`, `loadElement`, `storeElement` go through it
(false for every type, so no IR change). 1121 tests pass; native IR equals Node's on all 7 programs (`mm` too, after the generics merge).
Not yet behind the seam: `capacity * 8` in `ecmascript-array.tsn`, `box-storage.ts`, `loadElementInRange` (reference types only), the runtime readers.

**Order change found after stage 1:** stage 2 (own struct per value type) cannot go before stage 3. Every method of `ECMAScriptArray` (23, `ecmascript-array.tsn`)
reads `this as ptr as JSValue[]`, so one raw `i32[]` handed to `map`, `join`, `indexOf`... would be read as slots. The raw element copy of the class
(stage 3) has to exist first, and with it a way for the dialect to say "raw storage of `T`" inside the class (open design question: a typed
pointer view `T[]` over `data`, as `Uint8Array.over` does for bytes, or ptr helpers per width). Then stage 2 (struct names, tags) and 4 (readers) follow,
for one type first (`u8` or `i32`), then the rest.

## The array class: revised (user, 2026-12-09) — native arrays are `TypedArray<T>`, not copies of `ECMAScriptArray`

Supersedes the stages above (the raw copy of `ECMAScriptArray`, `RawSlots`, `storesRaw` per value type).

- `i32[]` (any **native** element type: `i8`..`u64`, `f32`, `f64`) **is `TypedArray<i32>`**: fixed length, raw elements at their own width, **no `push`**, not `Array.isArray`.
  `Uint8Array` and the other ECMAScript typed arrays are named instances of the same template.
- `ECMAScriptArray<T>` stays what it is: one class, JSValue slots, self-describing. Someone who wants growable arrays of native values says so:
  `ECMAScriptArray<JSNative<i32>>` (explicit; the elements are then boxed `JSNative`).
- `number[]` and `boolean[]` are ECMAScript values, not native: they stay `ECMAScriptArray` (boxed in slots, already self-describing).
- Consequence for the plan: the `kind` field, `stampArray`, `array-kinds.ts` go as typed arrays stop being `ECMAScriptArray`; no per-type clone of the array class
  is needed (it was already one shared copy). `storesRaw` (stage 1) becomes "is the element type native", and its raw branch moves to `TypedArray`.
- Work, in order: (1) one `TypedArray<T>` template (generalize `Uint8Array`: length, indexing by `sizeof T`, `over`/`from`, `at`, `fill`, `map`...; no growth);
  (2) lowering of `T[]` for native `T` to it (`inferred-type.ts`), literals, `for..of`, indexing, `length`, spread; (3) code that pushes onto a native array
  (hash buckets `u32[]`, `cachedAnswers`, `SlotTable`) is rewritten with a typed array of the final size or an explicit `ECMAScriptArray<JSNative<..>>`;
  (4) `any` readers (`Value.element`, json, inspect) read a typed array by its own tag; (5) delete `kind`, `stampArray`, `array-kinds.ts`.
- Open: how `TypedArray<T>` is allocated when its length is not known at creation (`[]` followed by pushes today): a type error, or `new TypedArray<i32>(n)` only.

### Findings before building `TypedArray<T>` (2026-12-09)

- The sites that need native arrays are few: `u32[]` buckets (`collections.tsn:181`, `js-object.tsn:44,75`), `cachedAnswers: u32[]`, `zeroedNumbers`, the `ptr[]`
  caches (`zeroedSlots`, `cachedShapes`..), and one test (`array-slots-self-describing.test.ts`). All are fixed-size blocks made with `calloc` and reached
  through the `SlotTable` cast; none needs `push`. They are what `TypedArray<T>` is for.
- `T[]` is built by the parser (`parser/plugins/type/array-plugin.ts`, `type-definition/array-plugin.ts`, `json-plugin.ts`) as a `typeRef` to `ArrayClassType`; a legacy
  `TypedArrayClassType` (`_types.ts:359`, a subclass of `Array`) is declared but unused. Redirecting `T[]` for native `T` belongs where the element type is resolved
  (semantic), not in the parser, and needs `new.ts` / literal inference (`[]` and `[a, b]` with a native element) to follow.
- `Uint8Array` (`uint8array.tsn`) reads bytes with `this.data[index]` on a `ptr`, which is a byte pointer; indexing is special-cased by struct name in
  `member-emit.ts:535,580` and `binary-emit.ts:582`. There is **no typed pointer** in the dialect, so a generic `TypedArray<T>` cannot yet say "element `index` of
  `data`, `T` wide".
- `JSNative` today is only the wrapper of native objects (`value.tsn`), not a generic `JSNative<T>`: `ECMAScriptArray<JSNative<i32>>` needs it designed too.

### The `T[]` redirect (2026-12-09), done in part

Done: `Pointer<T>` (`pointer.stride`), `TypedArray<T>` (`typed-array.tsn`, always imported), indexing it (`member.ts` `typedArrayElement`, `member-emit.ts` / `binary-emit.ts`
`typedArrayData`), `T[]` for `i8`..`u64` / `f32` / `f64` written as `TypedArray<T>` (`isNativeElementType`, both `array-plugin.ts` in `parser/plugins/type*`),
`push` / `pop` / `shift` / `unshift` / `splice` on it a compile error naming `ECMAScriptArray<JSNative<T>>`, the runtime's `u32[]` tables (`buckets`, `cachedAnswers`)
built with `new TypedArray<u32>(n)`. Tests: `pointer-typed.test.ts`. 1126 tests: all pass but one marked `todo` (see below).

Left, in this order:
1. **Literals and `[]`** for a native element (`const a: u32[] = [1 as u32, 2 as u32]`): still built as an `ECMAScriptArray`, so it does not fit its declared type. The
   contextual type is already on the literal node (`variable-declaration.ts` sets the initializer's type to the declared one); the emitter of the literal
   (`array-emit.ts`) should build the clone of `TypedArray` for it (length, `data` of `n * stride`, the elements stored raw). The same for call arguments, returns and properties.
2. **`ptr[]` stays an `Array`** (`isNativeElementType` leaves it out): the runtime grows lists of raw pointers (`keys`, `names`, `open` in `inspect.tsn`, ...). It needs the
   explicit growable form first.
3. **`ECMAScriptArray<JSNative<T>>` does not exist** (`JSNative` is only the wrapper of native objects in `value.tsn`), so a growable native array cannot be written yet.
   `array-slots-self-describing.test.ts` (typed `i32[]` / `u8[]` seen as `any`) is `todo` for that reason.
4. ~~The `any` view of a `TypedArray`~~ (decided 2026-12-10: no dynamic view, an explicit cast; see below), then delete `kind`, `stampArray`, `array-kinds.ts`.
5. `TypedArray` methods beyond `fill` (`subarray`, `slice`, `at`, `map`, `set`...), and `Uint8Array` as one of its named instances.
The class gets its index signature from a name check (`templateOf(..) === 'TypedArray'`, like `Uint8Array`), until indexer syntax exists (TODO in `class.ts`).

**User decision (2026-12-09), replaces the `JSNative<T>` idea:** a growable array of native values is written `ECMAScriptArray<T>`. With `T` a `JSValue` the elements are boxed
by themselves; with `T` a `u32` they are not (raw in the slot, as today). The `push` error names `ECMAScriptArray<T>`. Also wanted: `const a: u32[] = [1, 2]` is a `TypedArray<u32>`
(plain number literals, no `as u32`).
Found, not fixed: indexing a variable declared `Array<i32>` / `ECMAScriptArray<i32>` reads the element as `T` (`ints[2] === (30 as i32)` fails to find an overload):
`member.ts` is right for the typeRef shape it handles, but the node never reaches it (the bare class is used, its type arguments lost). `array-slots-self-describing.test.ts` is `todo` for this.
Fixed 2026-12-11: the array class is not copied per element type, so `declaredArrayElement` (`member.ts`) reads `T` off the declared reference, whose base may be the class or
a still unresolved `typeRef` named `ECMAScriptArray`. A constant index went through `getMember` and failed ("cannot access 2 on ECMAScriptArray"); a variable index
read `any` and the emitter unboxed a raw `i32` slot as a `Value`. The `todo` is gone; a new test pushes, writes, sums with a variable index, and reads an `Array<u8>`.

**Literals (2026-12-09):** `const a: u32[] = [1, 2, 300]`, `[]` and `u8[]` build a `TypedArray` in place (`emitTypedArrayLiteral`, `array-emit.ts`: `length`, `data` of `n * stride`,
elements stored raw; plain number literals are converted to the element type). The class is found by `lookupRegisteredClass(<clone name>)`. Tested for a typed variable only
(`pointer-typed.test.ts`): a literal passed as an argument, returned, or held by a property is not tested yet. 1127 tests, 0 fail, 7 todo.

**Literals in every position (2026-12-09):** an argument, a `return`, a property of an object literal, a field assigned in a constructor and a plain assignment all build the `TypedArray`
(test in `pointer-typed.test.ts`). The type the literal is stored as is noted on the node by `contextualizeObjectLiteral` (`typedArrayTarget`, `_implicit-casts.ts`), which the declaration,
return, call-argument and `=` (`binary.ts`) paths already call. 1128 tests, 0 fail, 7 todo.

**A native array held as a JSValue; index types (user decision, 2026-12-10):** `any` is a JSValue, nothing more. A `TypedArray` held in one is not indexed dynamically
(no element width read from the object): the code casts it back explicitly, `(v as i32[])[1]` or `(v as TypedArray<u8>)[0]`, which already worked. A `TypedArray` is indexed
by `u8`, `u16`, `u32` or `number` only (`isNativeIndex`, `member.ts`); a `number` index is unboxed to an integer (converted to `i32` by the emitter, as before; above 2^31 it would need `as u32`). Any other index (`string`, a JSValue)
is a compile error: `a native array is indexed by u8, u16, u32 or number, not <type>`. Fixed with it: an unsigned index was read as signed by the `getelementptr`
(`250 as u8` from a variable read element -6); `unsignedIndex` (`array-emit.ts`) widens it with zeros, on reads (`member-emit.ts`) and writes (`binary-emit.ts`).
`Pointer<T>` keeps any integer index (signed offsets are legitimate there). Tests: three more in `pointer-typed.test.ts`.

**Signed indexes, `Pointer<T>` kept out of sight, bounds checks (user decisions, 2026-12-10):** a signed index on a `TypedArray` is a compile error; it goes through an
explicit cast to an unsigned type (test in `pointer-typed.test.ts`). `Pointer<T>` is avoided as much as possible: memory holding `T`s is a `TypedArray<T>`, which checks every
index. Done: every indexed read and write of a `TypedArray` compares the index to `length` first (`checkTypedArrayIndex`, `array-emit.ts`; unsigned compare on 64 bits, so a
negative `number` is outside too). Outside the range nothing is read or written and `TypedArrayRange.outOfRange` (`typed-array.tsn`) prints
`TypedArray: index <i> out of range (length <n>)` and exits with 1, like an uncaught `IndexOutOfRangeException` in C# (user's choice). The runtime's hash tables no longer touch
`data`: they `release()` the old table and make a new `TypedArray<u32>`. `Pointer<T>` is now used only by `TypedArray` itself (`private data`). Open: a negative index shows as its unsigned value in the message; `Pointer<T>` still takes signed indexes (only `TypedArray` uses it).

**`private` is enforced (2026-12-10, user):** a member declared `private` (field, method, accessor, static, constructor parameter property) is used only from inside its class:
its methods, static ones included, and its constructor, on `this` or on another instance. Elsewhere, a subclass included, it is a compile error `'<name>' is private to <Class>`.
The class type lists the names (`privateMembers`, from `memberNamesWithVisibility` in `_types.ts`); every method and the constructor see their class under a hidden variable
(`enclosingClassVariable`, registered in `class.ts`), which `member.ts` compares with the owner of the member (by template name: a copy `TypedArray$u32` is `TypedArray`).
A generic method's copy (`_generic-calls.ts`) registers it too (see below). So `TypedArray`'s `data` (its `Pointer<T>`) cannot be reached from outside. `Lend`'s `value` is refused here now, before the
ownership phase's `A Lend is opaque` (two tests of `ownership-lend.test.ts` and one of `ownership-map.test.ts`, `OwnedMap`'s `values`, expect the new message). Tests: `private-members.test.ts`.

**`protected` is enforced (2026-12-11, user):** a member declared `protected` (same kinds) is used only from a method or constructor of its class or of a class
derived from it (`protectedMembers` on the class type); an instance member must also be reached through `super` or an instance of that class or of one derived from it,
as TypeScript has it (`Square` cannot read `sides` on a plain `Shape`). Elsewhere it is a compile error `'<name>' is protected in <Class>`. Tests: `protected-members.test.ts`.

**Generic method copies see their class (2026-12-11):** the copy made of a generic method for its type arguments (a free function, `Bag$$apply$…`)
carries `enclosingClass` (its class: the static method's, or the receiver's), and its scope registers the hidden class variable from it
(`function-declaration.ts`). So a static generic method uses private and protected members too; the `this`-parameter fallback is gone.
