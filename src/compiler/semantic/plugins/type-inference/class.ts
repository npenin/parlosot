import { adoptRuntimeArrayMembers } from './_runtime-array.js';
import { localBaseClasses } from '../../../plugins/statements/local-classes.js';
import { contextualizeLambdas } from './_implicit-casts.js';
import { bindReferences } from './_declare.js';
import { resolveDeclared } from './interface.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { CallExpression } from '../../../../parser/expressions/call-expression.js';
import { BinaryExpression } from '../../../../parser/expressions/binary-expression.js';

import type { TypeInferenceContext } from '../type-inference.js';
import type { TypeInferenceAnalyzer } from '../type-inference.js';
import { i32Type, llvmVoidType, type LLVMIRFunction, type LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ClassAccessor, ClassDeclaration, ClassMethod, ClassProperty, Statement } from '../../../../parser/statements/index.js';
import { extendWalker, type PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import { anyType, declaredLength, enclosingClassVariable, memberNamesWithVisibility, numberType, stringType, undefinedType, unknownType, voidType as semanticVoidType, type ClassType, type Type } from './_types.js';
import { isAssignableTo, substituteTypeParams } from './_type-match.js';
import { declareFromAnyModule } from './_declare.js';
import { isJavaScriptModule } from './_javascript.js';
import { isBoxedTypeParamName, isObjectConstraint, OBJECT_SUFFIX, registerObjectConstraints, markBoxedGenerics, baseClassName, findClassDeclaration, registerTypeParams, registerClassType, resolveClassType } from './_inheritance.js';

export class TypeInferenceClassDeclarationPlugin
    extends extendWalker<'inferType', TypeInferenceContext<any>, LocatedASTNode, Located & ClassDeclaration<Type<any>>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, TypeInferenceAnalyzer<any>>('inferType',
        function (expression: LocatedASTNode): expression is Located & ClassDeclaration<Type<any>>
        {
            // `native class`: fixed-layout struct, vtable dispatch, erased generics (plain classes are prototype based)
            return 'statementKind' in expression && expression.statementKind === 'class-declaration';
        },

        function (
            classDecl: Located & ClassDeclaration<Type<any>>,
            context: TypeInferenceContext<any>,
            composer: TypeInferenceAnalyzer<any>
        )
        {
            // once per inference run: a module inferred again by another context (an import cycle) needs its own types
            const flagged = classDecl as { inferenceStarted?: boolean; inferenceContext?: unknown };
            if (flagged.inferenceStarted && flagged.inferenceContext === context)
                return context;
            flagged.inferenceStarted = true;
            flagged.inferenceContext = context;

            desugarParameterProperties(classDecl, context);
            desugarFieldInitializers(classDecl, context);
            const accessors = desugarAccessors(classDecl);
            desugarStaticThis(classDecl);
            const isNative = !!classDecl.modifiers?.isNative;
            for (const member of [...classDecl.methods, classDecl.constructor, ...classDecl.accessors])
                if (member)
                    (member as { genericOwnerIsClass?: boolean }).genericOwnerIsClass = true;
            if (!isNative)
            {
                // a parameter constrained to an object type (`T extends Record<..>`) is a pointer already: it needs no tagged box
                const params = [...((classDecl.types ?? []) as { name?: string; constraint?: unknown }[]), ...classDecl.methods.flatMap(method => (method.generic ?? []) as { name?: string; constraint?: unknown }[])];
                const resolveConstraint = (name: string): unknown =>
                {
                    const found = context.lookupVariable(name)?.type ?? declareFromAnyModule(context as never, name);
                    // an imported name is a reference to the module that declares it
                    return found?.kind === 'typeRef' && found.modulePath && found.name ? context.modules.get(found.modulePath)?.output?.exports[found.name] ?? found : found;
                };
                const objectParams = params.filter(param => isObjectConstraint(param.constraint, resolveConstraint));
                markBoxedGenerics(classDecl, objectParams, '$' + classDecl.name + OBJECT_SUFFIX);
                registerObjectConstraints(objectParams);
                markBoxedGenerics(classDecl, params);
            }
            registerTypeParams(classDecl.types);
            for (const method of classDecl.methods)
                registerTypeParams(method.generic);
            const capturing = !!(classDecl as { capturing?: boolean }).capturing;
            const modifiers = classDecl.modifiers as { isValue?: boolean; isOwned?: boolean } | undefined;
            if (capturing && (isNative || modifiers?.isValue || modifiers?.isOwned))
                return context.reportRecoverableError(`${isNative ? 'native' : modifiers?.isOwned ? 'owned' : 'value'} class '${(classDecl as { sourceName?: string }).sourceName ?? classDecl.name}' cannot use variables of its function`, (classDecl as unknown as { loc?: never }).loc as never);
            const typeParamNames = new Set(((classDecl.types ?? []) as { name?: string }[]).map(param => param.name));
            const base = inheritFromBase(classDecl, context, composer, isNative);
            if (base?.failed)
                return context;
            if (!classDecl.constructor)
                (classDecl as { constructor: unknown }).constructor = {
                    type: 'function-declaration',
                    name: 'constructor',
                    isAsync: false,
                    parameters: [],
                    body: { statementKind: 'block', statements: [], loc: classDecl.loc },
                    visibility: 'public',
                    static: false,
                    loc: classDecl.loc,
                };
            const self: ClassType<any> = {
                kind: 'class',
                constructors: [],
                // (the forwarding constructor of a subclass that declares none takes nothing, as in JavaScript)
                constructorLength: (classDecl.constructor as { implicit?: boolean }).implicit ? 0 : declaredLength(classDecl.constructor!.parameters ?? []),
                instanceType: {
                    kind: 'object',
                    callSignatures: [],
                    indexSignature: undefined,
                    properties: new Map<PropertyKey, any>()
                },
                interfaces: [],
                name: classDecl.name,
                staticType: {
                    kind: 'object',
                    callSignatures: [],
                    indexSignature: undefined,
                    properties: new Map<PropertyKey, any>()
                },
                superClass: base?.type,
                native: isNative,
                valueType: !!(classDecl.modifiers as { isValue?: boolean } | undefined)?.isValue,
                // an owned object is kept out of places no destructor knows of: its class is no value either
                owned: !!(classDecl.modifiers as { isOwned?: boolean } | undefined)?.isOwned,
                ownMethods: new Set<string>(classDecl.methods.filter(m => !m.static).map(m => m.name)),
                staticFields: new Set(classDecl.properties.filter(property => property.static).map(property => property.name)),
                ownStatics: new Set([...classDecl.methods, ...classDecl.properties, ...classDecl.accessors ?? []].filter(member => member.static).map(member => member.name)),
                privateMembers: memberNamesWithVisibility('private', [classDecl.properties, classDecl.methods, classDecl.accessors] as never, classDecl.constructor?.parameters as never),
                protectedMembers: memberNamesWithVisibility('protected', [classDecl.properties, classDecl.methods, classDecl.accessors] as never, classDecl.constructor?.parameters as never),
                typeParams: (classDecl.types ?? []) as any,
                ...monomorphicOriginOf(classDecl),
                ...(capturing ? { capturing } : {}),
            }
            if (accessors.size || base?.type.accessors)
            {
                self.accessors = new Map([...(base?.type.accessors ?? new Map()).entries()].filter(([, a]) => !a.static));
                for (const [name, accessor] of accessors)
                    self.accessors.set(name, accessor);
            }
            // only native classes dispatch through a vtable; plain classes look methods up on the prototype chain
            const virtualSlots = isNative ? computeVirtualSlots(classDecl, base?.type, context) : undefined;
            if (virtualSlots)
            {
                self.virtualSlots = virtualSlots;
                if (!base?.type.virtualSlots)
                    (classDecl.properties as unknown as ClassProperty<Type<any>>[]).unshift(vtableProperty(classDecl));
            }
            if (base)
            {
                // `class B extends A<X>`: the members of a plain generic base are seen with `T` bound to `X` (its `T` is a tagged box)
                const baseDecl = findClassDeclaration(context, base.type.name);
                const extendsNode = classDecl.extends as unknown as { typeParams?: Type<any>[]; typeArgs?: Type<any>[] } | undefined;
                const extendsArgs = extendsNode?.typeParams ?? extendsNode?.typeArgs ?? [];
                const bindings = new Map<string, Type<any>>();
                (baseDecl?.types as { name: string }[] | undefined)?.forEach((param, i) =>
                {
                    if (extendsArgs[i] && isBoxedTypeParamName(param.name))
                        bindings.set(param.name, extendsArgs[i]!);
                });
                for (const [name, descriptor] of (base.type.instanceType as { properties: Map<string, any> }).properties)
                    (self.instanceType as { properties: Map<string, any> }).properties.set(name, bindings.size && descriptor.type
                        ? { ...descriptor, type: substituteTypeParams(descriptor.type, bindings) }
                        : descriptor);
                for (const [name, descriptor] of (base.type.staticType as { properties: Map<string, any> }).properties)
                    (self.staticType as { properties: Map<string, any> }).properties.set(name, descriptor);
            }

            // `[index: number]: T;` in the body (a copy made for a `T` has it with its argument written in)
            if (classDecl.indexSignature && self.instanceType.kind === 'object')
                self.instanceType.indexSignature = { keyType: classDecl.indexSignature.keyType as Type<any>, valueType: classDecl.indexSignature.valueType as Type<any> };
            // declaration merging: `interface Foo extends Bar {}` next to `class Foo` adds the interface's members to the class
            const merged = context.lookupVariable(classDecl.name)?.type;
            if (merged?.kind === 'object' && self.instanceType.kind === 'object')
            {
                for (const [name, descriptor] of merged.properties)
                    if (!self.instanceType.properties.has(name))
                        self.instanceType.properties.set(name, descriptor);
                self.instanceType.indexSignature ??= merged.indexSignature;
            }
            registerClassType(self, (context as { options?: { source?: string } }).options?.source);
            context.registerVariable({
                name: classDecl.name,
                type: self,
                mutable: false,
                exported: classDecl.modifiers?.visibility === 'public',
                classBinding: true,
            } as Parameters<typeof context.registerVariable>[0]);

            // a static field initialized from the class itself (`static y = A.m()`, a `static {}` block) needs the methods: inferred after them
            const deferredStatics: typeof classDecl.properties = [];
            const inferProperty = (prop: typeof classDecl.properties[number]) =>
            {
                // (before anything infers the initializer)
                contextualizeLambdas(prop.initializer as unknown as ExpressionLite | undefined, prop.type as Type<any> | undefined, context);
                augmentResults(context, composer.inferType(prop as Located & ClassProperty<Type<any>>, context, composer))
                // `private count = 0;`: no annotation, the type is the initializer's (widened unless readonly, as in TypeScript)
                if (!prop.type && prop.initializer)
                {
                    const initialized = composer.inferType(prop.initializer as unknown as LocatedASTNode, context, composer);
                    augmentResults(context, initialized);
                    const initializerNode = (initialized.output ?? prop.initializer) as unknown as Located & ExpressionLite;
                    const initializerType = context.getType(initializerNode);
                    if (initializerType)
                        prop.type = (prop.readonly ? initializerType : initializerType.kind === 'literal' ? initializerType.parent : initializerType) as Type<any>;
                }
                const propType = prop.type!;
                if (!propType)
                {
                    context.reportRecoverableError(`Could not determine the type of property '${prop.name}' of class ${classDecl.name}`, (prop as unknown as { loc?: never }).loc as never);
                    return;
                }
                if (prop.static)
                {
                    if (self.staticType.kind === 'object')
                        self.staticType.properties.set(prop.name, {
                            optional: !!prop.initializer || isAssignableTo(propType, undefinedType),
                            readonly: prop.readonly,
                            type: propType
                        });
                    else
                        throw new Error('NotImplemented')
                }
                else
                    if (self.instanceType.kind === 'object')
                        self.instanceType.properties.set(prop.name, {
                            optional: !!prop.initializer || isAssignableTo(propType, undefinedType),
                            readonly: prop.readonly,
                            // names of THIS module (`block: Block | null`) are bound here: an importing module may not have them in scope
                            type: bindReferences(propType, classDecl.name, targetName => { const found = typeParamNames.has(targetName) ? undefined : context.lookupVariable(targetName)?.type; return found?.kind === 'typeRef' ? resolveDeclared(context, found) : found; }, 0)
                        });
                    else
                        throw new Error('NotImplemented')
            };
            for (const prop of classDecl.properties)
            {
                if ((prop as { inherited?: boolean }).inherited || (prop as { synthetic?: boolean }).synthetic)
                    continue;
                if (prop.static && !prop.type && prop.initializer && mentionsName(prop.initializer, classDecl.name))
                    deferredStatics.push(prop);
                else
                    inferProperty(prop);
            }

            // ════════════════════════════════════════════════════════════
            // PASS 1 — register every method/accessor SIGNATURE up front,
            // before checking any body. This is what makes hoisting work:
            // by the time ANY method body gets walked (pass 2, below),
            // self.instanceType/staticType already lists every method and
            // accessor on the class, regardless of source order — so
            // `this.methodDeclaredLater()` resolves correctly.
            //
            // This only reads method.parameters[i].paramType.internalType
            // and method.returnType?.internalType — the same fields the
            // original code read directly in the signature object literal
            // without a preceding per-method inferType call. That's the
            // load-bearing assumption here: these are resolved by something
            // independent of body-walking (a type-annotation-resolution
            // step), not as a side effect of composer.inferType(method, …).
            // If that's ever NOT true for some declaration (e.g. a method
            // whose return type is only inferred from its body, with no
            // explicit annotation), this signature will read as unresolved
            // at this point and you'd need a placeholder/deferred type
            // instead — flagging this rather than silently assuming it
            // never happens.
            // ════════════════════════════════════════════════════════════

            // plain JavaScript: a parameter of a method or of the constructor holds any value, whatever its default (as for a function
            // declared in a function); before the signatures, so that calls inferred ahead of a body pass it a box
            if (isJavaScriptModule(context))
                for (const member of [...classDecl.methods, ...(classDecl.constructor ? [classDecl.constructor] : [])])
                    for (const parameter of member.parameters ?? [])
                        (parameter as { declaredType?: Type<any> }).declaredType ??= anyType;

            for (const method of classDecl.methods)
            {
                const signature = {
                    kind: 'function' as const,
                    parameters: method.parameters.map(p => ({
                        name: p.name,
                        // (as for a class another module declares: _declare.ts)
                        optional: !!p.optional || (p as { initializer?: unknown }).initializer !== undefined,
                        // (in .tsn, one typed by its default gets it when the body is walked: pass 2)
                        type: p.declaredType!,
                        rest: p.rest ?? false
                    })),
                    // no annotation and no `return value` anywhere in the body: `void` (callers may be inferred before the body is)
                    returnType: (method as { isGenerator?: boolean }).isGenerator ? undefined! : method.returnType ?? (!returnsAValue(method.body) ? semanticVoidType : undefined)!,
                    typeParams: method.generic ?? []
                };

                if (method.static)
                    if (self.staticType.kind === 'object')
                        self.staticType.properties.set(method.name, { optional: false, readonly: false, type: signature });
                    else
                        throw new Error('NotImplemented')
                else
                    if (self.instanceType.kind === 'object')
                        self.instanceType.properties.set(method.name, { optional: false, readonly: false, type: signature });
                    else
                        throw new Error('NotImplemented')
            }

            // property hooks: a plain class that defines `__get(key: string)` answers `o[k]` / `o.name` for names it does not declare
            // (the language feature behind `Proxy`; the core knows no class name). `__set` / `__has` / `__delete` are used at emit time.
            const getHook = self.instanceType.kind === 'object' ? self.instanceType.properties.get('__get')?.type : undefined;
            // a base made by a constructor function (`extends makeBase(..)`) has members that exist only at run time: any name reads as `unknown`
            if (!isNative && (base?.type as { constructorValueBase?: boolean } | undefined)?.constructorValueBase && self.instanceType.kind === 'object' && !self.instanceType.indexSignature)
                self.instanceType.indexSignature = { keyType: stringType, valueType: unknownType };
            if (!isNative && getHook?.kind === 'function' && self.instanceType.kind === 'object')
                self.instanceType.indexSignature = { keyType: stringType, valueType: getHook.returnType };

            adoptRuntimeArrayMembers(self);

            // Same caveat as methods above: this assumes prop.type.internalType
            // for an accessor is resolvable from its annotation alone. If your
            // language allows an accessor's type to be OMITTED and inferred
            // from the getter's return statement, that inference itself needs
            // the body walked — which is exactly the chicken-and-egg problem
            // hoisting is trying to avoid, and would need a different strategy
            // (e.g. requiring explicit accessor types, at least for anything
            // referenced by another member before its declaration).
            for (const prop of classDecl.accessors)
            {
                // (an unannotated getter: typed from its body in pass 2, below)
                const propType = prop.type ?? unknownType;
                const readonly = !classDecl.accessors.some(a => !a.static && a.name === prop.name && a.kind === 'set');

                if (prop.static)
                    if (self.staticType.kind === 'object')
                        self.staticType.properties.set(prop.name, { optional: isAssignableTo(propType, undefinedType), readonly, type: propType });
                    else
                        throw new Error('NotImplemented')
                else
                    if (self.instanceType.kind === 'object')
                        self.instanceType.properties.set(prop.name, { optional: isAssignableTo(propType, undefinedType), readonly, type: propType });
                    else
                        throw new Error('NotImplemented')
            }

            // ════════════════════════════════════════════════════════════
            // PASS 2 — now that every method/accessor signature is known,
            // walk each body. `this.somethingDeclaredLater()` now resolves
            // because self.instanceType/staticType was fully populated in
            // pass 1, above, before any of this runs.
            // ════════════════════════════════════════════════════════════

            // an unannotated method gets its return type from its body, so the methods it calls are walked before it
            // (unannotated getters first: the methods reading them need their type)
            const untypedGetters = new Map(classDecl.accessors.filter(a => a.kind === 'get' && !a.type).map(a => [`__get_${a.name}`, a]));
            const ordered = orderByCalls(classDecl.methods);
            const walkOrder = [...ordered.filter(method => untypedGetters.has(method.name)), ...ordered.filter(method => !untypedGetters.has(method.name))];
            for (const method of walkOrder)
            {
                context.enterScope(method);
                // (the class whose body this is, for every method, static ones too: what may use its private members)
                context.registerVariable({ name: enclosingClassVariable, type: self, mutable: false, exported: false });
                if (!method.static)
                    context.registerVariable({
                        name: 'this',
                        type: self,
                        mutable: false,
                        exported: false,
                    });
                context.exitScope(method);
                augmentResults(context, composer.inferType(method as Located & ClassMethod<Type<any>>, context, composer))
                // no annotation: the signature registered in pass 1 gets the type the body returns, for the callers inferred after this class
                const target = method.static ? self.staticType : self.instanceType;
                const registered = target.kind === 'object' ? target.properties.get(method.name)?.type : undefined;
                if (registered?.kind === 'function' && !registered.returnType && method.returnType)
                    registered.returnType = method.returnType;
                // a generator method: its calls give its class, whatever was written
                const generatorType = (method as { generatorType?: Type<any> }).generatorType;
                if (registered?.kind === 'function' && generatorType)
                    registered.returnType = generatorType;
                // the same for the parameters, typed by their defaults: updated in place, calls inferred before hold the same object
                if (registered?.kind === 'function')
                    registered.parameters.forEach((parameter, index) =>
                    {
                        parameter.type ??= method.parameters[index]!.declaredType!;
                    });

                const accessor = untypedGetters.get(method.name);
                const accessorType = accessor && registered?.kind === 'function' ? registered.returnType : undefined;
                const property = accessor && target.kind === 'object' ? target.properties.get(accessor.name) : undefined;
                if (accessor && accessorType && property)
                {
                    property.type = accessorType;
                    Object.assign(accessor, { type: accessorType, returnType: method.returnType });
                }
            }

            // accessor bodies were moved into the `__get_x` / `__set_x` methods (inferred above)
            for (const prop of deferredStatics)
                inferProperty(prop);

            if (classDecl.constructor)
            {
                context.enterScope(classDecl.constructor);

                context.registerVariable({ name: enclosingClassVariable, type: self, mutable: false, exported: false });
                context.registerVariable({
                    name: 'this',
                    type: self,
                    mutable: false,
                    exported: false,
                });
                augmentResults(context, composer.inferType(classDecl.constructor as Located & ClassMethod<Type<any>>, context, composer))

                context.exitScope(classDecl.constructor);

                context.setType(classDecl.constructor, self);
            }

            return context;
        })
{

}

/**
 * `this` in a static member is the class that declares it: `this.count` -> `Counter.count`.
 * Unlike JavaScript, it stays that class when a subclass calls the inherited member.
 */
function desugarStaticThis(classDecl: Located & ClassDeclaration<Type<any>>): void
{
    const rename = (node: unknown, seen: Set<unknown>): void =>
    {
        if (!node || typeof node !== 'object' || seen.has(node))
            return;
        seen.add(node);
        if (Array.isArray(node))
            return node.forEach(item => rename(item, seen));
        const record = node as Record<string, unknown>;
        if (record['type'] === ExpressionType.ParameterExpression && record['name'] === 'this')
            record['name'] = classDecl.name;
        // a nested function or class has a `this` of its own; an arrow shares ours
        if (record['type'] === 'function-declaration' && !record['isArrow'] || record['statementKind'] === 'class-declaration')
            return;
        for (const key of Object.keys(record))
            if (key !== 'loc' && key !== 'declaredType' && key !== 'returnType')
                rename(record[key], seen);
    };
    const seen = new Set<unknown>();
    for (const method of classDecl.methods)
        if (method.static)
            rename(method.body, seen);
    for (const property of classDecl.properties)
        if (property.static)
            rename(property.initializer, seen);
}

/**
 * `class P { v = 7 }` -> the constructor starts with `this.v = 7;` (created when the class has none).
 * Idempotent: the initializers are consumed from the declaration's point of view once prepended.
 */
function desugarFieldInitializers(classDecl: Located & ClassDeclaration<Type<any>>, context: TypeInferenceContext<any>): void
{
    const marked = classDecl as { fieldInitializersDesugared?: boolean };
    if (marked.fieldInitializersDesugared)
        return;
    marked.fieldInitializersDesugared = true;

    const initialized = classDecl.properties.filter(property => !property.static && property.initializer);
    if (!initialized.length)
        return;

    const assignment = context.operators.getAllForSymbol('=');
    const statements = initialized.map(property =>
    {
        const loc = property.initializer!.loc;
        const target = Object.assign(
            new MemberExpression(
                Object.assign(new ParameterExpression('this'), { loc }) as any,
                Object.assign(new ConstantExpression(property.name), { loc }) as any,
                false),
            { loc });
        const assign = Object.assign(new BinaryExpression(target as any, '=', property.initializer as any), { loc, overloads: assignment });
        return { statementKind: 'expression', expression: assign, loc } as unknown as Located & Statement;
    });

    const existing = classDecl.constructor;
    if (existing?.body)
    {
        existing.body.statements.unshift(...statements);
        return;
    }

    (classDecl as { constructor: unknown }).constructor = {
        type: 'function-declaration',
        name: 'constructor',
        isAsync: false,
        parameters: [],
        body: { statementKind: 'block', statements, loc: classDecl.loc },
        visibility: 'public',
        static: false,
        loc: classDecl.loc,
        // made only to run the field initializers: with a base class it must forward to `super(...)` first
        synthesizedForInitializers: true,
    };
}


/**
 * `class D extends f(..)` where `f` returns `new () => T`: the instance type of the synthetic base is `T`'s members; the prototype chain is
 * linked at run time (the emit reads `prototype` from the constructor function the call returns).
 */
function inheritFromConstructorValue(classDecl: Located & ClassDeclaration<Type<any>>, extendsNode: Located, context: TypeInferenceContext<any>, composer: TypeInferenceAnalyzer<any>): { type: ClassType<any> }
{
    augmentResults(context, composer.inferType(extendsNode as LocatedASTNode, context, composer));
    const callee = context.lookupVariable(baseClassName(classDecl)!)?.type;
    const returned = (callee?.kind === 'function' ? callee.returnType : undefined) as { constructors?: { returnType?: Type<any> }[] } | undefined;
    let instance: Type<any> | undefined = returned?.constructors?.[0]?.returnType;
    if (instance?.kind === 'typeRef' && instance.name)
    {
        const declared = context.lookupVariable(instance.name)?.type;
        instance = declared?.kind === 'typeRef' && declared.base ? declared.base : declared ?? instance;
    }
    const properties = instance?.kind === 'object' ? new Map(instance.properties) : new Map();
    return {
        type: {
            kind: 'class',
            name: `${classDecl.name}$base`,
            constructors: [],
            instanceType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties },
            staticType: { kind: 'object', callSignatures: [], indexSignature: undefined, properties: new Map<PropertyKey, any>() },
            interfaces: [],
            native: false,
            constructorValueBase: true,
            ownMethods: new Set(),
        } as unknown as ClassType<any>,
    };
}

