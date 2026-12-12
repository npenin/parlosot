# Plan: compile DialDeck with this compiler (C to TSN)

> Open tasks are tracked in `ROADMAP.md` (section 8); this file keeps the details.

Second goal, after the self-host (`SELF_HOST_PLAN.md`). Written 2026-11-28 against compiler `e0b50b6` (`ownership`)
and DialDeck branch `feat/lvgl-device`. Scope and order accepted (section 8); revised 2026-11-29: ownership from the start, no
manual `malloc` / `free`. Nothing here is implemented yet.

## 1. Goal and scope

The DialDeck device firmware (`dialdeck/poc/device/src`) is written in TSN and built by this compiler for its three
places: a native host test, the WebAssembly simulator, and Android (arm64 and the 32-bit watch).

| Part | Lines | Plan |
|---|---|---|
| Device logic and UI (`hub`, `mirror`, `shell`, `top`, `widgets`, `json`, `views`, `profile`, `svc`, `settings`, `cardprog`, `eink`, `pairing`, `input`, `store`, `hid`, `caps`, `ui`) | ~10,800 | **Port** |
| Board hosts (`android_host.c`, `web_host.c`, `vlc_host.c`) | ~1,850 | Stay C: JNI macros, `EM_JS`, pthreads, libvlc |
| LVGL, wasm3, Monocypher, QuickJS and its guest | third party | Stay C, called from TSN |
| `fonts/*.c` | generated | Stay C |
| `web/` agents and simulator page (TypeScript), Kotlin app | | Out of scope: not C |

## 2. Approach: swap one file at a time

Each C file is replaced by a `.tsn` file that exports the **same C symbols with the same struct layouts**. The rest stays
C and does not notice. DialDeck builds and passes its tests after every swap, and any swap can be reverted alone.

The port keeps the C's structure but not its memory management: **DialDeck code uses `owned` classes and functions and
never calls `malloc` or `free`.** The compiler inserts the releases and checks moves and borrows. It stays in the native
world: `native class`, fixed-width integers, `ptr` only for what C owns. **No JS runtime** (no ECMAScript `string`, arrays,
objects, closures, GC), because the C callers need C layouts, the watch and the future S31 board are small, and bdwgc
cannot see references held on the WebAssembly stack.

### How the C patterns map

| In the C | In TSN |
|---|---|
| `x_new()` / `x_free()` pairs | `owned native class` with `drop()` |
| Strings, growing buffers (`strdup`, `jw_t`) | Owned `Text` and `Buffer` classes |
| Arrays and linked lists of owned things | Owned `List<T>`, and `OwnedMap<K, V>` for lookups |
| JSON arena | The document owns an `Arena`; nodes are borrows of the document, same `dj_t` layout |
| Reference counts (`dj_ref`, `dj_unref`, `dj_sub`) | `Shared<T>` |
| `static` state holding allocations | Owned module globals: assigning destroys the previous value |
| LVGL objects (LVGL frees children with the parent) | `ptr` borrows. Timers and root objects: owned wrapper whose `drop()` calls LVGL |
| `user_data` given to a C callback | Hand an owned value to C, take it back in the delete callback |

`Text`, `Buffer`, `List`, `Arena` and `Shared` are written once, in the compiler's dialect library, and are trusted like
`Lend` and `OwnedMap`: the only manual memory is inside them.

While C callers remain, a ported module exports the old C functions (including `dj_ref` / `dj_unref`) as a thin layer over
its owned values. The layer is deleted when the last C caller is ported.

### What the first attempt showed (2026-11-24)

`examples/dialdeck/stepper.tsn` and `caps.tsn` (untracked, main checkout) compile and run on the host. They are demos, not
replacements: they use `string`, `string[]` and `number`, have their own `main`, do not export the C API, and `caps_filter`
was left out. This plan starts from the C boundary instead.

## 3. Compiler gaps (blocking)

Checked on 2026-11-28 with small probe programs, LLVM IR only (nothing linked against C or run).

