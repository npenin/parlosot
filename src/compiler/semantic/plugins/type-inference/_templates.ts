/**
 * The generic classes and methods of a module that `_monomorphize.ts` clones, read from its AST without changing it:
 * the module that declares them and the modules that import them see the same ones.
 *
 * An importer instantiates an imported template itself (as C++ does): the clone `Box$Vec` is written into the
 * importer, with a linkage that lets the linker keep one of the copies. So what a template uses of its own module
 * has to be reachable from the importer: its templates, its imports and its exports.
 */
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { baseClassName } from './_inheritance.js';
import { hiddenConstructorArgumentsOf } from '../../../runtime-classes.js';
import { splitTemplate } from './_split-template.js';
import { checkConstraints } from './_constraint-check.js';
import { cloneWith, isObject, needsMonomorphization, some, type MethodTemplate, type Node } from './_monomorphize.js';

/** what reading templates needs from the compilation */
export interface TemplateHost
{
    /** parses (only) the module `specifier` names when written in `fromPath` */
    load(fromPath: string, specifier: string): { path: string; program: { statements?: unknown[] } } | undefined;
    /** an import added for the clones of a template: the module importing has to be compiled and linked with it */
    link(specifier: string, imported: ImportSpecifierNode): void;
}

export interface ImportSpecifierNode
{
    name: string;
    alias?: string;
    typeOnly?: boolean;
}

export interface ClassTemplate
{
    /** the declared name: clones are named after it in every module */
    name: string;
    /** an untouched copy of the declaration, without its template methods */
    node: Node;
    methods: Map<string, MethodTemplate>;
    /** other modules can instantiate it too */
    shared: boolean;
    module: ModuleTemplates;
}

export interface ModuleTemplates
{
    path: string;
    program: { statements?: unknown[] };
    /** the generic native classes declared here */
    classes: Map<string, ClassTemplate>;
    /** the names of the methods to specialize per call, by declaring class (generic or not) */
    methods: Map<string, Map<string, MethodTemplate>>;
    /** the class templates this module imports, by local name */
    imported: Map<string, ClassTemplate>;
    /** names for a template applied to its arguments, `export const Uint8Array = TypedArray<u8>`: declared here (by name) */
    instantiations: Map<string, Instantiation>;
    /** the same, imported (by local name) */
    importedInstantiations: Map<string, Instantiation>;
    host: TemplateHost | undefined;
    /** the uses of a type parameter its constraint does not allow, in the generic classes declared here */
    errors: string[];
}

/** a class template applied to type arguments, under a name of its own (an instantiation expression held by a `const`) */
export type Instantiation = { template: ClassTemplate; typeArgs: unknown[] };

type Statement = Node & { statementKind?: string; declaration?: Node; exports?: { name: string; alias?: string }[]; from?: string; imports?: ImportSpecifierNode[] };

const unwrap = (statement: Statement): Node => statement.statementKind === 'export-declaration' && isObject(statement.declaration) ? statement.declaration : statement;

/** the names listed by `export { a, b }` statements */
export function listedExports(statements: unknown[]): Set<string>
{
    return new Set((statements as Statement[]).flatMap(statement => statement.statementKind === 'export-declaration'
        ? (statement.exports ?? []).map(specifier => specifier.name) : []));
}

/** the name a top level statement declares (a class, a function, a variable, ..) */
export function declaredName(statement: unknown): string | undefined
{
    if (!isObject(statement))
        return undefined;
    let declaration = unwrap(statement as Statement);
    if (declaration.statementKind === 'expression' && isObject(declaration.expression))
        declaration = declaration.expression;
    return typeof declaration.name === 'string' ? declaration.name : undefined;
}

/** the import declarations of a module, `export { .. } from` ones included */
function importsOf(statements: unknown[]): { from: string; imports: ImportSpecifierNode[]; reExport: boolean }[]
{
    return (statements as Statement[]).flatMap(statement =>
    {
        const declaration = unwrap(statement) as Statement;
        return declaration.statementKind === 'import-declaration' && typeof declaration.from === 'string'
            ? [{ from: declaration.from, imports: declaration.imports ?? [], reExport: declaration !== statement }] : [];
    });
}

