import { registerAliasParameters } from './_alias-arguments.js';
import path from 'node:path';
import type { ClassDeclaration, Program } from '../../../../parser/statements/index.js';
import { memberNamesWithVisibility, StringClassType, booleanType, numberType, stringType, type ClassType, type ObjectType, type Type } from './_types.js';
import { baseClassName, lookupRegisteredClass, registerClassModule, registerClassType, registerTypeAliasType, registerTypeAliasParams, markBoxedGenerics } from './_inheritance.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';

/**
 * The DECLARATION view of a module: the type of an exported class / interface / enum / function built from its
 * annotations only (no bodies are inferred). Modules are inferred one after another, so a module that refers to a
 * type of a module not inferred yet (type-only imports, or a later module of the same cycle-free order) reads it
 * through `exports`, which falls back to this builder (`lazyExports`).
 */
type AnyDeclaration = { statementKind?: string; type?: string; name?: string; declaration?: unknown };

function topLevelDeclarations(program: Program): AnyDeclaration[]
{
    return (program.statements as unknown as AnyDeclaration[]).map(statement =>
        statement.statementKind === 'export-declaration' && statement.declaration ? statement.declaration as AnyDeclaration : statement);
}

/** `const name = { .. }`, with or without `as` / `satisfies` around the literal */
function declaresObjectLiteral(program: Program, name: string): boolean
{
    for (const written of program.statements as unknown as { statementKind?: string; name?: unknown; initializer?: unknown; declaration?: unknown }[])
    {
        // (`export const ..` is a statement around the declaration)
        const statement = (written.declaration ?? written) as typeof written;
        if (statement.statementKind !== 'variable-declaration' || statement.name !== name)
            continue;
        let value = statement.initializer as { type?: string; operator?: string; left?: unknown; newType?: string } | undefined;
        while (value && (value.operator === 'satisfies' || value.operator === 'as'))
            value = value.left as typeof value;
        return value?.newType === '{';
    }
    return false;
}

function declaredName(declaration: AnyDeclaration): string | undefined
{
    if (declaration.statementKind === 'type-alias-declaration')
    {
        const source = (declaration as unknown as { source?: { name?: string; base?: { name?: string } } }).source;
        return source?.name ?? source?.base?.name;
    }
    return declaration.name;
}

/** a field with no annotation: also `cache = new Map<Node, string>()`, where the class and the arguments are written out (a module of an import cycle reads the field from here) */
function declaredFieldType(property: AnyDeclaration): Type<any> | undefined
{
    const initializer = (property as unknown as { initializer?: { type?: string; callExpression?: { method?: { name?: unknown; value?: unknown }; typeArgs?: Type<any>[] } } }).initializer;
    const call = initializer?.type === 'instantiate' ? initializer.callExpression : undefined;
    const className = call?.method?.name ?? call?.method?.value;
    return typeof className === 'string' && call?.typeArgs?.length ? { kind: 'typeRef', name: className, typeArgs: call.typeArgs } as Type<any> : declaredVariableType(property);
}

/**
 * The type an exported variable declares without running inference: its annotation, else what its written-out initializer says
 * (`export const f = (x: A): R => ..` is a function, `export const n = 10` the literal `10`, `export let s = 'x'` a string).
 */
function declaredVariableType(declaration: AnyDeclaration): Type<any> | undefined
{
    const variable = declaration as unknown as { mutable?: boolean; declaredType?: Type<any>; initializer?: { type?: string; value?: unknown; returnType?: Type<any>; parameters?: { declaredType?: Type<any>; rest?: boolean; optional?: boolean }[] } };
    if (variable.declaredType)
        return variable.declaredType;
    const initializer = variable.initializer;
    if (initializer?.type === 'function-declaration' && initializer.returnType && initializer.parameters?.every(parameter => parameter.declaredType))
        return { kind: 'function', parameters: initializer.parameters.map(parameter => ({ ...(parameter as object), type: parameter.declaredType! })) as never, returnType: initializer.returnType } as Type<any>;
    if (initializer?.type === 'const')
    {
        const value = initializer.value;
        const primitive = typeof value === 'number' ? numberType : typeof value === 'string' ? stringType : typeof value === 'boolean' ? booleanType : undefined;
        // the type the module's own inference gives (`variable-declaration.ts`): a `const` keeps the literal type, which decides how the
        // global is stored (`8` is an i32, a `number` a double); a `let` is widened
        if (primitive)
            return variable.mutable ? primitive : { kind: 'literal', parent: primitive, value: value as number | string | boolean };
    }
    return undefined;
}

