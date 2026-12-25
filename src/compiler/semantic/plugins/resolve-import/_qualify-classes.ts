import path from 'node:path';
import type { Program } from '../../../../parser/statements/index.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';

/**
 * Two modules may each declare a class with the same name. Everything after parsing (the registries, the symbols of the
 * emitted code) identifies a class by its name, so each class must have a name of its own for the whole compilation:
 * the first module to declare `Node` keeps it, the next one gets `Node__other` (after its file name).
 *
 * This runs right after a module is parsed, before any phase sees it:
 *  - the classes the module declares are renamed, and so is every reference to them inside the module;
 *  - an import of a renamed class is rewritten to name it (`import { Node as N }` binds `N`; the module's references
 *    to `N` become the class's own name), so that the importer too only ever speaks of the class by its unique name.
 * A class keeps its source name for nothing but display: it is `declaration.sourceName`.
 */

/** the names taken in one compilation: name → the modules that declared a class of that name, with the unique name each got */
export type ClassNameTable = Map<string, Map<string, string>>;

const tables = new WeakMap<object, ClassNameTable>();

export function classNamesOf(modules: object): ClassNameTable
{
    let table = tables.get(modules);
    if (!table)
    {
        table = new Map<string, Map<string, string>>();
        tables.set(modules, table);
    }
    return table;
}

/** the unique name of the class `name` declared by `modulePath` */
export function uniqueClassName(table: ClassNameTable, name: string, modulePath: string): string
{
    let claims = table.get(name);
    if (!claims)
    {
        claims = new Map<string, string>();
        table.set(name, claims);
    }
    const known = claims.get(modulePath);
    if (known !== undefined)
        return known;
    // the runtime classes (`Map`, `ECMAScriptString`, ...) are known to the compiler by their name
    let unique = name;
    if (claims.size > 0 && !isRuntimeSource(modulePath))
    {
        const base = path.basename(modulePath).replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_]/g, '_');
        unique = name + '__' + base;
        let attempt = 2;
        while (isTaken(table, unique))
        {
            unique = name + '__' + base + attempt;
            attempt++;
        }
    }
    claims.set(modulePath, unique);
    if (unique !== name)
        table.set(unique, new Map<string, string>([[modulePath, unique]]));
    return unique;
}

function isTaken(table: ClassNameTable, name: string): boolean
{
    return table.has(name) && table.get(name)!.size > 0;
}

type Statement = { statementKind?: string; name?: string; declaration?: unknown; from?: string; imports?: { name: string; alias?: string | undefined }[] };

/** the declaration a top-level statement stands for (`export class X` is an export declaration around the class) */
function declarationOf(statement: Statement): Statement
{
    return statement.statementKind === 'export-declaration' && statement.declaration ? statement.declaration as Statement : statement;
}

/** the functions that `export { .. }` lists and that are declared by a plain `function f() {}` statement, by the name each is listed as */
function listedFunctions(statements: Statement[]): { declaration: Statement; exportedAs: string }[]
{
    const functions = new Map<string, Statement>();
    for (const statement of statements)
    {
        const expression = (statement as { expression?: Statement & { type?: string; sourceName?: string } }).expression;
        if (statement.statementKind === 'expression' && expression?.type === 'function-declaration')
            functions.set(expression.sourceName ?? expression.name!, expression);
    }
    const listed: { declaration: Statement; exportedAs: string }[] = [];
    for (const statement of statements)
        if (statement.statementKind === 'export-declaration' && !statement.declaration)
            for (const specifier of (statement as { exports?: { name: string; alias?: string }[] }).exports ?? [])
            {
                const declaration = functions.get(specifier.name);
                if (declaration)
                    listed.push({ declaration, exportedAs: specifier.alias ?? specifier.name });
            }
    return listed;
}

/** names the classes a module declares (see above); runs when the module is parsed */
export function qualifyOwnClasses(program: Program, modulePath: string, modules: object): void
{
    const table = classNamesOf(modules);
    const own = new Map<string, string>();
    const statements = program.statements as unknown as Statement[];

    for (const statement of statements)
    {
        const declaration = declarationOf(statement);
        if (declaration.statementKind !== 'class-declaration' || !declaration.name)
            continue;
        const unique = uniqueClassName(table, declaration.name, modulePath);
        if (unique !== declaration.name)
            own.set(declaration.name, unique);
    }
    if (!own.size)
        return;
    // `interface Foo` next to `class Foo` is one declaration (they merge): it follows the class
    for (const statement of statements)
    {
        const declaration = declarationOf(statement);
        if ((declaration.statementKind === 'interface-declaration' || declaration.statementKind === 'type-alias-declaration') && declaration.name && own.has(declaration.name))
            declaration.name = own.get(declaration.name)!;
    }
    renameReferences(program, own);
}

