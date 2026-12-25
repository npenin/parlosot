import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { arrayLayoutOf, isDynamic, resolveTypeReference } from './_implicit-casts.js';
import { nullType, undefinedType, type Type } from './_types.js';
import type { TypeInferenceContext } from '../type-inference.js';

/** `T | undefined` as `T`: what a literal stored there is */
export function presentType<Kind>(type: Type<Kind>): Type<Kind>
{
    if (type.kind !== 'union')
        return type;
    const present = type.members.filter(member => !(member.kind === 'primitive' && (member.name === undefinedType.name || member.name === nullType.name)));
    return present.length === 1 ? present[0]! : type;
}

/** an array literal stored where a tuple is declared: kept on it, as it may be inferred after that is known (the default value of a parameter) */
export interface DeclaredTuple
{
    declaredTuple?: Type<any>;
}

/** whether `type` names a type parameter nothing was given for yet (the `K` of an entry of a generic `Map`) */
function isOpen(type: Type<any> | undefined): boolean
{
    return !type || type.kind === 'typeParam';
}

/** whether `entry` may stand where `declared` is: an array literal is no string, number or `Set` */
function mayStandFor<Kind>(entry: ExpressionLite, declared: Type<Kind> | undefined, context: TypeInferenceContext<Kind>): boolean
{
    const position = declared && resolveTypeReference(presentType(declared), context);
    if ((entry as { newType?: string }).newType !== '[' || !position || isDynamic(position))
        return true;
    return position.kind !== 'primitive' && position.kind !== 'literal' && (position.kind !== 'class' || !!arrayLayoutOf(position, context));
}

/**
 * `["k", set]` stored where a tuple is declared is that tuple, also inside another literal (`[["k", set]]`): each position is stored the way
 * its declared type is read. Gives the declared type of each position, `undefined` when no tuple is declared or the literal cannot be one.
 */
export function typeAsDeclaredTuple<Kind>(literal: ExpressionLite, declared: Type<Kind>, context: TypeInferenceContext<Kind>): (Type<Kind> | undefined)[] | undefined
{
    const tuple = resolveTypeReference(presentType(declared), context);
    const entries = (literal as unknown as { init?: { source: ExpressionLite }[] }).init ?? [];
    // (`pairs.concat([["k", set]])`: the literal is an array of them, not one)
    if (tuple?.kind !== 'tuple' || entries.length > tuple.elements.length || tuple.elements.some((element, index) => element.rest || index >= entries.length && !element.optional)
        || entries.some((entry, index) => (entry.source as { type?: string }).type === 'spread' || !mayStandFor(entry.source, tuple.elements[index]!.type, context)))
        return undefined;
    const elements = tuple.elements.map((element, index) =>
    {
        if (!isOpen(element.type))
            return element;
        const own = entries[index] && context.getType(entries[index]!.source);
        return own ? { ...element, type: own.kind === 'literal' ? own.parent as Type<Kind> : own } : element;
    });
    if (elements.every(element => !isOpen(element.type)))
        context.setType(literal, (literal as DeclaredTuple).declaredTuple = { kind: 'tuple', elements } as Type<Kind>);
    return tuple.elements.map(element => element.type);
}
