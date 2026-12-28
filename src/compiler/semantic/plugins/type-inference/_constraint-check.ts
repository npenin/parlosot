/**
 * The C# rule for a generic native class: of a value typed by a type parameter, only what its constraint (`extends`) declares can
 * be used, besides what every value has. This is what lets one copy of the code serve every reference type.
 *
 * The check reads the declaration: a value is known to be a `T` when it is a field, a parameter, a local or a method result written
 * as `T` (or `T | undefined`).
 */
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { isObject, some, type Node } from './_monomorphize.js';

const EVERY_VALUE = new Set(['toString', 'valueOf']);

/** the members of the type named `name`, `undefined` when they cannot be listed */
export type MembersOf = (name: string) => Set<string> | undefined;

/** the type parameter a written type is, `| undefined` and `| null` aside */
function parameterOf(type: unknown, params: Map<string, unknown>): string | undefined
{
    if (!isObject(type))
        return undefined;
    if ((type.kind === 'typeRef' || type.kind === 'typeParam') && params.has(type.name as string) && !type.base)
        return type.name as string;
    if (type.kind !== 'union')
        return undefined;
    const others = ((type.types ?? []) as Node[]).filter(member => member.name !== 'undefined' && member.name !== 'null');
    return others.length === 1 ? parameterOf(others[0], params) : undefined;
}

const nameOf = (node: unknown): string | undefined =>
{
    const name = isObject(node) ? node.value ?? node.name : undefined;
    return typeof name === 'string' ? name : undefined;
};

const isThis = (node: unknown): boolean => isObject(node) && node.type === ExpressionType.ParameterExpression && node.name === 'this';

/** the errors of the generic class `declaration`, one per use of a member its constraint does not declare */
export function checkConstraints(declaration: Node, membersOf: MembersOf): string[]
{
    const params = new Map(((declaration.types ?? []) as { name: string; constraint?: Node }[]).map(param => [param.name, param.constraint]));
    const errors = new Set<string>();
    const fields = new Map<string, string>();
    const results = new Map<string, string>();
    const keep = (map: Map<string, string>, name: unknown, type: unknown): void =>
    {
        const param = parameterOf(type, params);
        if (param && typeof name === 'string')
            map.set(name, param);
    };
    const methods = (declaration.methods ?? []) as Node[];
    const accessors = (declaration.accessors ?? []) as Node[];
    // (a class without a constructor finds `Object` there)
    const constructor = Object.hasOwnProperty.call(declaration, 'constructor') ? declaration.constructor as unknown as Node | undefined : undefined;
    const written = constructor?.body ? constructor : undefined;
    for (const property of (declaration.properties ?? []) as Node[])
        keep(fields, property.name, property.declaredType ?? property.type);
    for (const parameter of (written?.parameters ?? []) as Node[])
        if (parameter.propertyModifiers)
            keep(fields, parameter.name, parameter.declaredType);
    for (const method of methods)
        keep(results, method.name, method.returnType);
    for (const accessor of accessors)
        keep(fields, accessor.name, accessor.returnType);

    for (const member of [...methods, ...accessors, ...(written ? [written] : [])])
    {
        const locals = new Map<string, string>();
        some(member, node =>
        {
            if (typeof node.name === 'string' && node.declaredType)
                keep(locals, node.name, node.declaredType);
            return false;
        });
        const typeOf = (node: unknown): string | undefined =>
        {
            if (!isObject(node))
                return undefined;
            if (node.type === ExpressionType.ParameterExpression)
                return locals.get(node.name as string);
            if (isThis(node.source))
                return isObject(node.method) ? results.get(nameOf(node.method)!) : fields.get(nameOf(node.member)!);
            return undefined;
        };
        const initialized = new Set<Node>();
        some(member, node =>
        {
            // (`{ value: this.item }`: a member expression too, but its source is what the member is given; the literal comes before its members)
            if (node.type === ExpressionType.NewExpression)
                for (const given of node.init as Node[])
                    initialized.add(given);
            if (initialized.has(node))
                return false;
            const param = typeOf(node.source);
            const name = nameOf(isObject(node.member) ? node.member : node.method);
            if (!param || !name || EVERY_VALUE.has(name))
                return false;
            const constraint = params.get(param);
            // a constraint that is not a named type, or whose members cannot be listed, is not checked
            const allowed = constraint && (typeof constraint.name === 'string' ? membersOf(constraint.name) : undefined);
            if (!constraint || allowed && !allowed.has(name))
                errors.add(`'${name}' is not a member of the type parameter '${param}' of '${declaration.name as string}': `
                    + (constraint ? `its constraint '${constraint.name as string}' does not declare it` : `declare it in a constraint (${param} extends ..)`));
            return false;
        });
    }
    return [...errors];
}