/**
 * Every top-level function is a symbol of the linked program (LLVM), named `<module file name>_<name>`: two modules may declare
 * `helper`. The source language is unaffected: this only runs for a target that links (the JavaScript output keeps the source names).
 * Not renamed: the exported functions of an object for C (`keepExported`), `main`, `native` functions (the C name is exact) and the runtime's own functions (the compiler calls them by name).
 */
export function qualifyOwnFunctions(program: Program, modulePath: string, modules: object, keepExported = false): void
{
    if (isRuntimeSource(modulePath))
        return;
    const table = classNamesOf(modules);
    const statements = program.statements as unknown as Statement[];
    const slug = path.basename(modulePath).replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_]/g, '_');
    const own = new Map<string, string>();
    // a listed function is a symbol of the linked program like an exported one
    const listed = new Set<Statement>(listedFunctions(statements).map(entry => entry.declaration));
    for (const statement of statements)
    {
        const expression = (statement as { expression?: Statement }).expression;
        const declaration = (expression && listed.has(expression) ? expression : declarationOf(statement)) as Statement & { type?: string; isNative?: boolean; isExternalDeclaration?: boolean };
        if (declaration.type !== 'function-declaration' || !declaration.name || declaration.isNative || declaration.isExternalDeclaration || declaration.name === 'main')
            continue;
        if (keepExported && (statement.statementKind === 'export-declaration' || (declaration as { exported?: boolean }).exported || listed.has(declaration)))
        {
            table.set(declaration.name, new Map<string, string>([[modulePath, declaration.name]]));
            continue;
        }
        // (a module adopted from another build was renamed there already: its name is only reserved again)
        if ((declaration as { sourceName?: string }).sourceName !== undefined)
        {
            table.set(declaration.name, new Map<string, string>([[modulePath, declaration.name]]));
            continue;
        }
        let unique = slug + '_' + declaration.name;
        let attempt = 2;
        // (two files of the same name in different folders)
        while (isTaken(table, unique) && !table.get(unique)!.has(modulePath))
        {
            unique = slug + attempt + '_' + declaration.name;
            attempt++;
        }
        table.set(unique, new Map<string, string>([[modulePath, unique]]));
        own.set(declaration.name, unique);
        (declaration as { sourceName?: string }).sourceName = declaration.name;
        declaration.name = unique;
    }
    if (own.size)
        renameReferences(program, own);
}

/**
 * What the module imports: a class that was renamed by its own module is named by its unique name here too.
 * Runs once the modules it imports are parsed (`programOf` gives the program of an import path).
 */
export function qualifyImportedClasses(program: Program, baseDir: string, programOf: ProgramOf): void
{
    const imported = new Map<string, string>();
    for (const statement of program.statements as unknown as Statement[])
    {
        const declaration = declarationOf(statement);
        if (declaration.statementKind !== 'import-declaration' || !declaration.from || !declaration.imports)
            continue;
        const target = programOf(declaration.from, baseDir);
        if (!target)
            continue;
        const targetProgram = target.program;
        for (const specifier of declaration.imports)
        {
            if (specifier.name === '*')
                continue;
            const found = exportedClassName(targetProgram, specifier.name, target.dir, programOf, new Set());
            const unique = found?.name;
            if (unique === undefined || (unique === specifier.name && (specifier.alias === undefined || specifier.alias === specifier.name)))
                continue;
            // a function that kept its name (JavaScript output, runtime, `main`) keeps its alias: an alias is only a binding
            if (unique === specifier.name && found!.isFunction)
                continue;
            // a re-export (`export { Node } from './b'`) has no local binding: only the name it reads changes
            if (declaration === statement)
            {
                imported.set(specifier.alias ?? specifier.name, unique);
                specifier.alias = undefined;
            }
            else
            {
                // a re-export exports it under the unique name too: a module that imports it through the barrel names it
                // so (`exportedAs` keeps the name the barrel exported it under in the source)
                (specifier as { exportedAs?: string }).exportedAs = specifier.alias ?? specifier.name;
                specifier.alias = undefined;
            }
            specifier.name = unique;
        }
    }
    if (imported.size)
        renameReferences(program, imported);
}

/** the program of an import path, read from the folder `baseDir`, and the folder of that program */
type ProgramOf = (from: string, baseDir: string) => { program: Program; dir: string } | undefined;

/**
 * the (unique) name of the class or function that a module exports under the source name `name`: declared by the module,
 * or re-exported from another one (`export * from './a'`, `export { x } from './a'`)
 */
