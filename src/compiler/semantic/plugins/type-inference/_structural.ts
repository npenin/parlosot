import { typeAsDeclaredTuple } from './_tuple-literals.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { calleeTypeParams } from './_callee-type-params.js';
import { arrayLayoutOf } from './_implicit-casts.js';
import { findClassDeclaration } from './_inheritance.js';
import { resolveNamedType } from './_later-declaration.js';
import { rememberHeldType, rememberOwnType } from './_own-types.js';
import { substituteTypeParams } from './_type-match.js';
import type { ClassType, Type } from './_types.js';
import { declaresMembers, parameterAt, recordParts } from './_unconverted-parts.js';

/** an expression whose value goes where an object type is declared (which one: `heldTypeName`) */
export interface HeldStructurally
{
    heldAs?: boolean;
}

/** what the nodes looked at here may have */
interface MarkedNode
{
    type?: string;
    newType?: string;
    boxedElements?: boolean;
    init?: { source?: ExpressionLite }[];
    operator?: string;
    overloads?: object[];
    callExpression?: { typeArgs?: unknown[]; arguments: unknown[] };
    left?: ExpressionLite;
    right?: ExpressionLite;
    source?: ExpressionLite;
}

const isPrimitive = (type: Type<any> | undefined): boolean => type?.kind === 'primitive' || type?.kind === 'narrow' && isPrimitive(type.of);

/**
 * Notes on `expression` that its value is stored where an object type is declared. Only the type is known here (this may run before the
 * value is inferred): the backend looks at what the value turns out to be, as it alone knows which classes are no objects.
 */
export function markHeldStructurally<Kind>(expression: ExpressionLite, target: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): void
{
    // (the branches of a ternary are marked, each by its own call)
    const node = expression as ExpressionLite & HeldStructurally & MarkedNode;
    if (!target || node.type === 'ternary')
        return;
    // `[...sets]`, `look(...sets)`: `target` is what one element is stored as
    if (node.type === 'spread')
        return node.source && recordParts(node.source, arrayLayoutOf(context.getType(node.source as never) as never, context)?.element as Type<Kind> | undefined, target, context, true);
    recordParts(node, context.getType(expression as never) as Type<Kind> | undefined, target, context);
    // `const pair: [Shape, number] = [map, 1]`: each element is stored as its own type
    const literal = node.newType === '[';
    const resolved = literal ? resolveNamedType(target, context) : undefined;
    if (resolved?.kind === 'tuple')
        node.init?.forEach((entry, index) => entry.source && markHeldStructurally(entry.source, resolved.elements[index]?.type, context));
    // `const shapes: Map<string, Shape> = new Map([['k', map]])`: the type arguments are those of the place
    if (node.callExpression && !node.callExpression.typeArgs?.length && target.kind === 'typeRef' && target.typeArgs?.length)
    {
        const constructed = resolveNamedType(target, context);
        const type = constructed?.kind === 'class' ? constructed : target.base?.kind === 'class' ? target.base : undefined;
        if (type)
            markConstructorArguments(node, node.callExpression.arguments as ExpressionLite[], type, target.typeArgs, context);
    }
    if (!declaresMembers(target, context))
        return;
    node.heldAs = true;
    rememberHeldType(node, target);
    rememberOwnType(node, context.getType(expression as never) as Type<Kind> | undefined);
    // an array literal: nothing declares what its elements are, so it holds values that say it, as one built for `any` does
    if (literal)
        node.boxedElements = true;
    // `a || b`: the value is one of the operands, held as the target is
    if (node.type === 'binary' && node.operator && (node.overloads ?? context.operators.getAllForSymbol(node.operator)).some(operator => 'shortCircuit' in operator && operator.shortCircuit))
    {
        for (const operand of [node.left, node.right])
            if (operand && !isPrimitive(context.getType(operand as never) as Type<Kind> | undefined))
                markHeldStructurally(operand, target, context);
        context.setType(expression as never, target as never);
    }
}

