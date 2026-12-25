/**
 * Call sites of the templates of `_monomorphize.ts`: the type arguments are the explicit ones, else bound from the
 * arguments; the template is cloned for them (a method becomes a free function taking `this`), the clone and the
 * classes it needs are inferred in the program scope, and the call is rewritten to call the clone.
 */
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { ParameterExpression, type CallExpression } from '../../../../parser/expressions/index.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { PipelineRunResult } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { TypeInferenceAnalyzer, TypeInferenceContext } from '../type-inference.js';
import { bindTypeParams } from './call.js';
import { insertImplicitCast } from './_implicit-casts.js';
import { baseClassName, findClassDeclaration } from './_inheritance.js';
import { hiddenConstructorArgumentsOf } from '../../../runtime-classes.js';
import { cloneWith, isObject, monomorphizerOf, type MethodTemplate, type Monomorphizer, type Node } from './_monomorphize.js';
import { widen } from './_narrowing.js';
import type { ClassTemplate } from './_templates.js';
import { typedArrayOf, type Type } from './_types.js';

type Context = TypeInferenceContext<any>;
type Walker = TypeInferenceAnalyzer<any>;
type Call = CallExpression<any, any> & Partial<Located>;

interface TemplateCall
{
    /** the name the template is known by (`run`, `Box.map`, `Box$Vec.with`) */
    template: string;
    /** the stem of the clone names */
    name: string;
    declaration: Node;
    /** the type parameters of the enclosing class, for an instance method */
    classBindings: Map<string, unknown>;
    /** the receiver of an instance method, already inferred: passed as `this` */
    receiver?: { expression: ExpressionLite; className: string };
    /** the class a static method belongs to (an instance method belongs to its receiver's): its clones may use the class's private and protected members */
    owner?: string;
}

function monomorphizer(context: Context): Monomorphizer | undefined
{
    return monomorphizerOf((context as { moduleProgram?: object }).moduleProgram);
}

/** infers a module-level declaration made during inference: in the program scope, then back to the use */
function inferInProgramScope(declaration: Node, context: Context, walker: Walker): void
{
    const scopes = context as unknown as { scopeStack: Context['currentScope'][]; currentScope: Context['currentScope'] };
    const inner = scopes.scopeStack.splice(1);
    const savedScope = scopes.currentScope;
    scopes.currentScope = scopes.scopeStack[0]!;
    try
    {
        augmentResults(context, walker.inferType(declaration as unknown as LocatedASTNode, context, walker));
    }
    finally
    {
        scopes.scopeStack.push(...inner);
        scopes.currentScope = savedScope;
    }
}

function inferPendingClasses(mono: Monomorphizer, context: Context, walker: Walker): void
{
    // they can name each other: each is also found on demand by its name
    const pending = (context as { pendingTopLevel?: Map<string, unknown> }).pendingTopLevel;
    // what an imported template needs comes first
    for (const declaration of mono.pendingImports.splice(0))
    {
        mono.imported(declaration);
        inferInProgramScope(declaration, context, walker);
    }
    // a clone can need others (`Box<T>` holding an `Inner<T>`): all are made known before any is inferred
    const classes: Node[] = [];
    while (mono.pendingClasses.length)
    {
        const declaration = mono.pendingClasses.shift()!;
        mono.rewrite(declaration);
        classes.push(declaration);
        pending?.set(declaration.name as string, declaration);
    }
    for (const declaration of classes)
    {
        pending?.delete(declaration.name as string);
        inferInProgramScope(declaration, context, walker);
    }
    if (mono.pendingClasses.length)
        inferPendingClasses(mono, context, walker);
}

/** `i32[]` as a type made by inference: the copy of `TypedArray` for the element, made here if no source wrote it */
export function nativeArray(element: any, context: Context, walker: Walker): any
{
    const mono = monomorphizer(context);
    const name = mono?.has('TypedArray') ? mono.specializeClass(mono.templateName('TypedArray'), [element]) : undefined;
    if (!name)
        return typedArrayOf(element);
    inferPendingClasses(mono!, context, walker);
    return { kind: 'typeRef', name, typeArgs: [] };
}

/** a type argument as it can be written in a clone: `Box<Vec>` by the name of its specialization, no literal types */
function concrete(type: any, mono: Monomorphizer): any
{
    const plain = widen(type) ?? type;
    if (plain?.kind === 'literal')
        return plain.parent;
    if (plain?.kind === 'typeRef' && plain.base?.kind === 'class' && plain.typeArgs?.length && mono.has(plain.base.name))
    {
        const name = mono.specializeClass(mono.templateName(plain.base.name), plain.typeArgs.map((arg: unknown): unknown => concrete(arg, mono)));
        if (name)
            return { kind: 'typeRef', name, typeArgs: [] };
    }
    return plain;
}

