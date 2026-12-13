# Plan: no pointers in the language, memory blocks and views instead

Status (2026-12-12): steps 1 (value types), 2 (`ArrayBuffer` and views) and 3 (the C boundary) done; step 4 next. Follows JSVALUE_REFACTOR_PLAN.md (native arrays done there: `TypedArray<T>`, checked indexes).

## Decisions (the user's, 2026-12-11)

- **No raw pointers anywhere**: not in user code and not in the runtime. `ptr` and `Pointer<T>` go away. Each thing the runtime does with
  a pointer today gets a typed construct of its own.
- **Memory is ECMAScript's (2026-12-11, user: "stick to ecmascript/javascript conventions")**, which is also how WASM works: a program
  asks for a block of memory of a given size and puts what it wants in it.
  - **`ArrayBuffer`** is the only owner of memory: `new ArrayBuffer(byteLength)`, a fixed number of zeroed bytes. It holds bytes only,
    never references (objects and strings stay in ECMAScript arrays and objects).
  - **A typed array is a view** over a buffer: `new Uint32Array(buffer, byteOffset, length)`, and `TypedArray<T>` for any native `T`.
    Element `i` is the `T` at byte `byteOffset + i * sizeof(T)` of its buffer; the index is checked against the view's `length`, and the
    view lies inside its buffer, so no access leaves the block. `byteOffset` must be a multiple of `sizeof(T)` (a `RangeError` otherwise,
    as in ECMAScript). `new Uint32Array(n)` makes a buffer of `n * 4` bytes and a view over all of it. `buffer`, `byteOffset`,
    `byteLength` are there as in ECMAScript.
  - `subarray` is another view over the same buffer; `slice` copies into a new one.
  - **`DataView`** reads and writes any native type at any byte offset (unaligned, either byte order), later.
  - No address is ever a value: where something is in memory is always a buffer and an integer offset.
- **The C boundary is Go's and Rust's (2026-12-12, user)**: a raw pointer exists only there, opaque, and naming it takes an explicit unsafe
  import. The runtime stays without pointers (the earlier decision).
- **C functions take handles and views**: a pointer that user code only passes back (`FILE*`, a `void*` result) is an opaque handle type;
  a buffer is a typed array (`Uint8Array`), whose address the compiler hands to C; a `char*` takes a string or a `Uint8Array`.
  Allocation (`calloc` / `free`) is no longer reachable as such: memory comes from `new ArrayBuffer(n)`.

Superseded the same day: a `Span<T>` value type, like C#'s. The user's model is C#'s `Memory<T>` at most, and in ECMAScript's terms a
typed array over an `ArrayBuffer`. Value types (step 1) stay: a view can be one later, as an optimisation.

## What `ptr` does today (measured 2026-12-11)

About 180 uses in the runtime (`js-object.tsn` 87, `ecmascript-array.tsn` 41, `value.tsn` 32, `any-members.tsn` 20, `collections.tsn` 15,
`proxy.tsn` 10, the rest under 10 each), 34 in the C declarations (`stdlib-handler.ts`), 16 test files, no example.

