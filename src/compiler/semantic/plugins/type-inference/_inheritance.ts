import { registerCompilationState, mapState, setState } from '../../../../pipeline/compilation-state.js';
import type { ClassDeclaration } from '../../../../parser/statements/index.js';
import type { Located } from '../../../../shared/extensions.js';
import type { TypeInferenceContext } from '../type-inference.js';
import type { ClassType, Type } from './_types.js';
import { monomorphizerOf } from './_monomorphize.js';

/** `class A extends B<T>`: the base class name, whatever shape the parser gave the `extends` expression. */
export function baseClassName(classDecl: ClassDeclaration<any>): string | undefined
{
    const base = classDecl.extends as unknown as { name?: unknown; method?: { name?: unknown }; source?: { name?: unknown } } | undefined;
    if (!base)
        return undefined;
    if (typeof base.name === 'string')
        return base.name;
    if (typeof base.method?.name === 'string')
        return base.method.name;
    if (typeof base.source?.name === 'string')
        return base.source.name;
    return undefined;
}

/** Finds the declaration of a class in any parsed module (modules are parsed before any inferType runs). */
export function findClassDeclaration(context: TypeInferenceContext<any>, name: string, modulePath?: string): (Located & ClassDeclaration<any>) | undefined
{
    const modules = modulePath && context.modules.get(modulePath)
        ? [context.modules.get(modulePath)!]
        : [...context.modules.values()];
    for (const module of modules)
    {
        for (const statement of module.output?.program?.statements ?? [])
        {
            // `export class X` is an export declaration around the class
            const declaration = (statement as { statementKind?: string; declaration?: unknown }).statementKind === 'export-declaration'
                ? (statement as { declaration?: unknown }).declaration : statement;
            if (declaration && (declaration as { statementKind?: string }).statementKind === 'class-declaration' && (declaration as ClassDeclaration<any>).name === name)
                return declaration as Located & ClassDeclaration<any>;
        }
    }
    // a class monomorphized during this inference run is not in the program yet
    const specialized: Map<string, { node: unknown }> | undefined = monomorphizerOf((context as { moduleProgram?: object }).moduleProgram)?.classes;
    return specialized?.get(name)?.node as (Located & ClassDeclaration<any>) | undefined;
}

/** Resolves a (possibly imported, `typeRef`) type to the class it names. */
export function resolveClassType(context: TypeInferenceContext<any>, type: Type<any> | undefined): ClassType<any> | undefined
{
    if (!type)
        return undefined;
    if (type.kind === 'class')
        return type;
    if (type.kind === 'typeRef')
    {
        if (type.base?.kind === 'class')
            return type.base;
        if (type.modulePath)
        {
            const exported = context.modules.get(type.modulePath)?.output?.exports[type.name!];
            if (exported?.kind === 'class')
                return exported;
        }
        const variable = type.name ? context.lookupVariable(type.name)?.type : undefined;
        if (variable && variable !== type)
            return resolveClassType(context, variable);
    }
    return undefined;
}

/** The class in the chain (starting at `cls`) that declares instance method `name`. */
export function definingClass(context: TypeInferenceContext<any>, cls: ClassType<any> | undefined, name: string): ClassType<any> | undefined
{
    for (let current = cls; current; current = resolveClassType(context, current.superClass))
        if (current.ownMethods?.has(name))
            return current;
    return undefined;
}


/**
 * Classes by name, recorded when their declaration is inferred. Later phases (emit) run after the
 * inference scopes are gone, so they look classes up here. A class name is unique in a compilation: a module
 * that declares a class another module already declared gets a name of its own when it is parsed (`_qualify-classes.ts`).
 */
const classRegistry = new Map<string, ClassType<any>>();

const classModules = new Map<string, string>();

export function registerClassType(type: ClassType<any>, modulePath?: string): void
{
    classRegistry.set(type.name, type);
    if (modulePath)
        classModules.set(type.name, modulePath);
}

/** records where a class declared signature-only (not inferred yet) lives, unless the full inference already did */
export function registerClassModule(name: string, modulePath: string): void
{
    if (!classModules.has(name))
        classModules.set(name, modulePath);
}

/** the source file that declares class `name` (emit-time code uses it to compile the module on demand) */
export function classModulePath(name: string): string | undefined
{
    return classModules.get(name);
}

