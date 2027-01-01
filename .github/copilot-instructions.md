# Compiler Project - Copilot Instructions

## Fast workflow (always do this order)

```bash
pnpm build
pnpm test
```

- Tests run from compiled files in `dist/**/*.test.js`, not directly from `src/`.
- For a single suite: `pnpm test-specific dist/test/precedence.test.js` (not plain `node --test`).
- Watch mode: `pnpm test:watch` (current terminal often already runs `tsc --watch`).

## Big picture architecture

- Pipeline is: source → parser plugins → AST → semantic analyzers → generator plugin → target output.
- Core compiler is generator-agnostic in `src/compiler/compiler.ts`; target behavior is injected via extension plugins.
- Runtime registration and CLI orchestration live in `src/cli.ts` (not `main.ts`).
- The LLVM path is the reference backend: `src/extensions/llvm.ts`, `src/compiler/llvm/`, `src/llvm-adapter/`.
- `Compiler.compile()` also resolves imports and compiles dependent modules into `compiler.compiledModules` for multi-file output.

## Plugin and extension conventions (project-specific)

- Compiler starts with no plugins unless loaded via preset/config/CLI; extension bundles are in `src/extensions/*.ts`.
- `ExtensionLoader` is the integration hub (`src/shared/extensions/extension-loader.ts`): it routes plugin instances by capability (`parser`, `emit`, `semantic`, `codeGenerators`, `astWalkers`).
- Prefer registering through extension bundles (e.g., `BaseExtension`, `MathExtension`, `TypeScriptExtension`, `LLVMExtension`) instead of ad-hoc direct plugin registration.
- Dynamic extension loading supports:
    - config file (`compiler.config.json`) via `-c` or auto-detection in cwd
    - CLI paths via `-e`
    - package exports such as `compiler/base`, `compiler/llvm`.

## LLVM/codegen patterns to follow

- LLVM emission relies on context methods (`nextSSA()`, block emit, type lookup) instead of manual global state.
- For new operators/statements, mirror patterns in `src/compiler/plugins/` and `extensions/int-divide.js`.
- Multi-file name mangling/import behavior is demonstrated in `examples/main.tsn`, `examples/math.tsn`, `examples/matrix.tsn`.
- Native targets (`x64`/`arm64`) shell out to `llc` then `clang`; `--arch any` builds WebAssembly with `llc` and `wasm-ld`.

## TypeScript and module rules

- ESM with `"type": "module"` and `"module": "nodenext"`.
- Keep `.js` file extensions in TypeScript imports.
- Build output is `dist/`; do not point tests at `src/` unless you change test tooling.

## High-signal files for agent context

- `src/cli.ts` - presets, argument parsing, toolchain invocation, config auto-detect.
- `src/compiler/compiler.ts` - parse/analyze/generate lifecycle and import compilation.
- `src/shared/extensions/extension-loader.ts` - plugin classification and dynamic loading.
- `src/test/pipeline-runner.test.ts` - setup pattern for integration tests.
- `docs/generator-architecture.md` and `src/compiler/llvm/README.md` - backend architecture and LLVM visitor model.
