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
| `parse` | `flags.ts`, `syntax.ts`, `operators.ts` | the command line, then parser plugins; operators are data for the generic `InfixPlugin` and `PrefixPlugin` |
| `inferType` | `modules.ts`, `check.ts` | modules, `use` and visibility, then names, types (unification, `i32` / `f64` by default), constants |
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

## Goal: feature parity with rustc (decided 2026-12-21)

Byte-identical output is not enough: the goal is to accept and reject what `rustc` does, and to generate the same bytes for
what it accepts. The decisions:

| Question | Decision | What it implies |
|---|---|---|
| Where the code of the standard library comes from | **Compile `rust-src` ourselves** (installed with the toolchain: `lib/rustlib/src/rust/library`, 5,789 files, 2.9 M lines) | See below: the library's own build must be reproduced |
| Scope | **The stable `rustc` command line** of 1.97.1: one crate per invocation, everything stable Rust accepts or rejects, `--extern` | Cargo, proc macros and nightly features of user code come later |
| Builds | **Debug first, then `-O`** | But see below: the library needs the optimized MIR pipeline first |
| Measure | **rustc's own test suite**, `vendor/rust` at tag `1.97.1`, and Rust pinned at 1.97.1 | Do not `brew upgrade rust` (1.100.1 is available): every expected byte would change |

### What compiling the library ourselves means

A program does not only contain its own functions. One using `Vec`, `HashMap`, `format!` and a closure defines 285
functions in its object file, **261 of them instances of generic library code** (`core::ptr`, `alloc::vec`,
`core::slice`, `hashbrown`, `core::fmt` ...). `rustc` does not compile those from source: it instantiates the MIR stored
in the library's metadata, which was **optimized when the library was built** (release profile, MIR inlining). So for those
instances to be byte-identical, compiling `rust-src` here must give the same MIR the distribution build gave:

1. the front end must accept the library itself, which uses about 100 unstable features (`#![feature]`), intrinsics, lang
   items, `min_specialization`, `rustc_*` attributes and `cfg(bootstrap)`-style conditions;
2. the library must be compiled with the flags of the distribution build (to read in `vendor/rust/src/bootstrap` and
   Homebrew's formula), with the MIR optimizations of an optimized build (inlining, GVN, ...): those are needed for
   *debug* parity, not only for `-O`;
3. the compiled library is a cache: built once per toolchain, like the runtime modules (`build/module-cache`). The objects
   that programs link with stay the installed `.rlib` files.

The alternative, reading the MIR from the `.rlib` metadata as `rustc` does, was not chosen.

### Stages

Each stage ends with a number from the test runner.

| Stage | Content | Done when |
|---|---|---|
| P0 Measure | `tools/rust/ui.mjs`: runs `vendor/rust/tests/ui` (headers `//@ run-pass`, `check-pass`, `build-fail`, `//~ ERROR`, `edition`, `compile-flags`, `aux-build`), compares the verdict with `rustc`, and the executable bytes of what both accept | a baseline is recorded below |
| P1 Front end, user code | files and modules, `use`, every item (`struct`, `enum`, `union`, `type`, `impl`, `trait`, `static`), patterns and `match`, references, tuples, arrays, slices, closures, generics, trait bounds and the trait solver, associated types, lifetimes, `macro_rules!` and the built-in macros (`format_args!`, `derive`, `cfg`, `assert!` ...), attributes, const evaluation (a MIR interpreter), editions 2015 to 2024 | the run-pass tests that use no library generics compile |
| P2 The library | `core`, then `alloc`, then `std` from `rust-src` with their unstable features; the MIR optimization pipeline of the distribution build | `println!` and `Vec` programs are byte-identical |
| P3 Verdicts | borrow checking (NLL), exhaustiveness, coherence, the deny-by-default lints, error codes | the verdict of every test matches |
| P4 Code generation | drops and unwinding (`invoke`, landing pads), layouts (niches, enum tags), several code generation units, `-g` debug information, then `-O` (rustc's LLVM pipeline) | the bytes of every accepted test match |
| P5 Driver | the flags of `rustc` (`--crate-type`, `--extern`, `--edition`, `--cfg`, `-C ...`), libraries built here and used by `--extern` (a crate format of our own: the metadata is not written) | the `aux-build` tests pass |

### Baseline (2026-12-21)

`node tools/rust/ui.mjs` on the 20,400 files of `tests/ui` (16,184 cases run, 3,861 skipped: 1,563 need `-Z` flags,
1,379 auxiliary crates, 703 another target, 126 known bugs, 90 `--test` and others):

| | |
|---|---|
| accepted by `rustc` | 5,052; **32 accepted here (0.63 %)**, the 10 of them that build a program byte-identical |
| rejected by `rustc` | 12,112; all rejected here too, **0 wrongly accepted** (19 were, fixed the same day: duplicate parameters, doc comments, keyword labels, lint attributes, `\u{_}`, a function or a constant where a value or a new name is expected) |

Most refusals are features of the stages above: 3,114 tests stop at their first item that is not `fn`, `const` or
`extern "C"`, 620 at a command-line flag (`--edition`, `--cfg`, `-C`). Rejecting what `rustc` rejects is cheap while
most of Rust is refused: the measure that counts is the first line.

### Progress

| Date | Slice | accepted by `rustc`, and here | wrongly accepted |
|---|---|---|---|
| 2026-12-21 | baseline | 32 of 5,052 (0.63 %), 10 built and identical | 0 |
| 2026-12-21 | P1a: modules, `use`, visibility, statics, type aliases, `const fn`, `unsafe fn`, items in functions, `cfg`, `inline` / `cold` / `must_use`, editions, the flags `--edition` `--cfg` `--check-cfg` `--crate-type` `-A` `-W` | 160 (3.17 %), 64 built and identical | 0 |
| 2026-12-22 | P1b: `struct` (named, tuple, unit), tuples, inherent `impl` (functions, constants, methods by value), patterns that always match in `let` and parameters, `..base`, field privacy, private types, moves; layouts, `memcpy` and how aggregates are passed | 215 (4.26 %), 81 built and identical | 0 |

How P1b is built: `layout.ts` is `rustc_abi`'s layout algorithm (field order, niches, scalar pairs, how a value is passed),
`moves.ts` finds uses of values that are not there and second assignments (on the MIR, before the passes), a MIR place is a
local or static and a path of fields, and an operand says whether it is a move: the caller copies what is not.

Next, P1c: `enum` and `match`, then references (`&self` methods, and what `derive` generates). Features are ranked by the tests they unlock; there is no
single one that unlocks many.

Refused on purpose for now, where `rustc` accepts (never the other way round): importing a name that `*` gives too, doc
comments in functions, `deny` and `forbid` (they can refuse a program), `inline(always)`; from P1b: a struct used as a function
value, `==` and `.clone()` on a type that derives them, destructuring assignment, `repr`, structs in `extern "C"`, generic structs.

For scale: `rustc` itself is about 600,000 lines of Rust in `compiler/`. This is a long project; the test runner says how
far along it is at any time.

## Next slices (of the first subset)

1. Arrays and references: index checks, and the borrow rules (tuples and structs: done, P1b).
2. `enum` and `match` (niche layouts, `switch`).
3. Generics, traits and methods: monomorphization, and reading the metadata of the standard library, which `println!`, `String` and `Vec` need. This is the big step: their code is generic and must be compiled here.
4. Optimized builds.
