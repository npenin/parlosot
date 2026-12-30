# Repository architecture

**Target architecture:** the Parlosot core is deliberately small. It consists of exactly three responsibilities: the compilation pipeline, extension loading, and the CLI. The language implementation, compiler passes, parsers, backends, runtime support, and built-in bundles are extensions/plugins—not core.

This document distinguishes the target layout from the current layout. The current tree is being migrated incrementally; paths shown below are the intended ownership boundaries, not a claim that every file has already moved.

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Phase** | A named compilation step, such as `parse`, `inferType`, `ownership`, or `emit`. |
| **Plugin** | A behavior implementation participating in one or more phases. A phase plugin exposes `can_<phase>` and `<phase>` methods. |
| **Root plugin** | The unique dispatcher for a phase. It asks registered plugins which nodes they support and dispatches to the matching implementation. |
| **Extension** | A named bundle grouping plugins and optional phase declarations. It is the unit selected by configuration or loaded by the extension loader. |

An extension is not a plugin. An extension groups plugins; plugins implement behavior. A plugin may participate in several phases, and an extension may contribute plugins to several phases. Do not introduce language-provider, target-provider, contribution-point, plugin-host, or lifecycle abstractions alongside this model.

## Target source layout

```text
parlosot/
├── src/
│   ├── core/
│   │   ├── pipeline/             # phase contracts, dispatch, execution
│   │   ├── extension-loader/     # extension contracts, static + Node loaders
│   │   └── cli/                  # command-line entry points and orchestration
│   │
│   ├── extensions/
│   │   ├── language/             # TSN language implementation and language plugins
│   │   │   ├── parser/
│   │   │   ├── semantic/
│   │   │   ├── ownership/
│   │   │   └── plugins/
│   │   ├── targets/
│   │   │   ├── llvm/             # LLVM lowering, emission, adapter and plugins
│   │   │   ├── javascript/
│   │   │   └── wasm/
│   │   ├── runtime/              # runtime/stdlib integration used by extensions
│   │   ├── ffi/                  # foreign-function support
│   │   └── bundles/              # first-party extension composition and presets
│   │
│   ├── test/                     # tests, not compiler core
│   └── ...                       # generated declarations/assets where required
│
├── extensions/                   # external extension examples/local modules
├── stdlib/                       # repository-level runtime/library sources
├── docs/                         # GitHub Pages root and design notes
└── ...
```

The exact grouping under `src/extensions/` can be refined where the existing dependency graph demonstrates a better owner. The rule is the important part: only the three directories under `src/core/` are core. A compiler subsystem does not become core merely because it is shared by the built-in language bundle and a target. If it implements language or target behavior, it belongs to the extension side; reusable plugin support belongs with the extension/plugin API that consumes it.

The layout is not a mandate to flatten all plugins into one directory. Keep plugins next to the phase or subsystem they implement. For example, parser plugins stay with parser implementation, semantic plugins with semantic analysis, and LLVM plugins with LLVM lowering/emission.

## Core responsibilities

1. **Pipeline** defines phase contracts, plugin dispatch, root-plugin semantics, execution order, and generic pipeline context. It must not depend on TSN AST/runtime types or concrete backends.
2. **Extension loader** defines extension composition and registers plugins with the pipeline. Preserve the synchronous/static loader for native builds and the Node-only dynamic loader for filesystem/config/dynamic-import behavior.
3. **CLI** parses command-line options, selects/configures extensions, invokes the compiler pipeline, and owns command-line process concerns. It must not own language or target implementation.

There is no fourth generic `shared` core. Cross-cutting code must be classified by responsibility: generic phase machinery goes in pipeline; extension selection/composition goes in extension-loader; command-line behavior goes in CLI; language/target/runtime behavior goes under extensions. Avoid retaining a miscellaneous shared bucket as a way to postpone ownership decisions.

## Extension-side responsibilities

- **Language extension code** owns parsing, AST definitions, semantic analysis, type inference, ownership analysis, language-specific plugins and language rules.
- **Target extension code** owns target-specific lowering, code generation, serialization, backend adapters and target plugins.
- **Runtime and FFI code** belongs on the extension side when it implements language/runtime or target integration. It is not promoted to core just because several built-in plugins use it.
- **Bundles** compose existing plugins into named selectable extensions. Bundles should depend on implementations and core contracts; core must never depend on a particular bundle.

First-party bundle definitions currently live in `src/extensions/`; the target layout places them under `src/extensions/bundles/` to distinguish composition from the implementations they compose. The repository-root `extensions/` directory is different: it contains external extension modules/examples searched by the Node loader.

## Dependency direction

```text
CLI ───────────────┐
                   v
Extension loader -> Pipeline contracts/dispatch
       ^                   ^
       |                   |
Built-in bundles -> language / target plugins
External bundles -> language / target plugins
```

More precisely, plugins depend on the pipeline contracts; bundles depend on plugins and extension-loader contracts; the loader registers plugins with the pipeline; the CLI chooses bundles and invokes the loader/pipeline. The pipeline does not import language, parser, runtime, LLVM, JavaScript, or bundle code.

## Compatibility constraints

- Keep the synchronous `ExtensionLoader` native-compatible. Keep filesystem access, config-file loading and dynamic `import()` in the Node-only `DynamicExtensionLoader`.
- Built-in extensions remain statically linked in the native compiler.
- Preserve existing package exports and extension names while paths move; use compatibility re-exports where needed rather than breaking consumers during the migration.
- Keep the repository-root `extensions/` search behavior distinct from first-party source bundles.
- Keep runtime source resolution compatible with the native compiler. Moving runtime files requires coordinated changes to source-root resolution and self-host checks.
- Keep tests separate from the core and preserve test/build output paths until they are deliberately migrated.
- Keep `docs/` as the GitHub Pages publishing root.

## Migration sequence

This is a structural migration, not a rewrite of the plugin model. Each step should remain independently reviewable and buildable.

1. **Establish the core boundary.** Move pipeline, extension-loader and CLI code into `src/core/{pipeline,extension-loader,cli}`. Update all imports and retain compatibility entry points where public or generated paths depend on them.
2. **Move language implementation.** Move parser, AST, semantic analysis, ownership analysis and language-level plugins into `src/extensions/language/`. Keep plugins close to the phase/subsystem they implement.
3. **Move target implementations.** Move LLVM, JavaScript and WASM backend code and target-specific adapters/plugins into `src/extensions/targets/`.
4. **Classify remaining shared/runtime code.** Move FFI and runtime/stdlib integration under the relevant extension-side owner. Do not create a generic shared core.
5. **Separate bundle composition.** Move first-party extension bundle definitions into `src/extensions/bundles/`, preserving package exports and native static registration.
6. **Update all source references.** Include TypeScript imports, self-host compiler source lists, runtime path resolution, test fixtures, package exports, build scripts, docs and extension search paths.
7. **Validate each migration step.** Run `pnpm build`, `pnpm test`, and `pnpm selfhost:check`; additionally verify Node dynamic loading, native statically linked extensions, package exports and external extension discovery.

Do not land a mass move that has not passed these checks. If a step cannot be validated, keep it as a clearly marked proposal rather than presenting it as completed.

## Current implementation status

The current branch has moved the synchronous extension loader and Node dynamic loader into `src/shared/extensions/` and updated their references. That is an intermediate state, not the target architecture: `src/shared/` is not intended to remain a fourth core area, and the pipeline and CLI have not yet moved under `src/core/`. The source-tree migration described above remains outstanding.

When this document and code disagree, the implementation is authoritative. Update this status as each migration step is actually completed and validated.
