# Rust as a second language

Started 2026-12-20 on branch `rust-frontend`. Purpose: check that the architecture fits a real second language, by compiling
Rust and comparing the result with `rustc` byte for byte. Temporary by intent: nothing else depends on it.

## What works

`src/extensions/rust/` compiles a subset of Rust to the executable `rustc file.rs -o name` writes (debug build,
`aarch64-apple-darwin`), **byte for byte**.

| Check (2026-12-20, rustc 1.97.1, LLVM 22.1.8) | Result |
|---|---|
| `src/test/rust/programs/*.rs`, whole executables | 11 of 11 identical |
| Random programs (`node tools/rust/fuzz.mjs`), object files | 8,331 of 8,331 identical in the last three runs |
| A program of 60 functions; a source in a folder with another output name | identical |

The subset: `fn`, `const`, `extern "C"` functions and `unsafe` blocks; all integer types, `f32`, `f64`, `bool`, `char`, `()`, `!`;
`let` (inference, shadowing), assignment and compound assignment; every arithmetic, bit, comparison and logical operator with
the overflow, division and shift checks of a debug build; `as`; `if`, `while`, `loop`, labels, `break` with a value, `continue`,
`return`; calls; `std::process::exit` and `abort`.

Everything else is an error, never a wrong program: structs, enums, `match`, references, arrays, strings, generics, traits,
closures, modules, macros (so no `println!`).

## What "byte-identical" relies on

- **The same LLVM.** `llc -O0` on the same IR writes the same object as `rustc`. With another LLVM version the bytes differ, and the tests skip.
- **The installed Rust.** The standard library is not compiled here: programs link with the `.rlib` files of the toolchain, as with
  `rustc`. The version string is part of every symbol. `rustc --version` and `rustc --print sysroot` are run to find both; `rustc` compiles nothing.
- **The same command line**: the source path is in the panic messages, and the output name in the code signature.
- `cc`, and the macOS SDK `xcrun` gives.

Not covered: optimized builds (`-O` runs LLVM's passes as `rustc` configures them, and more MIR passes), debug information (`-g`),
other targets, libraries, several code generation units.

## How it is built

| Phase | File | What it does |
|---|---|---|
| `parse` | `syntax.ts`, `operators.ts` | parser plugins; operators are data for the generic `InfixPlugin` and `PrefixPlugin` |
| `inferType` | `check.ts` | names, types (unification, `i32` / `f64` by default), constants |
| `llvm-lower` | `mir.ts` | `rustc`'s MIR, then the passes of a debug build, in its order |
| `emit` | `emit.ts`, `start.ts`, `symbols.ts` | LLVM IR objects, `std::rt::lang_start` for this crate, `v0` symbol names and the crate hash |
| `llvm-serialize` | shared | the renderers of the LLVM backend |

The exact form of the MIR shows in the bytes: the order in which blocks are first named, which locals need memory, which empty
blocks survive. Each rule in `mir.ts` was found by comparing with `rustc -Z dump-mir=all` and is held by the fuzzer.

## What it says about the architecture

**It fits.** The language is one extension with its own roots for the standard phases. The parser core, the Pratt loop, the
operator registry, the phase runner, the IR objects and the renderers are used as they are. No file of the core names Rust.

Fixed on the way (all language neutral):

- [x] `InfixPlugin` took `|` for the start of `||` when `||` bound too loosely to apply, then crashed. Hidden because TypeScript gives `|` a lower precedence than its comparisons.
- [x] `PrefixPlugin` compared the precedence of the first operator registered for the symbol (infix `-`) instead of the prefix one: `1 + -x` did not parse.
- [x] The LLVM renderers could only be had by importing `extensions/llvm.ts`, which needs the ECMAScript runtime sources on disk. They are in `compiler/llvm/render-plugins.ts` now.
- [x] The IR had no alignment, visibility, `unnamed_addr`, parameter and call attributes, target, module flags, `invoke`, `insertvalue`, `extractvalue`, `fneg`, packed constants, raw bytes, or integers past 2^53. All are optional: what existed is written as before.

Still open:

- [ ] The CLI cannot run another language: `cli/driver.ts` compiles through `importModule` and links with its own runtime. Rust has its own small driver (`buildRust`). An extension should be able to say how its output is linked.
- [ ] The list of phases is a closed union (`PhaseName`): MIR had to take the name `llvm-lower`.
- [ ] The output of a phase replaces the program for the next one, also when it was not meant to (the checker returned a type). Nothing says so in the types.
- [ ] A loader given to `Compiler` is not initialized by it: without `loader.initializeOptions(options)` no operator exists, and the error is a misleading syntax error.
- [ ] Columns count from 0 on the first line and from 1 on the others (`StringCursor.getColumn`). Source maps and the language server read them, so it was left; Rust computes its own.
- [ ] The IR types of the model carry what LLVM does not have: the sign of an integer (`u32`) and the target of a pointer.
- [ ] Types of the TypeScript type system are required by the operator registry (`Operator` is a `FunctionType`): Rust fills them with `unknown`.

## Next slices

1. Tuples, structs, arrays and references: aggregates in memory, `memcpy`, index checks, and the borrow rules.
2. `enum` and `match` (niche layouts, `switch`).
3. Generics, traits and methods: monomorphization, and reading the metadata of the standard library, which `println!`, `String` and `Vec` need. This is the big step: their code is generic and must be compiled here.
4. Optimized builds.
