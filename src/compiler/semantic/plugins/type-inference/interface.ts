import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { InterfaceDeclaration } from '../../../../parser/statements/index.js';
import type { TypeInferenceContext, TypeInferenceAnalyzer } from '../type-inference.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { bindAliasParam, lookupRegisteredAlias, lookupTypeAliasParams, markBoxedGenerics, registerTypeAliasParams } from './_inheritance.js';
import { StringClassType, type ObjectType, type PropertyDescriptor, type Type } from './_types.js';
import { setNamedTypeResolver, substituteTypeParams } from './_type-match.js';

/**
 * `interface Point { x: number; move(dx: number): void }` is a structural object type. It is registered under
 * its name (like a class), so `p: Point` resolves to it and `{ x: 1, y: 2 }` is assignable to it.
 */
export class TypeInferenceInterfaceDeclarationPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & InterfaceDeclaration<Type<any>>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (node: LocatedASTNode): node is Located & InterfaceDeclaration<Type<any>>
        {
            return 'statementKind' in node && (node.statementKind === 'interface-declaration'
                || node.statementKind === 'export-declaration' && 'declaration' in node && typeof node.declaration === 'object' && node.declaration !== null
                && 'statementKind' in node.declaration && node.declaration.statementKind === 'interface-declaration');
        },
        function (node, context)
        {
            const exported = (node as { statementKind?: string }).statementKind === 'export-declaration';
            const statement = (exported ? (node as unknown as { declaration: Located & InterfaceDeclaration<Type<any>> }).declaration : node) as Located & InterfaceDeclaration<Type<any>>;
            // `interface Result<T> { output?: T }`: generic values are stored by plain (generic) code, which keeps them as tagged boxes:
            // the parameters are marked like those of a plain class (`T` -> `T$box`), once, before the members are read
            if (statement.types?.length)
                markBoxedGenerics(statement, statement.types as { name?: unknown }[]);
            const properties = new Map<string | number | Symbol, PropertyDescriptor<any>>();
            let indexSignature: ObjectType<any>['indexSignature'];

            // inherited members first (`interface B extends A`)
            for (const base of statement.extends ?? [])
            {
                let resolved = resolveDeclared(context, base);
                // `extends Partial<G>`: a generic alias applied to its arguments
                if (resolved?.kind === 'generic' && resolved.base && base.kind === 'typeRef' && base.typeArgs?.length)
                {
                    const typeArgs = base.typeArgs;
                    resolved = resolveDeclared(context, substituteTypeParams(resolved.base, new Map(resolved.typeParams.map((param, i) => [(param as { name: string }).name, typeArgs[i]!] as const))));
                }
                if (resolved?.kind === 'object')
                {
                    for (const [name, descriptor] of resolved.properties)
                        properties.set(name, descriptor);
                    indexSignature ??= resolved.indexSignature;
                    // a mapped type over computed keys is approximated by an empty object: any key may exist
                    if (!resolved.properties.size && !resolved.indexSignature)
                        indexSignature ??= { keyType: StringClassType as Type<any>, valueType: { kind: 'primitive', name: 'any' } };
                }
                // a base this compiler cannot expand (a mapped type over template-literal keys, an intersection of such): any key may exist
                else
                    indexSignature ??= { keyType: StringClassType as Type<any>, valueType: { kind: 'primitive', name: 'any' } };
            }
            for (const property of statement.properties)
                properties.set(property.name, { optional: property.optional, readonly: property.readonly, type: property.type });
            // a generic method of an interface (`pass<T>(output: T)`) is implemented by plain classes: its values are tagged boxes there
            for (const method of statement.methods as unknown as { generic?: { name?: unknown }[] }[])
                if (method.generic?.length)
                    markBoxedGenerics(method, method.generic);
            for (const method of statement.methods as unknown as { name: string; parameters: { name: unknown; declaredType?: Type<any>; optional?: boolean; rest?: boolean }[]; returnType?: Type<any> }[])
                properties.set(method.name, {
                    optional: false, readonly: true,
                    type: {
                        kind: 'function',
                        parameters: method.parameters.map(parameter => ({ name: String(parameter.name), optional: !!parameter.optional, rest: !!parameter.rest, type: parameter.declaredType ?? { kind: 'primitive', name: 'unknown' } })),
                        returnType: method.returnType ?? { kind: 'primitive', name: 'void' },
                    } as Type<any>,
                });

            const type: ObjectType<any> = { kind: 'object', properties, callSignatures: [], indexSignature };
            // `interface Box<T>`: a use `Box<X>` binds the parameters
            if (statement.types?.length)
                registerTypeAliasParams(statement.name, statement.types.map(param => param.name));
            context.registerVariable({ name: statement.name, type, mutable: false, exported });
            return context;
        })
{
}