/**
 * `class D extends B`: the base is inferred first, its (non-static) fields become the prefix of D's layout
 * (so a `D*` is also a valid `B*`), and D gets a constructor forwarding to `super(...)` when it has none.
 * Returns `undefined` without a base class, `null` when the base cannot be resolved (error reported).
 */
function inheritFromBase(classDecl: Located & ClassDeclaration<Type<any>>, context: TypeInferenceContext<any>, composer: TypeInferenceAnalyzer<any>, isNative: boolean): { type: ClassType<any>, failed?: boolean } | undefined
{
    const baseName = baseClassName(classDecl);
    if (!baseName)
        return undefined;

    // `class D extends makeBase(..)`: the base is a constructor FUNCTION made at run time (plain classes only; `extendWalker`)
    const extendsNode = classDecl.extends as unknown as (Located & { type?: string }) | undefined;
    if (!isNative && extendsNode?.type === ExpressionType.CallExpression && isFunctionValue(context, context.lookupVariable(baseName)?.type))
        return inheritFromConstructorValue(classDecl, extendsNode, context, composer);

    const variable = context.lookupVariable(baseName);
    const baseDecl = (localBaseClasses.get(classDecl) as (Located & ClassDeclaration<any>) | undefined)
        ?? findClassDeclaration(context, baseName, variable?.type.kind === 'typeRef' ? variable.type.modulePath : undefined);
    // a base class of ANOTHER module is not inferred here (its names are not in scope): its module infers it, or its declaration is read lazily (import cycles)
    const moduleStatements = (context as { moduleProgram?: { statements?: unknown[] } }).moduleProgram?.statements;
    const declaredHere = !moduleStatements || moduleStatements.some(statement => statement === baseDecl
        || (statement as { statementKind?: string; declaration?: unknown }).statementKind === 'export-declaration' && (statement as { declaration?: unknown }).declaration === baseDecl);
    if (baseDecl && baseDecl !== classDecl && declaredHere && !(baseDecl as { inferenceStarted?: boolean }).inferenceStarted)
        augmentResults(context, composer.inferType(baseDecl as LocatedASTNode, context, composer));

    const baseType = resolveClassType(context, context.lookupVariable(baseName)?.type);
    if (!baseType)
    {
        context.reportRecoverableError(`Cannot resolve base class '${baseName}'`, classDecl.loc);
        // (not `null`: the natively compiled dialect cannot tell it from the `undefined` of "no base class")
        return { type: undefined as unknown as ClassType<any>, failed: true };
    }

    if (baseDecl && isNative)
    {
        const own = new Set(classDecl.properties.map(property => property.name));
        const inherited = baseDecl.properties
            .filter(property => !property.static)
            .map(property => ({ ...property, inherited: true }));
        const inheritedNames = new Set(inherited.map(property => property.name));
        const properties = classDecl.properties as unknown as ClassProperty<Type<any>>[];
        // a redeclared field keeps the base's slot
        for (let i = properties.length - 1; i >= 0; i--)
            if (inheritedNames.has(properties[i]!.name))
                properties.splice(i, 1);
        properties.unshift(...inherited as unknown as ClassProperty<Type<any>>[]);
        void own;

        if ((!classDecl.constructor || isSynthesizedForInitializers(classDecl)) && baseDecl.constructor)
            (classDecl as { constructor: unknown }).constructor = { ...(forwardingConstructor(classDecl, baseDecl) as object), implicit: true };
    }
    if (baseDecl && !isNative && (!classDecl.constructor || isSynthesizedForInitializers(classDecl)) && baseDecl.constructor)
        (classDecl as { constructor: unknown }).constructor = { ...(forwardingConstructor(classDecl, baseDecl) as object), implicit: true };
    return { type: baseType };
}