/** the declaration of a name this module imports (a base class of another module), if it can be told */
/** `from` is given for a re-export (`export * from './x'`): the name is read from that module */
export type ImportedDeclaration = (importedName: string, from?: string) => Type<any> | undefined;

const declaring = new WeakMap<Program, Set<string>>();
/** classes being declared: a request for one of them while its members are bound (an import cycle) gets the shell, filled in when done */
const shells = new WeakMap<Program, Map<string, Type<any>>>();

export function declareExport(program: Program, name: string, depth = 0, imported?: ImportedDeclaration): Type<any> | undefined
{
    // a declaration that (through its members) refers to itself: the inner reference stays a reference
    let active = declaring.get(program);
    if (!active)
        declaring.set(program, active = new Set());
    if (active.has(name))
        return shells.get(program)?.get(name);
    active.add(name);
    try
    {
        return declareExportUnguarded(program, name, depth, imported);
    }
    finally
    {
        active.delete(name);
    }
}

function declareExportUnguarded(program: Program, name: string, depth: number, imported?: ImportedDeclaration): Type<any> | undefined
{
    if (depth > 8)
        return undefined;
    const declaration = topLevelDeclarations(program).find(candidate =>
        declaredName(candidate) === name && (candidate.statementKind === 'class-declaration' || candidate.statementKind === 'enum-declaration' || candidate.statementKind === 'variable-declaration' && !!declaredVariableType(candidate) || candidate.statementKind === 'interface-declaration' || candidate.statementKind === 'type-alias-declaration' || candidate.type === 'function-declaration'));
    if (!declaration)
    {
        // a barrel: `export * from './x'` / `export { name } from './x'`
        for (const statement of program.statements as unknown as { statementKind?: string; declaration?: { statementKind?: string; from?: string; imports?: { name: string; alias?: string }[] } }[])
        {
            const reexport = statement.statementKind === 'export-declaration' ? statement.declaration : undefined;
            if (reexport?.statementKind !== 'import-declaration' || !reexport.from)
                continue;
            const exported = reexport.imports?.some(specifier => specifier.name === '*' && !specifier.alias || (specifier.alias ?? specifier.name) === name);
            if (!exported)
                continue;
            const real = reexport.imports?.find(specifier => specifier.alias === name)?.name ?? name;
            const found = imported?.(real, reexport.from);
            if (found)
                return found;
        }
        return undefined;
    }

    if (declaration.statementKind === 'type-alias-declaration')
    {
        // the members of `type K = A | B` that are bare names refer to declarations of THIS module (an importer cannot see them): bind them here
        const aliased = (declaration as unknown as { type: Type<any> }).type;
        // `type Can<N, T> = (n: N) => T`: the parameter names, so a use with type arguments (`Can<A, B>`) can be expanded
        const resolveTarget = (targetName: string): Type<any> | undefined => declareExport(program, targetName, depth + 1, imported) ?? imported?.(targetName);
        registerAliasParameters(name, (declaration as unknown as { source?: { typeParams?: { name?: string }[] } }).source?.typeParams ?? [], type => bindAliasTarget(type, name, resolveTarget));
        if (aliased?.kind !== 'union' && aliased?.kind !== 'intersection')
        {
            // `type A = B<X>` where `B` is declared here or imported by THIS module: bind it, the user of `A` cannot see this module's names
            const bound: Type<any> | undefined = aliased?.kind === 'typeRef'
                ? bindAliasTarget(aliased, name, resolveTarget)
                : aliased as Type<any> | undefined;
            if (bound)
                registerTypeAliasType(name, bound);
            return bound;
        }
        // `type Name = keyof typeof table`: the names of an object literal this module declares are strings
        const queried = (aliased as { keyOf?: { name?: string } }).keyOf?.name;
        if (queried && declaresObjectLiteral(program, queried))
            return stringType;
        return bindUnionMembers(aliased, name, resolveTarget);
    }
    // `export enum E { .. }`
    if (declaration.statementKind === 'enum-declaration')
    {
        const members = (declaration as unknown as { members: { name: string; value?: number | string }[] }).members;
        let next = 0;
        return {
            kind: 'enum', name,
            members: new Map(members.map((member): [string, number | string] =>
            {
                const value = member.value ?? next;
                if (typeof value === 'number')
                    next = value + 1;
                return [member.name, value];
            })),
        } as Type<any>;
    }
    // `export const x: T = ..`: the annotation is the type
    if (declaration.statementKind === 'variable-declaration')
    {
        const annotated = declaredVariableType(declaration)!;
        return bindReferences(annotated, name, targetName => declareExport(program, targetName, depth + 1, imported) ?? imported?.(targetName), 0);
    }
    if (declaration.statementKind === 'class-declaration')
        return declareClass(program, declaration as unknown as ClassDeclaration<any>, depth, imported);

    if (declaration.statementKind === 'interface-declaration')
    {
        const interfaceTypes = (declaration as unknown as { types?: { name: string }[] }).types;
        // generic values of an interface are tagged boxes, like those of a plain class (see the inference of the interface)
        if (interfaceTypes?.length)
            markBoxedGenerics(declaration, interfaceTypes as { name?: unknown }[]);
        if (interfaceTypes?.length)
            registerTypeAliasParams(name, interfaceTypes.map(param => param.name));
        const interfaceDeclaration = declaration as unknown as { properties: { name: string; type: Type<any>; optional: boolean; readonly: boolean }[]; methods: { name: string; parameters: { name: unknown; declaredType?: Type<any>; optional?: boolean; rest?: boolean }[]; returnType?: Type<any> }[] };
        const properties = new Map<string | number | Symbol, any>();
        let indexSignature: ObjectType<any>['indexSignature'];
        // inherited members first (`interface B extends A`), the base declared here or imported
        for (let base of (declaration as unknown as { extends?: { name?: string; base?: { name?: string }; typeArgs?: { name?: string; base?: { name?: string } }[] }[] }).extends ?? [])
        {
            // `Partial<B<X>>` / `Required<..>` / `Readonly<..>` keep the members of their argument
            while (['Partial', 'Required', 'Readonly'].includes((base.name ?? base.base?.name)!) && base.typeArgs?.length === 1)
                base = base.typeArgs[0]!;
            // `B<X>` is a reference whose `base` is the reference to `B`
            const baseName = base.name ?? base.base?.name;
            const resolved = baseName ? declareExport(program, baseName, depth + 1, imported) ?? imported?.(baseName) : undefined;
            const object = resolved?.kind === 'object' ? resolved : resolved?.kind === 'class' && resolved.instanceType.kind === 'object' ? resolved.instanceType : undefined;
            if (object)
            {
                for (const [name, descriptor] of object.properties)
                    properties.set(name, descriptor);
                indexSignature ??= object.indexSignature;
                // a mapped type approximated by an empty object: any key may exist
                if (!object.properties.size && !object.indexSignature)
                    indexSignature ??= { keyType: StringClassType as Type<any>, valueType: { kind: 'primitive', name: 'any' } };
            }
            else
                indexSignature ??= { keyType: StringClassType as Type<any>, valueType: { kind: 'primitive', name: 'any' } };
        }
        // the types of the members refer to declarations of THIS module (`ParamDescriptor<K>[]`): an importer cannot see them, bind them here
        const bind = (type: Type<any> | undefined): Type<any> | undefined => type && bindReferences(type, name, targetName => declareExport(program, targetName, depth + 1, imported) ?? imported?.(targetName), 0);
        for (const property of interfaceDeclaration.properties)
            properties.set(property.name, { optional: property.optional, readonly: property.readonly, type: bind(property.type) });
        // a generic method of an interface (`pass<T>(output: T)`) is implemented by plain classes: its values are tagged boxes there
        for (const method of interfaceDeclaration.methods as unknown as { generic?: { name?: unknown }[] }[])
            if (method.generic?.length)
                markBoxedGenerics(method, method.generic);
        for (const method of interfaceDeclaration.methods)
        {
            const signature = functionSignature(method) as Type<any> & { parameters?: { type: Type<any> }[]; returnType?: Type<any> };
            properties.set(method.name, {
                optional: false, readonly: true,
                type: { ...signature, parameters: signature.parameters?.map(parameter => ({ ...parameter, type: bind(parameter.type) })), returnType: bind(signature.returnType) },
            });
        }
        return { kind: 'object', properties, callSignatures: [], indexSignature } as ObjectType<any>;
    }

    return functionSignature(declaration as never);
}