export function lookupRegisteredClass(name: string): ClassType<any> | undefined
{
    return classRegistry.get(name);
}

/** `definingClass` for emit time (no inference context): follows `superClass` through the registry. */
export function definingRegisteredClass(cls: ClassType<any> | undefined, name: string): ClassType<any> | undefined
{
    for (let current = cls; current; )
    {
        if (current.ownMethods?.has(name))
            return current;
        const base = current.superClass;
        current = base?.kind === 'class' ? base : base?.name ? lookupRegisteredClass(base.name) : undefined;
    }
    return undefined;
}


/** the class that declares the static member `name` of `cls`: `cls` itself, or the base it inherits it from */
export function definingStaticClass(cls: ClassType<any>, name: string): ClassType<any>
{
    for (let current: ClassType<any> | undefined = cls; current; )
    {
        if (current.ownStatics?.has(name))
            return current;
        const base: ClassType<any>['superClass'] = current.superClass;
        current = base?.kind === 'class' && base.ownStatics ? base : base?.name ? lookupRegisteredClass(base.name) : undefined;
    }
    return cls;
}

/**
 * Names of every type parameter declared so far (`class Box<T>`, `function id<T>`, `method<U>`).
 * Generics are erased in the backend: an unresolved reference to one of these names lowers to a
 * pointer-sized slot (`i8*`), and values are converted to/from it where they cross a generic boundary.
 */
const typeParamNames = new Set<string>();

export function registerTypeParams(params: readonly { name?: unknown }[] | undefined): void
{
    for (const param of params ?? [])
        if (typeof param.name === 'string')
            typeParamNames.add(param.name);
}

/**
 * Generic values of plain (non-native) declarations are tagged boxes (`Value`), those of native classes raw slots.
 * The two kinds are told apart by the NAME of the type parameter: `markBoxedGenerics` renames the parameters of a
 * plain class or function (`T` -> `T$box`) and every reference to them inside it, once, before it is inferred.
 */
export const BOXED_SUFFIX = '$box';
export function isBoxedTypeParamName(name: string | undefined): boolean
{
    return !!name?.endsWith(BOXED_SUFFIX);
}

/** a type parameter constrained to a plain object type (`T extends Record<..>`): its values are `JSObject` pointers, not boxes (renamed `T` -> `T$obj`) */
export const OBJECT_SUFFIX = '$obj';
/** the constraint of each renamed object parameter (`TContext` + `$PluginRegistry` + the suffix -> `PipelineContext<TPhase>`): member access on the parameter follows it */
const objectConstraints = new Map<string, unknown>();
export function registerObjectConstraints(params: { name?: unknown; constraint?: unknown }[]): void
{
    for (const param of params)
        if (typeof param.name === 'string' && param.name.endsWith(OBJECT_SUFFIX) && param.constraint)
            objectConstraints.set(param.name, param.constraint);
}
// (typed `unknown`, read back through a cast: a result typed `never` lets the optimizer take everything after the call for dead code)
export function lookupObjectConstraint(name: string | undefined): unknown
{
    return name ? objectConstraints.get(name) : undefined;
}

export function isObjectTypeParamName(name: string | undefined): boolean
{
    return !!name?.endsWith(OBJECT_SUFFIX);
}
export function isObjectConstraint(constraint: unknown, resolve?: (name: string) => unknown, depth: number = 0): boolean
{
    const type = constraint as { kind?: string; name?: string; base?: unknown; native?: boolean; members?: unknown[] } | undefined;
    if (!type || depth > 4)
        return false;
    if (type.kind === 'object' || type.name === 'Record')
        return true;
    // a plain class: its values are `JSObject`s
    if (type.kind === 'class')
        return type.native === false;
    if (type.kind === 'intersection')
        return !!type.members?.some(member => isObjectConstraint(member, resolve, depth + 1));
    // `Record<K, V>` arrives as a typeRef whose base is the generic alias
    if ((type.kind === 'typeRef' || type.kind === 'generic') && type.base)
        return isObjectConstraint(type.base, resolve, depth + 1);
    // a name (an interface, a class, an alias): what it is declared as
    if (type.kind === 'typeRef' && type.name && resolve)
    {
        const declared = resolve(type.name);
        return !!declared && declared !== constraint && isObjectConstraint(declared, resolve, depth + 1);
    }
    return false;
}