/**
 * Classes of an inheritance hierarchy (they extend something, or something extends them) dispatch
 * their instance methods through a per-class table: slots = base slots, then the new methods.
 */
function computeVirtualSlots(classDecl: Located & ClassDeclaration<Type<any>>, base: ClassType<any> | undefined, context: TypeInferenceContext<any>): string[] | undefined
{
    const ownMethods = classDecl.methods.filter(method => !method.static).map(method => method.name);
    if (base)
    {
        const slots: string[] = base.virtualSlots ? [...base.virtualSlots] : [];
        for (const name of ownMethods)
            if (!slots.includes(name))
                slots.push(name);
        return slots;
    }
    // (a generic subclass is not in its module's program: only its clones are, and they may be elsewhere)
    // (`export class B extends A` is a class declaration inside an export declaration)
    const hasSubclass = !!(classDecl as { extendedByTemplate?: boolean }).extendedByTemplate || [...context.modules.values()].some(module => module.output?.program?.statements.some(statement =>
    {
        const declaration = 'statementKind' in statement && statement.statementKind === 'export-declaration'
            ? (statement as { declaration?: unknown }).declaration as typeof statement | undefined : statement;
        return !!declaration && 'statementKind' in declaration && declaration.statementKind === 'class-declaration'
            && baseClassName(declaration as ClassDeclaration<any>) === classDecl.name;
    }));
    return hasSubclass ? ownMethods : undefined;
}