/** a method with no return annotation: `return new X(..)`, `return this`, or `return c` where `const c = new X(..)` */
function guessReturnType(method: { body?: { statements?: unknown[] } }, owner?: string): Type<any> | undefined
{
    const statements = method.body?.statements as { statementKind?: string; value?: any; name?: unknown; initializer?: any }[] | undefined;
    const returned = statements?.find(statement => statement.statementKind === 'return' && statement.value)?.value;
    if (!returned)
        return undefined;
    const className = (node: any): string | undefined =>
        node?.type === 'instantiate' ? (node.callExpression?.method?.name ?? node.callExpression?.method?.value) : undefined;
    // literals: `return false`, `return 0`, `return "x"`
    if (returned.type === 'param' && (returned.name === 'true' || returned.name === 'false'))
        return { kind: 'primitive', name: 'boolean' } as Type<any>;
    if (returned.type === 'const' && ['number', 'string', 'boolean'].includes(typeof returned.value))
        return { kind: 'primitive', name: typeof returned.value } as Type<any>;
    let name = className(returned);
    if (!name && returned.type === 'param')
    {
        if (returned.name === 'this')
            name = owner;
        else
            name = className(statements?.find(statement => statement.statementKind === 'variable-declaration' && statement.name === returned.name)?.initializer);
    }
    return typeof name === 'string' ? { kind: 'typeRef', name } as Type<any> : undefined;
}

