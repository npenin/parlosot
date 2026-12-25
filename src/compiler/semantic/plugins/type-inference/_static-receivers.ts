/**
 * Inside a static member, `this` and `super` are names of classes: `this` is the class that declares the member, `super` the class it
 * extends. Naming them before inference makes `super.m(..)` the very same call as `Base.m(..)`: arguments, overloads, inherited members.
 */
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { ClassDeclaration } from '../../../../parser/statements/index.js';
import type { Located } from '../../../../shared/extensions.js';
import { withoutShadowed } from '../resolve-import/_qualify-classes.js';
import type { TypeInferenceContext } from '../type-inference.js';
import { definingStaticClass } from './_inheritance.js';
import type { ClassType, Type } from './_types.js';

type Node = Record<string, unknown>;
type SourceSpan = Located['loc'];

/** a member read or called through `super` in a static member */
export interface SuperUse { member: string; loc: SourceSpan }

const isNamed = (value: unknown, name: string): value is Node =>
    !!value && typeof value === 'object' && (value as Node)['type'] === ExpressionType.ParameterExpression && (value as Node)['name'] === name;

/** the name written after `extends` (`A`, `A<X>`), when it is one (`extends make()` is a value no name stands for) */
function writtenBaseName(classDecl: ClassDeclaration<Type<any>>): string | undefined
{
    const base = classDecl.extends as { type?: string; name?: unknown; source?: { name?: unknown } } | undefined;
    const name = base?.type === 'generic' ? base.source?.name : base?.name;
    return typeof name === 'string' ? name : undefined;
}

/**
 * `this.count` -> `Counter.count` and `super.add()` -> `Base.add()` in the static members of `Counter`.
 * Unlike JavaScript, `this` stays the declaring class when a subclass calls the inherited member.
 * Returns the members reached through `super`, `undefined` when one stands for no class (error reported).
 */
export function nameStaticReceivers(classDecl: Located & ClassDeclaration<Type<any>>, context: TypeInferenceContext<any>): SuperUse[] | undefined
{
    const baseName = writtenBaseName(classDecl);
    const uses: SuperUse[] = [];
    const seen = new Set<unknown>();
    let valid = true;
    const nameSuper = (access: Node, receiver: Node, hidden: boolean): void =>
    {
        const loc = (access as unknown as Located).loc;
        const problem = !classDecl.extends ? "'super' used outside of a derived class"
            : !baseName ? "'super' in a static member needs a base class that is written as a name"
                : hidden ? `'super' cannot be used where '${baseName}' names something else than the base class` : undefined;
        if (problem)
        {
            context.reportRecoverableError(problem, loc);
            valid = false;
            return;
        }
        receiver['name'] = baseName;
        // (what assigns to the member has to know)
        receiver['namedBySuper'] = true;
        const member = (access['type'] === ExpressionType.MemberExpression ? access['member'] : access['method']) as { type?: string; value?: unknown; name?: unknown } | undefined;
        const name = member?.type === ExpressionType.ConstantExpression ? member.value : undefined;
        if (typeof name === 'string')
            uses.push({ member: name, loc });
    };
    /** `visible`: the base class's name, unless a parameter or a variable of an enclosing scope hides it */
    const visit = (node: unknown, visible: Map<string, string>): void =>
    {
        if (!node || typeof node !== 'object' || seen.has(node))
            return;
        seen.add(node);
        if (Array.isArray(node))
            return node.forEach(item => visit(item, visible));
        const record = node as Node;
        if (isNamed(record, 'this'))
            record['name'] = classDecl.name;
        // a nested function or class has a `this` and a `super` of its own; an arrow shares ours
        if (record['type'] === 'function-declaration' && !record['isArrow'] || record['statementKind'] === 'class-declaration')
            return;
        const inside = withoutShadowed(record, visible);
        for (const key of Object.keys(record))
        {
            if (key === 'loc' || key === 'declaredType' || key === 'returnType')
                continue;
            // (only the keys the node has: natively, a node out of a typed array has no known member names, and asking for one it lacks throws)
            const child = record[key];
            if (key === 'source' && isNamed(child, 'super'))
                nameSuper(record, child, !inside.size);
            visit(child, inside);
        }
    };
    const names = new Map(baseName ? [[baseName, baseName]] : []);
    for (const method of classDecl.methods)
        if (method.static)
            visit(method.body, withoutShadowed(method, names));
    for (const property of classDecl.properties)
        if (property.static)
            visit(property.initializer, names);
    return valid ? uses : undefined;
}

/** whether no member of `uses` is only an instance member of `base` (error reported): `super` is a class there, not an object */
export function superUsesAreStatic(uses: SuperUse[], base: ClassType<any> | undefined, context: TypeInferenceContext<any>): boolean
{
    let valid = true;
    for (const { member, loc } of base ? uses : [])
    {
        const members = (base!.instanceType as { properties?: Map<PropertyKey, unknown> }).properties;
        if (definingStaticClass(base!, member).ownStatics?.has(member) || !members?.has(member))
            continue;
        context.reportRecoverableError(`'super.${member}' in a static member: '${member}' is an instance member of ${base!.name}, not a static one`, loc);
        valid = false;
    }
    return valid;
}
