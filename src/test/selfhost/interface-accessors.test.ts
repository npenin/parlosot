import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const source = `
interface Expr { get type(): string; }
interface Stmt { statementKind: string }
interface Named { get name(): string; set name(value: string); }
interface Written { set level(value: number); }
type Shape = { kind: 'predicate'; type: number } | { kind: 'primitive'; name: string };
class Holder implements Named
{
    private held = 'h';
    get name(): string { return this.held; }
    set name(value: string) { this.held = value + '!'; }
}
function typed(e: Expr | Stmt): string { return 'type' in e ? 'type ' + e.type.length : 'statement ' + e.statementKind; }
function called(e: Expr | Stmt | Shape): boolean { return 'type' in e && e.type === 'call'; }
function rename(n: Named): string { n.name = n.name + 'x'; return n.name; }
function levelled(o: Written | Stmt): boolean { return 'level' in o; }
export function main(): number
{
    const call = 'ca' + 'll';
    console.log(typed({ type: call }), typed({ statementKind: 'if' }));
    console.log(called({ type: call }), called({ type: 'other' }), called({ statementKind: 'if' }), called({ kind: 'primitive', name: 'n' }));
    console.log(rename({ name: 'plain' }), rename(new Holder()));
    console.log(levelled({ level: 1 }), levelled({ statementKind: 'if' }));
    return 0;
}
`;

describe('a getter or a setter declared in an interface', () =>
{
    it('is a property of it, as in Node', () =>
    {
        assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
    });
});
