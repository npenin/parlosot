import { describe, it } from 'node:test';
import assert from 'node:assert';
import '../extensions/llvm.js';
import { injectHostGlobalImports } from '../compiler/semantic/plugins/resolve-import/global-imports.js';
import { runtimeDirectory } from '../shared/source-root.js';

/** the names imported into the module `file` of the runtime folder, which mentions `crypto` and `WeakMap` */
function importedInto(file: string): { imports: string[]; weakMap: string }
{
    const weakMap = { type: 'param', name: 'WeakMap' };
    const program = { statements: [{ statementKind: 'expression', expression: { type: 'call', source: { type: 'param', name: 'crypto' }, arguments: [weakMap] } }] };
    injectHostGlobalImports(program as never, runtimeDirectory() + file, runtimeDirectory());
    const imports = (program.statements as { statementKind: string; imports?: { name: string }[] }[]).flatMap(statement => statement.imports?.map(item => item.name) ?? []);
    return { imports, weakMap: weakMap.name };
}

describe('host globals in the folder of the runtime', () =>
{
    it('the .ts files are the code of the compiler: they get them', () =>
    {
        const { imports, weakMap } = importedInto('written-calls.ts');
        assert.ok(imports.includes('crypto'), imports.join());
        assert.strictEqual(weakMap, 'Map');
    });

    for (const file of ['collections.tsn', 'string.ts'])
        it(`${file} is the runtime: it gets none`, () =>
        {
            const { imports, weakMap } = importedInto(file);
            assert.ok(!imports.includes('crypto'), imports.join());
            assert.strictEqual(weakMap, 'WeakMap');
        });
});