function functionSignature(method: { parameters: { name: unknown; declaredType?: Type<any>; optional?: boolean; rest?: boolean; initializer?: unknown }[]; returnType?: Type<any>; generic?: unknown[]; body?: { statements?: unknown[] } }, owner?: string): Type<any>
{
    return {
        kind: 'function',
        // (a parameter with a default value may be left out)
        parameters: method.parameters.map(parameter => ({ name: String(parameter.name), optional: !!parameter.optional || parameter.initializer !== undefined, rest: !!parameter.rest, type: parameter.declaredType ?? { kind: 'primitive', name: 'unknown' } })),
        returnType: method.returnType ?? guessReturnType(method, owner) ?? { kind: 'primitive', name: 'unknown' },
        typeParams: method.generic ?? [],
    } as Type<any>;
}

/** the type a class property was written with: the backend replaces `type` with the native one of its representation */
function writtenType(property: unknown): Type<any> | undefined
{
    const declared = property as { type?: Type<any>; writtenType?: Type<any> };
    return 'writtenType' in (property as object) ? declared.writtenType : declared.type;
}

function declareClass(program: Program, declaration: ClassDeclaration<any>, depth: number, imported?: ImportedDeclaration): ClassType<any>
{
    const properties = new Map<string | number | Symbol, any>();
    const staticProperties = new Map<string | number | Symbol, any>();
    const self: ClassType<any> = {
        kind: 'class',
        name: declaration.name,
        native: !!declaration.modifiers?.isNative,
        valueType: !!(declaration.modifiers as { isValue?: boolean } | undefined)?.isValue,
        typeParams: (declaration.types ?? []) as never,
        superClass: undefined,
        interfaces: [],
        constructors: [],
        instanceType: { kind: 'object', properties, callSignatures: [], indexSignature: declaration.indexSignature ? { keyType: declaration.indexSignature.keyType, valueType: declaration.indexSignature.valueType } : undefined },
        staticType: { kind: 'object', properties: staticProperties, callSignatures: [], indexSignature: undefined },
        // (the methods accessors become are named too: a module of an import cycle calls them before the class is inferred)
        ownMethods: new Set<string>([...declaration.methods.filter(method => !method.static).map(method => method.name),
            ...(declaration.accessors ?? []).filter(accessor => !accessor.static).map(accessor => `__${accessor.kind}_${accessor.name}`)]),
        staticFields: new Set(declaration.properties.filter(property => property.static).map(property => property.name)),
        ownStatics: new Set([...declaration.methods, ...declaration.properties, ...declaration.accessors ?? []].filter(member => member.static).map(member => member.name)),
        privateMembers: memberNamesWithVisibility('private', [declaration.properties, declaration.methods, declaration.accessors ?? []] as never, declaration.constructor?.parameters as never),
        protectedMembers: memberNamesWithVisibility('protected', [declaration.properties, declaration.methods, declaration.accessors ?? []] as never, declaration.constructor?.parameters as never),
    };
    let programShells = shells.get(program);
    if (!programShells)
        shells.set(program, programShells = new Map());
    programShells.set(declaration.name, self);
    // the members first with the types as written, so the shell is usable at once (binding the names below may load other modules, which use it);
    // the loops below replace them with the bound types
    for (const property of declaration.properties)
        (property.static ? staticProperties : properties).set(property.name, { optional: !!property.initializer, readonly: property.readonly, type: writtenType(property) ?? declaredFieldType(property as never) });
    for (const parameter of (declaration.constructor?.parameters ?? []) as unknown as { name: unknown; declaredType?: Type<any>; propertyModifiers?: { isReadonly?: boolean }; optional?: boolean }[])
        if (parameter.propertyModifiers && typeof parameter.name === 'string')
            properties.set(parameter.name, { optional: !!parameter.optional, readonly: !!parameter.propertyModifiers.isReadonly, type: parameter.declaredType ?? { kind: 'primitive', name: 'unknown' } });
    for (const method of declaration.methods)
        (method.static ? staticProperties : properties).set(method.name, { optional: false, readonly: false, type: functionSignature(method as never, declaration.name) });
    for (const accessor of declaration.accessors)
        (accessor.static ? staticProperties : properties).set(accessor.name, { optional: false, readonly: accessor.kind === 'get', type: accessor.type });
    const baseName = baseClassName(declaration);
    // the base may be declared here or imported from another module
    const base = baseName ? declareExport(program, baseName, depth + 1, imported) ?? imported?.(baseName) : undefined;
    if (base?.kind === 'class')
        for (const [name, descriptor] of base.instanceType.properties)
            if (!properties.has(name))
                properties.set(name, descriptor);

    // member types name declarations of THIS module (`currentBlock: LLVMIRBasicBlock | null`): an importer may not have them in scope, bind them here
    const typeParamNames = new Set(((declaration.types ?? []) as { name?: string }[]).map(param => param.name));
    const bind = (type: Type<any>): Type<any> => bindReferences(type, declaration.name, targetName => typeParamNames.has(targetName) ? undefined : declareExport(program, targetName, depth + 1, imported) ?? imported?.(targetName), 0);
    for (const property of declaration.properties)
        (property.static ? staticProperties : properties).set(property.name, { optional: !!property.initializer, readonly: property.readonly, type: writtenType(property) ? bind(writtenType(property)!) : declaredFieldType(property as never) });
    // `constructor(public readonly x: T)` also declares property `x`
    for (const parameter of (declaration.constructor?.parameters ?? []) as unknown as { name: unknown; declaredType?: Type<any>; propertyModifiers?: { isReadonly?: boolean }; optional?: boolean }[])
        if (parameter.propertyModifiers && typeof parameter.name === 'string')
            properties.set(parameter.name, { optional: !!parameter.optional, readonly: !!parameter.propertyModifiers.isReadonly, type: parameter.declaredType ? bind(parameter.declaredType) : { kind: 'primitive', name: 'unknown' } });
    for (const method of declaration.methods)
        (method.static ? staticProperties : properties).set(method.name, { optional: false, readonly: false, type: functionSignature(method as never, declaration.name) });
    for (const accessor of declaration.accessors)
        (accessor.static ? staticProperties : properties).set(accessor.name, { optional: false, readonly: accessor.kind === 'get', type: accessor.type });

    // the accessor table (what the full inference of the class builds): reads and writes of `x` are calls of `__get_x` / `__set_x`
    const accessorTable = new Map<string, { get: boolean; set: boolean; static: boolean }>();
    for (const accessor of declaration.accessors)
    {
        if (!accessor.body)
            continue;
        const entry = accessorTable.get(accessor.name) ?? { get: false, set: false, static: accessor.static };
        entry[accessor.kind] = true;
        accessorTable.set(accessor.name, entry);
        (accessor.static ? staticProperties : properties).set(`__${accessor.kind}_${accessor.name}`, {
            optional: false, readonly: false,
            type: functionSignature({ parameters: accessor.kind === 'set' ? (accessor.parameters ?? []) : [], returnType: accessor.kind === 'get' ? accessor.type : { kind: 'primitive', name: 'void' } } as never, declaration.name),
        });
    }
    if (accessorTable.size || (base?.kind === 'class' && base.accessors))
    {
        self.accessors = new Map([...(base?.kind === 'class' ? base.accessors ?? new Map() : new Map()).entries()].filter(([, a]) => !a.static));
        for (const [name, accessor] of accessorTable)
            self.accessors.set(name, accessor);
    }

    self.superClass = base?.kind === 'class' ? base : undefined;
    const constructorSignature = declaration.constructor
        ? functionSignature({ ...(declaration.constructor as never as { parameters: never[] }), returnType: self } as never)
        : ({ kind: 'function', parameters: [], returnType: self } as Type<any>);
    self.constructors.push(constructorSignature as never);
    // emit-time code decides plain vs native from the registry; a declared-only class must be known too
    if (!lookupRegisteredClass(self.name))
        registerClassType(self);
    return self;
}

