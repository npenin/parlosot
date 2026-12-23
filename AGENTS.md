# Project Guide for AI Agents — Parlosot

This file holds the rules, a short project summary and the commands. The detail lives in `agent-guide/` (see the index at the end): read the file that matches your task. Read the rules before you edit anything.

It was written on 2026-11-12, on branch `move-narrowing-to-types`. `agent-guide/state-glossary.md` (section 13) lists what was broken at that time.

---

## 0. The 15 rules you must not break

1. **Build before you test.** Tests run from `dist/`, not from `src/`. Run `pnpm build` (which runs `tsc`) and then the tests.
2. **`tsc` emits files even when it reports errors.** A build can "finish" and still leave you with broken JS. Always read the `tsc` output and check that it has zero `error TS` lines.
3. **Imports in `.ts` files must end in `.js`.** Write `import { X } from './foo.js'`, even though the file on disk is `foo.ts`. The project is ESM with `"module": "nodenext"`.
4. **Never add a language feature by editing the core** (`compiler.ts`, `parser.ts`, `runner.ts`). Add a plugin, or an operator declaration, and register it in an extension bundle in `src/extensions/*.ts`.
5. **Operators are data, not classes.** To add or change an operator, add an `Operator` object to an `operators` array and register it with `operatorPlugin(...)`. Do not create one plugin class per symbol. The `src/compiler/plugins/operators/*._ts` files are dead legacy code.
6. **Files ending in `._ts` are disabled.** TypeScript does not compile them. Do not import them, and do not "fix" them unless you were asked to.
7. **Each phase has exactly one root plugin.** If you register a second plugin with the same `phaseRoot`, the run fails with "Multiple root plugins registered".
8. **Every `enterScope(node)` needs a matching `exitScope(node)`, with the same node, in LIFO order.** If they don't match, the context throws.
9. **Keep narrowing local to the operator.** The operator's `narrow` hook produces the narrowing information. Do not write a central function that pattern-matches conditions from the outside. That design was tried and rejected twice.
10. **Keep `src/` next to `dist/`.** The string runtime (`src/compiler/plugins/ecmascript-base/string.ts`, `uint8array.ts`) is compiled as source code *by the compiler itself*, and it is located through `import.meta.resolve('../../../../src/...')`.
11. **Don't trust the other top-level markdown files without checking.** `PROJECT_SUMMARY.md`, `CHEAT_SHEET.md`, `QUICK_REFERENCE.md`, `NAME_MANGLING*.md`, `GENERATOR_PLUGIN_REFACTORING.md`, most of `docs/*.md`, and parts of `claude-memory.md` describe older designs. Some of the paths they mention, such as `src/compiler/codegen/` and `main.ts`, do not exist anymore. When they disagree with this guide (`AGENTS.md` and `agent-guide/`), trust the code, then this guide.
12. **Don't commit generated junk.** The repository root holds outputs such as `out.ll`, `out.o`, `a.out`, `*.ll`, `*.o`, `sumExecutable`, `tmp.log` and `.build.log`. Leave them alone unless you are asked to clean up.
13. **The core must not know runtime types.** No per-type emitters for `Array`, `Map`, `string`: behavior comes from configuration (operators, runtime classes registered by an extension) and from classes/helpers written in the dialect (`.tsn`). Arrays are an `ECMAScriptArray` dialect class; raw `ptr` arrays get dialect helper functions.
14. **A language is only an extension, and tests hold the boundary** (`src/test/architecture/`, part of `pnpm test`):
    - Core code (`pipeline/`, `shared/`, `parser/` without `parser/plugins/`, `compiler/*.ts`, `llvm-adapter/` without its render plugins) imports no plugin, extension or runtime module, not even a type.
    - Core and generic code (parser plugins, `compiler/{plugins,semantic,llvm,javascript}`, render plugins) writes no runtime type, method or operator name as a string literal. Names belong to `extensions/`, `compiler/plugins/{ecmascript,ecmascript-base,wasm-interop}/`, `stdlib/`, `ffi/`, `native/`, `wasm/`. The layers and the list of names are in `scan.ts`.
    - With no extension the parser accepts nothing, and a toy second language compiles with its own extension only.

    What breaks the first two today is listed in `*.baseline.json`, which may only shrink. After removing violations: `pnpm architecture:shrink`. After a merge brings in violations already accepted on another branch: `pnpm architecture:reset`, and review that the diff adds only those.

