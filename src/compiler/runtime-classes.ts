import type { Program } from '../parser/statements/index.js';
import { declareBuiltInSubclass } from './semantic/plugins/type-inference/_types.js';
/**
 * Runtime classes are configuration, not compiler knowledge: the extension that provides the language runtime
 * says which class implements what (`Array`, ...) and which module defines it. The backend only asks this registry.
 */

const runtimeModules = new Map<string, string>();

/** The module (absolute path of its source) that defines the functions named `<className>.*` */
export function registerRuntimeModule(className: string, modulePath: string): void
{
    runtimeModules.set(className, modulePath);
}

export function runtimeModulePath(className: string): string | undefined
{
    return runtimeModules.get(className);
}

let arrayClass = 'ECMAScriptArray';

/** The class (a runtime module registered with `registerRuntimeModule`) that is the object behind every `T[]` */
export function configureArrayClass(className: string): void
{
    arrayClass = className;
}

export function arrayClassName(): string
{
    return arrayClass;
}

/** Name of the LLVM struct of the array class */
export function arrayStructName(): string
{
    return `class.${arrayClass}`;
}

/** An import that programs get without writing it (a host global such as `process`, or the array class) */
export interface ImplicitImport
{
    /** besides mentions of `name`: syntax the compiler rewrites into code that uses it */
    triggeredBy?: (node: unknown) => boolean;
    name: string;
    /** the name the module exports it under, when it differs from `name` (`WeakMap` is the runtime `Map`) */
    exportName?: string;
    from: string;
    /** `used`: only a program that mentions `name`. `always`: every program (the compiler needs the class for its own values). */
    when: 'used' | 'always';
    /** the runtime's own modules get it too (the string runtime, `string.ts`, is a `.ts` file that names `Uint8Array` without importing it) */
    inRuntime?: boolean;
}

const implicitImports: ImplicitImport[] = [];

export function registerImplicitImport(implicit: ImplicitImport): void
{
    implicitImports.push(implicit);
}

export function implicitImportList(): readonly ImplicitImport[]
{
    return implicitImports;
}

/**
 * Extra constants some runtime classes take as trailing constructor arguments, computed from the type arguments of the `new` expression
 * (`new Map<string, V>()` tells the class its keys compare by content). `slotCode` says how a slot holding a type is to be read at run time,
 * -1 when that is not known. `writtenName` is the name the program used, when it stands for this class (`exportName` of an implicit import). The backend does not know which classes or what the numbers mean.
 */
export type HiddenConstructorArguments = (typeArguments: readonly unknown[], slotCode: (type: unknown) => number, dataElement?: unknown, writtenName?: string) => number[];

const hiddenConstructorArguments = new Map<string, HiddenConstructorArguments>();

export function registerHiddenConstructorArguments(className: string, compute: HiddenConstructorArguments): void
{
    hiddenConstructorArguments.set(className, compute);
}

export function hiddenConstructorArgumentsOf(className: string): HiddenConstructorArguments | undefined
{
    return hiddenConstructorArguments.get(className) ?? hiddenConstructorArguments.get(templateOf(className));
}

const boxTags = new Map<string, number>();

/**
 * Instances of the class keep an identity of their own once they are `any`: the runtime (`value.tsn`) reads this tag to know what it holds.
 * Tags 10 to 15 are free for this (a slot kind is 4 bits).
 */
export function registerBoxTag(className: string, tag: number): void
{
    boxTags.set(`class.${className}`, tag);
}

const typeofNames = new Map<string, string>();

/** what `typeof` gives for an instance of the (native) runtime class `className`, when it is not "object" (`Symbol`: "symbol") */
export function registerTypeofName(className: string, name: string): void
{
    typeofNames.set(`class.${className}`, name);
}

/** the `typeof` name registered for an LLVM struct (`class.Symbol`), if any */
export function typeofNameOf(structName: string): string | undefined
{
    return typeofNames.get(structName);
}

const propertyKeyFunctions = new Map<string, string>();

/** the runtime function giving the property key text of an instance of `className`, when it is not its string form (`Symbol.keyText`) */
export function registerPropertyKeyFunction(className: string, functionName: string): void
{
    propertyKeyFunctions.set(`class.${className}`, functionName);
}

/** the property key function registered for an LLVM struct, if any */
export function propertyKeyFunctionOf(structName: string): string | undefined
{
    return propertyKeyFunctions.get(structName);
}

