# Plan: `@wasmInterop` decorator for the wasm3 host imports (replaces `cardprog.c` `L[]`)

Written 2026-12-06. Design only, nothing implemented. Revised the same day: the user chose decorators over a base class
(`extends WasmImports`), handled by a plugin in an extension.

## 1. What `L[]` does today

`cardprog.c` `link_host()` registers 14 imports with wasm3. Each is a `m3ApiRawFunction` (a C function
`(runtime, ctx, sp, mem)` that reads its arguments from the wasm stack `sp`, writes its result at `sp[0]`, and returns
`m3Err_none` or a trap string), plus a row `{ module, name, "v(ii)", fn }` in a table, linked in a loop with
`m3_LinkRawFunction`. A row is written three times in C: the function, its signature string, its table entry. The
signature string must match the C argument list by hand, and the bounds check is a macro (`GUEST_MEM`) each function
repeats.

## 2. The decorator

A host import is a plain function marked `@wasmInterop("module")`. Its signature is the wasm signature; nothing is written
twice. Using wasm interop means loading the extension `compiler/wasm-interop` and writing the decorator.

```ts
import { GuestCall } from 'std:wasm';
import { hub_recv } from 'lib:hub';

@wasmInterop("env")
function dd_send(call: GuestCall, ptr: u32, len: i32): void {
    if (len > 0) hub_recv(call.user<Program>().sid, call.memory.at(ptr, len), len, false);
}

@wasmInterop("wasi_snapshot_preview1")
function fd_close(fd: i32): i32 { return 0; }

@wasmInterop("wasi_snapshot_preview1", "proc_exit")      // optional second argument: the import name, when it differs
function procExit(call: GuestCall, code: i32): void { ... }

// where the table was (one call per module name; a compiler intrinsic like sizeof<T>()):
wasmImports("env", module);
wasmImports("wasi_snapshot_preview1", module);
```

