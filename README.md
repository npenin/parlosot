# Parlosot

*Parle aux autres.* Many languages. One language of execution.

A universal compilation infrastructure, built from plugins. Its main language is TSN, which is TypeScript-like (`.tsn` files). It compiles to LLVM IR, then to a native executable (x64, arm64), WebAssembly, or to JavaScript. Every language feature (tokens, operators, statements, type rules, code generation) is a plugin, and the compiler compiles itself.

The site in [`docs/`](docs/index.html) has the full documentation. This file is its summary.

## Use it

You build from source. You need Node 24 and pnpm; native output also needs `llc` and `clang` (or `musl-gcc`), WebAssembly needs `llc` and `wasm-ld`, and the garbage collector needs `cmake` once.

```bash
git clone --recurse-submodules https://github.com/npenin/parlosot
cd parlosot
pnpm install
pnpm build          # tsc emits even on errors: check for "error TS"
node dist/cli.js examples/hello-world.tsn -r
```

More programs: [`examples/`](examples/README.md). Run the CLI from the repository root: it loads `./compiler.config.json` from the working directory.

```bash
node dist/cli.js app.tsn -o out.ll                       # LLVM IR
node dist/cli.js app.tsn --arch arm64 -o app             # native (or x64)
node dist/cli.js app.tsn --arch any -o out.wasm          # WebAssembly
node dist/cli.js app.tsn -t compiler/javascript --arch any
```

Language notes (details: [language](docs/language.html), [use Parlosot](docs/user.html)):

- Native integers are `i32`, `u32`, `u8` and `ptr`; literals often need a cast (`0 as i32`). C functions come from `std:libc`.
- Memory is collected by default (Boehm GC). Mark code `owned` for Rust-style moves, borrows and deterministic drops, checked by the compiler. This is opt-in and LLVM-only.
- Generics use erasure for members that do not depend on `T` (as in Java) and specialisation for those that do (as in C#).
- Two worlds in one program: native (C layout, no header) and ECMAScript (JavaScript-engine semantics).

The compiler also builds as a native program:

```bash
pnpm build:native
./build/psot examples/hello-world.tsn -r
```

The native `psot` has the built-in extensions linked in: it refuses `-e`, a config naming another extension, and the JavaScript target (use the Node CLI for those). It reads the runtime sources (`src/`) where they were when it was built, so it works only next to that checkout.

## Build on it

Change the language by adding a plugin or an operator declaration to an extension, not by editing the core. See [build on Parlosot](docs/builder.html), [internals](docs/design.html), and the [repository architecture proposal](docs/repository-architecture.md).

```bash
pnpm build
pnpm test
pnpm test-specific dist/test/precedence.test.js   # one file
pnpm selfhost:check                               # the natively built compiler writes the same IR (minutes)
```

Use these scripts, not plain `node --test`: its parent process can loop forever when a test process dies, and it has no time limits.

For an operator added from outside the compiler, see [`extensions/int-divide.js`](extensions/int-divide.js).

The rules that matter most:

- Imports in `.ts` files end in `.js`.
- Operators are data: add an `Operator` object and register it with `operatorPlugin(...)`.
- Each phase has exactly one root plugin.
- The core knows no runtime types; `Array`, `Map` and `string` are classes written in the dialect.
- Keep `src/` next to `dist/`: the string runtime is compiled from source by the compiler.

Further reading in the repo: [`AGENTS.md`](AGENTS.md) and [`agent-guide/`](agent-guide/) (kept current), and the design notes `FACETS_PLAN.md`, `OWNERSHIP_PLAN.md`, `VALUES_AND_GC.md`.

## Status

Self-hosting reached a fixed point on 2026-12-09. Ownership, the LLVM and JavaScript backends and basic editor support (diagnostics and highlighting in VS Code) work. Facets are a design only. The natively built compiler writes the same IR as the one on Node for the example programs; `pnpm selfhost:check` compares them. Known gaps: ordinary JavaScript is only partly supported ([test262 results](docs/test262/index.html)), and some language features are missing, such as named recursive function expressions. See [status](docs/status.html) and [`ROADMAP.md`](ROADMAP.md).

## Website

Static files in `docs/`, served by GitHub Pages (Settings → Pages → Deploy from a branch → `main`, `/docs`). The older Markdown design notes in the same folder are not part of the site. Preview locally with `python3 -m http.server` inside `docs/`.