/** the class template `exportName` of `module`, declared there or re-exported */
function exportedTemplate(module: ModuleTemplates, exportName: string, visited = new Set<ModuleTemplates>()): ClassTemplate | undefined
{
    if (visited.has(module))
        return undefined;
    visited.add(module);
    const own = module.classes.get(exportName);
    if (own?.shared)
        return own;
    const statements = module.program.statements ?? [];
    for (const { from, imports, reExport } of importsOf(statements))
        for (const specifier of imports)
        {
            const local = specifier.alias ?? specifier.name;
            if (local !== exportName && specifier.name !== '*' || !reExport && !listedExports(statements).has(local))
                continue;
            const source = loadTemplates(module, from);
            const found = source && exportedTemplate(source, specifier.name === '*' ? exportName : specifier.name, visited);
            if (found)
                return found;
        }
    return undefined;
}

function loadTemplates(module: ModuleTemplates, specifier: string): ModuleTemplates | undefined
{
    const loaded = module.host?.load(module.path, specifier);
    return loaded && templatesOf(loaded.program, loaded.path, module.host);
}

/** the members of the class or interface `name` of `module`, declared or imported there, inherited ones included */
function membersOf(module: ModuleTemplates, name: string, visited = new Set<unknown>()): Set<string> | undefined
{
    const statements = (module.program.statements ?? []) as Statement[];
    const declaration = statements.map(unwrap).find(candidate => candidate.name === name);
    if (!declaration)
    {
        for (const { from, imports } of importsOf(statements))
        {
            const specifier = imports.find(candidate => (candidate.alias ?? candidate.name) === name);
            const source = specifier && loadTemplates(module, from);
            if (source)
                return membersOf(source, specifier.name, visited);
        }
        return undefined;
    }
    if (visited.has(declaration))
        return new Set();
    visited.add(declaration);
    const lists = ['members', 'properties', 'methods', 'accessors'].map(key => declaration[key]).filter(Array.isArray) as Node[][];
    if (!lists.length)
        return undefined;
    const names = new Set(lists.flat().map(member => member.name as string));
    // (the fields a constructor declares with its parameters; a class without one finds `Object` there)
    const parameters = (declaration.constructor as unknown as Node | undefined)?.parameters;
    if (Array.isArray(parameters))
        for (const parameter of parameters as Node[])
            if (parameter.propertyModifiers)
                names.add(parameter.name as string);
    for (const parent of [declaration.extends, ...(Array.isArray(declaration.extends) ? declaration.extends : [])])
    {
        const parentName = isObject(parent) && !Array.isArray(parent) ? parent.name : undefined;
        if (typeof parentName !== 'string')
            continue;
        const inherited = membersOf(module, parentName, visited);
        if (!inherited)
            return undefined;
        inherited.forEach(member => names.add(member));
    }
    return names;
}

const cache = new WeakMap<object, ModuleTemplates>();

/** puts before each generic native class the base holding what does not depend on its type parameters (`_split-template.ts`) */
function shareIndependentMembers(statements: Statement[], listed: Set<string>): void
{
    for (const statement of [...statements])
    {
        const declaration = unwrap(statement);
        const modifiers = declaration.modifiers as { isNative?: boolean; nativeByDirective?: boolean } | undefined;
        if (declaration.statementKind !== 'class-declaration' || !modifiers?.isNative || modifiers.nativeByDirective
            || !Array.isArray(declaration.types) || !declaration.types.length)
            continue;
        // the runtime collections keep one layout, which other runtime code reads (inspect.tsn)
        if (hiddenConstructorArgumentsOf(declaration.name as string))
            continue;
        const base = splitTemplate(declaration);
        if (!base)
            continue;
        const exported = statement !== declaration || listed.has(declaration.name as string);
        // an exported template is instantiated by its importers, which then import the base from here
        statements.splice(statements.indexOf(statement), 0, !exported ? base as Statement
            : (statement !== declaration ? { ...statement, declaration: base } : { statementKind: 'export-declaration', declaration: base, loc: declaration.loc }) as unknown as Statement);
    }
}