/** `exports` that builds the declaration of a missing name from the module's program */
export function lazyExports<T extends Record<PropertyKey, Type<any>>>(exports: T, program: () => Program | undefined, imported?: ImportedDeclaration): T
{
    const building = new Set<string>();
    // what was declared for a name, by the program it was declared from: the same name is asked for again and again (every use of an imported
    // class in a module asks the module that declares it), and declaring a class binds all its members each time
    const declaredBefore = new Map<string, { program: Program; type: Type<any> | undefined }>();
    return new Proxy(exports, {
        get(target, key, receiver)
        {
            // asked again while being declared (an import cycle): the shell of the class
            if (typeof key === 'string' && !(key in target) && building.has(key))
            {
                const current = program();
                const shell = current ? shells.get(current)?.get(key) : undefined;
                if (shell)
                    return shell;
            }
            if (typeof key === 'string' && !(key in target) && !building.has(key))
            {
                const current = program();
                if (current)
                {
                    const before = declaredBefore.get(key);
                    if (before?.program === current && before.type)
                        return before.type;
                    building.add(key);
                    try
                    {
                        const declared = declareExport(current, key, 0, imported);
                        if (declared)
                        {
                            declaredBefore.set(key, { program: current, type: declared });
                            return declared;
                        }
                    }
                    finally
                    {
                        building.delete(key);
                    }
                }
            }
            return Reflect.get(target, key, receiver);
        },
    });
}


