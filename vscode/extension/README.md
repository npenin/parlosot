# Parlosot for VS Code

Language support for TSN (`.tsn`), the TypeScript-like language of [Parlosot](https://github.com/npenin/parlosot), a plugin-based compiler. Parlosot compiles to LLVM IR, then to a native executable, WebAssembly or JavaScript.

## Features

- **Live diagnostics.** Errors from the Parlosot compiler appear as you type.
- **Semantic highlighting.** Keywords, types, functions, strings and the rest are coloured by the compiler's own parser, so the colouring always matches the language your plugins define.
- **Editing basics.** Comment toggling, bracket matching and auto-closing pairs for `.tsn` files.

Editor support is basic: there is no hover, go-to-definition or completion yet.

## Requirements

The extension does not ship a compiler. It uses the Parlosot compiler of the folder you open, so that folder needs:

- a `compiler.config.json` at its root, which lists the extensions to load;
- the `compiler` package, resolvable from that root: the Parlosot repository itself, or a project that depends on it;
- a build of that compiler (`pnpm build`).

Rebuilding the compiler changes what the editor reports; you don't need to reinstall the extension. If the compiler can't be loaded, VS Code shows an error saying why.

## Settings

| Setting | Default | Description |
|---|---|---|
| `compiler.debounceMilliseconds` | `300` | Delay in milliseconds before a document is analyzed again after a change. |

## Building the extension

The extension is not published. From `vscode/extension` in the Parlosot repository:

```bash
node scripts/bundle.mjs
./node_modules/.bin/vsce package --no-dependencies --allow-missing-repository --skip-license -o compiler-language.vsix
code --install-extension compiler-language.vsix --force
```

Then run **Developer: Reload Window**.