/** to be called before anything rewrites the program: the copies it holds are made on the first call */
export function templatesOf(program: { statements?: unknown[] }, path: string, host: TemplateHost | undefined): ModuleTemplates
{
    let module = cache.get(program);
    if (module)
        return module;
    module = { path, program, host, classes: new Map(), methods: new Map(), imported: new Map(), instantiations: new Map(), importedInstantiations: new Map(), errors: [] };
    cache.set(program, module);

    const statements = (program.statements ?? []) as Statement[];
    const listed = listedExports(statements);
    // (before the split, which moves members away; a `'use native'` file keeps its generic classes erased)
    for (const declaration of statements.map(unwrap))
    {
        const modifiers = declaration.modifiers as { isNative?: boolean; nativeByDirective?: boolean } | undefined;
        if (declaration.statementKind === 'class-declaration' && modifiers?.isNative && !modifiers.nativeByDirective && Array.isArray(declaration.types))
            module.errors.push(...checkConstraints(declaration, name => membersOf(module!, name)));
    }
    shareIndependentMembers(statements, listed);
    const classes = statements.map(unwrap).filter(declaration => declaration.statementKind === 'class-declaration' && typeof declaration.name === 'string');
    const generic = new Map<string, { declaration: Node; shared: boolean }>();
    const exported = new Set<Node>();
    for (const statement of statements)
    {
        const declaration = unwrap(statement);
        const modifiers = declaration.modifiers as { isNative?: boolean; nativeByDirective?: boolean } | undefined;
        if (declaration.statementKind !== 'class-declaration' || !modifiers?.isNative)
            continue;
        const name = declaration.name as string;
        const isExported = statement !== declaration || listed.has(name);
        if (isExported)
            exported.add(declaration);
        if (!Array.isArray(declaration.types) || !declaration.types.length)
            continue;
        // a `'use native'` file (a runtime library) keeps its exported generic classes erased
        const shared = isExported && !modifiers.nativeByDirective;
        if (shared || statement === declaration)
            generic.set(name, { declaration, shared });
    }

    // the templates of the modules imported: a method that names one is a template too
    for (const { from, imports, reExport } of importsOf(statements))
    {
        const source = !reExport && imports.length ? loadTemplates(module, from) : undefined;
        if (source)
            for (const specifier of imports)
            {
                const template = exportedTemplate(source, specifier.name);
                if (template)
                    module.imported.set(specifier.alias ?? specifier.name, template);
                const instantiation = source.instantiations.get(specifier.name);
                if (instantiation)
                    module.importedInstantiations.set(specifier.alias ?? specifier.name, instantiation);
            }
    }
    const known = new Set([...generic.keys(), ...module.imported.keys()]);

    for (const declaration of classes)
    {
        const name = declaration.name as string;
        const modifiers = declaration.modifiers as { isNative?: boolean } | undefined;
        // an exported class that is not generic keeps its generic methods: importers call them erased
        if (!modifiers?.isNative || (declaration.implements as unknown[] | undefined)?.length || exported.has(declaration) && !generic.get(name)?.shared)
            continue;
        const methods = declaration.methods as Node[];
        const taken = new Map<string, MethodTemplate>();
        for (const method of methods)
        {
            const isStatic = !!method.static;
            const methodName = method.name as string;
            if (!needsMonomorphization(method, known)
                || methods.filter(other => other.name === methodName).length > 1
                || some(method.body, node => node.type === ExpressionType.ParameterExpression && (node.name === 'super' || isStatic && node.name === 'this'))
                || !isStatic && classes.some(other => baseClassName(other as never) === name && (other.methods as Node[]).some(own => own.name === methodName)))
                continue;
            taken.set(methodName, { node: method, isStatic });
        }
        if (taken.size)
            module.methods.set(name, taken);
    }

    for (const [name, { declaration, shared }] of generic)
    {
        const taken = module.methods.get(name) ?? new Map<string, MethodTemplate>();
        const node = cloneWith({ ...declaration, methods: (declaration.methods as Node[]).filter(method => !taken.has(method.name as string)) }, new Map()) as Node;
        const methods = new Map([...taken].map(([methodName, method]) => [methodName, { isStatic: method.isStatic, node: cloneWith(method.node, new Map()) as Node }]));
        module.classes.set(name, { name, node, methods, shared, module });
    }
    // `const Uint8Array = TypedArray<u8>` (read before this module's own rewrite turns it into `TypedArray$u8`)
    for (const statement of statements)
    {
        const declaration = unwrap(statement);
        const initializer = declaration.initializer as Node | undefined;
        if (declaration.statementKind !== 'variable-declaration' || declaration.mutable || typeof declaration.name !== 'string' || !isObject(initializer)
            || initializer.type !== 'param' || typeof initializer.name !== 'string' || !Array.isArray(initializer.typeArgs) || !initializer.typeArgs.length)
            continue;
        const shared = module.classes.get(initializer.name);
        const template = shared ?? module.imported.get(initializer.name);
        if (template)
            module.instantiations.set(declaration.name, { template, typeArgs: initializer.typeArgs as unknown[] });
    }
    return module;
}

