import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('module-level state (runtime)', () =>
{
    it('non-constant module-level initializers run before main, imported modules first', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
import { Box } from './lib';
const shared = new Box(5);
const table = { n: 3 };
export function main(): i32
{
    puts(shared.v.toString());
    puts(table.n.toString());
    puts(Box.make().v.toString());
    return 0 as i32;
}
`, {
            'lib.tsn': `export class Box
{
    v: number;
    constructor(v: number) { this.v = v; }
    static make(): Box { return defaultBox; }
}
const defaultBox = new Box(9);
`,
        });
        assert.equal(out, '5\n3\n9\n');
    });

    it('a function can use a module-level variable declared after it', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
function read(): number { return table.n; }
const table = { n: 42 };
export function main(): i32
{
    puts(read().toString());
    return 0 as i32;
}
`);
        assert.equal(out, '42\n');
    });

    it('imported constants are read from the exporting module', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
import { k, s } from './lib';
export function main(): i32
{
    puts((k + 1).toString());
    puts(s);
    return 0 as i32;
}
`, { 'lib.tsn': 'export const k: number = 5;\nexport const s: string = "hi";\n' });
        assert.strictEqual(out.trim(), '6\nhi');
    });

    it('an optional function value of an imported module: `hook?.(x)` is undefined until it is set', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
import { setLoader, load } from './lib';
export function main(): i32
{
    puts(load("a") ?? "none");
    setLoader((name: string): string | undefined => "loaded " + name);
    puts(load("b") ?? "none");
    return 0 as i32;
}
`, {
            'lib.tsn': `export type Loader = (name: string) => string | undefined;
let loader: Loader | undefined;
export function setLoader(next: Loader): void
{
    loader = next;
}
export function load(name: string): string | undefined
{
    return loader?.(name);
}
`,
        });
        assert.equal(out, 'none\nloaded b\n');
    });

    it('an unannotated exported const imported inside a cycle has the type its module stores', () =>
    {
        // `lib` is compiled while `main`'s other import, `user`, is in progress: it sees `user`'s constants before their inference
        const out = runProgram(`import { report } from './user';
export function main(): i32
{
    report();
    return 0 as i32;
}
`, {
            'user.tsn': `import { puts } from 'std:libc';
import { check } from './lib';
export const whole = 3;
export const fraction = 1.5;
export const text = 'str';
export let widened = 7;
export function report(): void { check(); }
`,
            'lib.tsn': `import { puts } from 'std:libc';
import { whole, fraction, text, widened } from './user';
export function check(): void
{
    puts("" + whole);
    puts("" + (whole * 2 + fraction));
    puts(text);
    puts("" + widened);
}
`,
        });
        assert.equal(out, '3\n7.5\nstr\n7\n');
    });
});