/** `bindTypeParams`, also seeing through specialized classes: `Box<T>` against a `Box$Vec` binds `T` to `Vec` */
function bind(parameter: any, argument: any, names: Set<string>, bindings: Map<string, any>, mono: Monomorphizer): void
{
    if (!parameter || !argument)
        return;
    const actual = widen(argument) ?? argument;
    const templateName = parameter.kind === 'typeRef' && parameter.typeArgs?.length ? parameter.base?.name ?? parameter.name : undefined;
    if (templateName && mono.has(templateName))
    {
        const made = mono.classes.get((actual.kind === 'class' ? actual.name : actual.base?.name ?? actual.name) as string);
        if (made?.template === mono.templateName(templateName))
        {
            parameter.typeArgs.forEach((typeArg: unknown, i: number) =>
            {
                bind(typeArg, made!.typeArgs[i], names, bindings, mono);
            });
            return;
        }
    }
    if (parameter.kind === 'function' && actual.kind === 'function')
    {
        bind(parameter.returnType, actual.returnType, names, bindings, mono);
        parameter.parameters.forEach((callbackParameter: any, i: number) => bind(callbackParameter.type, actual.parameters[i]?.type, names, bindings, mono));
        return;
    }
    bindTypeParams(parameter, actual as Type<any>, names, bindings);
}

function inferArgument(expression: Call, index: number, context: Context, walker: Walker): Type<any> | undefined
{
    const result = walker.inferType(expression.arguments[index] as unknown as LocatedASTNode, context, walker);
    augmentResults(context, result);
    if (result.output)
        expression.arguments[index] = result.output as never;
    return context.getType(expression.arguments[index] as ExpressionLite) as Type<any> | undefined;
}

function inferTemplateCall(target: TemplateCall, expression: Call, context: Context, walker: Walker, mono: Monomorphizer): PipelineRunResult<LocatedASTNode>
{
    const generic = target.declaration.generic as { name: string; default?: unknown; constraint?: unknown }[];
    const parameters = (target.declaration.parameters ?? []) as { name: string; declaredType?: any }[];
    const names = new Set(generic.map(param => param.name));
    // the method's own type parameters shadow the class's
    const outer = new Map([...target.classBindings].filter(([name]) => !names.has(name)));
    const declared = parameters.map(parameter => outer.size ? cloneWith(parameter.declaredType, outer) : parameter.declaredType);

    const bindings = new Map<string, any>();
    generic.forEach((param, i) =>
    {
        const explicit = expression.typeArgs?.[i];
        if (explicit)
            bindings.set(param.name, concrete(explicit, mono));
    });

    // arrows with unannotated parameters come last: they take their types from what the other arguments bound
    const contextual: number[] = [];
    for (let i = 0; i < expression.arguments.length; i++)
    {
        const argument = expression.arguments[i] as unknown as { type?: string; name?: unknown; parameters?: { declaredType?: unknown }[] };
        if (argument.type === 'function-declaration' && typeof argument.name === 'string' && argument.name.startsWith('anonymous<') && argument.parameters?.some(parameter => !parameter.declaredType))
        {
            contextual.push(i);
            continue;
        }
        bind(declared[i], inferArgument(expression, i, context, walker), names, bindings, mono);
    }
    for (const i of contextual)
    {
        const callback = declared[i] as { kind?: string; parameters?: { type?: unknown; rest?: boolean }[] } | undefined;
        const lambda = expression.arguments[i] as unknown as { parameters: { declaredType?: unknown; rest?: boolean }[] };
        if (callback?.kind === 'function')
            lambda.parameters.forEach((parameter, j) =>
            {
                const expected = callback.parameters![j]?.type;
                // (a `...rest` facing single parameters takes an array of them)
                if (!parameter.declaredType && expected && (!parameter.rest || callback.parameters![j]!.rest))
                    parameter.declaredType = cloneWith(expected, bindings);
            });
        mono.rewrite(lambda);
        inferPendingClasses(mono, context, walker);
        bind(declared[i], inferArgument(expression, i, context, walker), names, bindings, mono);
    }

    for (const param of generic)
        if (!bindings.has(param.name))
        {
            const fallback = param.default ?? param.constraint;
            if (!fallback)
                return context.reportRecoverableError(`Cannot infer the type argument '${param.name}' of '${target.template}': write it explicitly`, expression.loc!) as PipelineRunResult<LocatedASTNode>;
            bindings.set(param.name, concrete(fallback, mono));
        }
    for (const [name, type] of bindings)
        bindings.set(name, concrete(type, mono));

    const mangled = mono.mangle(target.name, generic.map(param => mono.keyOf(bindings.get(param.name))));
    const clone = mono.specializeFunction(mangled, target.template, target.declaration, new Map([...outer, ...bindings]));
    if (clone)
    {
        // (a clone is a free function: it says which class's body it comes from, for the members only that class, or its subclasses, may use)
        const owner = target.owner ?? target.receiver?.className;
        if (owner)
            (clone as { enclosingClass?: string }).enclosingClass = owner;
        if (target.receiver)
            (clone.parameters as unknown[]).unshift({
                name: 'this', type: 'parameter-declaration', declaredType: { kind: 'typeRef', name: target.receiver.className, typeArgs: [] },
                mutable: false, optional: false, exported: false, rest: false, initializer: undefined, loc: (clone as { loc?: unknown }).loc,
            });
        inferPendingClasses(mono, context, walker);
        // registered before its body is inferred: it may call itself
        context.scopeStack[0]!.variables.set(mangled, {
            name: mangled, mutable: false, exported: false,
            type: {
                kind: 'function',
                parameters: (clone.parameters as { declaredType?: unknown }[]).map(parameter => ({ ...parameter, type: parameter.declaredType })),
                returnType: clone.returnType,
            },
        } as never);
        inferInProgramScope(clone, context, walker);
    }
    const signature = mono.functions.get(mangled)! as { parameters: { declaredType?: Type<any> }[]; returnType: Type<any> };

    if (target.receiver)
        (expression.arguments as unknown[]).unshift(target.receiver.expression);
    const callee = Object.assign(new ParameterExpression(mangled), { loc: expression.loc });
    const call = expression as unknown as { source: unknown; method: unknown; typeArgs: unknown };
    call.source = undefined;
    call.method = callee;
    call.typeArgs = undefined;
    augmentResults(context, walker.inferType(callee as unknown as LocatedASTNode, context, walker));

    for (let i = 0; i < expression.arguments.length; i++)
    {
        const argument = expression.arguments[i] as ExpressionLite;
        expression.arguments[i] = insertImplicitCast(argument, context.getType(argument), signature.parameters[i]?.declaredType, context) as never;
    }
    context.setType(expression, signature.returnType);
    return context as unknown as PipelineRunResult<LocatedASTNode>;
}

