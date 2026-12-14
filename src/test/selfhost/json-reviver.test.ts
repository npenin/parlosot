import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** the same program in Node and natively: what it prints */
function inNode(body: string): string
{
    const lines: string[] = [];
    new Function('console', body.replaceAll(': string[]', ''))({ log: (...values: unknown[]) => lines.push(values.join(' ')) });
    return lines.join('\n');
}

function native(body: string): string
{
    return runProgram(`export function main(): i32
{
${body}
    return 0 as i32;
}
`).trim();
}

describe('JSON reviver and replacer, natively', () =>
{
    it('stringify calls the replacer for the value, then for each member', () =>
    {
        const body = `
    const seen: string[] = [];
    const text = JSON.stringify({ a: 1, b: [2, 3], c: { d: 'x', e: true } }, (key, value) =>
    {
        seen.push(key);
        if (key === 'e')
            return undefined;
        return key === 'd' ? 'y' : value;
    });
    console.log(text);
    console.log(seen.join(','));
    console.log(JSON.stringify([1, 2], null, 1));`;
        assert.equal(native(body), inNode(body));
    });

    it('parse gives every value to the reviver, members first', () =>
    {
        const body = `
    const seen: string[] = [];
    const value = JSON.parse('{"a":1,"b":[2,3],"c":{"d":"x","e":true}}', (key, value) =>
    {
        seen.push(key);
        if (key === 'e')
            return undefined;
        return key === 'd' ? 'y' : value;
    });
    console.log(JSON.stringify(value));
    console.log(seen.join(','));`;
        assert.equal(native(body), inNode(body));
    });

    it('writes and reads back what JSON has no notation for, as the module cache does', () =>
    {
        const out = runProgram(`function encode(_key: string, value: unknown): unknown
{
    if (value instanceof Map)
        return { taggedMap: [...value] };
    return value;
}
function decode(_key: string, value: unknown): unknown
{
    if (value && typeof value === 'object' && !Array.isArray(value))
    {
        const tagged = value as { taggedMap?: [string, number][] };
        if (Array.isArray(tagged.taggedMap))
            return new Map(tagged.taggedMap);
    }
    return value;
}
export function main(): i32
{
    const text = JSON.stringify({ m: new Map<string, number>([['a', 1], ['b', 2]]) }, encode);
    console.log(text);
    const back = JSON.parse(text, decode) as { m: Map<string, number> };
    console.log(back.m.size, back.m.get('b'));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '{"m":{"taggedMap":[["a",1],["b",2]]}}\n2 2');
    });
});

describe('Array.isArray of a typed array that may be absent, natively', () =>
{
    it('is false when it is absent', () =>
    {
        const out = runProgram(`export function main(): i32
{
    const none: { list?: string[] } = {};
    const some: { list?: string[] } = { list: [] };
    console.log(Array.isArray(none.list), Array.isArray(some.list));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'false true');
    });
});