15. **One file, one responsibility.** You must be able to say what a file does in one sentence without "and".
    - Put a new responsibility in a new file, named after what it does (`script-globals.ts`), not `utils.ts` or `helpers.ts`.
    - Aim for under 300 lines. Above that, look for a second responsibility to move out; don't cut a file only to reach a number.
    - Don't add a new responsibility to a file that is already over 500 lines: write it in its own file and call it from there.
    - Don't split existing files as a side effect of another task. Report them, or do it in a separate commit that changes no behaviour.
    - Tests follow the same rule: one test file per behaviour.
    - A `.ts` or `.tsn` file of `src/` over 500 lines, tests included, fails `src/test/architecture/ratchet.test.ts`. The files already over it are listed in `sizes.baseline.json` and may only shrink. After making one smaller: `pnpm architecture:shrink`. Do not use `architecture:reset` to let a file grow.
---

## 1. What this project is

**Parlosot** ("parle aux autres"; command `psot`) is a **plugin-based compiler written in TypeScript**. TSN is the name of its main language, not of the project; the npm package is still called `compiler`. It compiles that **TypeScript-like language** (files usually end in `.tsn`) to **LLVM IR**. From there it can call the system LLVM toolchain to build a **native executable**.

Almost every language feature comes from a plugin: tokens, operators, statements, type rules and code generation. If no plugins are loaded, the parser recognises nothing at all.

Here is an example of the source language (from `examples/hello-world.tsn`):

```ts
import { puts } from 'std:libc';

export function main(): i32
{
    puts("Hello world" + "\n");
    if (true)
    {
        return 0 as i32;
    }
}
```

Things to know about the language:
- Native integer types are written `i32`, `u32`, `u8` and `ptr` (declared in `src/llvm.d.ts` as branded numbers). A literal often needs a cast, as in `0 as i32`.
- `std:libc` is a built-in pseudo-module that exposes C functions (`puts`, `printf`, `calloc`, `memcpy`, `fopen`, …). Its definitions are in `src/compiler/llvm/plugins/stdlib-handler.ts`.
- `owned` functions and classes free their objects and are checked for moves and borrows (LLVM only; `examples/ownership.tsn`, section 9.8). Other code is unaffected.
- Strings are `ECMAScriptString` objects, and `+` on strings calls `ECMAScriptString.concat`. That class is written in this same language and compiled as a runtime module (see section 9.3 in `agent-guide/llvm-backend.md`).

### Tech stack
| Item | Value |
|---|---|
| Runtime | Node 24 (`mise.toml`). Node 25 also works. |
| Package manager | pnpm (workspace includes `vscode/*`) |
| Language | TypeScript 7 (`tsc`), strict, ESM, `nodenext` |
| Only runtime dependency | `@akala/core` |
| Tests | built-in `node:test` + `node:assert` |
| Native toolchain (optional) | `llc`, `clang` (or `musl-gcc`), `wasm-ld` for WebAssembly |

---

## 2. Commands

```bash
pnpm build                     # tsc -> dist/   (check for "error TS" lines!)
pnpm test                      # every dist/**/*.test.js, one process per file
pnpm test:watch
pnpm selfhost:check            # build the compiler with itself and compare the IR with Node's (minutes; llc + clang)
pnpm build:native              # native `build/psot` from src/cli-native.ts, with the collector (-O: build/psot-O; a few minutes; llc + clang)
pnpm bench:native              # time the Node and native compilers on the same command lines, compare their IR
pnpm test-specific dist/test/precedence.test.js   # one test file (or globs, and node options)

# CLI (after building)
node dist/cli.js examples/hello-world.tsn -o out.ll         # LLVM IR
node dist/cli.js file.tsn --arch arm64 -o myexe             # native, or x64 (needs llc + clang)
node dist/cli.js file.tsn --arch any -o out.wasm            # WebAssembly (needs llc + wasm-ld)
node dist/cli.js file.tsn -r                                # build + run
node dist/cli.js file.tsn --import-tree                     # print import graph, exit 1 on cycles
node dist/cli.js --batch jobs.jsonl                        # many programs, runtime compiled once (5.4)
```