/** the declared type a bare name refers to (class, interface, alias), looked up in the active inference scope */
export function resolveNamed(context: TypeInferenceContext<any>, reference: Type<any>): Type<any> | undefined
{
    if (reference.kind !== 'typeRef' || !reference.name || reference.base)
        return reference.kind === 'typeRef' ? reference.base : reference;
    const found = context.lookupVariable(reference.name)?.type;
    return found && found !== reference ? found : undefined;
}

/** makes `typeRef('Point')` resolvable in assignability checks while `context` is the active inference context */
export function activateNamedTypes(context: TypeInferenceContext<any>): void
{
    setNamedTypeResolver(reference => resolveNamed(context, reference) as never);
}


/**
 * What a reference to a declaration stands for, followed through generic wrappers (`B<X>`: a reference whose `base` is the reference to `B`),
 * imports (a reference with a `modulePath` is looked up in that module's exports) and names in scope.
 */
export function resolveDeclared(context: TypeInferenceContext<any>, reference: Type<any>): Type<any> | undefined
{
    // `Kind<number>` with `type Kind<K> = Obj<K> | Other<K>`: the alias's body with the arguments in place of its parameters
    // (else narrowing `Kind<number>` by its `kind` hands out `Obj<K>`, whose fields have the open `K`)
    // (the name is the reference's own, or that of the reference it is based on: `{ base: { name: 'Kind' }, typeArgs: [number] }`)
    const aliasName = reference.kind !== 'typeRef' || !reference.typeArgs?.length ? undefined
        : reference.name ?? (reference.base?.kind === 'typeRef' && !reference.base.typeArgs?.length ? reference.base.name : undefined);
    const aliasParams = aliasName ? lookupTypeAliasParams(aliasName) : undefined;
    if (aliasParams?.length && reference.kind === 'typeRef')
    {
        const body = resolveDeclared(context, reference.name ? { ...reference, typeArgs: [] } as Type<any> : reference.base!);
        if (!body)
            return undefined;
        const env = new Map<string, Type<any>>();
        aliasParams.forEach((param, index) => { if (reference.typeArgs?.[index]) bindAliasParam(env, param, reference.typeArgs[index]!); });
        return substituteTypeParams(body, env);
    }
    let current: Type<any> | undefined = reference;
    for (let guard = 0; current && guard < 6; guard++)
    {
        if (current.kind !== 'typeRef')
            return current;
        // an alias whose body is another alias applied to arguments (`type Emit<X> = Support<'emit', X, X>`): that one's arguments too
        if (current !== reference && current.typeArgs?.length && !(current as { indexedAccess?: unknown }).indexedAccess)
            return resolveDeclared(context, current);
        if ((current as { indexedAccess?: unknown }).indexedAccess)
            current = resolveIndexedAccess(context, current);
        else if (current.base)
            current = current.base;
        else if (current.modulePath && current.name)
            current = context.modules.get(current.modulePath)?.output?.exports[current.name];
        else if (current.name)
        {
            // (an alias this module does not import, reached through the body of one it does: `Emit` in `type LEmit = Emit<..>`)
            const found: Type<any> | undefined = context.lookupVariable(current.name)?.type ?? lookupRegisteredAlias(current.name);
            current = found === current ? undefined : found;
        }
        else
            return undefined;
    }
    return current?.kind === 'typeRef' ? undefined : current;
}

/** `Ctx['tokens']`: the declared type of that property (as written, not followed further) */
export function resolveIndexedAccess(context: TypeInferenceContext<any>, reference: Type<any>): Type<any> | undefined
{
    const indexed = (reference as { indexedAccess?: { source: Type<any>; key: string } }).indexedAccess;
    if (!indexed)
        return undefined;
    const owner = resolveDeclared(context, indexed.source);
    const instance = owner?.kind === 'class' ? owner.instanceType : owner;
    return instance?.kind === 'object' ? instance.properties.get(indexed.key)?.type : undefined;
}