| # | Gap | Seen |
|---|---|---|
| G1 | No external declarations: `declare function f(): void;` is a parse error. Only the fixed `std:libc` list exists, without `strncmp`, `memset`, `memmove`, `memcmp`, `strchr`, `strdup`, `strtod`, `vsnprintf`, `qsort`, `strftime` | parse error, `qsort` not found |
| G2 | A function value is a `Closure*`, not a C function pointer. About 20 LVGL callback registrations plus `host_done_t` need one | field of function type is `%class.Closure*`; its call emits `@Op.fn` |
| G3 | `u64` and `f32` fields silently become `JSObject*`; `u64 * u64` has no overload. `i64`, `i16`, `u16` to check | wrong IR, no error |
| G4 | `"light" as ptr` returns the `ECMAScriptString` object, not the characters, and builds it on the heap | wrong IR, no error |
| G5 | No fixed-size arrays or static tables: `const t: i32[]` is a heap `ECMAScriptArray` filled at run time. The C has many (~200 declaration lines match) | global is `ECMAScriptArray* null` |
| G6 | The CLI builds only arm64 / x64 executables. No object or library output, no wasm32, no Android, no 32-bit. `clang` accepts a trivial module's IR for wasm32, armv7 and aarch64-android, untested at run time. `calloc` is declared `(i32, i32)` and `snprintf` takes an `i64` size, wrong ABI on some of these | CLI source, IR |
| G7 | No "freestanding" mode that rejects code pulling in the JS runtime | design need |
| G8 | Usability: `i32 + 1` and `counter + 1` fail without `as i32` | overload error. Not blocking, but 10k lines of it hurts |

Already fine in the probes: exported functions keep their names, `native class` gives a plain struct (`i8`, `i32`, pointers),
`i32` / `u8` / `u32` arithmetic, `ptr` indexing, module globals, `switch` on `i32`, `T | null` links, variadic `snprintf`.

### Ownership gaps

`OWNERSHIP_PLAN.md` has the full list of limits; these block DialDeck and are tracked as tasks in its stage 7. "Probe" was run on 2026-11-29 with a `dist` built
before HEAD `484b976`, so rerun them first; "doc" is from the ownership plan.

| # | Gap | Source |
|---|---|---|
| O1 | Checks are per module. Importing an owned class, a use after `move` compiles without error and no destructor call is emitted. DialDeck has 18 modules | probe, doc |
| O2 | A class with a field of its own type (`next: Node \| null`): only the head is freed, the rest leaks without error | probe |
| O3 | A module global cannot own a value (`current = new Doc()` is an error) | probe |
| O4 | No owned arrays or lists (`items.push(new Item())` is an error). `OwnedMap` exists, linear, no iteration | probe, doc |
| O5 | Nothing can be taken out of an owned field (no `take` or swap) | doc |
| O6 | No shared ownership (`Shared<T>`) | doc |
| O7 | No way to hand an owned value to C and get it back; C calling into owned code is only defined for entry points and exports | doc |
| O8 | Closures cannot own captures. Avoided: callbacks are plain functions with `user_data` | doc |
| O9 | Borrow limits: no borrow of a field on its own, a value holding borrows cannot be returned or stored, methods tracked only without inheritance or overloading | doc |

Since an unchecked case can leak or dangle without a message, freestanding mode must turn "ownership cannot follow this"
into a compile error.

## 4. Phases

Each compiler item gets a failing test first (`src/test/ffi/`, `src/test/ownership-*`), then the fix. `pnpm build` with
zero `error TS`. Core stays type-agnostic: new declarations and types come from plugins and extensions (rules 4 and 13).

### Phase 0: baseline (DialDeck, no compiler work)
- Commit or set aside the uncommitted changes on `feat/lvgl-device`.
- Record the baseline: `device/test/run.sh`, `scripts/test-sim-*.mjs`, Android build.
- Add C tests for what has none and is ported early: `json`, `caps`, `store`, `input`, `eink`. They are the oracle.

**Done when:** one command runs all tests and they pass on the C code.

### Phase 1: C interop (G1, G3, G4, G2)
- `declare function`, opaque types (`lv_obj_t`), `.d.tsn` binding files.
- `i64 u64 i16 u16 f32` as real types. An unknown type is an error, never a `JSObject`.
- C string literals. `sizeof`. C-callable function pointer type.
- A layout test: C `_Static_assert` on `sizeof` / `offsetof` against each TSN struct.

**Done when:** a C program calls TSN, TSN calls C, C calls back into TSN, and it runs with ASan clean.

### Phase 2: object output and freestanding mode (G6 native part, G7, G5)
- CLI: emit one object per module, no `main`, no runtime modules.
- `--freestanding`: anything that needs the JS runtime or GC is a compile error naming the line.
- Fixed-size arrays in structs and globals, constant initializers.

**Done when:** a freestanding object links into a C program and runs.

