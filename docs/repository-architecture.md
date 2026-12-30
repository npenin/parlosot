# Repository architecture proposal

**Status:** proposal for discussion. This document describes the current architecture first, then recommends a conservative organization and migration path. It does not propose a new plugin framework or require an immediate directory move.

## Goals

- Make the boundary between the generic compilation pipeline, language/target implementations, and extension bundles easy to find.
- Keep the Node and native compiler loading models compatible.
- Keep plugins close to the phase or subsystem they implement.
- Preserve the self-hosting constraints and existing public package exports.
- Avoid turning a documentation exercise into a broad source-tree rewrite.

## The vocabulary is intentional

These terms describe different things and must not be used interchangeably.

| Term | Meaning |
| --- | --- |
| **Phase** | A named step in the compilation pipeline, such as `parse`, `inferType`, `ownership`, or `emit`. |
| **Plugin** | A behavioral implementation that participates in one or more phases. A phase plugin exposes the matching `can_<phase>` and `<phase>` methods. |
| **Root plugin** | The unique dispatcher for a phase. It asks registered plugins which nodes they support and dispatches to the matching implementation. There must be exactly one root plugin per phase. |
| **Extension** | A named bundle that groups plugins and may declare the phases it needs. It is the unit selected by compiler configuration or loaded by the extension loader. |

A plugin is not an extension. An extension contains plugins; a plugin implements behavior. One plugin can participate in more than one phase, and one extension can contribute plugins to multiple phases.

Operator declarations are data, not extensions. An operator plugin registers operator definitions with the operator registry. Plugins may also participate in option initialization where that behavior is implemented.

## Current architecture

The current repository already has the main boundaries needed by this proposal:

- `src/pipeline/` contains the phase types, plugin registry and pipeline execution machinery.
- `src/shared/` contains cross-cutting contracts and services, including plugin contracts, operator registration, and the extension loaders.
- `src/parser/` contains the parser, AST-related code and parser plugins.
- `src/compiler/semantic/` contains semantic analysis, including ownership, and its plugins and walkers.
- `src/compiler/llvm/` contains LLVM lowering/emission and LLVM-specific plugins.
- `src/compiler/javascript/` contains the JavaScript target implementation.
- `src/compiler/plugins/` contains compiler plugins shared across or not owned by a single backend, including statement and operator-related code.
- `src/extensions/` contains first-party extension bundle definitions, including language bundles and target bundles.
- `extensions/` at the repository root contains external extension examples/local additions, such as `int-divide.js`. It is not the same directory as `src/extensions/`.
- `src/test/` contains the test suite. Its location is part of the current build/test layout and should not be changed casually.
- `docs/` contains the GitHub Pages site as well as Markdown design notes. Pages is configured to publish from `main` and `/docs`.

The extension API is currently defined in `src/shared/extensions/extension-loader.ts`. Its `Extension` shape contains optional metadata and phase declarations plus a list of plugins. `ExtensionLoader` is synchronous/static and is usable by the native compiler. Node-specific config-file and dynamic-import behavior lives in `src/shared/extensions/extension-loader-node.ts` in `DynamicExtensionLoader`.

The loader registers an extension's plugins with phase-specific registries. It discovers phase participation from the plugin's `can_<phase>` and phase methods. The pipeline registry enforces the root-dispatch model. The extension's phase declarations are merged by the loader and used to determine phase configuration/order.

The Node CLI can load configured or command-line extensions dynamically. The native compiler links its built-in extensions statically and does not support the Node-only dynamic extension path. This split is deliberate and should remain visible in the architecture.

## Recommended repository layout

The recommendation is to retain the current top-level layout and clarify ownership within it, rather than introduce workspaces or a second abstraction layer.

```text
parlosot/
├── src/
│   ├── pipeline/                 # generic phase engine and plugin dispatch
│   ├── shared/                   # shared contracts and cross-cutting services
│   │   ├── extensions.ts         # extension/plugin contracts
│   │   ├── extensions/           # extension loading implementations
│   │   │   ├── extension-loader.ts       # sync/native-compatible registry
│   │   │   └── extension-loader-node.ts  # Node-only dynamic loading
│   │   └── operator-registry.ts
│   ├── parser/
│   │   └── plugins/              # parser-specific plugins
│   ├── compiler/
│   │   ├── plugins/              # shared compiler/AST/operator plugins
│   │   ├── semantic/
│   │   │   └── plugins/          # semantic phase plugins
│   │   ├── llvm/
│   │   │   └── plugins/          # LLVM phase plugins
│   │   └── javascript/           # JavaScript target
│   ├── extensions/               # first-party extension bundles
│   ├── ffi/
│   ├── llvm-adapter/
│   ├── cli/
│   ├── native/
│   ├── wasm/
│   ├── stdlib/
│   └── test/
├── extensions/                   # external extension examples/local additions
├── stdlib/                       # repository-level runtime/library sources
├── examples/
├── samples/
├── tools/
├── vscode/
├── docs/                         # GitHub Pages root and design notes
├── agent-guide/
├── spikes/
├── bin/
└── vendor/
```

