import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a generic alias of a union', () =>
{
    it('gives the members of the constraints of the parameters it is applied to', () =>
    {
        assert.equal(runProgram(`
interface Loc { line: number; }
interface Expr { loc?: Loc; type: string; }
interface Stat { loc?: Loc; statementKind: string; }
type Parsed<A extends Expr, B extends Stat> = B | A | undefined;
interface Result<TOutput> { success: boolean; output?: TOutput | undefined; }
function wrap<E extends Expr, S extends Stat>(node: Parsed<E, S>): Result<Parsed<E, S>> { return { success: true, output: node }; }
function lineOf<E extends Expr, S extends Stat>(node: Parsed<E, S>): number
{
    const wrapped = wrap(node);
    if (!wrapped.success || !wrapped.output)
        return -1;
    if (!('statementKind' in wrapped.output))
        return wrapped.output.loc!.line;
    return 100;
}
export function main(): i32
{
    const expression: Expr = { loc: { line: 7 }, type: 'x' };
    const statement: Stat = { statementKind: 's' };
    console.log(lineOf<Expr, Stat>(expression), lineOf<Expr, Stat>(statement), lineOf<Expr, Stat>(undefined));
    return 0 as i32;
}`), '7 100 -1\n');
    });

    it('used without arguments has the defaults of its parameters', () =>
    {
        assert.equal(runProgram(`
interface Num { type: string; n: number; }
interface Text { type: string; text: string; }
interface Block { size: number; }
type Output = Num | Text | Block;
interface Result<TOutput> { success: boolean; output?: TOutput | undefined; }
type Emitted<TOutput = Output> = Result<TOutput>;
function isValue(value: Output | undefined): value is Num | Text { return value !== undefined && 'type' in value; }
function kind(result: Emitted): string
{
    const value = result.success ? result.output : undefined;
    if (!value || !isValue(value))
        return 'none';
    if (value.type === 'num')
        return 'number';
    return value.type;
}
export function main(): i32
{
    const num: Num = { type: 'num', n: 1 };
    const text: Text = { type: 'text', text: 't' };
    const block: Block = { size: 3 };
    console.log(kind({ success: true, output: num }), kind({ success: true, output: text }), kind({ success: true, output: block }), kind({ success: false }));
    return 0 as i32;
}`), 'number text none none\n');
    });
});
