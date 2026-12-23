/**
 * Moves, copies and drops of the class-instance locals of `owned` functions: native structs, and plain (`JSObject`)
 * instances of `owned` classes.
 *
 * A bare use of an object where its value is taken (`let b = a`, `f(a)`, `return a`) moves it, like `move a`: using `a`
 * afterwards is an error, on every path where it may have been moved. Instances of a `copy` class are duplicated instead.
 *
 * `borrow readonly a` (shared) and `borrow a` (exclusive) make a reference, held by a `let` or passed to a `borrow`
 * parameter of an owned function. A reference stays usable until its owner is used in a conflicting way: moved, changed,
 * released at the end of its scope, or (for an exclusive one) merely read. The error is reported at the next use of the
 * reference, so a reference that is not used again restricts nothing. A reference never moves the value out.
 *
 * `borrow r` of a reference, or `borrow a.child`, borrows again: using the new reference leaves the one it came from
 * usable, using that one ends the new one.
 *
 * A method of an `owned` native class borrows `this`, exclusively when its body changes it (inferred). While the
 * arguments are evaluated, the receiver is only reserved, so they may still read it (`v.push(v.len())`).
 *
 * An `owned native class` with a `drop()` method, or a field holding an `owned native class` instance, is destructible,
 * and so are the classes of those fields. Their instances have exactly one owner: anything that could keep a second
 * pointer is an error. That is what lets them be destroyed (drop(), owned fields, free) with certainty, including as
 * parameters, results and fields.
 *
 * `clone a` makes a new instance: with the class's `clone()` when it has one, else bit for bit, cloning owned fields in
 * turn. A class with `drop()` needs its own `clone()`.
 *
 * For the other classes releasing stays conservative: a local is freed only when it holds an instance this
 * function created (`new`, a copy, or a move of another such local) and every other use reads or writes a scalar field
 * or compares it. Anything else may keep the pointer, so the value leaks. A wrong "no" costs memory; a wrong "yes" is a
 * use-after-free.
 *
 * The result is written on the AST for the backend:
 *  - `ownershipDrop` on a declaration or parameter: release it when its scope is left (the class name when destructible);
 *  - `ownershipClone` on a `clone` expression: how to make the new instance;
 *  - `ownershipDestroy` on a class: generate its destructor; `ownershipGlue` / `ownershipReleaseField` name one to call;
 *  - `ownershipUse` on an identifier: `move` (null the slot, so the release is a no-op: the drop flag), `copy` or `drop`;
 *  - `ownershipRelease` on an assignment: release the previous value of that local.
 */
import { isLend, lentType, findLendClasses } from './lend.js';
import { visit, type Node, type Report } from './ast.js';
import { findOwnedMaps, isOwnedMap } from './owned-map.js';
import { addOwningArrays } from './owned-array.js';
import { classInfo, type ClassInfo, type Method } from './class-info.js';
import { checkCopyClass } from './copy-class.js';
import { checkBorrowFields } from './borrow-fields.js';
import { findDestructible } from './destructible.js';
import { collectMethods } from './followed-methods.js';
import { analysis } from './function-analysis.js';
import { checkBoundary, type ImportedBoundary } from './boundary.js';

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
function readDeclarations(program: Node, path: string, modules: Modules | undefined, memo: Map<string, Declarations>, report: Report): Declarations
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

export function analyseOwnership(program: unknown, report: Report, modules?: Modules): void
{
    const declarations = readDeclarations(program as Node, modules?.source ?? '', modules, new Map(), report);
    const { classes, classNodes, ownedFunctions, methods } = declarations;

    for (const node of classNodes)
        if (node['modifiers']?.isCopy)
            checkCopyClass(node, report);

    for (const node of classNodes)
        checkBorrowFields(node, classes, report);

    // nothing to check in a module that asks for none of it
    if (declarations.none)
        return;

    // `release()` of a `Lend` destroys what only it can own
    for (const node of classNodes)
        if (isLend(node['name']) && classes.get(lentType(node['name']))?.sole)
            node['ownershipLendRelease'] = lentType(node['name']);
    checkBoundary(program as Node, report, declarations.imported);

    for (const fn of new Set(ownedFunctions))
        if (fn['returnBorrow'] && (fn['isAsync'] || 'visibility' in fn && !methods.has(fn)))
            report(`A static, inherited, overloaded or async method or function cannot return a borrow yet ('${fn['name']}')`, fn['loc']);
        else if (fn['body'] && !fn['isAsync'])
            analysis(declarations, fn, report).run();
}