/** every name a template refers to that it does not declare itself */
function freeNames(template: ClassTemplate): Set<string>
{
    const used = new Set<string>();
    const declared = new Set<string>([template.name]);
    some([template.node, ...[...template.methods.values()].map(method => method.node)], node =>
    {
        for (const key of ['types', 'generic', 'parameters'])
            if (Array.isArray(node[key]))
                for (const param of node[key] as Node[])
                    if (isObject(param) && typeof param.name === 'string')
                        declared.add(param.name);
        if (node.statementKind === 'variable-declaration')
            for (const variable of (node.declarations ?? [node]) as Node[])
                if (typeof variable.name === 'string')
                    declared.add(variable.name);
        if ((node.type === ExpressionType.ParameterExpression || node.kind === 'typeRef') && typeof node.name === 'string')
            used.add(node.name);
        return false;
    });
    return new Set([...used].filter(name => !declared.has(name)));
}

/** what an importer needs to import for the clones of a template to compile */
export interface TemplateDependencies
{
    /** other class templates, by the name the template uses */
    templates: { local: string; template: ClassTemplate }[];
    /** values and types: `from` is a module specifier written in the template's module */
    imports: { from: string; specifier: ImportSpecifierNode }[];
    /** names declared by the template's module and not exported */
    unreachable: string[];
}

export function dependenciesOf(template: ClassTemplate): TemplateDependencies
{
    const module = template.module;
    const statements = (module.program.statements ?? []) as Statement[];
    const listed = listedExports(statements);
    const dependencies: TemplateDependencies = { templates: [], imports: [], unreachable: [] };
    for (const name of freeNames(template))
    {
        const other = module.classes.get(name) ?? module.imported.get(name);
        if (other)
        {
            if (other.shared)
                dependencies.templates.push({ local: name, template: other });
            else
                dependencies.unreachable.push(name);
            continue;
        }
        const imported = importsOf(statements).flatMap(({ from, imports }) => imports.map(specifier => ({ from, specifier })))
            .find(({ specifier }) => (specifier.alias ?? specifier.name) === name);
        if (imported)
        {
            dependencies.imports.push(imported);
            continue;
        }
        const declaring = statements.find(statement => declaredName(statement) === name);
        if (!declaring)
            continue; // a global
        if (unwrap(declaring) !== declaring || listed.has(name))
            dependencies.imports.push({ from: module.path, specifier: { name } });
        else
            dependencies.unreachable.push(name);
    }
    return dependencies;
}