This is an ownership map, not a request to create every directory shown: some paths already exist, and the tree intentionally omits individual implementation files. In particular, keep the current phase-specific plugin directories where they are. Do not move all plugins into one global `plugins/` directory: proximity to the phase/backend they implement is useful information.

### Responsibilities and dependency direction

1. **Pipeline** knows phase contracts, plugin dispatch and execution order. It should not know TSN-specific runtime classes or backend implementation details.
2. **Shared** contains contracts and services genuinely used across subsystems. It may define extension/plugin types and loading, but should not become a dumping ground for phase implementations.
3. **Parser and compiler subsystems** own their implementation details and phase-specific plugins.
4. **First-party extensions** compose those implementations into selectable bundles. They should depend on the plugin and phase contracts, not the other way around.
5. **External extensions** use the public extension/plugin API. They should not need to be copied into `src/` or registered by adding special cases to the core.
6. **CLI/runtime integration** chooses and loads extensions. The pipeline itself should not care whether an extension was statically linked or dynamically imported.

In short, dependencies should point from bundles toward implementations and contracts, not from the generic pipeline toward language or target bundles.

## Extension composition

Keep `src/extensions/` as the home of first-party bundle definitions and preserve the package exports that expose those bundles (for example `compiler/base`, `compiler/typescript`, `compiler/llvm`, and `compiler/javascript`).

Keep the repository-root `extensions/` directory for external examples and local extension modules. The Node loader currently searches the working directory's `extensions/` directory, as well as configured search paths and package/module resolution. The root directory therefore has a runtime role distinct from the source directory of built-in bundles.

A bundle may contain plugins for several phases and may declare phase configuration. Do not force a one-extension-per-phase or one-plugin-per-extension rule. Also do not create a separate “language provider”, “target provider”, “contribution point”, or plugin-host layer: those would duplicate the existing extension and phase-plugin model.

## Loader and self-hosting constraints

Preserve the current split:

- The shared/static `ExtensionLoader` remains synchronous and usable by the native build.
- The Node-only `DynamicExtensionLoader` owns filesystem access, JSON config loading and dynamic `import()`.
- Built-in extensions remain statically linked in the native compiler.
- Node configuration and CLI extension selection continue to use the existing extension names and package exports.

The loader implementations now live under `src/shared/extensions/`, keeping extension-loading concerns together while preserving the boundary between the native-compatible loader and Node-only dynamic loading.

Keep `src/` next to `dist/` for now. The README documents that the compiler reads runtime sources from `src/`, and the native build currently relies on that source-root arrangement. Moving runtime sources or changing their location requires a coordinated update to source-root resolution, native build behavior and self-host checks.

Keep tests under `src/test/` until the TypeScript output layout, test runner paths and architecture tests are deliberately migrated together.

## What this proposal does not recommend

- No immediate monorepo/workspace split or `packages/` hierarchy.
- No second plugin framework, lifecycle manager or generic host abstraction.
- No global flattening of parser, semantic and backend plugins.
- No change to the distinction between first-party bundles in `src/extensions/` and external extension modules in root `extensions/`.
- No relocation of runtime sources, tests, generated output, or GitHub Pages content as part of this proposal.
- No assumption that every future language or target must be a separate extension. The existing bundle mechanism is the composition tool; use it where it provides a useful selectable unit.

## Incremental implementation plan

This PR is documentation-only. If the proposal is accepted, implementation should be split into small follow-up changes:

1. **Make ownership explicit.** Keep the current directories and improve local READMEs/comments where a subsystem's responsibility is unclear.
2. **Audit plugin placement.** Move a plugin only when its phase/backend ownership is clear; preserve imports and public exports. Do not combine this with behavior changes.
3. **Clarify extension API boundaries.** Keep the synchronous native-compatible API separate from Node dynamic loading and retain compatibility exports.
4. **Verify public and native entry points.** Check package exports, `compiler.config.json`, CLI `-e` loading, built-in extension registration and the native compiler.
5. **Run the established checks.** At minimum, run `pnpm build`, `pnpm test` and `pnpm selfhost:check` for source/layout changes. Also verify the documented GitHub Pages path remains `docs/`.

Each follow-up should state which paths are being moved, why, and which imports/configuration/export paths are affected. Avoid a large “architecture cleanup” commit that changes behavior and directory layout at once.

## Source of truth

This proposal should be read alongside:

- [Build on Parlosot](builder.html), especially its repository map and extension recipes.
- [Internals](design.html), especially phases, plugins and phase ordering.
- [ExtensionLoader](../src/shared/extensions/extension-loader.ts).
- [DynamicExtensionLoader](../src/shared/extensions/extension-loader-node.ts).
- [PluginRegistry](../src/pipeline/plugin-registry.ts).
- [Package exports](../package.json).

When this document and the code disagree, the implementation is authoritative; update the document rather than preserving an outdated assumption.