/** the name of a method called as `source.name(..)` */
function methodName(expression: Call): string | undefined
{
    const method = expression.method as unknown as { type?: string; value?: unknown };
    return method.type === ExpressionType.ConstantExpression && typeof method.value === 'string' ? method.value : undefined;
}

/** a call of a generic function, or of a generic static method (`Box.map(..)`), that is a template; else `undefined` */
export function inferFunctionTemplateCall(expression: Call, context: Context, walker: Walker): PipelineRunResult<LocatedASTNode> | undefined
{
    const mono = monomorphizer(context);
    if (!mono || !mono.functionTemplates.size && !mono.methodTemplates.size)
        return undefined;
    const source = expression.source as unknown as { type?: string; name?: unknown } | null | undefined;
    if (!source)
    {
        const name = (expression.method as unknown as { name?: unknown }).name;
        if (typeof name !== 'string')
            return undefined;
        // through the binding: a local of the same name shadows the template
        const template = (context.lookupVariable(name)?.type as { monomorphicTemplate?: string } | undefined)?.monomorphicTemplate;
        const declaration = template ? mono.functionTemplates.get(template) : undefined;
        return declaration && inferTemplateCall({ template: name, name, declaration, classBindings: new Map() }, expression, context, walker, mono);
    }
    const method = methodName(expression);
    if (source.type !== ExpressionType.ParameterExpression || typeof source.name !== 'string' || !method)
        return undefined;
    const className = mono.templateName(source.name);
    const found = mono.methodTemplates.get(className)?.get(method);
    const bound = context.lookupVariable(source.name)?.type;
    // (an imported class is bound to a reference to it, not to the class itself)
    const reference = bound as { kind?: string; name?: unknown; base?: { name?: unknown } } | undefined;
    const named: unknown = reference?.kind === 'typeRef' ? reference.base?.name ?? reference.name : undefined;
    if (!found?.isStatic || bound && bound.kind !== 'class' && !(named && mono.templateName(named as string) === className))
        return undefined;
    return inferTemplateCall({ template: `${className}.${method}`, name: `${className}$$${method}`, declaration: found.node, classBindings: new Map(), owner: className }, expression, context, walker, mono);
}

