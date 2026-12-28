import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** runs the functions of `body`, each of which returns what it is expected to print */
const run = (body: string, names: string[], entry = 'main.tsn'): string[] =>
    runProgram(`${body}\nexport function main(): i32\n{\n${names.map(name => `    console.log(${name}(3));`).join('\n')}\n    return 0 as i32;\n}\n`, {}, entry).trim().split('\n');

describe('a closure made before the declaration of a variable it uses', () =>
{
    it('uses a function or a value, with its type written or not', () =>
    {
        assert.deepEqual(run(`
function written(n: number): number { const a = (v: number): number => b(v) + 1; const b = (v: number): number => v * 2; return a(n); }
function inferred(n: number): number { const a = (v: number) => b(v) + 1; const b = (v: number) => v * 2; return a(n); }
function value(n: number): number { const a = (): number => c; const c = n; return a(); }
function text(n: number): string { const a = () => c + '!'; const c = 'x' + n; return a(); }
function chained(n: number): number { const a = () => c; const d = n * 2; const c = d + 1; return a(); }
function mutual(n: number): number
{
    let found = 0;
    const scan = (v: number): void => { if (v > 0) other(v); };
    const other = (v: number): void => { found += v; scan(v - 1); };
    scan(n);
    return found;
}`, ['written', 'inferred', 'value', 'text', 'chained', 'mutual']), ['7', '7', '3', 'x3!', '7', '6']);
    });

    it('finds the variable of the nearest block that declares it', () =>
    {
        assert.deepEqual(run(`
function inner(n: number): number { let r = 0; if (n > 1) { const a = (): number => c + n; const c = n * 2; r = a(); } return r; }
function outer(n: number): number { const a = (): number => { if (n > 0) { const g = (): number => c; return g(); } return 0; }; const c = n; return a(); }
function shadowed(n: number): number { const c = 100; let r = 0; { const a = (): number => c; const c = n; r = a(); } return r + c; }
function both(n: number): number { const a = (): number => { const b = (): number => c + d; const d = 1; return b(); }; const c = n; return a(); }
function clause(n: number): number { switch (n) { case 3: const a = (): number => c; const c = n * 2; return a(); default: return 0; } }
class K { v: number = 2; m(n: number): number { const a = (): number => c * this.v; const c = n; return a(); } }
function method(n: number): number { return new K().m(n); }
function group(n: number): number { const a = (): number => c + x; const { x, y } = { x: n, y: 2 }; let z = 1, c = y; return a() + z; }`,
        ['inner', 'outer', 'shadowed', 'both', 'clause', 'method', 'group']), ['9', '3', '103', '4', '6', '6', '6']);
    });

    it('has a variable of its own in each round of a loop, and sees what is assigned later', () =>
    {
        assert.deepEqual(run(`
function rounds(n: number): string { const kept: (() => number)[] = []; for (let i = 0; i < n; i++) { const a = (): number => c; const c = i * 10; kept.push(a); } return kept.map(k => k()).join(); }
function changed(n: number): string { const kept: (() => string)[] = []; let i = 0; while (i < n) { const a = (): string => s; let s = 'r' + i; s += '!'; kept.push(a); i++; } return kept.map(k => k()).join(); }
function assigned(n: number): number { const a = (): number => c; let c = n; c = c + 5; const before = a(); c++; return before * 100 + a(); }`,
        ['rounds', 'changed', 'assigned']), ['0,10,20', 'r0!,r1!,r2!', '809']);
    });

    it('works in async functions and generators', () =>
    {
        assert.deepEqual(run(`
async function later(n: number): Promise<number> { const a = (): number => c; await null; const c = n * 2; return a(); }
function* steps(n: number): Generator<number> { const a = (): number => c; yield 1; const c = n * 2; yield a(); }
function generated(n: number): string { let r = ''; later(n).then(v => console.log('later', v)); for (const v of steps(n)) r += v; return r; }`,
        ['generated']), ['16', 'later 6']);
    });

    it('works in owned code, whose value is destroyed once', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
owned native class Box { n: i32; constructor(n: i32) { this.n = n; } public drop(): void { puts("dropped"); } }
owned function run(n: i32): i32 { const a = (): i32 => b.n; const b = new Box(n); return a(); }
export owned function main(): i32 { if (run(3) === 3) puts("three"); return 0; }
`);
        assert.equal(out.trim(), 'dropped\nthree');
    });

    it('works in plain JavaScript', () =>
    {
        const out = runProgram(`function value(n) { const a = () => c; const c = n; return a(); }
function fn(n) { const a = v => b(v) + 1; const b = v => v * 2; return a(n); }
function parts(o) { const a = () => x + y; const { x, y } = o; return a(); }
console.log(value(3), fn(3), parts({ x: 1, y: 2 }));
const a = v => b(v) + 1;
function f(v) { return b(v) + 2; }
const b = v => v * 2;
console.log(a(3), f(3));
`, {}, 'main.js');
        assert.equal(out.trim(), '3 7 3\n7 8');
    });
});