/** the class a clone (`Set$String`) was made from: it is told apart from it by a type argument only */
export function templateOf(name: string | undefined): string
{
    if (name === undefined)
        return '';
    const at = name.indexOf('$');
    return at < 0 ? name : name.slice(0, at);
}

export function boxTagOfStruct(structName: string): number | undefined
{
    return boxTags.get(structName) ?? boxTags.get(templateOf(structName));
}

const nativeMemberTables = new Map<string, string>();
const classKinds = new Map<string, number>();
/** the first of the numbers that stand for a class with members and no tag, among the kinds of what a function returns (closure-types.ts) */
export const firstClassKind = 32;
const openClasses = new Set<string>();

/**
 * What `any` reaches on an instance of the native class `className`: `functionName` (`Class.method`, of the module
 * `modulePath`) gives its table of members. Only a program that makes a value of such an instance links that module.
 * `missingReadsAsAny`: plain JavaScript may name a member the class does not have, it reads as on an `any`.
 */
export function registerNativeMembers(className: string, modulePath: string, functionName: string, options: { missingReadsAsAny?: boolean } = {}): void
{
    if (options.missingReadsAsAny)
        openClasses.add(className);
    registerRuntimeModule(functionName.split('.')[0]!, modulePath);
    nativeMemberTables.set(`class.${className}`, functionName);
    if (!classKinds.has(`class.${className}`))
        classKinds.set(`class.${className}`, firstClassKind + classKinds.size);
}

const calledMembers = new Map<string, string>();

/**
 * A method called by one of these names on an `any` may give a native object whose table no other code links: a module with such a call runs
 * `functionName` (`Class.method`, of the module `modulePath`) when it starts.
 */
export function registerCalledMembers(names: readonly string[], modulePath: string, functionName: string): void
{
    registerRuntimeModule(functionName.split('.')[0]!, modulePath);
    for (const name of names)
        calledMembers.set(name, functionName);
}

export function calledMembersOf(name: string): string | undefined
{
    return calledMembers.get(name);
}

export function readsMissingAsAny(className: string): boolean
{
    return openClasses.has(templateOf(className));
}

/** the number that tells the runtime which native class with members a function returns: its tag, or one of its own */
export function classKindOf(structName: string): number | undefined
{
    return boxTagOfStruct(structName) ?? classKinds.get(structName) ?? classKinds.get(templateOf(structName));
}

/** the function giving the member table registered for an LLVM struct (`class.X`), if any */
export function nativeMembersOf(structName: string): string | undefined
{
    return nativeMemberTables.get(structName) ?? nativeMemberTables.get(templateOf(structName));
}

const pairArgumentAliases = new Map<string, string>();

/** Like `registerSingleArgumentAlias`, for a static method whose only parameter is `...rest`: a call with exactly two values calls the twin taking both. */
export function registerPairArgumentAlias(method: string, alias: string): void
{
    pairArgumentAliases.set(method, alias);
}

export function pairArgumentAliasOf(method: string): string | undefined
{
    return pairArgumentAliases.get(method);
}

const singleArgumentAliases = new Map<string, string>();

/**
 * A method taking `...rest` that has a twin taking one value (`Array.push(...items)` and `push1(item)`): a call with exactly one argument that is not a spread
 * calls the twin, which saves the array the rest parameter would be. The names are the emitted ones (`Class.method`).
 */
export function registerSingleArgumentAlias(method: string, alias: string): void
{
    singleArgumentAliases.set(method, alias);
}

export function singleArgumentAliasOf(method: string): string | undefined
{
    return singleArgumentAliases.get(method);
}

const errorClasses = new Set<string>(['Error']);

/**
 * Registers `name`, a subclass of the error class `base` written in the module that defines `Error`: a module that names
 * one of the registered error classes gets them imported, and inference knows them before that.
 */
export function registerErrorClass(name: string, base = 'Error'): void
{
    declareBuiltInSubclass(name, base);
    errorClasses.add(name);
}

/** the registered error classes, `Error` first */
export function registeredErrorClasses(): ReadonlySet<string>
{
    return errorClasses;
}

/**
 * A built-in taken as a value (`var o = Object`, `f(Math.floor)`): `factory`, a static function of a runtime module, gives the one object that
 * stands for it. `staticMembers` are members read from the name as before (constants): any other member read without a call comes from the value.
 */
