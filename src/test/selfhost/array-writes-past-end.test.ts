/**
 * `array[index] = value` with an index past the end makes the array longer; a negative or a huge index throws.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/array-writes-past-end.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runJavaScript } from './run-javascript.js';
import { runProgram } from './run-program.js';

describe('a write past the end of a typed array, in .js', () =>
{
    it('makes the array longer, the elements in between being undefined', () =>
        assert.deepStrictEqual(runJavaScript(`
    const a = [1]; a[1] = 2; a[4] = 5; console.log(a.length, a[1], a[2] === undefined, a[4]);
    const e = []; for (let i = 0; i < 100; i++) e[i] = i * 2; console.log(e.length, e[99]);
    const g = [[1]]; g[1] = [2, 3]; g[0][2] = 9; console.log(g.length, g[0].length, g[0][2]);
    let n = 2; const c = [1]; c[n++] = 7; console.log(n, c.length, c[5] = 3, c.length);`), [
            '5 2 true 5',
            '100 198',
            '2 3 9',
            '3 3 3 6',
        ]));

    it('by a compound assignment, ++ and a pattern', () =>
        assert.deepStrictEqual(runJavaScript(`
    const b = [1]; b[3] += 1; console.log(b.length, b[3]); const d = [1]; d[2]++; console.log(d.length, d[2]);
    const q = [1]; [q[3], q[1]] = [5, 6]; console.log(q.length, q[1], q[3]); const w = [1]; w[2] ??= 8; console.log(w.length, w[2]);
    const h = [1, 2]; [h[0], h[1]] = [h[1], h[0]]; h[1] += 5; h[0]++; console.log(h.join());`), [
            '4 NaN',
            '3 NaN',
            '4 6 5',
            '3 8',
            '3,6',
        ]));

    it('throws a RangeError at a negative or a huge index, and leaves the array as it was', () =>
        assert.deepStrictEqual(runJavaScript(`
    function t(f) { try { f(); return 'none'; } catch (e) { return e instanceof RangeError ? e.message : 'other'; } }
    const a = [1]; let i = 0; i--;
    console.log(t(() => { a[-1] = 2; })); console.log(t(() => { a[i] = 2; }));
    console.log(t(() => { a[268435456] = 2; })); console.log(t(() => { a[4000000000] = 2; })); console.log(t(() => { a[1e20] = 2; }));
    console.log(a.length, a[0]);`), [
            'Writing to a negative index of an array is not supported yet',
            'Writing to a negative index of an array is not supported yet',
            'An array of more than 268435456 elements is not supported yet',
            'An array of more than 268435456 elements is not supported yet',
            'An array of more than 268435456 elements is not supported yet',
            '1 1',
        ]));
});

describe('a write that would leave a gap where elements cannot be undefined', () =>
{
    const gap = 'This array cannot have a gap: its elements cannot be undefined';

    it('throws a TypeError and leaves the array as it was; the next index still grows it', () =>
    {
        assert.deepStrictEqual(runJavaScript(`
    function t(f) { try { f(); return 'none'; } catch (e) { return e instanceof TypeError ? e.message : 'other'; } }
    const b = [true]; console.log(t(() => { b[3] = true; })); console.log(b.length); b[b.length] = false; b[2] = true; console.log(b.join());
    console.log(t(() => { [b[9]] = [true]; }), b.length);`), [gap, '1', 'true,false,true', `${gap} 3`]);
        assert.strictEqual(runProgram(`
export function main(): i32
{
    const b: boolean[] = [];
    try { b[1] = true; } catch (e) { console.log(e instanceof TypeError, (e as Error).message, b.length); }
    b[0] = true; console.log(b.length, b[0]);
    const u: (boolean | undefined)[] = []; u[1] = true; console.log(u.length, u[0] === undefined, u[1]);
    return 0 as i32;
}
`), `true ${gap} 0\n1 true\n2 true true\n`);
    });
});

describe('a write past the end of an array of structs', () =>
{
    it('grows it at its length and throws a TypeError further on', () =>
    {
        assert.strictEqual(runProgram(`
struct Point { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }
export function main(): i32
{
    const points: Point[] = [new Point(1, 2)];
    points[1] = new Point(3, 4);
    try { points[3] = new Point(5, 6); } catch (e) { console.log(e instanceof TypeError, (e as Error).message); }
    console.log(points.length, points[0].x, points[1].y);
    return 0 as i32;
}
`), 'true This array cannot have a gap: its elements cannot be undefined\n2 1 4\n');
    });
});

describe('a write past the end of an array, in .tsn', () =>
{
    it('makes the array longer, whatever its elements and the type of the index', () =>
    {
        assert.strictEqual(runProgram(`
class Point { x: number; constructor(x: number) { this.x = x; } }
export function main(): i32
{
    const o: Point[] = []; o[1] = new Point(4); console.log(o.length, o[1].x, o[0] === undefined);
    const s: string[] = ["a"]; s[2] = "c"; console.log(s.length, s[2], s[1] === undefined);
    const n: (number | undefined)[] = [1]; n[2] = 3; console.log(n.length, n[1] === undefined, n[2]);
    const u: any[] = []; u[2] = "k"; console.log(u.length, u[0], u[2]);
    const f: ((x: number) => number)[] = []; f[1] = (x: number) => x + 1; console.log(f.length, f[1](2));
    const at: i32 = 3 as i32; const w: number[] = [0]; w[at] = 9; console.log(w.length, w[3]);
    const byte: u8 = 200 as u8; w[byte] = 7; console.log(w.length, w[200]);
    try { w[-1] = 1; } catch (e) { console.log((e as Error).message); }
    return 0 as i32;
}
`), '2 4 true\n3 c true\n3 true 3\n3 undefined k\n2 3\n4 9\n201 7\nWriting to a negative index of an array is not supported yet\n');
    });

    it('makes an owning array longer, which destroys each element once', () =>
    {
        assert.strictEqual(runProgram(`
import { puts } from 'std:libc';
owned native class Item { n: i32; constructor(n: i32) { this.n = n; } public drop(): void { puts("drop " + this.n); } }
owned function demo(): void
{
    let items: Item[] = [new Item(1 as i32)];
    items[2] = new Item(3 as i32);
    puts("made");
    items[2] = new Item(4 as i32);
}
owned function main(): i32 { demo(); return 0 as i32; }
`), 'made\ndrop 3\ndrop 1\ndrop 4\n');
    });
});
