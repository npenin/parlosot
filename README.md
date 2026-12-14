# TSN

A plugin-based compiler for a TypeScript-like language (`.tsn`). It compiles to LLVM IR, then to a native executable (x64, arm64), WebAssembly, or to JavaScript. Every language feature (tokens, operators, statements, type rules, code generation) is a plugin, and the compiler compiles itself: the natively built compiler reproduces the same 391 IR files across two generations.

The site in [`docs/`](docs/index.html) has the full documentation. This file is its summary.

## Use it

You build from source. You need Node 24 and pnpm; native output also needs `llc` and `clang` (or `musl-gcc`), WebAssembly needs `llc` and `wasm-ld`, and the garbage collector needs `cmake` once.

```bash
git clone --recurse-submodules https://github.com/npenin/tsn
cd tsn
pnpm install
pnpm build          # tsc emits even on errors: check for "error TS"
node dist/cli.js examples/hello-world.tsn -r
```

Run the CLI from the repository root: it loads `./compiler.config.json` from the working directory.

```bash
node dist/cli.js app.tsn -o out.ll                       # LLVM IR
node dist/cli.js app.tsn --arch arm64 -o app             # native (or x64)
node dist/cli.js app.tsn --arch any -o out.wasm          # WebAssembly
node dist/cli.js app.tsn -t compiler/javascript --arch any
```

Language notes (details: [language](docs/language.html), [use TSN](docs/user.html)):

- Native integers are `i32`, `u32`, `u8` and `ptr`; literals often need a cast (`0 as i32`). C functions come from `std:libc`.
- Memory is collected by default (Boehm GC). Mark code `owned` for Rust-style moves, borrows and deterministic drops, checked by the compiler. This is opt-in and LLVM-only.
- Generics use erasure for members that do not depend on `T` (as in Java) and specialisation for those that do (as in C#).
- Two worlds in one program: native (C layout, no header) and ECMAScript (JavaScript-engine semantics).

The compiler also builds as a native program:

```bash
pnpm build:native
./build/tsn examples/hello-world.tsn -r
```

The native `tsn` has the built-in extensions linked in: it refuses `-e`, a config naming another extension, and the JavaScript target (use the Node CLI for those). It reads the runtime sources (`src/`) where they were when it was built, so it works only next to that checkout.

## Build on it

Change the language by adding a plugin or an operator declaration to an extension, not by editing the core. See [build on TSN](docs/builder.html) and [internals](docs/design.html).

```bash
pnpm build
pnpm test
node --enable-source-maps --test dist/test/precedence.test.js   # one file
```

The rules that matter most:

- Imports in `.ts` files end in `.js`.
- Operators are data: add an `Operator` object and register it with `operatorPlugin(...)`.
- Each phase has exactly one root plugin.
- The core knows no runtime types; `Array`, `Map` and `string` are classes written in the dialect.
- Keep `src/` next to `dist/`: the string runtime is compiled from source by the compiler.

Further reading in the repo: [`AGENTS.md`](AGENTS.md) and [`agent-guide/`](agent-guide/) (kept current), and the design notes `FACETS_PLAN.md`, `OWNERSHIP_PLAN.md`, `VALUES_AND_GC.md`.

## Status

Self-hosting reached a fixed point on 2026-12-09. Ownership, the LLVM and JavaScript backends and basic editor support (diagnostics and highlighting in VS Code) work. Facets are a design only. Known gaps: stage 2 takes about 30 minutes and 13.7 GB to build, native output is not byte-identical to Node's, and a few language features are unsupported (`A.prototype`, named recursive function expressions). See [status](docs/status.html).

## Website

Static files in `docs/`, served by GitHub Pages (Settings → Pages → Deploy from a branch → `main`, `/docs`). The older Markdown design notes in the same folder are not part of the site. Preview locally with `python3 -m http.server` inside `docs/`.