/**
 * `type A = B<X>`: the reference to `B` (the type itself, or the `base` of the generic wrapper the parser made) is bound to what `B` is in the
 * module that declares `A`, so the users of `A` (which do not see that module's names) can find its members.
 */
export function bindAliasTarget(type: Type<any>, selfName: string, resolve: (name: string) => Type<any> | undefined): Type<any>
{
    if (type.kind !== 'typeRef')
        return type;
    const inner = type.base?.kind === 'typeRef' ? type.base : type;
    if (inner.kind !== 'typeRef' || !inner.name || inner.name === selfName || inner.modulePath || (inner.base && inner.base.kind !== 'typeRef'))
        return type;
    const target = resolve(inner.name);
    if (!target || target.kind === 'typeRef')
        return type;
    return inner === type ? { ...type, base: target } as Type<any> : { ...type, base: { ...inner, base: target } } as Type<any>;
}

/**
 * Loads the module a name is imported from (parsing it if nobody did) and returns its declaration of `name`. Set by the import resolver (which owns
 * path resolution and module loading); the declaration pass only asks.
 */
export type ImportedDeclarationLoader = (options: unknown, importerSource: string, from: string, exportedName: string) => Type<any> | undefined;

let importedDeclarationLoader: ImportedDeclarationLoader | undefined;

export function setImportedDeclarationLoader(loader: ImportedDeclarationLoader): void
{
    importedDeclarationLoader = loader;
}

