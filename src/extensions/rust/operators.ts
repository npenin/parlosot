/**
 * The operators of Rust, as data for the generic operator registry. `rule` is how the checker types the operands;
 * `mir` is the operation the MIR builder writes.
 */
import type { Operator } from '../../compiler/semantic/plugins/type-inference/_types.js';

export type MirBinary = 'Add' | 'Sub' | 'Mul' | 'Div' | 'Rem' | 'BitAnd' | 'BitOr' | 'BitXor' | 'Shl' | 'Shr' | 'Eq' | 'Ne' | 'Lt' | 'Le' | 'Gt' | 'Ge';

export interface RustOperatorData
{
    rule: 'arithmetic' | 'bitwise' | 'shift' | 'comparison' | 'logical' | 'assignment' | 'cast' | 'negation' | 'not';
    mir?: MirBinary | 'And' | 'Or';
    /** `+=`: the rule's result is assigned to the left operand */
    assigns?: boolean;
}

export type RustOperator = Operator<any> & { rust: RustOperatorData };

const unknown = { kind: 'primitive', name: 'unknown' } as const;

function infix(operator: string, precedence: number, rust: RustOperatorData): RustOperator
{
    return {
        kind: 'function', operator, type: 'infix', precedence,
        associativity: rust.assigns || rust.rule === 'assignment' ? 'right' : 'left',
        parameters: [{ name: 'left', type: unknown }, { name: 'right', type: unknown, ...(rust.rule === 'cast' ? { parsingMode: 'type' } : {}) }],
        returnType: unknown, parsingModes: ['expressions'], tokenType: 'operator', rust,
    } as RustOperator;
}

function prefix(operator: string, precedence: number, rust: RustOperatorData): RustOperator
{
    return {
        kind: 'function', operator, type: 'prefix', precedence, associativity: 'right',
        parameters: [{ name: 'operand', type: unknown }], returnType: unknown, parsingModes: ['expressions'], tokenType: 'operator', rust,
    } as RustOperator;
}

/** an operator and its compound assignment (`+` and `+=`) */
const assignable = (operator: string, precedence: number, rust: RustOperatorData) =>
    [infix(operator, precedence, rust), infix(`${operator}=`, assignmentPrecedence, { ...rust, assigns: true })];

const assignmentPrecedence = 2;

export const rustOperators: RustOperator[] = [
    infix('=', assignmentPrecedence, { rule: 'assignment' }),
    infix('||', 10, { rule: 'logical', mir: 'Or' }),
    infix('&&', 15, { rule: 'logical', mir: 'And' }),
    infix('==', 20, { rule: 'comparison', mir: 'Eq' }),
    infix('!=', 20, { rule: 'comparison', mir: 'Ne' }),
    infix('<', 20, { rule: 'comparison', mir: 'Lt' }),
    infix('<=', 20, { rule: 'comparison', mir: 'Le' }),
    infix('>', 20, { rule: 'comparison', mir: 'Gt' }),
    infix('>=', 20, { rule: 'comparison', mir: 'Ge' }),
    ...assignable('|', 25, { rule: 'bitwise', mir: 'BitOr' }),
    ...assignable('^', 30, { rule: 'bitwise', mir: 'BitXor' }),
    ...assignable('&', 35, { rule: 'bitwise', mir: 'BitAnd' }),
    ...assignable('<<', 40, { rule: 'shift', mir: 'Shl' }),
    ...assignable('>>', 40, { rule: 'shift', mir: 'Shr' }),
    ...assignable('+', 45, { rule: 'arithmetic', mir: 'Add' }),
    ...assignable('-', 45, { rule: 'arithmetic', mir: 'Sub' }),
    ...assignable('*', 50, { rule: 'arithmetic', mir: 'Mul' }),
    ...assignable('/', 50, { rule: 'arithmetic', mir: 'Div' }),
    ...assignable('%', 50, { rule: 'arithmetic', mir: 'Rem' }),
    infix('as', 60, { rule: 'cast' }),
    prefix('-', 70, { rule: 'negation' }),
    prefix('!', 70, { rule: 'not' }),
];
