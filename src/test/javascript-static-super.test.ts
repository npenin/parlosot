import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('`super` in a static member, JavaScript backend', () =>
{
    it('is printed as it is written', () =>
    {
        const root = fileURLToPath(new URL('../..', import.meta.url));
        const directory = mkdtempSync(join(root, '.javascript-static-super-'));
        try
        {
            const output = join(directory, 'main.mjs');
            writeFileSync(join(directory, 'main.tsn'), `
export class A { static x: number = 4; static m(a: number): number { return a; } m(): number { return 1; } }
export class B extends A {
    static m(a: number): number { const f = () => super.m(a) + super.x; return f(); }
    m(): number { return super.m() + 1; }
}
console.log(B.m(3), new B().m());
`);
            const build = spawnSync(process.execPath, [join(root, 'dist/cli.js'), join(directory, 'main.tsn'), '-t', 'compiler/javascript', '-o', output, '-c', join(root, 'compiler.config.json')], { cwd: directory, encoding: 'utf8' });
            assert.equal(build.status, 0, build.stdout + build.stderr);
            assert.equal(spawnSync(process.execPath, [output], { encoding: 'utf8' }).stdout, '7 2\n');
        }
        finally
        {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});
