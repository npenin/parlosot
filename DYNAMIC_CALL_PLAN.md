# NaN boxing for every ECMAScript value

> Open tasks are tracked in `ROADMAP.md` (section 3); this file keeps the details.

Status: **decided** (2026-11-29), and steps 1 to 5 are done as described under "Where it stands".

> All ecmascript types should use nan boxing, including functions.
> Box them too [typed locals, direct calls, class fields], but operations on native types should be unboxed.
> Can you not have a jsvalue struct that is in charge of boxing everything? It should behave as JavaScriptCore.
> Map and Set should be native classes. Otherwise, let's go with this approach.
> I meant no header for Map and Set. The idea is to be able to mix ECMAScript with native types. When native are used,
> strong typing is used (Rust equivalent). When ECMAScript is used, headers are used. If there is a need for glue code,
> you may have a JSNative class.

## Two worlds

| | Native | ECMAScript |
|---|---|---|
| Types | `i32`, `u8`, `ptr`, `'use native'` classes, `Map`, `Set` | `number`, `string`, arrays, objects, functions, `any` |
| Typing | strong and static, as in Rust | dynamic: the value says what it is |
| Objects | no header | header first |
| Stored as | the machine value | `JSValue` |

**Glue: `JSNative`.** Where a native value enters ECMAScript (`any`, an ECMAScript container or property), it is
wrapped in a `JSNative` object: header, the native pointer, and what the runtime needs to print it and reach its members.
Where it goes back to a native type, it is unwrapped. Nothing is wrapped while it stays native.

Two wrappers of one native object must compare equal (`===`, keys of a collection). Settled for `Map` and `Set` (2026-12-23):
the collection keeps its wrapper (`Value.fromPointer`), so there is only one. Other native classes get a new wrapper each time.

An object type with declared members (`{ has(name: string): boolean }`) is ECMAScript too: a `Map`, a `Set`, an array or a string stored as one
is held as its value (`Structural.hold`), and a member it reads that the property table lacks is looked up as on `any` (`ForeignMembers`).

## The rule

Every ECMAScript value is a `JSValue`: a 64-bit word, encoded as JavaScriptCore does, wherever it is held or passed
(locals, parameters, results, fields, captures, elements). A static type says how to operate on it, not how it is
stored. Operations work on unboxed machine values; boxes that cancel out are left to LLVM.

| Value | Word |
|---|---|
| object, string, array, function, `JSNative` | the **bare pointer** (top 16 bits zero) |
| number | the double plus `2^49` |
| `int32` (later, optional) | `0xFFFE` in the top 16 bits |
| `null`, `false`, `true` | `0x02`, `0x06`, `0x07` |
| `undefined` | `0` (JavaScriptCore uses `0x0a`; here the compiler and the runtime test `undefined` as a null word) |

(From knowledge of JavaScriptCore, not checked against its source. It reserves the all-zero word as "empty".)

Boxing and unboxing a reference do nothing, so no tag is stripped anywhere and the collector sees plain pointers.

**Header.** The value does not say what a pointer points to: the object does. Every ECMAScript object starts with a
header naming its kind.

After lowering, `JSValue` is a type of its own, distinct from `ptr` (`i8*`).

## Why

Today a slot is 8 raw bytes whose meaning depends on a static type, and each container carries its own side channel to
recover it: array element kinds, Map/Set shapes, closure return kinds. Where a side channel is missing, values are
wrong or the program crashes:

| Code | Result today |
|---|---|
| `function call(f: any) { const r: any = f(2); }` | compile error |
| `o.g(7)` where `o: any` and `g: (s: string) => ..` | segmentation fault |
| `map`, `forEach`, `filter`, `sort` on an array held as `any` | thrown "not supported" |
| `[1, "a"]`, then read element 0 | wrong value |
| `Map<string, number \| undefined>` holding `undefined` | prints `0` |

## What goes away

`array-kinds.ts`, `Value.stampArray` and the `kind` field of arrays, the `keyShape` / `valueShape` / `shape` fields of
`Map` / `Set`, `slotFor` in `any-members.tsn`, `returnKindOf` and `Value.fromDynamic`, `Value.rawSlot`,
`emitAnyFunctionCall`, the tags of `value.tsn`.

## Wrong argument type

A typed function reached through `any` may receive another type. It throws a `TypeError`.

## Cost, not measured

- 8 more bytes per object (the header, with alignment).
- Operations on numbers and booleans convert unless LLVM removes the pair.
- Time and binary size need measuring on the self-hosted compiler after each step.

## Steps

Each ends with the full test suite passing.

1. **Header** in every ECMAScript object: string, array, plain object, closure. Nothing reads it yet.
2. **Encoding**: `value.tsn` and `slots.ts` move to the words above; the kind of a reference comes from its header.
   `JSNative` replaces the box tags of native classes (`registerBoxTag`).
3. **Slots and generic `T`** are `JSValue`: closure arguments and results, captures, elements. Delete array kinds,
   `Map` shapes, return kinds. Calling an `any` value becomes legal; callbacks work on `any` arrays.
4. **Locals, parameters and results** of ECMAScript types.
5. **Class fields.** Then measure, and remove the conversions LLVM leaves behind where it matters.

## Where it stands (2026-11-29)

- Locals, captured and module variables, parameters and results of `number` and `boolean` are held boxed
  (`src/compiler/llvm/box-storage.ts`). Each read unboxes, so this changes no program's output.
- A value that may be absent (`number | undefined`, `x?: number`) stays boxed while it is used: that is what changes output.
- Fields of ordinary classes were already values (they are properties of a plain object).
- Machine values remain in: the runtime's own modules, C functions, the fields of `'use native'` classes, and the
  parameters and results of the `web` target (the signature pass runs only where the CLI writes LLVM or native output).
- Parameters and results are rewritten once over all modules, since an imported function is declared before its module is
  compiled. An indirect call made by the program is assumed to reach a function of the program.
- Cost on a loop and `fib(35)` (CPU time, one machine, 3 runs): +14 % without `-O`, +10 % with it; same binary size.
  The self-hosted compiler was not timed.
- `JSValue` is a type of its own, written `i8*` in the IR: slots, erased `T` and boxed storage have it, and runtime
  `.tsn` code writes `JSValue` where it holds a value, `ptr` where it holds an address. `x as JSValue` and `x as ptr`
  convert for free. `--check-values` lists where the two still meet without one (`llvm/jsvalue-check.ts`); the
  compiler rejects nothing, the conformance and example tests fail on any. `any` / `unknown` are still `%class.Value*`.
- Still wrong: an element read past the end, or a generic `v?: T` holding a number, gives `NaN`.