export function loadImportedDeclaration(options: unknown, importerSource: string, from: string, exportedName: string): Type<any> | undefined
{
    return importedDeclarationLoader?.(options, importerSource, from, exportedName);
}


/** binds the bare references inside a member type (through type arguments, unions and intersections), a few levels deep */
export function bindReferences(type: Type<any>, selfName: string, resolve: (name: string) => Type<any> | undefined, level: number): Type<any>
{
    if (!type || level > 3)
        return type;
    switch (type.kind)
    {
        case 'typeRef':
        {
            let result = bindAliasTarget(type, selfName, resolve);
            const args = result.kind === 'typeRef' ? result.typeArgs : undefined;
            if (args?.length)
            {
                const bound = args.map(argument => bindReferences(argument, selfName, resolve, level + 1));
                if (bound.some((argument, index) => argument !== args[index]))
                    result = { ...result, typeArgs: bound } as Type<any>;
            }
            return result;
        }
        case 'union':
        case 'intersection':
        {
            const members = type.members.map(member => bindReferences(member, selfName, resolve, level + 1));
            return members.some((member, index) => member !== type.members[index]) ? { ...type, members } as Type<any> : type;
        }
        case 'object':
        {
            // `{ tokenType?: TokenTypes }`: the types of the properties name declarations of the defining module too
            let changed = false;
            const properties = new Map<string | number | Symbol, { type: Type<any> } & Record<string, unknown>>();
            for (const [key, descriptor] of type.properties as unknown as Map<string | number | Symbol, { type: Type<any> } & Record<string, unknown>>)
            {
                const bound = descriptor.type ? bindReferences(descriptor.type, selfName, resolve, level + 1) : descriptor.type;
                if (bound !== descriptor.type)
                {
                    changed = true;
                    properties.set(key, { ...descriptor, type: bound });
                }
                else
                    properties.set(key, descriptor);
            }
            return changed ? { ...type, properties } as unknown as Type<any> : type;
        }
        default:
            return type;
    }
}


/**
 * `type K = A | B<X> | (C | D)`: the members that are references to declarations of the defining module are bound (a plain reference is replaced by its
 * declaration, a generic one keeps its arguments and gets a `base`). Nested unions (a leading `|` makes one) are walked too.
 */
export function bindUnionMembers(type: Type<any>, selfName: string, resolve: (name: string) => Type<any> | undefined, level = 0): Type<any>
{
    if (level > 4 || (type.kind !== 'union' && type.kind !== 'intersection'))
        return type;
    const members = type.members.map((member): Type<any> =>
    {
        if (member.kind === 'union' || member.kind === 'intersection')
            return bindUnionMembers(member, selfName, resolve, level + 1);
        if (member.kind === 'object')
            return bindReferences(member, selfName, resolve, level + 1);
        if (member.kind !== 'typeRef')
            return member;
        // `FunctionType<Kind>`: the reference stays (it carries the arguments), its target is bound
        if (member.typeArgs?.length || member.base)
            return bindAliasTarget(member, selfName, resolve);
        if (member.modulePath || !member.name || member.name === selfName)
            return member;
        const bound = resolve(member.name);
        return bound && bound.kind !== 'typeRef' ? bound : member;
    });
    return members.some((member, index) => member !== type.members[index]) ? { ...type, members } as Type<any> : type;
}


/**
 * What a name imported by `importerSource` stands for: through the imports the module recorded (`resolveImport`) and the exports of the target, or,
 * for a module that was only parsed (reached through type-only imports), through its own import statements.
 */
export function importedDeclarationResolver(options: { compiledModules?: Map<string, { output?: { imports?: unknown; exports: Record<string, Type<any>> } }> }, importerSource: string, statements: readonly unknown[]): ImportedDeclaration
{
    const modules = options.compiledModules!;
    return (importedName: string, reexportFrom?: string) =>
    {
        if (reexportFrom)
            return loadImportedDeclaration(options, importerSource, reexportFrom, importedName);
        for (const info of Object.values(modules.get(importerSource)?.output?.imports ?? {}) as { resolvedPath: string; imports: { name: string; alias?: string }[] }[])
            for (const specifier of info.imports)
                if ((specifier.alias ?? specifier.name) === importedName)
                {
                    const found = info.resolvedPath ? modules.get(info.resolvedPath)?.output?.exports[specifier.name] : undefined;
                    if (found)
                        return found;
                }
        for (const statement of statements as { statementKind?: string; from?: string; imports?: { name: string; alias?: string }[] }[])
            if (statement.statementKind === 'import-declaration' && statement.from)
                for (const specifier of statement.imports ?? [])
                    if ((specifier.alias ?? specifier.name) === importedName)
                        return loadImportedDeclaration(options, importerSource, statement.from, specifier.name);
        return undefined;
    };
}


