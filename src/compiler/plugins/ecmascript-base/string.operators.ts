import type { TypeInferenceContext } from '../../semantic/plugins/type-inference.js';
import { arrayLayoutOf, resolveTypeReference } from '../../semantic/plugins/type-inference/_implicit-casts.js';
import { stringifyNumberOperand } from '../operator-types/concatenation.js';
import { ECMAScriptStringMarker, ecmascriptStringType } from './string-type.js';
export { ECMAScriptStringMarker, ecmascriptStringType };
import { emitAdd } from '../operator-emit/scalar.js';
import type { LLVMIRType } from "../../../llvm-adapter/llvm-ir-ast.js";
import { discriminantNarrow } from '../../semantic/plugins/type-inference/_narrowing.js';
import type { ExpressionLite } from "../../../parser/expressions/expression.js";
import { CallExpression, ConstantExpression, ExpressionType } from "../../../parser/expressions/index.js";
import { BinaryExpression } from "../../../parser/expressions/binary-expression.js";
import { TernaryExpression } from "../../../parser/expressions/ternary-expression.js";
import { TernaryOperator } from "../../../parser/expressions/ternary-operator.js";
import { ArrayClassType, StringClassType, type Type, type ClassType, type FunctionType, type Operator } from "../../semantic/plugins/type-inference/_types.js";
import type { LLVMCodeGenContext } from "../../llvm/codeGenContext.js";
import { constantStringOf } from "../../llvm/plugins/parser/member-emit.js";
import { emitCStringLiteral, emitECMAScriptStringToCString } from "../../llvm/plugins/operators/ecmascript-string-cstring.js";
ecmascriptStringType.staticType.properties.set('concat', {
    optional: false,
    readonly: true,
    type: {
        kind: 'function',
        parameters: [{
            name: 'others',
            optional: false,
            rest: true,
            type: {
                kind: 'typeRef',
                name: 'Array<ECMAScriptString>',
                base: ArrayClassType,
                typeArgs: [ecmascriptStringType],
            },
        }],
        returnType: ecmascriptStringType,
    },
});

ecmascriptStringType.staticType.properties.set('compare', {
    optional: false,
    readonly: true,
    type: {
        kind: 'function',
        parameters: [
            { name: 'left', optional: false, rest: false, type: ecmascriptStringType },
            { name: 'right', optional: false, rest: false, type: ecmascriptStringType },
        ],
        returnType: { kind: 'primitive', name: 'number' },
    },
});

for (const name of ['equals', 'notEquals', 'lessThan', 'greaterThan', 'lessOrEqual', 'greaterOrEqual'])
    ecmascriptStringType.staticType.properties.set(name, {
        optional: false,
        readonly: true,
        type: {
            kind: 'function',
            parameters: [
                { name: 'left', optional: false, rest: false, type: ecmascriptStringType },
                { name: 'right', optional: false, rest: false, type: ecmascriptStringType },
            ],
            returnType: { kind: 'primitive', name: 'boolean' },
        },
    });

function emitStringToCString(context: unknown, value: unknown, options: unknown, expression?: unknown)
{
    // a literal is a constant of the program (NUL-terminated, in the read-only data), not a copy made at run time
    const text = constantStringOf(expression, context as LLVMCodeGenContext);
    if (text !== undefined)
        return emitCStringLiteral(context as LLVMCodeGenContext, text);
    const isVariableReference = typeof options === 'object'
        && options !== null
        && 'isVariableReference' in options
        && options.isVariableReference === true;
    return emitECMAScriptStringToCString(value, context as LLVMCodeGenContext, isVariableReference);
}

const binaryStringFunction = {
    kind: 'function',
    parameters: [
        { name: 'left', rest: false, optional: false, type: { kind: 'primitive', name: 'string' } },
        { name: 'right', rest: false, optional: false, type: { kind: 'primitive', name: 'any' } },
    ],
    returnType: { kind: 'primitive', name: 'string' }
} satisfies FunctionType<LLVMIRType>;

/** a union member that is text, or may be absent (typed so: natively, an untyped list would go through the runtime's dynamic members) */
function isTextualMember(member: Type<any>): boolean
{
    if (member.kind === 'primitive')
        return member.name === 'string' || member.name === 'undefined' || member.name === 'any' || member.name === 'unknown';
    if (member.kind === 'class')
        return member.name === 'String';
    if (member.kind === 'typeRef')
        return !member.base;
    if (member.kind === 'literal')
        return member.parent.kind === 'primitive' && member.parent.name === 'string';
    return member.kind === 'typeParam';
}

