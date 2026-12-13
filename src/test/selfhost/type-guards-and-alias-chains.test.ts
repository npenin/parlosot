import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

// Found self-compiling `call-emit.ts`: `walker.emit(..)` was typed `PipelineRunResult<TOutput>` with `TOutput` left open (an alias whose
// body is another alias applied to arguments, across modules), and `if (!isValue(emitted.output)) return ..` did not narrow (a call of a
// function returning `x is T` gave no fact).
describe('type guards and alias chains', () =>
{
    it('a call of a function returning `x is T` narrows its argument (if, guard clause, else, imported)', () =>
    {
        const out = runProgram(`
import { isA, type AB } from './guards.js';
function positive(out: AB): number
{
    if (isA(out))
        return out.value;
    return out.name.length;
}
function guarded(out: AB | undefined): number
{
    if (!isA(out))
        return 0;
    return Number(out.value) + 1;
}
export function main(): i32
{
    console.log(positive({ kind: 'a', value: 4 }), positive({ kind: 'b', name: 'abc' }), guarded({ kind: 'a', value: 4 }), guarded(undefined));
    return 0 as i32;
}
`, {
            'guards.tsn': `
export interface A { kind: 'a'; value: number }
export interface B { kind: 'b'; name: string }
export type AB = A | B;
export function isA(x: AB | undefined): x is A { return x?.kind === 'a'; }
`,
        });
        assert.strictEqual(out.trim(), '4 3 5 0');
    });

    it('a guard on an `unknown` leaves it a boxed value (a class instance is not read as a plain object)', () =>
    {
        const out = runProgram(`
type Node = Record<string, unknown>;
const isObject = (value: unknown): value is Node => typeof value === 'object' && value !== null;
class Point { x: number = 3; y: number = 4; }
function describe(value: unknown): string
{
    if (!isObject(value))
        return 'not an object';
    return String(value['x']) + ',' + String(value['y']);
}
export function main(): i32
{
    console.log(describe(new Point()), describe({ x: 1, y: 2 }), describe(5));
    return 0 as i32;
}
`);
        assert.strictEqual(out.trim(), '3,4 1,2 not an object');
    });

    it('an alias of an alias keeps its arguments across modules, and a mapped key keeps its prefix', () =>
    {
        const out = runProgram(`
import type { LEmit } from './emit.js';
const walker: LEmit = {
    can_emit: (n: number): boolean => n > 0,
    emit: (n: number) => ({ ok: true, output: 'emitted ' + n }),
};
export function main(): i32
{
    const result = walker.emit(2);
    console.log(result.output!.length, walker.can_emit(1));
    return 0 as i32;
}
`, {
            'support.tsn': `
export interface Result<TOutput = unknown> { output?: TOutput; ok: boolean }
export type Walk<TPhase extends string, TAnyOutput = unknown, TOutput extends TAnyOutput = TAnyOutput> = (n: number) => Result<TOutput>;
export type Support<TPhase extends string, TAnyOutput = unknown, TOutput extends TAnyOutput = TAnyOutput> =
    { [key in \`can_\${TPhase}\`]: (n: number) => boolean } & { [key in \`\${TPhase}\`]: Walk<TPhase, TAnyOutput, TOutput> } & { precedence?: number };
`,
            'emit.tsn': `
import type { Support } from './support.js';
export type Emit<TOutput, TInput = number> = Support<'emit', TOutput, TOutput>;
export type LEmit<TOutput = number> = Emit<string, TOutput>;
`,
        });
        assert.strictEqual(out.trim(), '9 true');
    });
});
