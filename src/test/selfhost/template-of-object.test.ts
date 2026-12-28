/**
 * An object in a template gives its text, whatever its type is called.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/template-of-object.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

describe('a template with an object', () =>
{
    it('holds its text', () => assert.strictEqual(runProgram(`
interface Point { x: number }
class Plain { k = 1; }
class Named { toString(): string { return 'named'; } }
function ofPoint(point: Point): string { return \`<\${point}>\`; }
function ofPlain(plain: Plain): string { return '' + \`\${plain}\`; }
function ofNamed(named: Named): string { return \`<\${named}>\`; }
function ofAny<T>(value: T): string { return \`<\${value}>\`; }
export function main(): i32
{
    console.log(ofPoint({ x: 1 }), ofPlain(new Plain()), ofNamed(new Named()), ofAny(5), ofAny('t'));
    return 0 as i32;
}
`).trimEnd(), '<[object Object]> [object Object] <named> <5> <t>'));
});
