/**
 * A member read on a named type whose members are not known is `any`, which can hide a mistake of the program or of the inference: it is
 * said, once per place, also in an imported module. A type parameter and plain JavaScript are `any` on purpose: nothing is said.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/unknown-member-warning.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** the warnings about unknown members of a compile that succeeds */
function warnings(files: Record<string, string>, entry = 'main.tsn'): string[]
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-run-'));
    try
    {
        for (const [name, content] of Object.entries(files))
            fs.writeFileSync(path.join(dir, name), content);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), path.join(dir, entry), '-o', path.join(dir, 'out.ll'), '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
        assert.strictEqual(build.status, 0, build.stdout + build.stderr);
        return build.stderr.split('\n').filter(line => line.includes('is read as any'));
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const reader = `export function read(value: any): any
{
    const seen = value as Missing;
    return seen.kind;
}
`;

const main = (body: string, before = '') => `${before}
export function main(): i32
{
    ${body}
    return 0 as i32;
}
`;

describe('a member of a type whose members are not known', () =>
{
    it('is warned about, once, with its place', () =>
    {
        const found = warnings({ 'main.tsn': main('console.log(read({ kind: 1 }));', reader) });
        assert.strictEqual(found.length, 1, found.join('\n'));
        assert.match(found[0]!, /'kind' is read as any: the members of the type 'Missing' are not known/);
        assert.match(found[0]!, /main\.tsn:4/);
    });

    it('is warned about in an imported module', () =>
    {
        const found = warnings({ 'main.tsn': main('console.log(read({ kind: 1 }));', `import { read } from './reader.js';`), 'reader.tsn': reader });
        assert.strictEqual(found.length, 1, found.join('\n'));
        assert.match(found[0]!, /reader\.tsn:4/);
    });

    it('is not when the type is a type parameter', () =>
    {
        assert.deepStrictEqual(warnings({
            'main.tsn': main('console.log(new Box<any>({ kind: 1 }).kind(), kindOf({ kind: 2 }));', `
class Box<TValue> { value: TValue; constructor(value: TValue) { this.value = value; } kind(): any { return this.value.kind; } }
function kindOf<TItem>(item: TItem): any { const held = item as TItem; return held.kind; }`)
        }), []);
    });

    it('is not when the type is a parameter of a generic alias', () =>
    {
        assert.deepStrictEqual(warnings({
            'main.tsn': main('console.log(kindOf<any>({ kind: 1 }));', `
type Kept<TKept> = TKept | undefined;
function kindOf<TItem>(kept: Kept<TItem>): any { return kept.kind; }`)
        }), []);
    });

    it('is not in plain JavaScript', () =>
    {
        assert.deepStrictEqual(warnings({ 'main.js': `function kindOf(value) { return value.kind; }\nconsole.log(kindOf({ kind: 1 }));\n` }, 'main.js'), []);
    });
});