export interface BuiltinValue
{
    factory: string;
    staticMembers: ReadonlySet<string>;
    /** gives `name.prototype`, where that object exists (`registerBuiltinPrototype`) */
    prototype?: string;
}

const builtinValues = new Map<string, BuiltinValue>();

export function registerBuiltinValue(name: string, modulePath: string, factory: string, staticMembers: readonly string[] = []): void
{
    registerRuntimeModule(factory.split('.')[0]!, modulePath);
    builtinValues.set(name, { factory, staticMembers: new Set(staticMembers) });
}

/** `name.prototype` is what `factory`, a static function of a runtime module, gives; `name` is a registered built-in value. Only a program that writes it links the module. */
export function registerBuiltinPrototype(name: string, modulePath: string, factory: string): void
{
    registerRuntimeModule(factory.split('.')[0]!, modulePath);
    builtinValues.get(name)!.prototype = factory;
}

export function builtinValueOf(name: unknown): BuiltinValue | undefined
{
    return typeof name === 'string' ? builtinValues.get(name) : undefined;
}

/** `Object.create` and `Object.getPrototypeOf` for a value only known at run time: static functions of runtime modules */
export interface PrototypeFunctions
{
    create: string;
    getPrototypeOf: string;
}

let registeredPrototypeFunctions: PrototypeFunctions | undefined;

export function registerPrototypeFunctions(createModule: string, prototypeModule: string, functions: PrototypeFunctions): void
{
    registerRuntimeModule(functions.create.split('.')[0]!, createModule);
    registerRuntimeModule(functions.getPrototypeOf.split('.')[0]!, prototypeModule);
    registeredPrototypeFunctions = functions;
}

export function prototypeFunctions(): PrototypeFunctions | undefined
{
    return registeredPrototypeFunctions;
}

/** what a typed call of a built-in method tests: `changed`, a boolean global of a runtime module, then two static functions of it */
export interface ReplacedMethods
{
    /** the function that gives the prototype of any value, by its name */
    reachedBy: string;
    /** whether a module that names it may keep what it gives, and change it. `isBuiltin`: no import of the module hides the built-in of that name */
    mayHold: (program: Program, isBuiltin: (name: string) => boolean) => boolean;
    /** what a module does that can lead to another iterator for a built-in value, as bits, and whether all the modules of a program together may */
    iteratorUse: (program: Program) => number;
    mayReplaceIterator: (uses: number) => boolean;
    changed: string;
    isReplaced: string;
    call: string;
    /** the array of what a value is iterated as, and the element a walk of it is at, both as typed code reads them */
    list: string;
    fitting: string;
    /** the walk of a value whose iterator was replaced, if it was, and its steps */
    begin: string;
    advance: string;
}

let registeredReplacedMethods: ReplacedMethods | undefined;

/** typed calls of the methods of a registered prototype see a method the program replaced there */
export function registerReplacedMethods(modulePath: string, functions: ReplacedMethods): void
{
    registerRuntimeModule(functions.call.split('.')[0]!, modulePath);
    registeredReplacedMethods = functions;
}

export function replacedMethods(): ReplacedMethods | undefined
{
    return registeredReplacedMethods;
}

const builtinMembers = new Map<string, string>();

/** `x.<property>`, where `x` is no plain object the program declared, is `functionName(x)` (`constructor`) */
export function registerBuiltinMember(property: string, modulePath: string, functionName: string): void
{
    registerRuntimeModule(functionName.split('.')[0]!, modulePath);
    builtinMembers.set(property, functionName);
}

export function builtinMemberOf(property: unknown): string | undefined
{
    return typeof property === 'string' ? builtinMembers.get(property) : undefined;
}

/** the names registered with `registerBuiltinValue` */
export function builtinValueNames(): string[]
{
    return [...builtinValues.keys()];
}

let earlyUse: string | undefined;

/** `functionName` (`Class.method`, of the module `modulePath`) throws what reading the variable it is given the name of, before its declaration has run, throws */
export function registerEarlyUse(modulePath: string, functionName: string): void
{
    registerRuntimeModule(functionName.split('.')[0]!, modulePath);
    earlyUse = functionName;
}

export function earlyUseFunction(): string | undefined
{
    return earlyUse;
}
