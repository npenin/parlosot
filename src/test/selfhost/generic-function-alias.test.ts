import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a parameter typed by a generic alias of a function type', () =>
{
    it('can be called', () =>
    {
        assert.equal(runProgram(`
interface Box<K> { value: K; }
type Same<Kind> = (a: Kind, b: Kind) => boolean;
type SameBox<Kind> = (a: Box<Kind>, b: Box<Kind>) => boolean;
function both<Kind>(a: Kind, b: Kind, same: Same<Kind>): boolean { return same(a, b) && same(b, a); }
function boxes<Kind>(a: Box<Kind>, b: Box<Kind>, same: SameBox<Kind>): boolean { return same(a, b); }
export function main(): i32
{
    const one: Box<string> = { value: 'x' };
    const other: Box<string> = { value: 'y' };
    console.log(both<string>('a', 'a', (x: string, y: string) => x === y), both<string>('a', 'b', (x: string, y: string) => x === y));
    console.log(boxes(one, one, (x: Box<string>, y: Box<string>) => x.value === y.value), boxes(one, other, (x: Box<string>, y: Box<string>) => x.value === y.value));
    return 0 as i32;
}`), 'true false\ntrue false\n');
    });
});