/** the hidden first field of a class that has a vtable: `i8**` */
function vtableProperty(classDecl: Located & ClassDeclaration<Type<any>>): ClassProperty<Type<any>>
{
    return {
        statementKind: 'class-property',
        name: '__vtable',
        type: { kind: 'native', native: { kind: 'ptr', to: { kind: 'ptr', to: { kind: 'i8' } } } },
        visibility: 'public',
        static: false,
        readonly: false,
        synthetic: true,
        loc: classDecl.loc,
    } as unknown as ClassProperty<Type<any>>;
}


/**
 * `get x(): T {..}` / `set x(v: T) {..}` become the methods `__get_x(): T` / `__set_x(v: T): void`.
 * The accessor entries stay in `classDecl.accessors` (they declare the property `x`); member reads and
 * writes of `x` are turned into calls of these methods at emit time.
 */
function desugarAccessors(classDecl: Located & ClassDeclaration<Type<any>>): Map<string, { get: boolean; set: boolean; static: boolean }>
{
    const accessors = new Map<string, { get: boolean; set: boolean; static: boolean }>();
    for (const accessor of classDecl.accessors)
    {
        if (!accessor.body)
            continue;
        const entry = accessors.get(accessor.name) ?? { get: false, set: false, static: accessor.static };
        entry[accessor.kind] = true;
        accessors.set(accessor.name, entry);
        (classDecl.methods as unknown as unknown[]).push({
            type: 'function-declaration',
            name: `__${accessor.kind}_${accessor.name}`,
            isAsync: false,
            parameters: accessor.kind === 'set' ? (accessor.parameters ?? []) : [],
            returnType: accessor.kind === 'get' ? accessor.type : semanticVoidType,
            body: accessor.body,
            visibility: accessor.visibility,
            static: accessor.static,
            loc: accessor.loc,
        });
    }
    return accessors;
}