export function markBoxedGenerics(root: unknown, params: { name?: unknown }[] | undefined, suffix: string = BOXED_SUFFIX): void
{
    const names = new Set((params ?? []).map(param => param.name).filter((name): name is string => typeof name === 'string' && !name.endsWith(BOXED_SUFFIX) && !name.endsWith(OBJECT_SUFFIX)));
    if (!names.size)
        return;
    const seen = new Set<object>();
    const visit = (value: unknown): void =>
    {
        if (typeof value !== 'object' || value === null || seen.has(value))
            return;
        seen.add(value);
        const node = value as { kind?: string; name?: unknown; base?: unknown };
        if ((node.kind === 'typeRef' || node.kind === 'typeParam') && typeof node.name === 'string' && names.has(node.name) && !node.base)
            node.name = node.name + suffix;
        for (const [key, child] of Object.entries(value))
            // (`inferenceContext`, which a class has once its inference started, leads to every other module)
            if (key !== 'base' && key !== 'loc' && key !== 'parent' && key !== 'inferenceContext')
                visit(child);
    };
    visit(root);
    for (const param of params ?? [])
        if (typeof param.name === 'string' && names.has(param.name))
            param.name = param.name + suffix;
}

export function isTypeParamName(name: string | undefined): boolean
{
    return name !== undefined && typeParamNames.has(name);
}

/** LLVM struct a class instance points to: native classes have their own layout, plain classes are `JSObject`s. */
export function classStructName(name: string): string
{
    return lookupRegisteredClass(name)?.native === false ? 'class.JSObject' : `class.${name}`;
}


/**
 * `type Alias = Foo<number>` (and interfaces): the emit phase no longer has the inference scopes, so what a bare name stands for is also kept here,
 * by name (same caveat as the class registry).
 */
const registeredAliases = new Map<string, Type<any>>();

const registeredAliasParams = new Map<string, string[]>();

/** the type parameter names of a generic alias (`type Can<A, I> = ..`), so a use `Can<X, Y>` can be expanded */
export function registerTypeAliasParams(name: string, params: string[]): void
{
    registeredAliasParams.set(name, params);
}

/**
 * binds an alias / interface type parameter in a substitution environment. The declaration may have been renamed in place
 * (`K` -> `K$box`, see `markBoxedGenerics`) after its parameter names were registered, or the other way round: both spellings are bound.
 */
export function bindAliasParam<T>(env: Map<string, T>, param: string, argument: T): void
{
    env.set(param, argument);
    for (const suffix of [BOXED_SUFFIX, OBJECT_SUFFIX])
        if (param.endsWith(suffix))
            env.set(param.slice(0, -suffix.length), argument);
        else
            env.set(param + suffix, argument);
}

export function lookupTypeAliasParams(name: string): string[] | undefined
{
    return registeredAliasParams.get(name);
}

/** whether `name` is a type parameter of some generic alias or interface (`T` in `type Kept<T> = T | undefined`) */
export function isAliasParamName(name: string): boolean
{
    for (const params of registeredAliasParams.values())
        if (params.includes(name))
            return true;
    return false;
}

export function registerTypeAliasType(name: string, type: Type<any>): void
{
    registeredAliases.set(name, type);
}

/** the aliases each module writes, as `source name` */
const writtenAliases = new Set<string>();

export function noteWrittenAlias(source: string, name: string): void
{
    writtenAliases.add(source + ' ' + name);
}

export function isAliasWrittenIn(source: string, name: string): boolean
{
    return writtenAliases.has(source + ' ' + name);
}

export function lookupRegisteredAlias(name: string): Type<any> | undefined
{
    return registeredAliases.get(name);
}

// a process compiling several programs puts these back between them (`compilation-state.ts`)
registerCompilationState(mapState(classRegistry));
registerCompilationState(mapState(classModules));
registerCompilationState(setState(typeParamNames));
registerCompilationState(mapState(objectConstraints));
registerCompilationState(mapState(registeredAliases));
registerCompilationState(mapState(registeredAliasParams));
registerCompilationState(setState(writtenAliases));
