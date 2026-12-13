import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const point = `
import { puts, printf } from 'std:libc';
struct Point
{
    x: number;
    y: number;
    constructor(x: number, y: number) { this.x = x; this.y = y; }
    sum(): number { return this.x + this.y; }
    moveBy(dx: number): void { this.x = this.x + dx; }
}
`;

describe('value types (struct)', () =>
{
    it('a struct is built, its fields read and its methods called', () =>
    {
        const out = runProgram(point + `
export function main(): i32
{
    const p = new Point(1, 2);
    if (p.x === 1 && p.y === 2 && p.sum() === 3) puts('built');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'built');
    });

    it('assignment copies: changing the copy leaves the original as it was', () =>
    {
        const out = runProgram(point + `
export function main(): i32
{
    let a = new Point(1, 2);
    let b = a;
    b.x = 10;
    a.moveBy(5);
    if (a.x === 6 && b.x === 10 && a.y === 2 && b.y === 2) puts('copied');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'copied');
    });

    it('a struct is passed and returned by value', () =>
    {
        const out = runProgram(point + `
function shifted(p: Point, dx: number): Point
{
    p.moveBy(dx);
    return p;
}
export function main(): i32
{
    const a = new Point(1, 2);
    const b = shifted(a, 3);
    if (a.x === 1 && b.x === 4 && b.sum() === 6) puts('by value');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'by value');
    });

    it('a struct field of an object, and a struct holding a reference', () =>
    {
        const out = runProgram(point + `
struct Named
{
    name: string;
    at: Point;
    constructor(name: string, at: Point) { this.name = name; this.at = at; }
}
class Holder
{
    where: Point;
    constructor() { this.where = new Point(7, 8); }
}
export function main(): i32
{
    const h = new Holder();
    let p = h.where;
    p.x = 0;
    if (h.where.x === 7) puts('field copied out');
    const n = new Named('home', new Point(3, 4));
    if (n.name === 'home' && n.at.y === 4) puts('nested');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'field copied out\nnested');
    });

    it('a struct held as any or in an array is a boxed copy; a struct field of a native object is written in place', () =>
    {
        const out = runProgram(point + `
native class Frame
{
    at: Point;
    constructor() { this.at = new Point(5, 6); }
}
export function main(): i32
{
    const p = new Point(1, 2);
    const v: any = p;
    let q = v as Point;
    q.x = 9;
    if (q.x === 9 && p.x === 1) puts('boxed copy');
    const list: Point[] = [p, new Point(3, 4)];
    let second = list[1];
    second.y = 40;
    if (list[1].y === 4 && list[0].x === 1) puts('array of copies');
    const f = new Frame();
    f.at.x = 50;
    if (f.at.x === 50 && f.at.y === 6) puts('field in place');
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), 'boxed copy\narray of copies\nfield in place');
    });
});