function isSynthesizedForInitializers(classDecl: Located & ClassDeclaration<Type<any>>): boolean
{
    return !!(classDecl.constructor as { synthesizedForInitializers?: boolean } | undefined)?.synthesizedForInitializers;
}

/** a constructor taking the base constructor's parameters and forwarding them to `super(...)` (then running the class's own field initializers) */
function forwardingConstructor(classDecl: Located & ClassDeclaration<Type<any>>, baseDecl: Located & ClassDeclaration<any>): unknown
{
    const initializers = isSynthesizedForInitializers(classDecl) ? [...classDecl.constructor!.body!.statements] : [];
    const parameters = baseDecl.constructor!.parameters.map(parameter => ({ ...parameter }));
    const loc = classDecl.loc;
    const superCall = Object.assign(new CallExpression(
        undefined as any,
        Object.assign(new ParameterExpression('super'), { loc }) as any,
        parameters.map(parameter => Object.assign(new ParameterExpression(String(parameter.name)), { loc })) as any,
        false), { loc });
    return {
        type: 'function-declaration',
        name: 'constructor',
        isAsync: false,
        parameters,
        body: { statementKind: 'block', statements: [{ statementKind: 'expression', expression: superCall, loc }, ...initializers], loc },
        visibility: 'public',
        static: false,
        loc,
    };
}