/** `pairs.concat([["k", map]])`: the argument is an array of what `parameter` says, a tuple, not one of them */
function isArrayOfPairs<Kind>(argument: ExpressionLite, parameter: Type<Kind>, context: TypeInferenceContext<Kind>): boolean
{
    return (argument as MarkedNode).newType === '[' && resolveNamedType(parameter, context)?.kind === 'tuple' && !typeAsDeclaredTuple(argument, parameter, context);
}

/**
 * `list.includes(value)`: the parameter is still the `T` of the array class, what the array holds is what `value` is stored as.
 * `list.push(value)`: no parameter type at all, the rest parameter's (`rest`) is already that of one element. Gives `parameter` back.
 */
export function markElementArgument<Kind>(argument: ExpressionLite, parameter: Type<Kind> | undefined, rest: Type<Kind> | undefined, call: { source?: unknown; method?: unknown; arguments: readonly unknown[] }, context: TypeInferenceContext<Kind>): Type<Kind> | undefined
{
    const receiver = call.source;
    // `parameter` has the type arguments of this call in place of `T extends Shape`: the callee's own signature says where `T` is
    const name = (call.method as { name?: string } | undefined)?.name;
    const callee = resolveNamedType((receiver || !name ? undefined : context.lookupVariable(name)?.type) ?? context.getType(call.method as never) as Type<Kind> | undefined, context);
    if (callee?.kind === 'function')
    {
        const declared = parameterAt(callee, call.arguments.indexOf(argument), context, receiver);
        recordParts(argument, context.getType(argument as never) as Type<Kind> | undefined, declared, context, false, calleeTypeParams(callee, receiver, context));
    }
    if (receiver && parameter?.kind === 'typeParam')
    {
        const held = context.getType(receiver as never) as Type<Kind> | undefined;
        const element = arrayLayoutOf(held as never, context)?.element as Type<Kind> | undefined;
        markStored(argument, rest && element && isArrayOfPairs(argument, element, context) ? held : element, context);
    }
    else if (!parameter || rest && isArrayOfPairs(argument, parameter, context))
        markStored(argument, rest, context);
    return parameter;
}

/** what `argument` holds goes where `target` is declared: a literal is followed into its elements */
function markStored<Kind>(argument: ExpressionLite, target: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): void
{
    const literal = argument as MarkedNode;
    const element = literal.newType === '[' ? arrayLayoutOf(target as never, context)?.element as Type<Kind> | undefined : undefined;
    if (element)
        literal.init?.forEach(entry => entry.source && markStored(entry.source, element, context));
    else
    {
        markHeldStructurally(argument, target, context);
        const positions = target && literal.newType === '[' ? typeAsDeclaredTuple(argument, target, context) : undefined;
        positions?.forEach((position, index) => position && literal.init?.[index]?.source && markStored(literal.init[index]!.source!, position, context));
    }
}

/** `new Map<string, Shape>([['k', map]])`: the arguments are stored as the constructor's parameters say, for these type arguments */
export function markConstructorArguments<Kind>(creation: ExpressionLite, args: ExpressionLite[], type: ClassType<Kind>, typeArgs: Type<Kind>[], context: TypeInferenceContext<Kind>): void
{
    const bindings = new Map<string, Type<Kind>>();
    type.typeParams?.forEach((parameter, index) => typeArgs[index] && bindings.set(parameter.name, typeArgs[index]));
    type.typeParams?.forEach((parameter, index) => recordParts(creation, typeArgs[index], parameter as unknown as Type<Kind>, context, false, type.typeParams));
    const parameters: { type?: Type<Kind> | undefined; rest?: boolean | undefined }[] = type.constructors[0]?.parameters
        ?? (findClassDeclaration(context, type.name)?.constructor?.parameters ?? []).map(parameter => ({ type: parameter.declaredType as Type<Kind> | undefined, rest: parameter.rest }));
    args.forEach((argument, index) =>
    {
        const declared = parameters[index];
        if (declared?.type && !declared.rest)
            markStored(argument, substituteTypeParams(declared.type, bindings), context);
    });
}

/** notes on `converted`, a collection made an array for an `Iterable<..>`, what it holds; gives it back */
export function markIterated<Kind>(converted: ExpressionLite | undefined, source: Type<Kind> | undefined, target: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): ExpressionLite | undefined
{
    if (converted)
        recordParts(converted, source, target, context);
    return converted;
}