`pnpm test`, `test-specific` and `conformance` use `src/test/support/run-tests.ts`, **not `node --test`**: its parent process loops forever at full CPU (`#drainRawBuffer`, node 24 and 25) when a test process ends with a report message half written, which `--test-force-exit`, a crash or a kill can do, and `SIGTERM` does not stop it. The runner runs each file in its own process, which writes to files, and prints the totals and the failing tests of all files. Node options go to the test processes (`--test-name-pattern=x`); `PSOT_TEST_CONCURRENCY` sets the number of files at once.

Hung tests are stopped: 5 min for a synchronous child process (`PSOT_TEST_CHILD_TIMEOUT`, ms, `src/test/support/hang-guard.ts`), 10 min for a test or hook (`--test-timeout`), 15 min for a test file (`PSOT_TEST_FILE_TIMEOUT`, ms; the runner kills the file and what it started). `test:watch` still uses `node --test --watch`, so it can hang that way; plain `node --test` also has none of the limits.

CLI flags (from `src/cli.ts`):
- `-o, --output`
- `-t, --target`: the backend extension, `compiler/llvm` (default) or `compiler/javascript`
- `--arch` with `any`, `x64` or `arm64`. LLVM: none writes IR, `any` is WebAssembly, `x64` / `arm64` an executable. JavaScript only takes `any`
- `--runtime` with `libc` or `musl`
- `--no-gc`: native output without the collector. By default (libc) programs use bdwgc (`vendor/bdwgc` submodule, needs `cmake`; built once into `build/`)
- `-O`, `-g`
- `-p, --preset` with `none`, `minimal`, `basic` or `full`
- `-e, --extension <path>` (repeatable)
- `-c, --config <file>`
- `-r, --run`
- `--import-tree`
- `--batch <file>`: compile many programs in one process, the runtime compiled once; `--log <file>` per program (see `agent-guide/architecture.md` 5.4)
- `-h`

> ⚠️ **The default preset is `none`.** In practice the CLI still works because it **automatically loads `./compiler.config.json` from the current working directory**. That file loads the extensions `compiler/base`, `compiler/math`, `compiler/logic`, `compiler/core-statements`, `compiler/typescript` and `compiler/llvm`, which are package self-references resolved through the `exports` map in `package.json` → `dist/extensions/*.js`. **Run the CLI from the repository root**, or pass `-c` or `-p full`.

---

## Where to read more (`agent-guide/`)

| File | Sections | Read it when you… |
|---|---|---|
| `architecture.md` | 3 directory map, 4 phases and plugins, 5 end-to-end flow (5.4 batch compiles, 5.5 module cache) | need to find a file, write or debug a plugin, or add global state or counters |
| `parser-operators.md` | 6 parser, 7 operators | touch parsing, tokens, or operator declarations and precedence |
| `types.md` | 8 type inference and narrowing, 13b two kinds of class | touch `inferType`, narrowing, or classes |
| `llvm-backend.md` | 9 lowering, emit, serialize, native output | touch code generation or the string runtime |
| `extensions-recipes.md` | 10 extensions, 11 recipes, 12 testing | add an operator, statement, phase or built-in, or write tests |
| `state-glossary.md` | 13 known breakage (2026-11-12), 14 glossary | hit a failure you suspect is already known, or meet an unfamiliar term |

Open tasks across all plans are listed in `ROADMAP.md` at the repository root. Tick a task there when you finish it, and record the details in its source plan.