/** is a value of this type text already (what `"x" + value` needs no conversion for)? */
function isTextual(plain: Type<any>): boolean
{
    if (plain.kind === 'primitive')
        return plain.name === 'any' || plain.name === 'unknown' || plain.name === 'string';
    if (plain.kind === 'typeParam')
        return true;
    if (plain.kind === 'typeRef')
        return !plain.base || plain.name === 'string' || plain.name === 'String';
    if (plain.kind === 'class')
        return plain.name === 'String';
    if (plain.kind === 'union')
    {
        const members: Type<any>[] = plain.members;
        for (let i = 0; i < members.length; i++)
            if (!isTextualMember(members[i]!))
                return false;
        return true;
    }
    if (plain.kind === 'enum')
    {
        const values: (string | number)[] = [...plain.members.values()];
        for (let i = 0; i < values.length; i++)
            if (typeof values[i] !== 'string')
                return false;
        return true;
    }
    return false;
}

/** what a name written as a type (`o: Point`) stands for when it is a class or an object, which is no text; `type` itself otherwise (a type parameter has a name too) */
function namedObject(type: Type<any> | undefined, context: unknown): Type<any> | undefined
{
    const named = type?.kind === 'typeRef' && !type.base ? resolveTypeReference(type, context as TypeInferenceContext<any>) : undefined;
    return named?.kind === 'object' || named?.kind === 'class' ? named : type;
}

/** typed `any` / `unknown` */
function isDynamicOperand(type: Type<any> | undefined): boolean
{
    return type?.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');
}

const stringEquality = (operator: string, runtimeMethod: 'equals' | 'notEquals', leftType: Type<any>, rightType: Type<any>): Operator<any, ExpressionLite> => ({
    kind: 'function',
    operator,
    tokenType: 'operator',
    type: 'infix',
    associative: false,
    commutative: false,
    distributive: false,
    precedence: 45,
    associativity: 'left',
    parsingModes: ['expressions'],
    parameters: [
        { name: 'left', rest: false, optional: false, type: leftType },
        { name: 'right', rest: false, optional: false, type: rightType },
    ],
    returnType: { kind: 'primitive', name: 'boolean' },
    // `x.kind === 'lit'` narrows a discriminated union `x`
    narrow: (l, r, lk, rk, lookup, resolve) => discriminantNarrow(operator.startsWith('!'), l, r, lk, rk, lookup, resolve),
    replace(context, left: ExpressionLite, right: ExpressionLite)
    {
        // an `any` / `unknown` operand may hold anything: kept as a comparison of values, never read as a string
        // called on the context: a method read into a variable loses its receiver natively
        const typed = context as { getType?: (node: ExpressionLite) => Type<any> | undefined };
        if (isDynamicOperand(typed.getType?.(left)) || isDynamicOperand(typed.getType?.(right)))
            return Object.assign(new BinaryExpression(left, operator, right), { loc: (left as { loc?: unknown }).loc }) as unknown as ExpressionLite;
        return {
            type: ExpressionType.CallExpression,
            arguments: [left, right],
            optional: false,
            source: { type: ExpressionType.ConstantExpression, value: ECMAScriptStringMarker },
            method: { type: ExpressionType.ConstantExpression, value: runtimeMethod },
        } as CallExpression<any, any>;
    },
});

/** `a < b` and such between two strings: the order of their code points */
const stringOrdering = (operator: string, runtimeMethod: string, leftType: Type<any>, rightType: Type<any>): Operator<any, ExpressionLite> => ({
    kind: 'function',
    operator,
    tokenType: 'operator',
    type: 'infix',
    associative: false,
    commutative: false,
    distributive: false,
    precedence: 50,
    associativity: 'left',
    parsingModes: ['expressions'],
    parameters: [
        { name: 'left', rest: false, optional: false, type: leftType },
        { name: 'right', rest: false, optional: false, type: rightType },
    ],
    returnType: { kind: 'primitive', name: 'boolean' },
    replace(_context, left: ExpressionLite, right: ExpressionLite)
    {
        return {
            type: ExpressionType.CallExpression,
            arguments: [left, right],
            optional: false,
            source: { type: ExpressionType.ConstantExpression, value: ECMAScriptStringMarker },
            method: { type: ExpressionType.ConstantExpression, value: runtimeMethod },
        } as CallExpression<any, any>;
    },
});

