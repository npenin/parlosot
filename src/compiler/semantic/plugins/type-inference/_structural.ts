import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { arrayLayoutOf, resolveTypeReference } from './_implicit-casts.js';
import { findClassDeclaration } from './_inheritance.js';
import { formatType, substituteTypeParams } from './_type-match.js';
import { nullType, undefinedType, type ClassType, type Type } from './_types.js';

/** an expression whose value goes where an object type is declared: that type, as an error message names it */
export interface HeldStructurally
{
    heldAs?: string;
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
}

const isPrimitive = (type: Type<any> | undefined): boolean => type?.kind === 'primitive' || type?.kind === 'narrow' && isPrimitive(type.of);

const isAbsence = (type: Type<any>): boolean => type.kind === 'primitive' && (type.name === undefinedType.name || type.name === nullType.name);

/** whether `target` (or what it is besides `undefined`) is an object type that declares members: values are then read by name */
function declaresMembers<Kind>(target: Type<Kind>, context: TypeInferenceContext<Kind>, depth = 0): boolean
{
    const resolved = resolveTypeReference(target, context);
    if (!resolved || depth > 4)
        return false;
    if (resolved.kind === 'union')
    {
        const present = resolved.members.filter(member => !isAbsence(member));
        return present.length > 0 && present.every(member => declaresMembers(member, context, depth + 1));
    }
    // (a class keeps its members in its instance type: an object type is what has properties itself)
    if (resolved.kind === 'intersection')
        return resolved.members.every(member => declaresMembers(member, context, depth + 1));
    return 'properties' in resolved && resolved.properties.size > 0;
}

/**
 * Notes on `expression` that its value is stored where an object type is declared. Only the type is known here (this may run before the
 * value is inferred): the backend looks at what the value turns out to be, as it alone knows which classes are no objects.
 */
export function markHeldStructurally<Kind>(expression: ExpressionLite, target: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): void
{
    // (the branches of a ternary are marked, each by its own call)
    const node = expression as ExpressionLite & HeldStructurally & MarkedNode;
    if (!target || node.type === 'ternary' || node.type === 'spread')
        return;
    // `const pair: [Shape, number] = [map, 1]`: each element is stored as its own type
    const literal = node.newType === '[';
    const resolved = literal ? resolveTypeReference(target, context) : undefined;
    if (resolved?.kind === 'tuple')
        node.init?.forEach((entry, index) => entry.source && markHeldStructurally(entry.source, resolved.elements[index]?.type, context));
    // `const shapes: Map<string, Shape> = new Map([['k', map]])`: the type arguments are those of the place
    if (node.callExpression && !node.callExpression.typeArgs?.length && target.kind === 'typeRef' && target.typeArgs?.length)
    {
        const constructed = resolveTypeReference(target, context);
        const type = constructed?.kind === 'class' ? constructed : target.base?.kind === 'class' ? target.base : undefined;
        if (type)
            markConstructorArguments(node.callExpression.arguments as ExpressionLite[], type, target.typeArgs, context);
    }
    if (!declaresMembers(target, context))
        return;
    // (`~` marks a reference by name)
    node.heldAs = formatType(target).replace(/~/g, '');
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

/**
 * `list.includes(value)`: the parameter is still the `T` of the array class, what the array holds is what `value` is stored as.
 * `list.push(value)`: no parameter type at all, the rest parameter's (`rest`) is already that of one element. Gives `parameter` back.
 */
export function markElementArgument<Kind>(argument: ExpressionLite, parameter: Type<Kind> | undefined, rest: Type<Kind> | undefined, receiver: unknown, context: TypeInferenceContext<Kind>): Type<Kind> | undefined
{
    if (receiver && parameter?.kind === 'typeParam')
        markHeldStructurally(argument, arrayLayoutOf(context.getType(receiver as never) as never, context)?.element as Type<Kind> | undefined, context);
    else if (!parameter)
        markHeldStructurally(argument, rest, context);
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
        markHeldStructurally(argument, target, context);
}

/** `new Map<string, Shape>([['k', map]])`: the arguments are stored as the constructor's parameters say, for these type arguments */
export function markConstructorArguments<Kind>(args: ExpressionLite[], type: ClassType<Kind>, typeArgs: Type<Kind>[], context: TypeInferenceContext<Kind>): void
{
    const bindings = new Map<string, Type<Kind>>();
    type.typeParams?.forEach((parameter, index) => typeArgs[index] && bindings.set(parameter.name, typeArgs[index]));
    const parameters: { type?: Type<Kind> | undefined; rest?: boolean | undefined }[] = type.constructors[0]?.parameters
        ?? (findClassDeclaration(context, type.name)?.constructor?.parameters ?? []).map(parameter => ({ type: parameter.declaredType as Type<Kind> | undefined, rest: parameter.rest }));
    args.forEach((argument, index) =>
    {
        const declared = parameters[index];
        if (declared?.type && !declared.rest)
            markStored(argument, substituteTypeParams(declared.type, bindings), context);
    });
}