/** `constructor(public readonly x: T)`: declares property `x` and the constructor starts with `this.x = x;` */
function desugarParameterProperties(classDecl: Located & ClassDeclaration<Type<any>>, context: TypeInferenceContext<any>): void
{
    const constructor = classDecl.constructor;
    const marked = classDecl as { parameterPropertiesDesugared?: boolean };
    if (!constructor?.body || marked.parameterPropertiesDesugared)
        return;
    marked.parameterPropertiesDesugared = true;
    const assignments: unknown[] = [];
    for (const parameter of constructor.parameters as unknown as { name: unknown; declaredType?: Type<any>; propertyModifiers?: { visibility?: string; isReadonly?: boolean }; optional?: boolean; loc: any }[])
    {
        if (!parameter.propertyModifiers || typeof parameter.name !== 'string')
            continue;
        const loc = parameter.loc;
        (classDecl.properties as unknown as unknown[]).push({
            statementKind: 'class-property', name: parameter.name, type: parameter.declaredType ?? { kind: 'primitive', name: 'unknown' },
            visibility: parameter.propertyModifiers.visibility ?? 'public', static: false, readonly: !!parameter.propertyModifiers.isReadonly, optional: !!parameter.optional, loc,
        });
        const target = Object.assign(new MemberExpression(Object.assign(new ParameterExpression('this'), { loc }) as any, Object.assign(new ConstantExpression(parameter.name), { loc }) as any, false), { loc });
        const assign = Object.assign(new BinaryExpression(target as any, '=', Object.assign(new ParameterExpression(parameter.name), { loc }) as any), { loc, overloads: context.operators.getAllForSymbol('=') });
        assignments.push({ statementKind: 'expression', expression: assign, loc });
    }
    // after the defaults of the parameters (`constructor(public n = 7)` stores the defaulted `n`)
    let at = 0;
    while ((constructor.body.statements[at] as { isParameterInit?: boolean } | undefined)?.isParameterInit)
        at++;
    constructor.body.statements.splice(at, 0, ...assignments as never[]);
}


