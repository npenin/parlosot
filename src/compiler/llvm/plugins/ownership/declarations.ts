/** Reads what a module declares and imports that the checks of its functions need. */
import { visit, type Node, type Report } from './ast.js';
import type { ImportedBoundary } from './boundary.js';
import { classInfo, type ClassInfo, type Method } from './class-info.js';
import { findDestructible } from './destructible.js';
import { collectMethods } from './followed-methods.js';
import { analysis } from './analysis/function-analysis.js';
import { findLendClasses, isLend } from './lend.js';
import { addOwningArrays } from './owned-array.js';
import { findOwnedMaps, isOwnedMap } from './owned-map.js';

/** the other modules of the program, as the pass sees them */
export interface Modules
{
    /** the path of the module being checked */
    source: string;
    /** the parsed program of a module; undefined for one that has none (a runtime or a library module) */
    program: (path: string) => Node | undefined;
    /** the module `from` names, written in the module at `importer` */
    resolve: (from: string, importer: string) => string;
    /** the module that declares what `name` of the module at `path` is, and the name it has there */
    origin: (path: string, name: string) => { modulePath: string, symbol: string } | undefined;
}

/** what a module declares and imports that the checks of its functions need */
export type Declarations = {
    /** by name: its own and those of the modules it imports from */
    classes: Map<string, ClassInfo>;
    /** its own class declarations */
    classNodes: Node[];
    /** by the name they are called by in this module; `null` when the name is ambiguous */
    functions: Map<string, Node | null>;
    /** its own owned functions and methods, whose bodies are checked */
    ownedFunctions: Node[];
    /** those, and the imported owned ones whose calls are followed */
    checked: Set<Node>;
    methods: Map<Node, Method>;
    external: Set<string>;
    /** the owned functions and classes imported from other modules */
    imported: ImportedBoundary;
    /** nothing here or imported asks for any of it */
    none: boolean;
};

/** the statements that bring in another module: `import` and `export .. from` */
function moduleImports(program: Node): { from: string, imports: { name: string, alias?: string, as?: string }[], loc: unknown }[]
{
    const found: { from: string, imports: { name: string, alias?: string, as?: string }[], loc: unknown }[] = [];
    for (const statement of (program['statements'] ?? []) as Node[])
    {
        const declaration = statement['statementKind'] === 'export-declaration' ? statement['declaration'] as Node | undefined : statement;
        if (declaration?.['statementKind'] === 'import-declaration')
            found.push({ from: declaration['from'], imports: declaration['imports'] ?? [], loc: statement['loc'] });
    }
    return found;
}

/**
 * Reads the declarations of a module, after those of the modules it imports: a module is seen by its importers exactly as
 * it sees itself (which classes have one owner, which methods change `this`).
 */
export function readDeclarations(program: Node, path: string, modules: Modules | undefined, memo: Map<string, Declarations>, report: Report): Declarations
{
    const classes = new Map<string, ClassInfo>();
    const classNodes: Node[] = [];
    const ownedFunctions: Node[] = [];
    const functions = new Map<string, Node | null>();
    const checked = new Set<Node>();
    const methods = new Map<Node, Method>();
    const external = new Set<string>();
    const imported: ImportedBoundary = { functions: new Set(), classes: new Map() };
    const declarations: Declarations = { classes, classNodes, functions, ownedFunctions, checked, methods, external, imported, none: true };
    // (before the imports are read: modules may import each other)
    memo.set(path, declarations);

    for (const statement of modules ? moduleImports(program) : [])
    {
        const dependency = modules!.resolve(statement.from, path);
        const dependencyProgram = modules!.program(dependency);
        if (!dependencyProgram)
            continue;
        const read = memo.get(dependency) ?? readDeclarations(dependencyProgram, dependency, modules, memo, () => { });
        for (const [name, info] of read.classes)
            if (info.sole || info.copy || read.imported.classes.has(name) || read.classNodes.some(node => node['name'] === name && node['modifiers']?.isOwned))
            {
                classes.set(name, info);
                // `new C(a)` hands `a` over to a constructor that is checked
                if (info.constructorNode && read.checked.has(info.constructorNode))
                    checked.add(info.constructorNode);
                for (const method of info.methods.values())
                {
                    checked.add(method.node);
                    methods.set(method.node, method);
                }
                imported.classes.set(name, {
                    owned: !info.copy || !!read.imported.classes.get(name)?.owned || read.classNodes.some(node => node['name'] === name && !!node['modifiers']?.isOwned),
                    methods: new Map([...info.methods.keys()].map(method => [method, { static: false }])),
                });
            }
    }

    visit(program, node =>
    {
        if (node['statementKind'] === 'class-declaration')
        {
            classNodes.push(node);
            if (node['modifiers']?.isNative || node['modifiers']?.isOwned)
            {
                classes.set(node['name'], classInfo(node));
                imported.classes.delete(node['name']);
            }
            if (node['modifiers']?.isOwned)
            {
                ownedFunctions.push(...node['methods']);
                if (Object.hasOwn(node, 'constructor') && node.constructor)
                    ownedFunctions.push(node.constructor as unknown as Node);
            }
        }
        if (node['type'] === 'function-declaration' && node['isOwned'])
            ownedFunctions.push(node);
        // methods carry a visibility; only functions are called by name
        if (node['type'] === 'function-declaration' && !('visibility' in node))
            functions.set(node['name'], functions.has(node['name']) && functions.get(node['name']) !== node ? null : node);
    });
    for (const fn of ownedFunctions)
        checked.add(fn);

    for (const statement of modules ? moduleImports(program) : [])
        for (const specifier of statement.imports)
        {
            const origin = modules!.origin(modules!.resolve(statement.from, path), specifier.name);
            if (!origin)
                continue;
            const local = specifier.alias ?? specifier.as ?? specifier.name;
            const read = memo.get(origin.modulePath);
            const fn = read?.functions.get(origin.symbol);
            if (fn && fn['isOwned'])
            {
                functions.set(local, fn);
                checked.add(fn);
                imported.functions.add(local);
            }
        }

    findLendClasses(classNodes);
    findOwnedMaps(classNodes);

    // `std:libc` takes copy values and pointers only
    for (const statement of moduleImports(program))
        if (statement.from === 'std:libc')
            for (const specifier of statement.imports)
                external.add(specifier.as ?? specifier.name);

    declarations.none = !ownedFunctions.length && !imported.functions.size && !imported.classes.size
        && !classNodes.some(node => isLend(node['name']) || isOwnedMap(node['name']) || node['modifiers']?.isOwned || node['modifiers']?.isCopy || (node['properties'] as Node[]).some(property => property['borrow']));
    if (declarations.none)
        return declarations;

    findDestructible(classNodes, classes, report);
    addOwningArrays(classNodes, classes);
    for (const [fn, method] of collectMethods(classNodes, classes, checked))
        methods.set(fn, method);

    // every method starts as only reading `this`; one that turns out to need more can make its callers need more too
    const own = new Set(ownedFunctions);
    let changed = true;
    while (changed)
    {
        changed = false;
        for (const [fn, method] of methods)
            if (own.has(fn) && !method.exclusive && analysis(declarations, fn, () => { }).changesThis())
                changed = method.exclusive = true;
    }
    return declarations;
}
