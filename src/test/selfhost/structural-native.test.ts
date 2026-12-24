import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

/** one value in every place an object type can be declared; `read` is what is done with it there */
function places(declaration: string, type: string, value: string, read: string): string
{
    const at = (holder: string) => `${holder}.${read}`;
    return `${declaration}
type Shape = ${type};
interface Holder { held: Shape }
class Box { held: Shape; constructor(held: Shape) { this.held = held; } }
function parameter(p: Shape) { return ${at('p')}; }
function optional(p?: Shape) { return p ? ${at('p')} : undefined; }
function chained(p?: Shape) { return ${at('p?')}; }
function returned(): Shape { return ${value}; }
export function main(): i32
{
    console.log('parameter', parameter(${value}));
    console.log('optional', optional(${value}), optional(), chained(${value}));
    const variable: Shape = ${value};
    console.log('variable', ${at('variable')});
    let assigned: Shape | undefined;
    assigned = ${value};
    console.log('assigned', ${at('assigned')});
    console.log('return', ${at('returned()')});
    const box = new Box(${value});
    console.log('field', ${at('box.held')});
    const holder: Holder = { held: ${value} };
    console.log('property', ${at('holder.held')});
    const list: Shape[] = [${value}];
    list.push(${value});
    console.log('element', ${at('list[0]')}, ${at('list[1]')});
    return 0 as i32;
}
`;
}

const has = '{ has(name: string): boolean }';
const kinds: [string, string][] = [
    ['a Map', places('', has, `new Map<string, string>([['a', 'b']])`, `has('a')`)],
    ['a Set', places('', has, `new Set<string>(['a'])`, `has('a')`)],
    ['the size of a Map', places('', '{ readonly size: number }', `new Map<string, string>([['a', 'b']])`, 'size')],
    ['a method of an array', places('', '{ indexOf(x: number): number }', '[1, 2, 3]', 'indexOf(2)')],
    ['the length of an array', places('', '{ length: number }', '[1, 2, 3]', 'length')],
    ['a method of a string', places('', '{ indexOf(x: string): number }', `'xa'`, `indexOf('a')`)],
    ['the length of a string', places('', '{ length: number }', `'xa'`, 'length')],
    ['a class instance', places('class U { n: string; constructor(n: string) { this.n = n; } has(name: string): boolean { return name === this.n; } }', has, `new U('a')`, `has('a')`)],
    ['a generic class instance', places('class G<T> { n: T; constructor(n: T) { this.n = n; } has(name: T): boolean { return name === this.n; } }', has, `new G<string>('a')`, `has('a')`)],
    ['an object literal', places('', has, `{ has(name: string): boolean { return name === 'a'; } }`, `has('a')`)],
];

describe('a value given where an object type is declared', () =>
{
    for (const [kind, source] of kinds)
        it(`${kind}: every place reads it as Node does`, () =>
        {
            assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
        });
});