/** does `node` contain `return <expression>` (nested functions and classes excluded)? */
function returnsAValue(node: unknown, seen = new Set<object>()): boolean
{
    if (typeof node !== 'object' || node === null || seen.has(node))
        return false;
    seen.add(node);
    const candidate = node as { statementKind?: string; type?: string; value?: unknown };
    if (candidate.statementKind === 'return')
        return candidate.value !== undefined;
    if (candidate.type === 'function-declaration' || candidate.statementKind === 'class-declaration')
        return false;
    for (const child of Array.isArray(node) ? node : Object.values(node))
        if (returnsAValue(child, seen))
            return true;
    return false;
}


/** the methods with an unannotated return type come after the methods of the class their body mentions (callees first); the others keep their place */
function orderByCalls<TMethod extends { name: string; returnType?: unknown; body?: unknown; isGenerator?: boolean }>(methods: TMethod[]): TMethod[]
{
    const byName = new Map(methods.map(method => [method.name, method]));
    const mentioned = (method: TMethod): TMethod[] =>
    {
        const found = new Set<TMethod>();
        const seen = new Set<object>();
        const visit = (node: unknown): void =>
        {
            if (typeof node === 'string')
            {
                const callee = byName.get(node);
                if (callee && callee !== method)
                    found.add(callee);
                return;
            }
            if (typeof node !== 'object' || node === null || seen.has(node))
                return;
            seen.add(node);
            for (const [key, value] of Object.entries(node))
                if (key !== 'loc' && key !== 'parent')
                    visit(value);
        };
        visit(method.body);
        return [...found];
    };
    // (what a generator method gives is its class, known once its body is walked, whatever is written)
    const incomplete = (method: TMethod): boolean => !method.returnType || !!method.isGenerator;
    const ordered: TMethod[] = [];
    const state = new Map<TMethod, 'visiting' | 'done'>();
    const place = (method: TMethod): void =>
    {
        if (state.has(method))
            return;
        state.set(method, 'visiting');
        if (incomplete(method))
            for (const callee of mentioned(method))
                if (incomplete(callee))
                    place(callee);
        ordered.push(method);
        state.set(method, 'done');
    };
    // annotated methods first: their signatures are complete anyway, and unannotated callers can use them at once
    for (const method of methods.filter(candidate => candidate.isGenerator))
        place(method);
    for (const method of methods.filter(candidate => candidate.returnType))
        place(method);
    for (const method of methods)
        place(method);
    return ordered;
}


