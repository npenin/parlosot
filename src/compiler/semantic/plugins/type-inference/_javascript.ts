import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { BinaryExpression } from '../../../../parser/expressions/index.js';
import type { SourceSpan } from '../../../../parser/types.js';
import { readsMissingAsAny } from '../../../runtime-classes.js';
import { anyType, builtInType, type Type } from './_types.js';
import type { PipelineContext } from '../../../../pipeline/types.js';

/**
 * Whether the module being inferred is plain JavaScript (`.js`). There a value whose type cannot be inferred is `any`
 * (a tagged box checked at run time), as JavaScript itself has it; in `.tsn` it stays an error to fix in the source.
 */
export function isJavaScriptModule(context: PipelineContext<any>): boolean
{
    const source = (context.executedPhases.parse as unknown as { sourceFileName?: string } | undefined)?.sourceFileName;
    return !!source && /\.[cm]?js$/.test(source);
}

/**
 * What a call gives in plain JavaScript, where nothing may have said what the class of the receiver holds (`new Map(pairs)`): a type parameter left
 * in `type` is an `any` there, which a slot is read as.
 */
export function resultType(type: Type<any>, context: PipelineContext<any>): Type<any>
{
    return isJavaScriptModule(context) ? withoutParameters(type) : type;
}

function withoutParameters(type: Type<any>): Type<any>
{
    if (type.kind === 'typeParam')
        return anyType;
    if (type.kind === 'union')
    {
        const members = type.members.map(member => withoutParameters(member as Type<any>));
        // (`V | undefined` is an `any` as a whole)
        return members.includes(anyType) ? anyType : members.some((member, index) => member !== type.members[index]) ? { ...type, members } : type;
    }
    if (type.kind === 'tuple')
    {
        const elements = type.elements.map(element => ({ ...element, type: withoutParameters(element.type as Type<any>) }));
        return elements.some((element, index) => element.type !== type.elements[index]!.type) ? { ...type, elements } : type;
    }
    if (type.kind === 'typeRef' && type.typeArgs)
    {
        const typeArgs = type.typeArgs.map(withoutParameters);
        return typeArgs.some((argument, index) => argument !== type.typeArgs![index]) ? { ...type, typeArgs } : type;
    }
    const held = (type as { properties?: Map<PropertyKey, { type: Type<any> }> }).properties;
    if (!held)
        return type;
    let changed = false;
    const properties = new Map(held);
    for (const [name, property] of held)
    {
        const read = withoutParameters(property.type);
        if (read === property.type)
            continue;
        changed = true;
        properties.set(name, { ...property, type: read });
    }
    return changed ? { ...type, properties } as Type<any> : type;
}

/**
 * Whether the marked name (`builtinValue`, resolve-import/builtin-values.ts) means the built-in here: no declaration of the program hides it.
 */
export function isGlobalName(context: { lookupVariable(name: string): { isExternal?: boolean; type?: unknown } | undefined }, name: string): boolean
{
    const variable = context.lookupVariable(name);
    return !variable || !!variable.isExternal || variable.type === builtInType(name, undefined);
}

/** the type of a member that the class `type` does not have: an error, or an `any` where plain JavaScript may read it (`registerNativeMembers`) */
export function missingMember(type: { name?: string } | undefined, member: PropertyKey | undefined, context: PipelineContext<any>, loc: SourceSpan): Type<any> | undefined
{
    if (isOpen(type, context))
        return anyType;
    context.reportRecoverableError(`cannot access ${String(member)} on ${type?.name}`, loc);
    return undefined;
}

function isOpen(type: { name?: string; base?: { name?: string } } | undefined, context: PipelineContext<any>): boolean
{
    // (`CollectionIterator<K>` has its name on the class it refers to)
    const name = type?.name ?? type?.base?.name;
    return !!name && isJavaScriptModule(context) && readsMissingAsAny(name);
}

/** the member of `type` that `expression` names, on `receiver`, is the missing one of `missingMember`: it is looked for at run time, on the receiver as an `any` */
export function receiverAsAny(expression: { source?: unknown }, type: Type<any>, receiver: Type<any>, context: TypeInferenceContext<any>): boolean
{
    if (type !== anyType || !isOpen(receiver as never, context))
        return false;
    const source = expression.source as ExpressionLite & { loc?: SourceSpan };
    expression.source = Object.assign(new BinaryExpression(source, 'as', anyType as unknown as ExpressionLite), { loc: source.loc });
    return true;
}

/** the type of `expression`, a read of a member of `receiver` */
export function setReadType(expression: { source?: unknown }, type: Type<any>, receiver: Type<any>, context: TypeInferenceContext<any>, infer: (node: ExpressionLite) => void): void
{
    context.setType(expression as ExpressionLite, type);
    if (receiverAsAny(expression, type, receiver, context))
        infer(expression.source as ExpressionLite);
}