/** a call of a generic instance method that is a template, on an already inferred receiver; else `undefined` */
export function inferMethodTemplateCall(expression: Call, context: Context, walker: Walker, receiver: ExpressionLite): PipelineRunResult<LocatedASTNode> | undefined
{
    const mono = monomorphizer(context);
    const method = methodName(expression);
    if (!mono || !method)
        return undefined;
    let type: any = context.getType(receiver);
    type = type && widen(type);
    if (type?.kind === 'union')
    {
        const present = type.members.filter((member: any) => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
        type = present.length === 1 ? present[0] : undefined;
    }
    const receiverName: unknown = type?.kind === 'class' ? type.name : type?.kind === 'typeRef' ? type.base?.name ?? type.name : undefined;
    if (typeof receiverName !== 'string')
        return undefined;
    adoptClone(receiverName, context, walker, mono);

    // the class that declares the method: this one or a base
    let className: string | undefined = receiverName;
    let found: MethodTemplate | undefined;
    let templateName = receiverName;
    for (const visited = new Set<string>(); className && !visited.has(className);)
    {
        visited.add(className);
        const made = mono.classes.get(className);
        templateName = made?.template ?? className;
        found = mono.methodTemplates.get(templateName)?.get(method);
        if (found)
            break;
        const declaration: Node | undefined = made?.node ?? declaredClass(context, className);
        className = declaration ? baseClassName(declaration as never) : undefined;
    }
    if (!found || found.isStatic || !className)
        return undefined;

    const made = mono.classes.get(className);
    const classBindings = new Map<string, unknown>();
    if (made)
        (mono.classTemplates.get(templateName)!.types as { name: string }[]).forEach((param, i) => classBindings.set(param.name, made.typeArgs[i]));
    return inferTemplateCall({
        template: `${className}.${method}`, name: `${className}$$${method}`, declaration: found.node, classBindings,
        receiver: { expression: receiver, className },
    }, expression, context, walker, mono);
}

/** a clone made by another module, whose template methods are called here: this module makes it too */
function adoptClone(name: string, context: Context, walker: Walker, mono: Monomorphizer): void
{
    if (mono.classes.has(name) || !name.includes('$'))
        return;
    const origin = (findClassDeclaration(context, name) as { monomorphicOrigin?: { template: ClassTemplate; typeArgs: unknown[] } } | undefined)?.monomorphicOrigin;
    if (!origin?.template.methods.size)
        return;
    mono.adopt(origin.template);
    mono.specializeClass(origin.template.name, origin.typeArgs);
    inferPendingClasses(mono, context, walker);
}

function declaredClass(context: Context, name: string): Node | undefined
{
    const statements = (context as { moduleProgram?: { statements?: unknown[] } }).moduleProgram?.statements ?? [];
    return statements.find(statement => isObject(statement) && statement.statementKind === 'class-declaration' && statement.name === name) as Node | undefined;
}

export function needsClassSpecialization(expression: Call, context: Context, walker: Walker): boolean
{
    const name = walker.getFunctionName(expression.method);
    return !expression.source && !expression.typeArgs?.length && !!name && !!monomorphizer(context)?.hasInstanceTemplates(name);
}

/** `new Box(v)` with the arguments inferred: the type arguments are bound from the constructor, the call renamed */
export function specializeInstantiatedClass(expression: Call, context: Context, walker: Walker): void
{
    const mono = monomorphizer(context)!;
    const name: string = mono.templateName(walker.getFunctionName(expression.method)!);
    const template = mono.classTemplates.get(name)!;
    const types = template.types as { name: string; default?: unknown }[];
    const names = new Set(types.map(param => param.name));
    const bindings = new Map<string, any>();
    const constructorParameters = ((template.constructor as { parameters?: { declaredType?: unknown }[] } | undefined)?.parameters ?? []);
    expression.arguments.forEach((argument, i) => bind(constructorParameters[i]?.declaredType, context.getType(argument as ExpressionLite), names, bindings, mono));
    const typeArgs: unknown[] = types.map(param => concrete(bindings.get(param.name) ?? param.default, mono));
    let specialized: string | undefined = undefined;
    if (typeArgs.every(arg => !!arg))
        specialized = mono.specializeClass(name, typeArgs);
    // a runtime collection that nothing tells the type of (`new Set()`, `cache = new Map()`) is built erased, or renamed to the clone of the place it goes to
    if (!specialized && hiddenConstructorArgumentsOf(name))
        return;
    if (!specialized)
    {
        context.reportRecoverableError(`Cannot infer the type arguments of '${name}': write them explicitly`, expression.loc as never);
        return;
    }
    inferPendingClasses(mono, context, walker);
    expression.method = Object.assign(new ParameterExpression(specialized), { loc: (expression.method as { loc?: unknown }).loc }) as never;
}