/** a name that stands for a function: declared here, or an import of a module that exports one (followed through re-exports) */
function isFunctionValue(context: TypeInferenceContext<any>, type: Type<any> | undefined): boolean
{
    return resolveImportedFunction(context, type)?.kind === 'function';
}

/** the function type a name stands for: itself, or the export of the module it is imported from (followed through re-exports); otherwise what it was */
export function resolveImportedFunction(context: TypeInferenceContext<any>, type: Type<any> | undefined): Type<any> | undefined
{
    for (let depth = 0; type && depth < 8; depth++)
    {
        if (type.kind !== 'typeRef' || !type.modulePath || !type.name)
            return type;
        const next: Type<any> | undefined = context.modules.get(type.modulePath)?.output?.exports[type.name];
        if (!next || next === type)
            return type;
        type = next;
    }
    return type;
}

/** a clone of a generic native class remembers what it was cloned from: `Set<number>` is `Set$number` to the backend, and still a `Set` of numbers to the rest */
function monomorphicOriginOf(declaration: unknown): { templateName?: string; cloneTypeArgs?: Type<any>[] }
{
    const origin = (declaration as { monomorphicOrigin?: { template: { name: string }; typeArgs: Type<any>[] } }).monomorphicOrigin;
    return origin ? { templateName: origin.template.name, cloneTypeArgs: origin.typeArgs } : {};
}

/** whether `node` refers to `name` (a parameter expression of that name, not inside a nested function's own declarations) */
function mentionsName(node: unknown, name: string, seen = new Set<object>()): boolean
{
    if (!node || typeof node !== 'object' || seen.has(node))
        return false;
    seen.add(node);
    if (Array.isArray(node))
        return node.some(item => mentionsName(item, name, seen));
    const record = node as Record<string, unknown>;
    if (record['type'] === 'param' && record['name'] === name)
        return true;
    return Object.keys(record).some(key => key !== 'loc' && mentionsName(record[key], name, seen));
}
