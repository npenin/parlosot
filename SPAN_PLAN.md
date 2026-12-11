# Plan: no pointers in the language, memory spans instead

Status (2026-12-11): step 1 (value types) done in its first form; step 2 next. Follows JSVALUE_REFACTOR_PLAN.md (native arrays done there: `TypedArray<T>`, checked indexes).

## Decisions (the user's, 2026-12-11)

- **No raw pointers anywhere**: not in user code and not in the runtime. `ptr` and `Pointer<T>` go away. Each thing the runtime does with
  a pointer today gets a typed construct of its own.
- **`Span<T>` is a value type**, as in C# (`ref struct Span<T>`): two words (where the elements are, how many) passed by value, no
  allocation. Indexes are checked against its length; `slice` gives a narrower span; there is no arithmetic on it. This needs value types
  in the language first.
- **C functions take handles and spans**: a pointer that user code only passes back (`FILE*`, a `void*` result) is an opaque handle type;
  a buffer is a `Span<u8>`; a `char*` takes a string or a `Span<u8>`. Allocation (`calloc` / `free`) is no longer reachable as such.

`TypedArray<T>` stays the owner of its elements (C#'s `T[]`); its elements are a `Span<T>`.

## What `ptr` does today (measured 2026-12-11)

About 180 uses in the runtime (`js-object.tsn` 87, `ecmascript-array.tsn` 41, `value.tsn` 32, `any-members.tsn` 20, `collections.tsn` 15,
`proxy.tsn` 10, the rest under 10 each), 34 in the C declarations (`stdlib-handler.ts`), 16 test files, no example.

| Use | Where | Replacement (proposed, to confirm step by step) |
|---|---|---|
| A reference read as a machine word, or a word as a reference (`x as ptr as Value`, ~110 casts) | `value.tsn` (the `JSValue` word: tags in the low bits), `js-object.tsn`, `any-members.tsn` | `JSValue` operations the compiler provides: build a value from a reference and a tag, read the tag, read the reference back as a given class. No word is ever a pointer the code can follow |
| Raw memory from `calloc` / `free` | `TypedArray` (`data`), hash buckets, slot tables (`zeroedSlots`, `cached*`) | `TypedArray<T>` and `Span<T>`; the allocator is the runtime's, reached only through `new TypedArray<T>(n)` |
| C strings (property names compared with `strcmp`) | `js-object.tsn`, `object-runtime.tsn`, `inspect.tsn` | `Span<u8>` (NUL-terminated where C needs it), compared by content |
| An address as a number (hashing) | `js-object.tsn` (`addressOf`) | an identity hash the compiler provides (`identityHash(obj): u32`) |
| Function and closure pointers (`fn`, `env`) | `js-object.tsn` (the function object), closures | a function reference type (callable, not readable) and the environment as an object |
| Lists of raw pointers (`ECMAScriptArray<ptr>`) | `js-object.tsn`, `inspect.tsn`, `proxy.tsn` | lists of what they really hold: names (`Span<u8>`), shapes (`PropertyShape`), objects |
| C declarations | `stdlib-handler.ts` (34) | handles and spans (decision above) |

## Steps (each: tests first, build, full suite, native IR comparison, commit)

1. **Value types.** Done (2026-12-11, user's choices: the `struct` keyword, references allowed in fields, a boxed copy where any value goes):
   - `struct Point { .. }` parses as a native class marked `isValue` (`class-declaration.ts`); its class type is `valueType`.
   - It lowers to its LLVM struct itself, not a pointer (`inferred-type.ts`): loads, stores, arguments and returns copy it.
   - `new Point(..)` builds it in a slot and hands the value over, no allocation (`instantiate-emit.ts`); the slot starts zeroed.
   - Its fields and methods are reached through an address (`value-types.ts`, `structAddress`): the variable that holds it, a field of a
     native object or of such a variable (`frame.at.x = 1` writes in place), else a copy. `this` in its methods is that address. A struct
     parameter gets a slot of its own (`parameters.ts`), so a method that changes it changes the callee's copy only.
   - Where any value goes (an ECMAScript object's property, an array slot, `any`): a copy on the heap boxed like a native object
     (`boxValue`, `toSlot`), copied out when read (`convertResult`, `fromSlot`).
   - `struct` is not reserved: followed by a name it starts a declaration, elsewhere it is a name (the compiler's own sources use it).
   - Tests: `value-types.test.ts`.
   Open: `a.b.c.x = 1` (three levels) and a struct field of an ECMAScript object written in place (`h.where.x = 1`) write to a copy;
   `null` / `undefined` for a struct are not refused yet; nothing stops a struct from being compared with `===` (it compares nothing
   meaningful); passing a struct to a C function is not designed.
2. **`Span<T>`**, a value type in the runtime: where its elements are (internal, not nameable), `length`, checked indexes, `slice`.
   `TypedArray<T>` keeps its elements in one (its `data` and `Pointer<T> + n` go); `subarray` and `Uint8Array`'s `view` / `over` become spans
   or arrays over one.
3. **C declarations**: opaque handle types, `Span<u8>` buffers, strings for `char*`. `calloc` / `free` / `memcpy` leave the user's reach.
4. **C strings**: property names and the other `char*` uses become `Span<u8>`.
5. **Identity hash and function references**: `addressOf` and the `fn` / `env` fields.
6. **`JSValue` without pointers**: the word operations of `value.tsn` (`wordsOf`, `bitsOf`, `fromPointer`, ...) become compiler-provided
   operations on typed values.
7. **Delete `ptr` and `Pointer<T>`**: the type, its operators (`ptrOperators`, `pointerOffsetOperators`), `isNativeElementType`'s `ptr`,
   the tests that use them.

The native self-host build has to keep working at every step: the compiler's own TypeScript sources do not name `ptr`, but the runtime it
compiles does.
