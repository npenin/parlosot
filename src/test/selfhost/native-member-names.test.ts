/**
 * What `any` / `unknown` reads on an instance of a native class: `undefined` for a member the class does not have, as in Node, and a `TypeError`
 * for one it has, as nothing can read it there (native-names.tsn). Never a wrong value.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const classes = `
native class Base { inherited: string; constructor() { this.inherited = "i"; } above(): number { return 1; } }
native class Token extends Base
{
    value: string;
    length: number;
    private hidden: number;
    static made: number = 0;
    constructor(value: string, public given: number) { super(); this.value = value; this.length = 1; this.hidden = 2; }
    go(): number { return this.hidden; }
    get size(): number { return 1; }
    set width(w: number) { this.length = w; }
    static make(): number { return 1; }
}
native class Box<T> { item: T; constructor(item: T) { this.item = item; } }
struct Point { x: number; y: number; }
interface Loose
{
    absent?: string; value?: string; length?: number; hidden?: number; inherited?: string; given?: number; size?: number; width?: number;
    made?: number; make?: unknown; go?: unknown; above?: unknown; item?: number; x?: number; __get_size?: unknown;
}
function attempt(name: string, run: () => unknown): void
{
    try { console.log(name, run()); }
    catch (e) { console.log(name, e instanceof TypeError ? (e as Error).message.includes("'" + name + "'") : 'other'); }
}
`;
const present = ['value', 'length', 'hidden', 'inherited', 'given', 'size', 'width', 'go', 'above'];
const absent = ['absent', 'made', 'make', 'item', '__get_size'];

/** each name read on \`t\`, an \`unknown\` holding a Token, by \`read\` */
const reads = (read: (name: string) => string): string => runProgram(`${classes}
export function main(): i32
{
    const t: unknown = new Token("x", 5);
    const loose = t as Loose;
    const a: any = t;
    ${[...present, ...absent].map(name => `attempt('${name}', () => ${read(name)});`).join('\n    ')}
    return 0 as i32;
}
`).trim();
const expected = (there: string, missing: string): string => [...present.map(name => `${name} ${there}`), ...absent.map(name => `${name} ${missing}`)].join('\n');

describe('a member of a native object held as `any`', () =>
{
    it('read through an object type', () => assert.strictEqual(reads(name => `loose.${name}`), expected('true', 'undefined')));
    it('read through `any`', () => assert.strictEqual(reads(name => `a.${name}`), expected('true', 'undefined')));
    it('read with `?.`', () => assert.strictEqual(reads(name => `loose?.${name}`), expected('true', 'undefined')));
    it('read by a computed name', () => assert.strictEqual(reads(name => `a['${name.slice(0, 1)}' + '${name.slice(1)}']`), expected('true', 'undefined')));
    it('tested with `in`', () => assert.strictEqual(reads(name => `'${name}' in a`), expected('true', 'false')));
    it('tested with `in` on an object type', () => assert.strictEqual(reads(name => `'${name}' in loose`), expected('true', 'false')));

    it('is known for a generic class, a struct, and an object kept in a field or an array', () =>
    {
        const out = runProgram(`${classes}
class Keeper { token: Token; constructor(token: Token) { this.token = token; } }
export function main(): i32
{
    const point: Point = { x: 1, y: 2 };
    const box: any = new Box<number>(1), pointed: any = point, keeper: any = new Keeper(new Token("x", 5));
    const list: any[] = [new Token("x", 5)];
    attempt('item', () => box.item);
    attempt('value', () => box.value);
    attempt('x', () => pointed.x);
    attempt('value', () => pointed.value);
    attempt('value', () => keeper.token.value);
    attempt('absent', () => keeper.token.absent);
    attempt('value', () => list[0].value);
    attempt('absent', () => (list[0] as Loose).absent);
    return 0 as i32;
}
`).trim();
        assert.strictEqual(out, 'item true\nvalue undefined\nx true\nvalue undefined\nvalue true\nabsent undefined\nvalue true\nabsent undefined');
    });

    it('stays the same object: equal to itself, printed and tested as before', () =>
    {
        const out = runProgram(`${classes}
export function main(): i32
{
    const token = new Token("x", 5);
    const a: any = token;
    const back = a as Token;
    console.log(a === a, typeof a, back.value, back.go(), back === token, !!a);
    return 0 as i32;
}
`).trim();
        assert.strictEqual(out, 'true object x 2 true true');
    });
});
