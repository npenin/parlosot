/**
 * The operators on two BigInts: each is a call of a static method of the `BigInt` runtime class (`bigint.tsn`), so no
 * backend needs to know the type. Next to a value only known at run time the other operand must turn out to be a BigInt
 * (`BigIntValue.expect`, a TypeError otherwise).
 */
import { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import { CallExpression } from '../../../parser/expressions/call-expression.js';
import { ConstantExpression } from '../../../parser/expressions/constant-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';
import type { LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { Located } from '../../../shared/extensions.js';
import { numberOperators } from './number.operators.js';
import { anyType, booleanType, numberType, type ClassType, type Operator, type Type } from '../../semantic/plugins/type-inference/_types.js';

export const bigintType: ClassType<LLVMIRType> = {
    kind: 'class',
    name: 'BigInt',
    superClass: undefined,
    interfaces: [],
    instanceType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    staticType: { kind: 'object', properties: new Map<PropertyKey, any>(), callSignatures: [] },
    constructors: [],
};

const isDynamic = (type: Type<any>): boolean => type.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');

/** `BigInt.method(args)` (or `owner.method(args)`), placed where `at` is */
function call(at: ExpressionLite, owner: string, method: string, args: ExpressionLite[]): ExpressionLite
{
    const loc = (at as Located & ExpressionLite).loc;
    const place = <T extends object>(node: T): T => Object.assign(node, { loc });
    return place(new CallExpression(place(new ParameterExpression(owner)) as never, place(new ConstantExpression(method)) as never, args as never, false)) as unknown as ExpressionLite;
}

/** `value` compared with 0, or negated (`!equals(..)`) */
function compared(node: ExpressionLite, operator: string): ExpressionLite
{
    const loc = (node as Located & ExpressionLite).loc;
    const zero = Object.assign(new ConstantExpression(0), { loc });
    return Object.assign(new BinaryExpression(node, operator, zero as ExpressionLite), { loc }) as unknown as ExpressionLite;
}

/** how an operator rewrites its two operands, already known to be BigInts */
type Build = (at: ExpressionLite, left: ExpressionLite, right: ExpressionLite) => ExpressionLite;

/** how the symbol is read (precedence, associativity, what may follow) is what the number operator of the same symbol says */
function syntaxOf(operator: string, type: 'infix' | 'prefix')
{
    const declared = numberOperators.find(candidate => candidate.operator === operator && candidate.type === type) as unknown as { precedence: number; associativity: 'left' | 'right'; follow?: RegExp } | undefined;
    if (!declared)
        throw new Error(`No ${type} number operator '${operator}' to take the syntax of`);
    return { precedence: declared.precedence, associativity: declared.associativity, ...(declared.follow ? { follow: declared.follow } : {}) };
}

function infix(operator: string, returnType: Type<any>, build: Build): Operator<any, ExpressionLite>[]
{
    const shared = {
        kind: 'function' as const,
        operator,
        tokenType: 'operator' as const,
        type: 'infix' as const,
        associative: false,
        commutative: false,
        distributive: false,
        ...syntaxOf(operator, 'infix'),
        parsingModes: ['expressions'],
        returnType,
        ...(returnType === bigintType ? { assignable: true } : {}),
    };
    return [
        {
            ...shared,
            parameters: [{ name: 'left', rest: false, optional: false, type: bigintType }, { name: 'right', rest: false, optional: false, type: bigintType }],
            replace: (_context: unknown, left: ExpressionLite, right: ExpressionLite) => build(left, left, right),
        } as unknown as Operator<any, ExpressionLite>,
        // one operand is an `any`: it has to be a BigInt at run time (`+` and the equalities have their own run-time forms)
        ...(operator === '+' || operator.startsWith('=') || operator.startsWith('!') ? [] : ([[anyType, bigintType], [bigintType, anyType]] as const).map(([leftType, rightType]) => ({
            ...shared,
            parameters: [{ name: 'left', rest: false, optional: false, type: leftType }, { name: 'right', rest: false, optional: false, type: rightType }],
            acceptsArguments: (types: Type<any>[]) => types.some(isDynamic) && types.some(type => type.kind === 'class' && type.name === 'BigInt'),
            replace: (_context: unknown, left: ExpressionLite, right: ExpressionLite) => build(left,
                leftType === anyType ? call(left, 'BigIntValue', 'expect', [left]) : left,
                rightType === anyType ? call(right, 'BigIntValue', 'expect', [right]) : right),
        } as unknown as Operator<any, ExpressionLite>))),
    ];
}

const arithmetic = (operator: string, method: string): Operator<any, ExpressionLite>[] =>
    infix(operator, bigintType, (at, left, right) => call(at, 'BigInt', method, [left, right]));

const relational = (operator: string): Operator<any, ExpressionLite>[] =>
    infix(operator, booleanType, (at, left, right) => compared(call(at, 'BigInt', 'compare', [left, right]), operator));

const equality = (operator: string): Operator<any, ExpressionLite>[] =>
    infix(operator, booleanType, (at, left, right) => compared(call(at, 'BigInt', 'compare', [left, right]), operator.startsWith('!') ? '!==' : '==='));

/** a BigInt against a number: compared by the integers they write (`==`, `!=`, the relations) */
function mixed(operator: string, build: Build): Operator<any, ExpressionLite>[]
{
    return ([[bigintType, numberType], [numberType, bigintType]] as const).map(([leftType, rightType]) => ({
        kind: 'function',
        operator,
        tokenType: 'operator',
        type: 'infix',
        associative: false,
        commutative: false,
        distributive: false,
        ...syntaxOf(operator, 'infix'),
        parsingModes: ['expressions'],
        parameters: [{ name: 'left', rest: false, optional: false, type: leftType }, { name: 'right', rest: false, optional: false, type: rightType }],
        returnType: booleanType,
        replace: (_context: unknown, left: ExpressionLite, right: ExpressionLite) => build(left, left, right),
    }) as unknown as Operator<any, ExpressionLite>);
}

const mixedEquality = (operator: string): Operator<any, ExpressionLite>[] =>
    mixed(operator, (at, left, right) => call(at, 'BigIntValue', operator.startsWith('!') ? 'looseNotEquals' : 'looseEquals', [left, right]));

const mixedRelation = (operator: string): Operator<any, ExpressionLite>[] =>
    mixed(operator, (at, left, right) => compared(call(at, 'BigIntValue', 'compare', [left, right]), operator));

function prefix(operator: string, returnType: Type<any>, build: (operand: ExpressionLite) => ExpressionLite): Operator<any, ExpressionLite>
{
    return {
        kind: 'function',
        operator,
        tokenType: 'operator',
        type: 'prefix',
        ...(operator === '!' ? { precedence: 90, associativity: 'right' } : syntaxOf(operator, 'prefix')),
        parsingModes: ['expressions'],
        parameters: [{ name: 'operand', rest: false, optional: false, type: bigintType }],
        returnType,
        replace: (_context: unknown, argument: ExpressionLite) =>
        {
            // (the node may still be the whole `-x`)
            const node = argument as unknown as { type?: string; operator?: string; operand?: ExpressionLite };
            return build(node.type === 'unary' && node.operator === operator ? node.operand! : argument);
        },
    } as unknown as Operator<any, ExpressionLite>;
}

/** `+` of an `any` and a BigInt: the run-time `+` (`Value.add`: a sum, a concatenation or a TypeError), like its other forms */
const dynamicSum: Operator<any, ExpressionLite>[] = ([[anyType, bigintType], [bigintType, anyType]] as const).map(([leftType, rightType]) => ({
    kind: 'function',
    operator: '+',
    tokenType: 'operator',
    type: 'infix',
    associative: false,
    commutative: false,
    distributive: false,
    ...syntaxOf('+', 'infix'),
    parsingModes: ['expressions'],
    assignable: true,
    replace: (_context: unknown, left: ExpressionLite, right: ExpressionLite) => call(left, 'BigIntValue', 'add', [left, right]),
    parameters: [{ name: 'left', rest: false, optional: false, type: leftType }, { name: 'right', rest: false, optional: false, type: rightType }],
    returnType: anyType,
    acceptsArguments: (types: Type<any>[]) => types.some(isDynamic) && types.some(type => type.kind === 'class' && type.name === 'BigInt'),
}) as unknown as Operator<any, ExpressionLite>);

export const bigintOperators: Operator<any, ExpressionLite>[] = [
    ...arithmetic('+', 'add'),
    ...dynamicSum,
    ...arithmetic('-', 'subtract'),
    ...arithmetic('*', 'multiply'),
    ...arithmetic('/', 'divide'),
    ...arithmetic('%', 'remainder'),
    ...arithmetic('**', 'power'),
    ...arithmetic('&', 'and'),
    ...arithmetic('|', 'or'),
    ...arithmetic('^', 'xor'),
    ...arithmetic('<<', 'shiftLeft'),
    ...arithmetic('>>', 'shiftRight'),
    ...relational('<'), ...relational('<='), ...relational('>'), ...relational('>='),
    ...equality('=='), ...equality('==='), ...equality('!='), ...equality('!=='),
    ...mixedEquality('=='), ...mixedEquality('!='),
    ...mixedRelation('<'), ...mixedRelation('<='), ...mixedRelation('>'), ...mixedRelation('>='),
    prefix('-', bigintType, operand => call(operand, 'BigInt', 'negate', [operand])),
    prefix('~', bigintType, operand => call(operand, 'BigInt', 'not', [operand])),
    prefix('!', booleanType, operand => call(operand, 'BigInt', 'isZero', [operand])),
];