Rules:
- **Parameters.** `i32 u32 i64 u64 f32 f64` are the wasm value types and give the signature letters (`i`, `I`, `f`, `F`).
  `u32` is a guest address, never a host pointer. A first parameter of type `GuestCall` is not part of the wasm signature:
  it gives `memory` (with its size; `at`, `read<T>`, `write<T>` trap when out of bounds, once, in the library) and
  `user<T>()` (the runtime's user data, `m3_GetUserData`).
- **Result.** `void` or one wasm value type. Nothing else crosses the boundary.
- **Traps.** `trap("out of bounds")` ends the guest: the generated trampoline returns the string.
- **Unlinked imports.** `wasmImports` ignores `m3Err_functionLookupFailed` and logs any other error, as `link_host` does.
- **Errors at compile time:** a decorated function that is not a plain top-level function, a parameter or result type that
  is not a wasm value type, `GuestCall` not first.

## 3. What is generated

For each decorated function `f` the plugin emits a C-callable `native function` with a body (the existing form) named
`__wasm_f`: the dialect equivalent of `m3ApiRawFunction`. It reads the arguments from `sp` in order, builds `GuestCall`
from `mem` and `rt`, calls `f`, stores a non-void result at `sp[0]`, returns `m3Err_none` or the trap string. `f` stays an
ordinary function (testable, and an `inline function` is allowed).

`wasmImports("env", module)` expands, at the end of compilation, into one `m3_LinkRawFunction(module, "env", "<name>",
"<sig>", __wasm_f)` per function carrying that module name. The signature string is derived from the types.

## 4. Decorators are generic infrastructure, wasm is one use

The parser has no decorator support today (`TokenType.decorator` exists, nothing uses it). Two pieces, both plugins
(rules 4 and 13: the core learns nothing):

1. **`compiler/decorators`** (new extension): a statement plugin that parses `@name` or `@name(args)` lists before a
   declaration and stores them on the declaration node (`decorators?: DecoratorNode[]`), and a registry
   `decoratorHandlers` where an extension registers a handler by name:
   `{ name, appliesTo: 'function' | 'class' | 'property', check(node, context), expand(node, emitContext) }`.
   Arguments are constant expressions (string, number, enum member), resolved by the handler. An unknown decorator is a
   compile error, so a missing extension is never silent.
2. **`compiler/wasm-interop`** (new extension, depends on `compiler/decorators` and `compiler/llvm`): registers
   `wasmInterop`, the `wasmImports` intrinsic (same route as `sizeof`/`offsetof`: `isLayoutIntrinsic`-style check in
   semantic inference plus an emit hook), and ships `std:wasm` (`GuestCall`, `GuestMemory`, `trap`, the signature-letter
   map as data). `lib:wasm3` is the imported C header as for any C library.

Both load only for the device build; the guest build does not need them.

## 5. Why this and not a hand-written trampoline per function

A library-only version is possible today: `native function __wasm_dd_send(rt: ptr, ctx: ptr, sp: ptr, mem: ptr): ptr`
with `arg<u32>(sp, 0)` helpers. It removes the table but keeps the signature string and the argument order written twice,
which is the part that breaks silently (a wrong letter links fine and corrupts the stack at run time). The decorator makes
the compiler write both from one declaration. Step 1 below is the library-only version, to prove the trampoline shape.

## 6. Order of work

1. Library-only: `GuestCall`, `trap`, one hand-written trampoline for `dd_send`, linked into a real wasm3 (vendored) in a
   test; a guest `.wasm` built with `--arch any` calls it.
2. `compiler/decorators` (done 2026-12-06, `src/extensions/decorators.ts`, `src/compiler/plugins/statements/decorator.ts`, test `src/test/ffi/decorators.test.ts`): parse and attach, registry, "unknown decorator" error, `appliesTo` check, handler `check`. Top-level declarations only (`declaration` mode); `@d export function` decorates the function. The handler's `expand` hook is not there yet: step 3 adds it with its first user.
3. `compiler/wasm-interop` (done 2026-12-06, `src/extensions/wasm-interop.ts`, `src/compiler/plugins/wasm-interop/wasm-interop.ts`, runtime `src/wasm/guest.tsn`, test `src/test/ffi/wasm-interop.test.ts` against a real wasm3 and a hand-assembled guest). Step 1 (the hand-written trampoline) was done first as a probe: the `u64` stack slots are read through a `native class` laid over `sp`, and a native function is passed as the C function pointer, so no new compiler feature was needed. What differs from the design above:
   - The trampoline is generated as **source text** that the decorator's `expand` hook returns and the parser compiles (so no IR code); `wasmImports("env", module);` is a statement that does the same for the links.
   - **`wasmImports` links the functions declared above it** in the program (not those below, nor those of other files). An emit-time version would lift that.
   - Supported types: `i32 u32 i64 u64` (no floats yet: a float's slot holds its bits, and the cast would convert it). `GuestCall` is `src/wasm/guest.tsn` (`memory`, `size`, `user`, `trap`, `contains`), imported by path; a trap is a field the function sets, not a call (there is no exception in a native function).
   - `GuestCall` is allocated per call (`calloc`/`free`) when the function takes it.
4. Port the 13 imports of `cardprog.c` (`dd_send` and 12 `wasi_*`) and delete `L[]`. **Blocked (checked 2026-12-07), two decisions:**
   - **(first blocker, partly lifted 2026-12-07: `--arch wasm32 --object` exists, see below)** **The device is built for wasm32 by Emscripten** (`poc/device/CMakeLists.txt`), and the compiler has no wasm32 target yet
     (DIALDECK_PLAN G6 / Phase 4: it emits wasm64, x64 and arm64; `size_t` and pointers are 8 bytes in its layouts and in
     `m3_GetMemorySizeAt`'s declaration). A `.tsn` object cannot be linked into that build today, so `L[]` cannot be deleted
     without breaking it. It can be ported and checked natively (arm64) against the real `runtime.wasm` guest.
   - **Pointer arithmetic.** The imports read and write guest memory at an offset (`mem + out`, `mem + base` for the log line):
     a `ptr` cannot be offset today, only indexed by bytes. Decided as an open point "after step 3": a `p.add(n)` helper.

## 7. Open points

- **Several results.** wasm allows several, wasm3 writes them at `sp[0..]`. Not needed by `L[]`; rejected for now.
- **Calls into the guest** (`m3_CallV(p->f_alloc, ...)`) are the other direction: plain `native function` calls to the
  wasm3 header. An exports decorator (`@wasmExport`) would be a second design.
- **Decorators on classes and properties.** Parsed, attached, but only `function` has a handler for now.
- **Where the intrinsic runs.** `wasmImports` needs every decorated function of the program (several modules); it is
  expanded after all modules are collected, like the string runtime.

## 8. wasm32 target (2026-12-07)

`--arch wasm32` (with `--object`, `--freestanding`) writes a `wasm32-unknown-emscripten` object (joined with `wasm-ld -r`).
The target's pointer width is `CompilationOptions.pointerBytes` (4): `sizeof` / `offsetof` use it, and a C header read through
`lib:` or `{ header }` is typed for ILP32 (`long` and `size_t` are 32 bits) with `--target=` passed to clang
(`CompilationOptions.cTarget`). Tests: `src/test/ffi/wasm32.test.ts` link the object with C built by clang for wasm32 and run it
under wasm3: the layout equals the C compiler's, and a struct C filled is read back through a 4 byte pointer.

Not done:
- **Not linked by Emscripten itself**: `emcc` and the emsdk submodule are not installed here, so only `wasm-ld` was used. The ABI is
  the same (wasm32 C), but the real DialDeck build is unchecked.
- **`usize`** (done 2026-12-07): a native type as wide as a pointer of the target, read by the type plugins from `pointerBytes`
  (`u64` here, `u32` for `--arch wasm32`). `src/wasm/guest.tsn` uses it for `m3_GetMemorySizeAt` and `calloc`. Tests: `usize.test.ts`
  (past 32 bits through C on this machine) and the third test of `wasm32.test.ts`. Still `i32` where a size is meant: the
  `std:libc` table (`calloc`, `malloc`, `memcpy`, `fread`...), correct on wasm32, loose on 64 bit.
- **A literal past 32 bits is wrong** (found on the way, not `usize`): `3000000000 as u64` is sign-extended (reads as
  18446744072414584320), and `u64 * u64` has no overload.
- **The ECMAScript runtime** (strings, arrays, GC) still assumes 64 bit slots: only freestanding native code targets wasm32.
- **Pointer offsets** (done 2026-12-07): `p.add(n)` on a `ptr` is the address `n` bytes further (any integer type, widened to 64 bits; `src/test/ffi/ptr-add.test.ts`). It applies only to a receiver typed `ptr`: a class with its own `add` is untouched.

## 9. Step 4: the imports ported (2026-12-07)

`dialdeck/poc/device/src/cardprog_imports.tsn` (new file, nothing else of DialDeck touched) holds the 13 imports (`dd_send` and 12 `wasi_*`)
as `@wasmInterop` functions and `link_host(module)` with two `wasmImports`. `cardprog.c` and its CMake are unchanged: its `L[]` stays until the
Emscripten build links the TSN object.

Checked: `src/test/ffi/cardprog-imports.test.ts` cuts the original `m3ApiRawFunction`s and `L[]` out of `cardprog.c`, builds a probe guest
(`src/test/ffi/fixtures/cardprog/probe.wasm`, 21 calls of every import, out-of-bounds ones included) and runs it under wasm3 once with the C
imports and once with the TSN ones: results, log lines, what reaches `hub_recv` and a hash of the guest memory after each call are identical.
The object also builds with `--arch wasm32` and links with `wasm-ld` with no warning.

Compiler work this needed: `u64` operators (`src/compiler/plugins/ecmascript-base/u64.operators.ts`: arithmetic, bit operations, shifts,
comparisons; there were none), `p.add`, `usize`, `--arch wasm32`, and a fix: a method of a class from another module was declared without its
receiver (`declare @G.contains(i32, i32)` for a definition `(%class.G*, i32, i32)`): harmless on arm64, a signature mismatch on wasm32.

To do before deleting `L[]` in `cardprog.c`:
- Link `cardprog_imports.tsn` into the Emscripten build (`emcc` is not installed here): compile it with `--arch wasm32 --object --freestanding`
  and the two extensions, add the object to `CMakeLists.txt`, replace the C raw functions and `link_host` by it. `prog_t`'s first fields
  (`used`, `dead`, `id[32]`, `sid`) are mirrored by the TSN `Prog`: keep them first.
- The TSN imports the runtime by absolute path (`src/wasm/guest.tsn`); a build will want that path given by the compiler (a `wasm:` module).
- `lv_log_add(LV_LOG_LEVEL_USER, "", 0, "", ...)` stands for `LV_LOG_USER`: the file, line and function are empty.
- `boolean` is a pointer in a native function result (`i8*`): the `contains` check works but is not C-visible.

### Wired into the DialDeck build (2026-12-07)

`poc/device/CMakeLists.txt` builds `cardprog_imports.tsn` with `-DTSN_COMPILER=<compiler>/dist/cli.js` (`scripts/build-device.sh` passes it
from the `TSN_COMPILER` environment variable) and links the object; `cardprog.c` then defines `DD_TSN_IMPORTS` and leaves out its C copy
of the imports and of `link_host` (kept inside `#ifndef DD_TSN_IMPORTS`: without the variable the build is as before). The import
of the runtime is now `std:wasm` (a name the compiler resolves to `src/wasm/guest.tsn`).

Checked with the pinned emsdk (Emscripten 6.0.13), building in a copy so the tracked `web/device` outputs are untouched: the device links,
and `test-sim-sync`, `-library`, `-players`, `-music`, `-playback`, `-http`, `-identity`, `-phoneplayer` pass. `test-sim-musicassistant`
fails (`2 !== 0`) with the TSN imports and identically with the C ones, so it is not this change.
