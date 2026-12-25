/**
 * The runtime writes the fields of `Map`, `Set` and `TypedArray` a second time, for `any` (an import cycle hides the classes there): the two must agree,
 * or `any` reads the wrong memory without an error.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/collection-layouts.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const runtime = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/compiler/plugins/ecmascript-base');

/** the names of the fields of a class, in order: the declarations between its opening brace and its first method */
function fieldsOf(file: string, className: string): string[]
{
    const source = fs.readFileSync(path.join(runtime, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
    const start = new RegExp(`class ${className}(?:<[^>]*>)?\\s*\\{`).exec(source);
    assert.ok(start, `no class ${className} in ${file}`);
    const body = source.slice(start.index + start[0].length);
    const end = body.search(/\(|\}/);
    return [...body.slice(0, end).matchAll(/(\w+)\s*:\s*[^;]+;/g)].map(match => match[1]!);
}

describe('the layout of a native object held as any', () =>
{
    for (const [className, view, some] of [['Map', 'MapFields', 'keySlots'], ['Set', 'SetFields', 'valueSlots']] as const)
        it(`is the one of ${className}`, () =>
        {
            const fields = fieldsOf('collections.tsn', className);
            assert.ok(fields.includes(some) && fields.includes('size'), fields.join());
            // (the table of methods comes first in every object with one, and is not written in the class)
            assert.deepStrictEqual(fieldsOf('collection-members.tsn', view), ['methods', ...fields]);
        });

    it('is the one of TypedArray', () =>
    {
        // (the index signature is no field)
        const fields = fieldsOf('typed-array.tsn', 'TypedArray').filter(name => name !== 'index');
        assert.ok(fields.includes('format') && fields.includes('data'), fields.join());
        assert.deepStrictEqual(fieldsOf('typed-array-elements.tsn', 'TypedArrayFields'), fields);
    });
});