| Use | Where | Replacement (proposed, to confirm step by step) |
|---|---|---|
| A reference read as a machine word, or a word as a reference (`x as ptr as Value`, ~110 casts) | `value.tsn` (the `JSValue` word: tags in the low bits), `js-object.tsn`, `any-members.tsn` | `JSValue` operations the compiler provides: build a value from a reference and a tag, read the tag, read the reference back as a given class. No word is ever a pointer the code can follow |
| Raw memory from `calloc` / `free` | `TypedArray` (`data`), hash buckets, slot tables (`zeroedSlots`, `cached*`) | an `ArrayBuffer` and typed arrays over it; the allocator is the runtime's, reached only through `new ArrayBuffer(n)` (and `new Uint32Array(n)`, which makes one) |
| C strings (property names compared with `strcmp`) | `js-object.tsn`, `object-runtime.tsn`, `inspect.tsn` | `Uint8Array` views (NUL-terminated where C needs it), compared by content |
| An address as a number (hashing) | `js-object.tsn` (`addressOf`) | an identity hash the compiler provides (`identityHash(obj): u32`) |
| Function and closure pointers (`fn`, `env`) | `js-object.tsn` (the function object), closures | a function reference type (callable, not readable) and the environment as an object |
| Lists of raw pointers (`ECMAScriptArray<ptr>`) | `js-object.tsn`, `inspect.tsn`, `proxy.tsn` | lists of what they really hold: names (`Uint8Array`), shapes (`PropertyShape`), objects |
| C declarations | `stdlib-handler.ts` (34) | handles and views (decision above) |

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
2. **`ArrayBuffer` and views.** Done (2026-12-11), in `typed-array.tsn`:
   - `ArrayBuffer`: `byteLength`, its bytes (zeroed), `slice`, `release`; `ArrayBuffer.over(bytes, n)` shows bytes that are somewhere else (a
     string's) without owning them.
   - `TypedArray<T>` is a view: `buffer`, `byteOffset`, `length`, `byteLength`. `new TypedArray<T>(n)` makes a buffer of `n * sizeof(T)`
     bytes; `new TypedArray<T>(buffer, byteOffset?, length?)` views one (overloaded constructor: the implementation takes `u32 | ArrayBuffer`,
     boxed, and tells them apart with `typeof`). A misaligned offset or a view that does not fit ends the program with a `RangeError` message.
   - Indexing is unchanged: the view keeps where its element 0 is (`data`, worked out once it is known to fit), checked against `length`.
   - `subarray` and `view` are views on the same buffer (`Pointer<T> + n` is no longer used by the runtime); `over` makes the array a view
     over a borrowed buffer; `slice` copies. `release` frees the buffer only when the array made it.
   - The ECMAScript names: `Int8Array` .. `Float64Array` (`uint8array.tsn`), `ArrayBuffer`, implicit imports like `Uint8Array`.
   - A literal (`const a: u32[] = [1, 2]`) is made by `TypedArray.ofLength(n)`, then filled through `data` (`array-emit.ts`).
   - Found on the way: a module of an import cycle that is not compiled yet (`string.ts` and `typed-array.tsn` use each other) gives its
     native classes' layout from their declaration, written types lowered and `export`ed classes included (`class-declaration-emit.ts`).
   - Tests: `array-buffer.test.ts`.
   Open: `DataView`; a `number` (not only `u32`) for the lengths and offsets of the constructors; `BigInt64Array` / `BigUint64Array`.
3. **The C boundary.** Done (2026-12-12):
   - A typed array or `ArrayBuffer` given to a C function (`std:libc`, a `native function` without a body, a `lib:` import) is passed as the
     address of its bytes (`c-buffers.ts`); a parameter of an external `native function` written as a typed array is declared a byte pointer.
     An explicit cast (`this as ptr`) still means the object.
   - `FILE` (`std:libc`) names the handle `fopen` gives.
   - `std:unsafe`: `Pointer`, what C hands a callback, neither indexed nor offset; `slice(View, pointer, length)`, a view of the elements it
     points at, the length being the code's word (rewritten into `View.overPointer(..)` by the monomorphizer).
   - Ordinary code cannot import `malloc`, `calloc`, `realloc`, `free`, `memcpy`, `strcpy`, `strcat`, `gets` (`resolve-import/root.ts`).
   - The internal element pointer is now `RawPointer<T>` (the name `Pointer` is `std:unsafe`'s).
   - Tests: `ffi/c-boundary.test.ts`. The tests that built a `Pointer<T>` or `ptr` from `calloc` are gone with the ability.
   Open: user code can still write `ptr` and cast to it (step 7); `lib:` header bindings still type pointers as `ptr`; `slice` and
   `overPointer` trust their length; a `FILE` is only a name for the handle (nothing refuses another byte pointer where a `FILE` is wanted).
   Added by the DialDeck merge (2026-12-13), landed as written, to settle by step 7: `ptr.add(bytes)`, `cstring`, inline C arrays
   (`inline id: u8[33]`, which decay to their address where C wants a pointer) and the `ptr` parameters of `@wasmInterop` / `std:wasm`.
4. **C strings**: property names and the other `char*` uses become `Uint8Array` views.
5. **Identity hash and function references**: `addressOf` and the `fn` / `env` fields.
6. **`JSValue` without pointers**: the word operations of `value.tsn` (`wordsOf`, `bitsOf`, `fromPointer`, ...) become compiler-provided
   operations on typed values.
7. **Delete `ptr` and `Pointer<T>`**: the type, its operators (`ptrOperators`, `pointerOffsetOperators`), `isNativeElementType`'s `ptr`,
   the tests that use them.

The native self-host build has to keep working at every step: the compiler's own TypeScript sources do not name `ptr`, but the runtime it
compiles does.