### Phase 2b: ownership ready for DialDeck (O1 to O7, O9)
- Cross-module checks and destructors first (O1), then recursive types (O2), owned globals (O3).
- `Text`, `Buffer`, `List<T>`, `Arena`, `Shared<T>`; `take` / swap; hand-off to and from C.
- Leak check: every native test runs under LeakSanitizer (or `leaks` on macOS).

**Done when:** a two-module test with lists, shared documents, a global and a C callback runs with no leak and no ASan
report, and each misuse of it is a compile error.

### Phase 3: first real modules, native only
`caps`, then `json` (754 lines; 10 files include it, so it proves layouts and `double` / `u64`), then `store`.
`hub_test` already links `json.c` under ASan.

**Done when:** `device/test/run.sh` passes with the three objects from TSN, no `malloc` / `free` in their source and no
leak. This is the **go / no-go point**: review the
code's readability, the size and speed of the output, and the effort per 1,000 lines before porting the rest.

### Phase 4: wasm32 and Android (rest of G6)
- Target triples, data layout, pointer and `size_t` width taken from the target.
- Build with the pinned emsdk (`emcc` compiles the `.ll`) and with NDK 27.2 `clang`. Hook both CMake files.

**Done when:** the three modules run in the simulator (`test-sim-*`), on a phone and on a 32-bit watch.

### Phase 5: port the rest

| Wave | Files | Lines | Main check |
|---|---|---|---|
| 5a logic | `input`, `hid`, `profile`, `views` | ~1,700 | C tests, simulator |
| 5b protocol | `hub`, `svc`, `pairing`, `settings`, `mirror` | ~4,500 | `hub_test`, `test-sim-*`, two linked devices |
| 5c UI | `eink`, `widgets`, `top`, `shell`, `ui` | ~3,100 | screenshot comparison with the C build |
| 5d VM glue | `cardprog` (wasm3 macros may keep a small C shim), `cardprog_stub` | ~470 | card programs in the simulator |

One file per commit: add the `.tsn`, remove the `.c`, all three builds and tests green. The C headers stay while C hosts
include them.

LVGL bindings: about 130 distinct functions, 650 calls. Generate them from the headers (`clang -ast-dump=json`) rather than
by hand. `static inline` functions need C wrappers.

**Done when:** `device/src` holds only the host files and shims.

### Phase 6: after the port
Delete the C compatibility layers; then optionally enums, nicer types and reuse in the S31 firmware.

## 5. Verification

- Behaviour: the same tests run on the C build and the TSN build.
- UI: framebuffers from the simulator compared pixel by pixel.
- Memory: ASan and a leak check on the native test build; a search for `malloc` / `free` in DialDeck's `.tsn` finds none.
- Instrumentation: check that the emitted IR is instrumented (`sanitize_address` attribute).
- Size and speed: compare `.wasm` and `.so` size and idle CPU use with the C build (watch battery matters).

## 6. Risks

| Risk | Answer |
|---|---|
| Miscompiles without any error (G3, G4, G2 already show this) | Tests before each swap, layout asserts, ASan, freestanding mode |
| DialDeck keeps changing while it is ported | Swap whole files quickly; once swapped, edit only the `.tsn` |
| Weak debugging on device (`-g` support in IR not checked) | Check in Phase 2; native test build first |
| Ownership cannot express a C structure | Phase 2b test first; change the structure, not add manual memory |
| C compatibility layers hide leaks or double frees | Leak check on every swap; delete them early |
| Compiler becomes a build dependency of DialDeck | Add it as a pinned submodule |

## 7. Order against the self-host

DialDeck is built with the Node-hosted compiler, so it does not technically wait for the self-host. Phases 1 and 2 are
separate from the self-host rungs but touch the same type lowering and CLI, so run them after it, or in their own worktree
with frequent merges.

## 8. Decisions

Accepted by the user, 2026-11-28 (2 changed on 2026-11-29):

1. LVGL, wasm3, Monocypher, QuickJS, libvlc and the three board hosts stay C.
2. `owned` classes and functions from the first ported file; no manual `malloc` / `free` in DialDeck code.
3. Ported `.tsn` files live in the DialDeck repo next to the C.
4. Work starts after the self-host.
5. Shared JSON documents (O6) use a trusted `Shared<T>`: reference counted, `clone` adds a holder, the last release
   frees. Holders only read the value. It also needs a handle on one branch of a document (`dj_sub`). Decided
   2026-11-29, over copying.
6. Module globals can own values (O3): assigning one destroys the previous value. Decided 2026-11-29, over moving all
   state into one `Device` object.