function exportedClassName(program: Program, name: string, dir: string, programOf: ProgramOf, seen: Set<Program>): { name: string; isFunction: boolean } | undefined
{
    if (seen.has(program))
        return undefined;
    seen.add(program);
    const statements = program.statements as unknown as Statement[];
    for (const statement of statements)
    {
        const declaration = declarationOf(statement);
        const isDeclaration = declaration.statementKind === 'class-declaration'
            || ((declaration as { type?: string }).type === 'function-declaration' && ((declaration as { exported?: boolean }).exported === true || statement.statementKind === 'export-declaration'));
        if (isDeclaration && declaration.name !== undefined && ((declaration as { sourceName?: string }).sourceName ?? declaration.name) === name)
            return { name: declaration.name, isFunction: declaration.statementKind !== 'class-declaration' };
    }
    const listed = listedFunctions(statements).find(entry => entry.exportedAs === name
        && ((entry.declaration as { sourceName?: string }).sourceName ?? entry.declaration.name) === name);
    if (listed)
        return { name: listed.declaration.name!, isFunction: true };
    for (const statement of statements)
    {
        const declaration = declarationOf(statement);
        if (statement.statementKind !== 'export-declaration' || declaration === statement || declaration.statementKind !== 'import-declaration' || !declaration.from || !declaration.imports)
            continue;
        const reexported = declaration.imports.find(specifier =>
            ((specifier as { exportedAs?: string }).exportedAs ?? specifier.alias ?? specifier.name) === name);
        // `export { x } from './a'` was named by the barrel's own pass already
        if (reexported && (reexported as { exportedAs?: string }).exportedAs !== undefined)
            return { name: reexported.name, isFunction: false };
        const everything = declaration.imports.length === 1 && declaration.imports[0]!.name === '*' && declaration.imports[0]!.alias === undefined;
        if (!reexported && !everything)
            continue;
        const target = programOf(declaration.from, dir);
        if (!target)
            continue;
        const unique = exportedClassName(target.program, reexported ? reexported.name : name, target.dir, programOf, seen);
        if (unique !== undefined)
            return unique;
    }
    return undefined;
}

/** renames the references to the classes `renames` (old name → new name): identifiers, type names and the declarations themselves */
export function renameReferences(root: unknown, renames: Map<string, string>): void
{
    const seen = new Set<object>();
    const visit = (node: unknown, renames: Map<string, string>): void =>
    {
        if (node === null || typeof node !== 'object' || seen.has(node as object))
            return;
        seen.add(node as object);
        if (Array.isArray(node))
        {
            for (const item of node)
                visit(item, renames);
            return;
        }
        // a function, a lambda or a block that declares the name itself (`const asPointer = ..`, a parameter) hides the renamed one
        if (node !== root)
            renames = withoutShadowed(node, renames);
        if (!renames.size)
            return;
        const record = node as { type?: string; kind?: string; statementKind?: string; name?: unknown; source?: unknown; method?: unknown; member?: unknown; newType?: unknown; init?: unknown };
        const name = record.name;
        if (typeof name === 'string' && renames.has(name))
        {
            if (record.statementKind === 'class-declaration')
            {
                (record as { sourceName?: string }).sourceName = name;
                record.name = renames.get(name);
            }
            else if (record.type === 'param' || record.kind === 'typeRef')
                record.name = renames.get(name);
        }
        // `helper(x)`: the callee of a call without a receiver names a function
        if (record.type === 'call' && record.source == null)
        {
            const callee = record.method as { type?: string; value?: unknown; name?: unknown } | undefined;
            if (callee?.type === 'const' && typeof callee.value === 'string' && renames.has(callee.value))
                callee.value = renames.get(callee.value);
        }
        const keys = Object.keys(node);
        for (const key of keys)
        {
            // `a.Node(..)` / `new ns.Node()`: the method is a member of the source, not a reference
            if (key === 'method' && record.source != null && record.type === 'call')
                continue;
            // `{ Node: 1 }`: a key of an object literal, not a reference
            if (key === 'init' && record.newType === '{')
            {
                for (const entry of record.init as { member?: { type?: string }; source?: unknown }[])
                {
                    if (entry.member?.type !== 'param')
                        visit(entry.member, renames);
                    visit(entry.source, renames);
                }
                continue;
            }
            visit((node as Record<string, unknown>)[key], renames);
        }
    };
    visit(root, renames);
}

/** `renames` without the names that `node` declares for its own scope: its parameters, and the variables and functions of its statements */
export function withoutShadowed(node: object, renames: Map<string, string>): Map<string, string>
{
    const scope = node as { parameters?: unknown; statements?: unknown };
    const declared: string[] = [];
    if (Array.isArray(scope.parameters))
        for (const parameter of scope.parameters as { name?: unknown }[])
            if (parameter && typeof parameter.name === 'string')
                declared.push(parameter.name);
    if (Array.isArray(scope.statements))
        for (const statement of scope.statements as Statement[])
        {
            const declaration = declarationOf(statement) as { statementKind?: string; type?: string; name?: unknown };
            if ((declaration.statementKind === 'variable-declaration' || declaration.type === 'function-declaration') && typeof declaration.name === 'string')
                declared.push(declaration.name);
        }
    if (!declared.some(name => renames.has(name)))
        return renames;
    const remaining = new Map(renames);
    for (const name of declared)
        remaining.delete(name);
    return remaining;
}
