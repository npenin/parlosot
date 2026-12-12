// Bundles the client and the language server into self-contained CommonJS files
// under ./out, so the .vsix needs no node_modules. The compiler itself is not
// bundled: the server loads the workspace's own `compiler/language-service`.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

const common = {
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: true,
    logLevel: 'info',
};

await build({
    ...common,
    entryPoints: [here('../src/extension.ts')],
    outfile: here('../out/extension.cjs'),
    external: ['vscode'],
});

await build({
    ...common,
    entryPoints: [here('../../server/src/server.ts')],
    outfile: here('../out/server.cjs'),
    // Only the TokenType enum is needed at bundle time; the rest of the
    // compiler is imported dynamically from the workspace.
    alias: { 'compiler/language-service': here('../../../src/shared/token-type.ts') },
});