export const stringOperators: Operator<any, ExpressionLite>[] = [
    // a declared `string` is the `String` class; a literal is the primitive
    ...[{ kind: 'primitive', name: 'string' } as Type<any>, StringClassType as Type<any>].flatMap(leftType =>
        [{ kind: 'primitive', name: 'string' } as Type<any>, StringClassType as Type<any>].flatMap(rightType => [
            stringEquality('===', 'equals', leftType, rightType),
            stringEquality('==', 'equals', leftType, rightType),
            stringEquality('!==', 'notEquals', leftType, rightType),
            stringEquality('!=', 'notEquals', leftType, rightType),
            stringOrdering('<', 'lessThan', leftType, rightType),
            stringOrdering('>', 'greaterThan', leftType, rightType),
            stringOrdering('<=', 'lessOrEqual', leftType, rightType),
            stringOrdering('>=', 'greaterOrEqual', leftType, rightType),
        ])),
    ...[{ kind: 'primitive', name: 'string' } as Type<any>, StringClassType as Type<any>].map((leftType): Operator<any, ExpressionLite> => ({
        ...binaryStringFunction,
        parameters: [
            { name: 'left', rest: false, optional: false, type: leftType },
            binaryStringFunction.parameters[1]!,
        ],
        tokenType: 'operator',
        operator: '+',
        follow: /(?!\+)/,
        type: 'infix',
        associative: true,
        commutative: false,
        distributive: false,
        precedence: 60,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
        convertOperands(context, expression)
        {
            stringifyNumberOperand(context, expression, ecmascriptStringType as Type<any>);
            // a template asks an object for its text, `+` for its value first
            const right = expression.right as unknown as { isAddend?: boolean };
            if (!(expression as { isTemplate?: boolean }).isTemplate && isDynamicOperand(context.getType(expression.right)))
                right.isAddend = true;
        },
        replace(context, left: ExpressionLite, right: ExpressionLite)
        {
            // `"x" + 1`: anything that is not a string is converted first (`String(right)`, which call inference turns into `right.toString()`)
            const rightType = (context as { getType?: (node: ExpressionLite) => Type<any> | undefined }).getType?.(right);
            const plain = namedObject(rightType?.kind === 'literal' ? rightType.parent : rightType, context);
            // `any` / a type parameter is converted by the inference (`value.toString()`)
            // (`U[]` is a reference without a base too, and is not text yet)
            const isArray = plain?.kind === 'typeRef' && (plain.name === 'Array' || !!plain.name?.startsWith('Array<') || !!plain.name?.endsWith('[]'))
                // (nor is an `i32[]`, a `TypedArray<i32>`, however it is named)
                || !!arrayLayoutOf(plain, undefined)?.raw;
            const isStringLike = !isArray && (!plain || isTextual(plain));
            const literal = right as { type?: string; value?: unknown; loc?: unknown };
            // a number / boolean literal is converted right here
            const text = (value: string) => Object.assign(new ConstantExpression(value), { loc: literal.loc }) as unknown as ExpressionLite;
            const nullish = right as { type?: string; name?: string; isNull?: boolean };
            const isNullish = nullish.type === ExpressionType.ParameterExpression && nullish.name === 'undefined';
            const isBoolean = literal.type !== ExpressionType.ConstantExpression && (plain?.kind === 'primitive' && plain.name === 'boolean'
                || plain?.kind === 'native' && (plain.native as { kind: string }).kind === 'i1');
            const converted = isNullish ? text(nullish.isNull ? 'null' : 'undefined')
                : isBoolean ? Object.assign(new TernaryExpression(right, TernaryOperator.Question, text('true'), text('false')), { loc: literal.loc }) as unknown as ExpressionLite
                : isStringLike ? right
                : literal.type === ExpressionType.ConstantExpression && (typeof literal.value === 'number' || typeof literal.value === 'boolean')
                    ? Object.assign(Object.create(Object.getPrototypeOf(literal)), literal, { value: String(literal.value) }) as ExpressionLite
                    : {
                type: ExpressionType.CallExpression,
                arguments: [right],
                optional: false,
                loc: (right as { loc?: unknown }).loc,
                method: { type: ExpressionType.ParameterExpression, name: 'String', loc: (right as { loc?: unknown }).loc },
            } as unknown as ExpressionLite;
            return {
                type: ExpressionType.CallExpression,
                arguments: [left, converted],
                optional: false,
                // diagnostics about the synthesized call point at the operand
                loc: (left as { loc?: unknown }).loc,
                source: { type: ExpressionType.ConstantExpression, value: ECMAScriptStringMarker },
                method: {
                    type: ExpressionType.ConstantExpression,
                    value: 'concat'
                },
                // (read where the call is emitted)
                ...((right as { isAddend?: boolean }).isAddend ? { addsOperands: true } : {}),
            } as CallExpression<any, any>;
        }
    })),
    // `1 + "x"` / `line + ':'`: a number on the left of a string is converted first (`String(left)`), then concatenated
    ...[{ kind: 'primitive', name: 'string' } as Type<any>, StringClassType as Type<any>].map((rightType): Operator<any, ExpressionLite> => ({
        ...binaryStringFunction,
        parameters: [
            { name: 'left', rest: false, optional: false, type: { kind: 'primitive', name: 'number' } },
            { name: 'right', rest: false, optional: false, type: rightType },
        ],
        tokenType: 'operator',
        operator: '+',
        follow: /(?!\+)/,
        type: 'infix',
        associative: true,
        commutative: false,
        distributive: false,
        precedence: 60,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
        replace(_context, left: ExpressionLite, right: ExpressionLite)
        {
            const literal = left as { type?: string; value?: unknown; loc?: unknown };
            const converted = literal.type === ExpressionType.ConstantExpression && typeof literal.value === 'number'
                ? Object.assign(Object.create(Object.getPrototypeOf(literal)), literal, { value: String(literal.value) }) as ExpressionLite
                : {
                    type: ExpressionType.CallExpression,
                    arguments: [left],
                    optional: false,
                    loc: literal.loc,
                    method: { type: ExpressionType.ParameterExpression, name: 'String', loc: literal.loc },
                } as unknown as ExpressionLite;
            return {
                type: ExpressionType.CallExpression,
                arguments: [converted, right],
                optional: false,
                loc: literal.loc,
                source: { type: ExpressionType.ConstantExpression, value: ECMAScriptStringMarker },
                method: { type: ExpressionType.ConstantExpression, value: 'concat' },
            } as CallExpression<any, any>;
        }
    })),
    {
        // ECMAScriptString instance -> cstring (same runtime representation as `string`)
        kind: 'function',
        type: 'implicit',
        parameters: [
            { name: 'this', rest: false, optional: false, type: ecmascriptStringType },
        ],
        returnType: { kind: 'native', native: { kind: 'cstring' } },
        operator: '<>',
        tokenType: 'operator',
        precedence: 0,
        parsingModes: ['expressions'],
        emit(context, value, _expression, options)
        {
            return emitStringToCString(context, value, options, _expression);
        },
    },
    {
        // `String` class instance (the type a specialized generic gives to `T = string`) -> cstring
        kind: 'function',
        type: 'implicit',
        parameters: [
            { name: 'this', rest: false, optional: false, type: StringClassType as Type<any> },
        ],
        returnType: { kind: 'native', native: { kind: 'cstring' } },
        operator: '<>',
        tokenType: 'operator',
        precedence: 0,
        parsingModes: ['expressions'],
        emit(context, value, _expression, options)
        {
            return emitStringToCString(context, value, options, _expression);
        },
    },
    {
        // string -> cstring (e.g. when passing a string to a libc function)
        kind: 'function',
        type: 'implicit',
        parameters: [
            { name: 'this', rest: false, optional: false, type: { kind: 'primitive', name: 'string' } },
        ],
        returnType: { kind: 'native', native: { kind: 'cstring' } },
        operator: '<>',
        tokenType: 'operator',
        precedence: 0,
        parsingModes: ['expressions'],
        emit(context, value, _expression, options)
        {
            return emitStringToCString(context, value, options, _expression);
        },
    },
    {
        kind: 'function',
        type: 'implicit',
        parameters: [
            { name: 'this', rest: false, optional: false, type: { kind: 'native', native: { kind: 'cstring' } } },
        ],
        returnType: { kind: 'primitive', name: 'string' },
        operator: '<>',
        tokenType: 'operator',
        precedence: 0,
        parsingModes: ['expressions']
    },
    // `a + b` with an operand only known at run time: text or a sum, decided when it runs (`Value.add`).
    // Only a candidate when an operand is `any` / `unknown`; last, so a tie with a string `+` (`"x" + text`) goes to that one.
    ...([['any', 'any'], ['any', 'number'], ['number', 'any']] as const).map(([leftName, rightName]): Operator<any, ExpressionLite> => ({
        kind: 'function',
        parameters: [
            { name: 'left', rest: false, optional: false, type: { kind: 'primitive', name: leftName } },
            { name: 'right', rest: false, optional: false, type: { kind: 'primitive', name: rightName } },
        ],
        returnType: { kind: 'primitive', name: 'any' },
        tokenType: 'operator',
        operator: '+',
        emit: emitAdd,
        follow: /(?!\+)/,
        type: 'infix',
        associative: true,
        commutative: false,
        distributive: false,
        precedence: 60,
        associativity: 'left',
        parsingModes: ['expressions'],
        assignable: true,
        acceptsArguments: (argumentTypes: Type<any>[]) => argumentTypes.some(type => isDynamicOperand(type)),
    })),
];