/** the export `name` of the module `modulePath`: its `exports` when it has them, else (the module is still running: an import cycle) built from its parsed program */
export function exportOfModule(context: { modules: Map<string, { output?: { program?: Program; exports: Record<string, Type<any>> } }>; options?: unknown }, modulePath: string, name: string): Type<any> | undefined
{
    const module = context.modules.get(modulePath);
    const found = module?.output?.exports[name];
    if (found || !module?.output?.program)
        return found;
    const declared = declareExport(module.output.program, name, 0, importedDeclarationResolver((context.options ?? { compiledModules: context.modules }) as never, modulePath, module.output.program.statements));
    if (declared?.kind === 'class')
        registerClassModule(declared.name, modulePath);
    return declared;
}

type DeclaringModules = { modules: Map<string, { output?: { program?: Program; imports?: unknown; exports: Record<string, Type<any>> } }>; options?: unknown; moduleProgram?: unknown };

function declareFromModule(context: DeclaringModules, modulePath: string, program: Program, name: string): Type<any> | undefined
{
    const declared = declareExport(program, name, 0, importedDeclarationResolver((context.options ?? { compiledModules: context.modules }) as never, modulePath, program.statements));
    if (declared?.kind === 'class')
        registerClassModule(declared.name, modulePath);
    return declared;
}

/**
 * The declaration of a name that is not in scope: first in the module being inferred (a class is inferred early when one above it mentions
 * it, and its bodies then name classes the walk has not reached), else in whichever parsed module declares it, for a name the current
 * module does not import. The imports of the declaring module are resolved.
 */
export function declareFromAnyModule(context: DeclaringModules, name: string): Type<any> | undefined
{
    const own = context.moduleProgram;
    if (own)
        for (const [modulePath, module] of context.modules)
            if (module.output?.program === own)
            {
                const declared = declareFromModule(context, modulePath, own as Program, name);
                if (declared)
                    return declared;
            }
    for (const [modulePath, module] of context.modules)
    {
        const program = module.output?.program;
        // the runtime modules (`Map`, `Set`, ...) are typed by the compiler itself, but the `node:` ones are ordinary classes,
        // which a function of theirs returns to a module that does not import them (`createHash(..).digest(..)`)
        if (!program || program === own || isRuntimeSource(modulePath) && !path.basename(modulePath).startsWith('node-'))
            continue;
        const declared = declareFromModule(context, modulePath, program, name);
        if (declared)
            return declared;
    }
    return undefined;
}

/** `bindAliasTarget` / `bindUnionMembers` with the names of a module in scope: a variable of `context`, else a declaration of the module's own `program` */
export function bindModuleReferences(type: Type<any>, selfName: string, context: { lookupVariable(name: string): { type?: Type<any> } | undefined }, program: Program | undefined): Type<any>
{
    const resolveTarget = (targetName: string): Type<any> | undefined =>
    {
        const variable = context.lookupVariable(targetName);
        if (variable && variable.type)
            return variable.type;
        if (!program)
            return undefined;
        return declareExport(program, targetName, 1, undefined);
    };
    if (type.kind === 'typeRef')
        return bindAliasTarget(type, selfName, resolveTarget);
    return bindUnionMembers(type, selfName, resolveTarget);
}

/** `declareExport` of a module's own program, its imports resolved through the compiled modules */
export function declareExportWithImports(options: { compiledModules?: Map<string, { output?: { imports?: unknown; exports: Record<string, Type<any>> } }> }, importerSource: string, program: Program, name: string): Type<any> | undefined
{
    return declareExport(program, name, 0, importedDeclarationResolver(options, importerSource, program.statements));
}

