# Plan: `inline` storage, `inline` functions and enums for constants (DIALDECK_PLAN G5)

Written 2026-12-06, revised the same day after the user's decisions. Steps 1 to 5 are implemented (2026-12-06). What differs from the design: `inline function` is the LLVM `alwaysinline` attribute run through `opt -passes=always-inline` (not a front-end substitution, so `return` and locals come for free; without `opt` the calls stay calls); a `cstring` enum is written `enum Name: cstring { .. }` and `enum Key: u8` sets the width; an `inline` variable is written `inline let x: T[N]`. Section 5 (tables, `static inline`, pointer arithmetic) is open.

## 1. Decisions (user, 2026-12-06)

1. **`inline` on native class properties** gives the struct-field requirement (arrays and structs stored inside the struct).
   This replaces the `FixedArray<T, N>` type of the first draft.
2. **`inline` on functions**: the body is duplicated at each use, so a call does not pay for entering and leaving a scope.
3. **Constants become enums**, not constant tables.

## 2. What the C needs

| Shape | Example in DialDeck | Answer |
|---|---|---|
| Inline array field | `char id[33]`, `char ns[MAX_NAMESPACES][32]` (`hub.c`) | `inline` property |
| Struct by value in a struct | `host_display_t D[2]`, a struct holding a struct | `inline` property |
| Zero-initialised global | `static peer_t peers[MAX_PEERS]`, `names[16][24]` | `inline` variable (3.2) |
| Local array | `char b[100]`, `char why[64]` | `inline` variable (3.2) |
| Named constant | `#define MAX_CAPS 16`, `DJ_NULL ..`, `GESTURE[]` index names | enum |
| Byte or struct tables | `hid.c` `MAP[]`, `KEYS[]`, `cardprog.c` `L[]` | open (section 5) |
| C string constant | `static const char suffix[] = ".player.list"` | `cstring` literal (3.4) |
| Flexible tail | `char name[];` (`hub.c:64`) | last `inline` array of length 0 |

## 3. Design

### 3.1 `inline` on native class properties

```ts
native class Peer
{
    inline id: u8[33];                 // 33 bytes inside Peer, as `char id[33]`
    inline ns: u8[32][8];              // [8 x [32 x i8]]
    inline origin: Point;              // a Point stored by value, not a pointer
    name: cstring;                     // no `inline`: a pointer, as today
}
```

- Without `inline` a property whose type is a class or an array is a pointer. With it, the value is **stored in the struct**
  (LLVM `[N x T]` or the nested struct), so the layout equals the C one.
- The length is part of the property type: `u8[33]`. This spelling is unambiguous because `inline` marks the property:
  without it, `u8[]` is still the heap `ECMAScriptArray`. Only `inline` properties accept a length, and they require one.
- `T` is a native type or another native class. A class with an `inline` array of its own type is an error.
- Reading `p.id[i]` is a `getelementptr` with no bounds check; a constant index out of range is a compile error.
  `p.id.length` is the constant. A row of a nested array (`p.ns[i]`) is a pointer into the struct.
- **Decay to `ptr`:** an `inline` array passed where a function takes `ptr` or `cstring` becomes the address of its first
  element, as in C, and only there.
- `sizeof<T>()` and `offsetof<T>("id")` are compile-time constants, so the plan's C `_Static_assert` layout test can check
  each class.
- A flexible tail is `inline name: u8[0]` as the last property; the class is only allocated by C.

### 3.2 `inline` on variables (decided by the user, 2026-12-06)

Module globals and locals have the same need (`static peer_t peers[16]`, `char b[100]`). Using the same keyword keeps one
rule: `inline` means the value is stored here, not behind a pointer.

```ts
inline const peers: Peer[16];          // module global: zeroinitializer in .bss, no module initialiser, no heap
function f(): void { inline b: u8[100]; ... }     // alloca
```

Without it the `caps` port keeps the `calloc` workaround.

### 3.3 `inline` functions

```ts
inline function is_digit(c: u8): bool { return c >= (48 as u8) && c <= (57 as u8); }
```

- The body replaces the call at every use, so no call and no scope enter/leave. `return` inside an inlined body becomes
  a jump to the end of the inlined block.
- Where to do it: **in the compiler front** (substitute the body, with fresh locals, before emit), not only as the LLVM
  `alwaysinline` attribute. The CLI compiles with plain `llc` when `-O` is off, and `llc` runs no inliner, so the
  attribute alone would change nothing in a default build. The attribute can still be added for the `-O` path.
- Restrictions (compile errors): no recursion, a call through a function value is not inlined (it is an ordinary call),
  an `inline` function is not exported as a symbol unless it is also written `export` (then both a body and an out-of-line copy exist).
- It also answers `static inline` in C headers (LVGL and the `DJ_EACH` macro): a C `static inline` function cannot be
  linked, so the import reads its body and emits it as an `inline` function, or a small C wrapper is generated.
  Which of the two is open (section 5).

### 3.4 Enums as constants

```ts
enum Gesture { Tap, Double, Triple, Long }
enum Limit { MaxCaps = 16, NameMaxLen = 24 }
```

- Probed 2026-12-06: numeric enums already compile into a freestanding object; their members are plain integers.
- A string enum does not: `Gesture.Tap = "tap"` pulls in `ECMAScriptString` (freestanding refuses it). **Decision (user,
  2026-12-06):** in a native module a string enum is a `cstring` enum: its members are `cstring` constants (NUL-terminated
  literals), never `ECMAScriptString`. Reading `Gesture.Tap` gives the `cstring`; a table indexed by the enum is a `switch`.
- Enum members replace `#define` and `static const int`; the name tables indexed by an enum (`GESTURE[]`, `NAMES[]`,
  `RESERVED[]`) become `switch` functions returning a `cstring` literal.
- The width of an enum should be settable (`enum Key: u8`) for enums stored in C structs; today it is `i32`.

## 4. Order of work

Each step starts with a failing test in `src/test/ffi/`, with a freestanding object as the target.

1. `inline` array property of a native class, with `sizeof` / `offsetof` and a C `_Static_assert` test.
2. `inline` struct property (by value), nested arrays, and decay to `ptr`.
3. `inline` on a module global and a local (if 3.2 is accepted); `caps` port with `names: u8[24][16]` still printing `1 1 1 0 0`.
4. `cstring` literals (G4), then string-literal members in native enums, and a width for enums.
5. `inline function`.
6. The tables of section 5.

## 5. Open points

- **Tables are native enums first (user, 2026-12-06: constants are enums).** `hid.c` `KEYS[]` becomes `enum KeyName: cstring`
  plus `enum Usage: u16`; `TONES[4][3]` becomes `enum Tone: u32` (packed RGB, unpacked with shifts in an `inline function`).
  No `switch` function and no constant array where an enum can say it. Two cases remain that an enum cannot hold: the byte
  stream `MAP[]` (opcodes become an `enum Hid: u8`, the sequence is still an array) and `cardprog.c` `L[]` (function
  pointers). Those two need a decision.
- **`static inline` from C headers:** read the body, or generate a C wrapper.
- **Pointer arithmetic:** `ptr + n` does not compile. Proposal: an explicit `p.add(n)` helper. Decide after step 3.
- **Bounds checks:** none in release builds, as C.
