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
import { declarationsOf } from '../../../../parser/helpers/declaration-group.js';
import type { SourcePosition } from '../../../../parser/types.js';

import { childrenOf, isIdentifier, memberName, typeName, type Node, type Report } from './ast.js';
import { findOwnedMaps, isOwnedMap, mapMethods, mapValue } from './owned-map.js';
import { addOwningArrays, elementClass, isArrayLiteral } from './owned-array.js';
import { findLendClasses, isLend, lendCall, lentType, type LendCall } from './lend.js';
import { checkBoundary, type ImportedBoundary } from './boundary.js';

/** `exclusive`: the body changes `this` */
type Method = { node: Node, className: string, exclusive: boolean };

export type ClassInfo = {
    copy: boolean;
    /** not `native`: the instance is a `JSObject` */
    plain: boolean;
    fields: Set<string>;
    scalarFields: Set<string>;
    /** the fields holding a borrow; a class with some makes values that depend on what they were built from */
    borrowFields: Map<string, { exclusive: boolean, className: string }>;
    constructorNode: Node | undefined;
    /** the other fields holding an object, with its class */
    fieldClasses: Map<string, string>;
    /** the methods known to borrow `this` and nothing more */
    methods: Map<string, Method>;
    /** destructible: instances have exactly one owner, and are destroyed with their owned fields */
    sole: boolean;
    hasDrop: boolean;
    /** the class's own `clone()` */
    cloneMethod: Node | undefined;
    /** destructible, and `__clone` can be written for it */
    cloneable: boolean;
    /** the fields whose object belongs to the instance, with its class */
    owning: Map<string, string>;
    /** the constructor parameters that end up in a borrow field */
    storedParameters: Set<string>;
    /** an owning array (`T[]` of a destructible `T`): the class of what it holds */
    element?: string | undefined;
};

/** the ownership operators that hand the object on without giving it up */
const lendingOperators = new Set(['borrow', 'borrow readonly', 'clone']);
const comparisons = new Set(['==', '===', '!=', '!==', 'instanceof']);
const logical = new Set(['&&', '||', '??']);

/** field types whose value cannot point into the instance that holds it */
const scalarTypes = new Set(['i1', 'i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'f32', 'f64', 'float', 'double', 'number', 'boolean']);

function isScalar(type: Node | undefined): boolean
{
    // `i32` is declared as a native type wrapping its machine kind; `number` and `boolean` by name
    return scalarTypes.has((type?.['kind'] === 'native' ? type['native']?.kind : type?.['name']) as string);
}

/** a raw pointer (not a class reference): copying the bits copies it */
function isRawPointer(type: Node | undefined): boolean
{
    if (type?.['kind'] === 'native')
        return type['native']?.kind === 'jsvalue' || type['native']?.kind === 'ptr' && type['native'].to?.kind !== 'struct';
    return type?.['name'] === 'ptr';
}

function visit(node: Node, enter: (node: Node) => void, seen: Set<object> = new Set()): void
{
    if (seen.has(node))
        return;
    seen.add(node);
    enter(node);
    for (const child of childrenOf(node))
        visit(child, enter, seen);
}

function isFunction(node: Node): boolean
{
    return !!node['parameters'] && !!node['body'];
}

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
type Declarations = {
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
 * The fields holding an object, with its class. Kept on the class as its own module first read them: by the time another
 * module reads it, the types are those of the backend, where a `T[]` no longer says what it holds
 */
function fieldClassesOf(node: Node): [string, string][]
{
    if (!node['ownershipFields'])
        node['ownershipFields'] = node['properties'].filter((p: Node) => !p['static'] && !p['borrow'] && typeName(p['type'])).map((p: Node) => [p['name'], typeName(p['type'])!]);
    return node['ownershipFields'];
}

function classInfo(node: Node): ClassInfo
{
    return {
        copy: !!node['modifiers'].isCopy,
        plain: !node['modifiers'].isNative,
        fields: new Set(node['properties'].filter((p: Node) => !p['static']).map((p: Node) => p['name'])),
        scalarFields: new Set(node['properties'].filter((p: Node) => !p['static'] && isScalar(p['type'])).map((p: Node) => p['name'])),
        borrowFields: new Map(node['properties'].filter((p: Node) => p['borrow']).map((p: Node) => [p['name'], { exclusive: p['borrow'] === 'exclusive', className: typeName(p['type'])! }])),
        fieldClasses: new Map(fieldClassesOf(node)),
        methods: new Map(),
        sole: false,
        hasDrop: false,
        cloneMethod: node['methods'].find((method: Node) => method['name'] === 'clone' && !method['static']),
        cloneable: false,
        owning: new Map(),
        constructorNode: Object.hasOwn(node, 'constructor') ? node.constructor as unknown as Node | undefined : undefined,
        storedParameters: new Set(),
    };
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

function analysis(declarations: Declarations, fn: Node, report: Report): FunctionAnalysis
{
    const { classes, functions, external, checked, methods } = declarations;
    return new FunctionAnalysis(fn, classes, functions, external, checked, methods.get(fn), [...classes.values()].find(info => info.constructorNode === fn), report);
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

/** `T` for `T[]`, else the name itself */
const elementName = (name: string): string => name.endsWith('[]') ? name.slice(0, name.length - 2) : name;

/**
 * Marks the destructible classes: owned native classes with a `drop()` or a field holding an owned native class, and
 * the classes of those fields.
 */
function findDestructible(classNodes: Node[], classes: Map<string, ClassInfo>, report: Report): void
{
    const owned = new Map(classNodes.filter(node => (node['modifiers']?.isOwned || isOwnedMap(node['name'])) && classes.get(node['name']) && !classes.get(node['name'])!.copy).map(node => [node['name'] as string, node]));
    /** imported classes keep what their module decided */
    const local = new Set(classNodes.map(node => node['name'] as string));
    const queue: string[] = [];
    for (const [name, node] of owned)
    {
        const info = classes.get(name)!;
        info.hasDrop = (node['methods'] as Node[]).some(method => method['name'] === 'drop' && !method['static']);
        // (a field `T[]` is owned as a field `T` is: it makes `T` destructible, and so its array an owning one)
        info.owning = new Map([...info.fieldClasses].filter(([, className]) => owned.has(elementName(className)) || !local.has(className) && !!classes.get(className)?.sole));
        if (isOwnedMap(name))
        {
            // its arrays are its own business: the values have one owner each, and `discard` destroys them
            info.owning = new Map();
            const value = mapValue(node);
            if (value !== undefined && owned.has(value))
            {
                queue.push(value);
                node['ownershipDiscard'] = value;
            }
        }
        if (info.hasDrop || info.owning.size)
            queue.push(name);
    }
    const extended = new Set(classNodes.map(node => node['extends']?.name ?? node['extends']));
    for (const name of queue)
    {
        const info = classes.get(name)!;
        if (info.sole || !owned.has(name))
            continue;
        info.sole = true;
        for (const field of info.owning.values())
            queue.push(elementName(field));

        const node = owned.get(name)!;
        if (node['extends'] || extended.has(name))
            report(`A class with drop() or owned fields cannot take part in inheritance yet ('${name}')`, node['loc']);
        for (const method of node['methods'] as Node[])
        {
            const returns = method['returnType'];
            if (method['name'] === 'drop' && !method['static'] && (method['parameters'].length || method['isAsync'] || returns && returns.name !== 'void'))
                report(`'${name}.drop' must take no parameter and return nothing`, method['loc'] ?? node['loc']);
        }
        const clone = info.cloneMethod;
        if (clone && (clone['parameters'].length || clone['isAsync'] || typeName(clone['returnType']) !== name))
            report(`'${name}.clone' must take no parameter and be declared to return a '${name}'`, clone['loc'] ?? node['loc']);
    }

    // a class is cloned by its own clone(), or field by field when it has no drop() and its owned fields can be cloned
    const cannot = new Set([...classes].filter(([name, info]) => !local.has(name) && !info.cloneable).map(([name]) => name));
    let changed = true;
    while (changed)
    {
        changed = false;
        for (const [name, info] of classes)
            if (local.has(name) && (info.sole || info.plain) && !cannot.has(name) && !info.cloneMethod && (info.plain || info.hasDrop || info.borrowFields.size || [...info.owning.values()].some(field => cannot.has(elementName(field)))))
            {
                cannot.add(name);
                changed = true;
            }
    }
    for (const [name, info] of classes)
        // a plain object is never just `free`d: its property tables go with it
        if (owned.has(name) && (info.sole || info.plain))
        {
            info.cloneable = !cannot.has(name);
            const fields = [...info.owning].map(([field, className]) => ({ name: field, className }));
            // the backend writes the destructor, and `__clone`, from this
            owned.get(name)!['ownershipDestroy'] = { drop: info.hasDrop, fields, ...(info.cloneable ? { clone: info.cloneMethod ? 'method' : 'fields' } : {}) };
        }
}

/**
 * The methods whose calls are followed: owned instance methods of classes without inheritance, not overloaded.
 */
function collectMethods(classNodes: Node[], classes: Map<string, ClassInfo>, checked: Set<Node>): Map<Node, Method>
{
    const extended = new Set(classNodes.map(node => node['extends']?.name ?? node['extends']));
    const result = new Map<Node, Method>();
    for (const node of classNodes)
    {
        const info = classes.get(node['name']);
        // trusted: known without being checked
        if (info && isOwnedMap(node['name']))
            for (const fn of node['methods'] as Node[])
                if (Object.hasOwn(mapMethods, fn['name']))
                    info.methods.set(fn['name'], { node: fn, className: node['name'], exclusive: mapMethods[fn['name']]! });
        if (!info || node['extends'] || extended.has(node['name']))
            continue;
        for (const fn of node['methods'] as Node[])
            if (checked.has(fn) && !fn['static'] && !fn['isAsync'] && fn['body'] && (node['methods'] as Node[]).filter(other => other['name'] === fn['name']).length === 1)
            {
                const method = { node: fn, className: node['name'], exclusive: false };
                info.methods.set(fn['name'], method);
                result.set(fn, method);
            }
    }
    return result;
}

/** a `copy` class is duplicated bit for bit, so nothing in it may need a release of its own */
function checkCopyClass(node: Node, report: Report): void
{
    const name = node['name'];
    if (!node['modifiers'].isNative)
        report(`'copy' requires a native class: '${name}' is not native`, node['loc']);
    if (node['extends'])
        report(`A copy class cannot extend another one ('${name}')`, node['loc']);
    for (const property of node['properties'] as Node[])
        if (!property['static'] && !isScalar(property['type']) && !isRawPointer(property['type']))
            report(`Field '${property['name']}' of copy class '${name}' is not a copy type (a number, a boolean or a ptr)`, property['loc'] ?? node['loc']);
    for (const method of node['methods'] as Node[])
        if (method['name'] === 'drop')
            report(`Copy class '${name}' cannot define drop(): each copy would run it`, method['loc'] ?? node['loc']);
}

/** where a value taken from an expression comes from: a new instance, a local, or unknown */
type Origin = { from: 'new', className: string, dependencies?: Loan | undefined } | { from: 'local', name: string } | undefined;

/** a destination that keeps a single owner; `expected`: the destructible class it is declared to take */
type Sink = { expected?: string | undefined };

type Local = {
    className: string;
    info: ClassInfo;
    /** its `let` statement; absent for a parameter */
    declaration?: Node;
    origins: Set<string>;
    unknownOrigin: boolean;
    /** a use that may keep the pointer */
    escapes: boolean;
    /** holds a reference, not the value */
    ref: boolean;
};

/**
 * What a reference points into: names of locals, or `@name` for what the `borrow` parameter `name` was given.
 * `dead` records the first conflicting use of an owner: using the reference afterwards is an error.
 */
type Loan = {
    owners: Set<string>,
    exclusive: boolean,
    /** the references this one was borrowed through: using it does not end them */
    parents?: Set<string> | undefined,
    /** for diagnostics: where the borrow was made, and the reference it was taken from */
    at?: SourcePosition | undefined,
    via?: string | undefined,
    dead?: Conflict | undefined
};

/** the use of `owner` that ended a reference; `through`: the other reference it was made with */
type Conflict = { owner: string, what: Access, at?: SourcePosition | undefined, through?: string | undefined };

/** where and how a value left its local */
type Move = { how: string, at?: SourcePosition | undefined };

/** what a borrowed argument (or receiver) points into */
type Borrowed = { owners: Set<string>, parents: Set<string> };

function union(values: (Set<string> | undefined)[]): Set<string>
{
    const all = new Set<string>();
    for (const value of values)
        if (value)
            for (const item of value as Set<string>)
                all.add(item);
    return all;
}

type State = {
    /** per local: a move on some path, absent while the value is surely there */
    moved: Map<string, Move | undefined>;
    /** per reference (a local, or `#n` for an argument of the call being evaluated) */
    loans: Map<string, Loan>;
};

/** the value of an expression that is a reference; `from` names the reference it was handed on from */
type Reference = Loan & { className: string, from?: string };

type Jumps = { breaks: State[], continues: State[], depth: number };

/** how an owner is used, as far as references to it care: only an exclusive one minds a `read` */
type Access = 'read' | 'changed' | 'moved' | 'dropped' | 'borrowed again' | 'released at the end of its scope';

function positionOf(node: Node | undefined): SourcePosition | undefined
{
    return node?.['loc']?.start;
}
function onLine(at: SourcePosition | undefined): string
{
    return at?.line === undefined ? '' : ` at line ${at.line}`;
}
function unmarked(owner: string): string
{
    return owner.replace(/^@/, '');
}

/** a point of the program, for the lines that follow the first one of a message */
function note(at: SourcePosition | undefined, text: string, use?: SourcePosition): string
{
    if (at?.line === undefined)
        return '';
    // what does not come before the use in the source, but happened before it, is from an earlier turn of a loop
    const looped = use && at.offset >= use.offset ? ', in an earlier iteration of the loop' : '';
    return `\n  line ${at.line}:${at.column}: ${text}${looped}`;
}

function isBorrow(node: Node | undefined): boolean
{
    return node?.['type'] === 'unary' && (node['operator'] === 'borrow' || node['operator'] === 'borrow readonly');
}

/** `a.b.c` -> `a` */
function rootOf(node: Node): Node
{
    while (node['type'] === 'member')
        node = node['source'];
    return node;
}

/** `this.name` */
function thisField(node: Node | undefined): string | undefined
{
    return node?.['type'] === 'member' && node['source']?.name === 'this' ? node['member']?.value ?? node['member']?.name : undefined;
}

/**
 * Every borrow field must be set, from a parameter, by a statement of the constructor itself: that is what tells which
 * arguments a new instance borrows.
 */
function checkBorrowFields(node: Node, classes: Map<string, ClassInfo>, report: Report): void
{
    const info = classes.get(node['name']);
    const borrowed = (node['properties'] as Node[]).filter(property => property['borrow']);
    if (!borrowed.length)
        return;
    if (!info || info.plain)
        return report(`A borrow field requires a native class: '${node['name']}' is not native`, node['loc']);

    const unset = new Set(info.borrowFields.keys());
    for (const statement of (info.constructorNode?.['body']?.statements ?? []) as Node[])
    {
        const expression = statement.expression;
        const field = thisField(expression?.left);
        if (field === undefined || !info.borrowFields.has(field))
            continue;
        const value = isBorrow(expression.right) ? expression.right.operand : expression.right;
        if (isIdentifier(value))
        {
            unset.delete(field);
            info.storedParameters.add(value.name);
        }
    }
    for (const field of unset)
        report(`The borrow field '${field}' of '${node['name']}' must be set from a borrow parameter by the constructor (this.${field} = <parameter>)`, node['loc']);
}

/**
 * The parameters a function's returned reference may point into: the `borrow(...)` list, or the only `borrow`
 * parameter. A string says why it cannot be told.
 */
function returnSources(fn: Node): string[] | string
{
    const borrowed: string[] = (fn['parameters'] as Node[]).filter(parameter => parameter['borrow']).map(parameter => parameter['name']);
    // a method borrows `this` as well
    if ('visibility' in fn && !fn['static'])
        borrowed.unshift('this');
    const listed: string[] | undefined = fn['returnBorrow'].from;
    if (!listed)
        return borrowed.length === 1 ? borrowed : `Cannot tell what '${fn['name']}' returns a borrow of: write 'borrow(<parameters>)' (it has ${borrowed.length} candidates)`;
    const unknown = listed.find(name => !borrowed.includes(name));
    if (unknown !== undefined)
        return unknown === 'static'
            ? `'borrow(${unknown})' is not supported yet`
            : `'borrow(${unknown})': '${unknown}' is not a borrow parameter of '${fn['name']}'`;
    return listed.length ? listed : `'borrow()' needs at least one parameter`;
}

function countDeclarations(fn: Node): Map<string, number>
{
    const declarations = new Map<string, number>();
    const count = (name: unknown) =>
    {
        if (typeof name === 'string')
            declarations.set(name, (declarations.get(name) ?? 0) + 1);
    };
    for (const parameter of fn['parameters'] as Node[])
        count(parameter['name']);
    // a function written inside has names of its own: what it sees of this one, it captures
    const inner = new Set<Node>();
    visit(fn['body'], node =>
    {
        if (node['type'] === 'function-declaration' && typeof node['name'] === 'string' && node['name'].startsWith('anonymous<'))
        {
            for (const parameter of node['parameters'] as Node[])
                visit(parameter, child => inner.add(child));
            visit(node['body'], child => inner.add(child));
        }
    });
    visit(fn['body'], node =>
    {
        if (inner.has(node))
            return;
        if (node['statementKind'] === 'variable-declaration' || node['type'] === 'parameter-declaration' || node['type'] === 'function-declaration')
            count(node['name']);
        count(node['catchVariable']);
    });
    return declarations;
}

class FunctionAnalysis
{
    private readonly locals = new Map<string, Local>();
    private declarations = new Map<string, number>();
    private readonly uses: { node: Node, name: string, use: 'move' | 'copy' | 'drop' }[] = [];
    private readonly assignments: { node: Node, name: string }[] = [];
    private readonly fieldAssignments: { node: Node, className: string }[] = [];
    private readonly clones: { node: Node, className: string, how: 'glue' | 'method' | 'shallow' }[] = [];
    private readonly reported = new Set<Node>();
    /** `undefined`: the current point is unreachable */
    private state: State | undefined = { moved: new Map(), loans: new Map() };
    private jumps: Jumps[] = [];
    /** the locals of each enclosing block, innermost last */
    private scopes: string[][] = [];
    private temporaries = 0;
    /** the names declared by a loop over an owning array */
    private readonly loopNames = new Set<string>();
    private readonly callbackMethods = new WeakMap<Node, Method>();
    private readonly checkedCallbacks = new WeakSet<Node>();
    /** what a returned reference may point into, for a function with a `borrow` return type */
    private sources: string[] = [];

    /** whether something needed more than a readonly borrow of `this` */
    private needsThis = false;

    /** `method`: set when `fn` is one whose calls are followed. `constructedClass`: the class whose constructor `fn` is */
    constructor(private readonly fn: Node, private readonly classes: Map<string, ClassInfo>, private readonly functions: Map<string, Node | null>,
        private readonly external: Set<string>, private readonly checked: Set<Node>, private readonly method: Method | undefined, private readonly constructedClass: ClassInfo | undefined, private readonly reportTo: Report) { }

    /** (through a local: a field holding a function is not called as a method by the self-compiled compiler) */
    private report(message: string, loc: unknown): void
    {
        const report: Report = this.reportTo;
        report(message, loc);
    }

    /** a dry run: nothing is written on the AST */
    changesThis(): boolean
    {
        this.analyse();
        return this.needsThis;
    }

    run(): void
    {
        this.analyse();
        this.mark();
    }

    private analyse(): void
    {
        this.declarations = countDeclarations(this.fn);
        if (this.fn['returnBorrow'])
        {
            const sources = returnSources(this.fn);
            if (typeof sources === 'string')
                this.report(sources, this.fn['loc']);
            else
                this.sources = sources;
        }
        for (const parameter of this.fn['parameters'] as Node[])
        {
            const className = this.classNameOf(parameter['declaredType']);
            if (!className)
                continue;
            const local = this.declare(parameter['name'], className);
            if (!local)
            {
                if (this.isSole(className) && !parameter['borrow'])
                    this.report(`'${parameter['name']}' is declared twice: a '${className}' cannot be tracked under a reused name`, parameter['loc'] ?? this.fn['loc']);
                continue;
            }
            // a destructible value given by value is this function's to destroy
            if (this.isSole(className) && !parameter['borrow'])
                local.declaration = parameter;
            else
                local.unknownOrigin = true;
            if (parameter['borrow'])
            {
                local.ref = true;
                this.state!.loans.set(parameter['name'], { owners: new Set([`@${parameter['name']}`]), exclusive: parameter['borrow'] === 'exclusive' });
            }
        }
        // the constructor of a destructible class must not hand `this` out either
        const constructed = this.constructedClass?.sole ? [...this.classes].find(([, info]) => info === this.constructedClass)![0] : undefined;
        const self = this.method?.className ?? constructed;
        if (self)
        {
            this.declarations.set('this', 1);
            const local = this.declare('this', self)!;
            local.unknownOrigin = true;
            local.ref = true;
            this.state!.loans.set('this', { owners: new Set(['@this']), exclusive: this.method ? this.method.exclusive : true });
        }
        this.statement(this.fn['body']);
    }

    private classNameOf(type: Node | undefined): string | undefined
    {
        const name = typeName(type);
        return name !== undefined && this.classes.has(name) ? name : undefined;
    }

    /** Starts tracking a name. A shadowed name is left alone: the analysis follows names, not bindings. */
    private declare(name: unknown, className: string): Local | undefined
    {
        if (typeof name !== 'string' || this.declarations.get(name) !== 1)
            return undefined;
        let local = this.locals.get(name);
        if (!local)
            this.locals.set(name, local = { className, info: this.classes.get(className)!, origins: new Set(), unknownOrigin: false, escapes: false, ref: false });
        this.state?.moved.set(name, undefined);
        return local;
    }

    private isSole(className: string | undefined): boolean
    {
        return className !== undefined && !!this.classes.get(className)?.sole;
    }

    /** where a value goes that keeps one owner, given the type it is declared with */
    private sinkFor(type: Node | undefined): Sink
    {
        const className = this.classNameOf(type);
        return this.isSole(className) ? { expected: className } : {};
    }

    private shared(node: Node, className: string, why: string): void
    {
        this.error(node, `A '${className}' has exactly one owner (its class has drop(), or belongs to one that does or has owned fields): ${why}`);
    }

    /** the class of what `clone x` duplicates; `undefined` when it is not a clone of an object */
    private clonedClass(node: Node): string | undefined
    {
        return node['type'] === 'unary' && node['operator'] === 'clone' ? this.placeClass(node['operand']) : undefined;
    }

    private clone(node: Node, className: string): Origin
    {
        const info = this.classes.get(className)!;
        if (info.borrowFields.size)
            this.error(node, `A '${className}' holds borrows: it cannot be cloned yet`);
        else if (info.plain && !info.cloneMethod)
            this.error(node, `Cannot clone a '${className}': a plain class needs a 'clone()' saying how to copy it`);
        else if (info.sole && !info.cloneable)
            this.error(node, `Cannot clone a '${className}': it has drop() (or a field that does), so give it a 'clone()' saying how to copy it`);
        const method = info.copy ? undefined : info.cloneMethod;
        // reading the original, unless its clone() changes it
        this.lend(node['operand'], !!method && !!info.methods.get('clone')?.exclusive);
        this.clones.push({ node, className, how: info.sole ? 'glue' : method ? 'method' : 'shallow' });
        return { from: 'new', className };
    }

    /** the class of `a.field` when that field's object belongs to `a` */
    private owningField(node: Node | undefined): string | undefined
    {
        if (node?.['type'] !== 'member')
            return undefined;
        const source = this.placeClass(node['source']);
        if (source === undefined)
            return undefined;
        const info = this.classes.get(source)!;
        return elementClass(info, node['member']) ?? info.owning.get(memberName(node['member']));
    }

    /** looks at a place without taking anything from it */
    private look(node: Node): void
    {
        const root = rootOf(node);
        if (this.localOf(root))
            this.touch(root, 'read');
        else if (root['type'] === 'call')
            this.call(root);
        else
            this.evaluate(root);
    }

    /** a call or `new` whose result nothing takes: a destructible one would never be destroyed */
    private discarded(node: Node, className: string | undefined): void
    {
        if (this.isSole(className))
            this.shared(node, className!, `bind this one to a local first`);
    }

    private localOf(node: Node | undefined): Local | undefined
    {
        return isIdentifier(node) ? this.locals.get(node!['name']) : undefined;
    }

    // --- uses ---

    private error(node: Node, message: string): void
    {
        if (this.reported.has(node))
            return;
        this.reported.add(node);
        this.report(message, node['loc']);
    }

    /** the local named by `node` is used here: its value must still be there, and its borrow still valid */
    private check(node: Node): void
    {
        const name = node['name'];
        const use = positionOf(node);
        const moved = this.state?.moved.get(name);
        if (moved)
            this.error(node, `Use of moved value '${name}'${moved.at ? ` (moved${onLine(moved.at)})` : ''}`
                + note(moved.at, `'${name}' is ${moved.how} here`, use)
                + (use ? `\n  '${name}' is used here:` : ''));
        const loan = this.state?.loans.get(name);
        const dead = loan?.dead;
        if (dead)
        {
            const owner = unmarked(dead.owner);
            const through = dead.through ? `, through '${dead.through}'` : '';
            // the end of a block has no position of its own: point at what goes with it
            const released = dead.what === 'released at the end of its scope';
            this.error(node, `'${name}' borrows '${owner}', which was ${dead.what}${released ? '' : onLine(dead.at)} while borrowed`
                + note(loan.at, `'${owner}' is borrowed ${loan.exclusive ? 'exclusively' : 'readonly'} here, by '${name}'${loan.via ? `, from '${loan.via}'` : ''}`)
                + (released
                    ? note(positionOf(this.locals.get(dead.owner)?.declaration), `'${owner}' is declared here, and goes out of scope with its block`)
                    : note(dead.at, `'${owner}' is ${dead.what} here${through}`, use))
                + (use ? `\n  '${name}' is used here:` : ''));
        }
    }

    /** what the reference `name` points into, to end a message about it */
    private describe(name: string): string
    {
        const loan = this.state?.loans.get(name);
        if (!loan)
            return '';
        if (loan.owners.size === 1 && loan.owners.has(`@${name}`))
            return ` ('${name}' is a ${loan.exclusive ? 'exclusive' : 'readonly'} borrow parameter)`;
        const owners = [...loan.owners].map(owner => `'${unmarked(owner)}'`).join(' or ');
        return owners && ` ('${name}' borrows ${owners}${loan.at ? `, since line ${loan.at.line}` : ''})`;
    }

    /** a reference and those it was borrowed through */
    private lineage(name: string): Set<string>
    {
        const names = new Set<string>([name]);
        const loan = this.state?.loans.get(name);
        if (loan && loan.parents)
        {
            const parents: Set<string> = loan.parents;
            for (const parent of parents)
                names.add(parent);
        }
        return names;
    }

    /** something wants to change what `owners` point to, and only has a readonly borrow of it */
    private needsExclusive(owners: Iterable<string> | undefined): void
    {
        if (new Set(owners).has('@this'))
            this.needsThis = true;
    }

    /** `name` now holds `loan`: what was borrowed through its previous reference is no longer related to it */
    private setLoan(name: string, loan: Loan): void
    {
        const without = (parents: Set<string>) => new Set([...parents].filter(parent => parent !== name));
        for (const [other, current] of this.state?.loans ?? [])
            if (current.parents?.has(name))
                this.state!.loans.set(other, { ...current, parents: without(current.parents) });
        this.state?.loans.set(name, loan.parents ? { ...loan, parents: without(loan.parents) } : loan);
    }

    /** invalidates the references that cannot live through this use of `owner` */
    private access(owner: string, what: Access, node: Node | undefined, except?: Set<string>): void
    {
        for (const [name, loan] of this.state?.loans ?? [])
            if (!except?.has(name) && !loan.dead && loan.owners.has(owner) && (what !== 'read' || loan.exclusive))
            {
                const root = node && rootOf(node);
                const through = isIdentifier(root) && root!['name'] !== unmarked(owner) ? root!['name'] as string : undefined;
                this.state!.loans.set(name, { ...loan, dead: { owner, what, at: positionOf(node), through } });
            }
    }

    /** a use of a local, owner or reference */
    private touch(node: Node, what: Access): void
    {
        const name = node['name'];
        this.check(node);
        if (!this.locals.get(name)!.ref)
            return this.access(name, what, node);
        const loan = this.state?.loans.get(name);
        for (const owner of loan?.owners ?? [])
            this.access(owner, what, node, this.lineage(name));
    }

    /** the value behind these owners may now be kept by someone: it can no longer be released */
    private keep(node: Node, owners: Iterable<string>): void
    {
        const root = rootOf(node);
        const used = isIdentifier(root) ? root['name'] as string : undefined;
        for (const owner of owners)
            if (owner.startsWith('@'))
                this.error(node, `'${owner.substring(1)}' is borrowed: it cannot be kept, stored or captured, nor have a method called that may keep it${used && used !== unmarked(owner) ? ` (here through '${used}')` : ''}`);
            else
            {
                const local = this.locals.get(owner)!;
                if (local.info.sole)
                    this.shared(node, local.className, `'${owner}' cannot be shared here (stored, captured, cast, or given to code that may keep it)`);
                local.escapes = true;
            }
    }

    private escape(node: Node, local: Local): void
    {
        if (local.info.sole && !local.ref)
            this.shared(node, local.className, `'${node['name']}' cannot be shared here (stored, captured, cast, or given to code that may keep it)`);
        this.touch(node, 'changed');
        if (local.ref)
            this.keep(node, this.state?.loans.get(node['name'])?.owners ?? []);
        else
        {
            local.escapes = true;
            // whoever gets the value can read its borrow fields
            if (this.holdsBorrows(local))
                this.keep(node, this.closure(this.state?.loans.get(node['name'])?.owners ?? []));
        }
    }

    /** the value of a local is taken: moved out, or duplicated for a copy class */
    private take(node: Node, local: Local, use: 'move' | 'drop', explicit: boolean = false): Origin
    {
        const copied = use === 'move' && local.info.copy;
        if (local.ref && (!copied || explicit))
        {
            this.check(node);
            this.error(node, `Cannot move out of a borrow ('${node['name']}')${this.describe(node['name'])}`);
            return undefined;
        }
        const how = use === 'drop' ? 'dropped' : 'moved';
        this.touch(node, copied ? 'read' : how);
        this.uses.push({ node, name: node['name'], use: copied ? 'copy' : use });
        if (!copied)
            this.state?.moved.set(node['name'], { how, at: positionOf(node) });
        return { from: 'local', name: node['name'] };
    }

    // --- values holding borrows ---

    /** an owner of a class with borrow fields */
    private holdsBorrows(local: Local | undefined): boolean
    {
        return !!local && !local.ref && local.info.borrowFields.size > 0;
    }

    /** `owners` plus what the values among them borrow, transitively */
    private closure(owners: Iterable<string>): Set<string>
    {
        const result = new Set(owners);
        // a `Set` also visits what is added while it is iterated
        for (const owner of result)
            if (this.holdsBorrows(this.locals.get(owner)))
                for (const dependency of this.state?.loans.get(owner)?.owners ?? [])
                    result.add(dependency);
        return result;
    }

    /** `w.field` where `field` holds a borrow and `w` is a tracked value or reference */
    private borrowField(node: Node | undefined): { local: Local, exclusive: boolean, className: string } | undefined
    {
        if (node?.['type'] !== 'member')
            return undefined;
        const source = node['source'];
        const local = this.localOf(source);
        const className = local?.className ?? this.borrowField(source)?.className;
        const field = className ? this.classes.get(className)?.borrowFields.get(memberName(node['member'])) : undefined;
        if (!field || !this.classes.has(field.className))
            return undefined;
        return { local: this.localOf(rootOf(node))!, exclusive: field.exclusive, className: field.className };
    }

    /**
     * Evaluates `new C(...)`. For a class with borrow fields, the result is what the new value depends on: what was
     * borrowed for the constructor parameters that end up in those fields.
     */
    private construct(node: Node): { className: string | undefined, dependencies: Loan | undefined }
    {
        const method = node['callExpression']?.method;
        const className: string = method?.name ?? method?.value;
        const info = this.classes.get(className);
        const borrowed = this.arguments(node['callExpression'].arguments, info?.constructorNode);
        if (!info?.borrowFields.size)
            return { className: info && className, dependencies: undefined };
        const stored = [...info.storedParameters].map(parameter => borrowed.get(parameter));
        const exclusive = [...info.borrowFields.values()].some(field => field.exclusive);
        return { className, dependencies: { owners: union(stored.map(value => value?.owners)), parents: union(stored.map(value => value?.parents)), exclusive } };
    }

    /** the function or method called, when it is one of this module */
    private calleeOf(node: Node): { fn: Node, receiver?: Node, method?: Method } | undefined
    {
        const method = node['method'];
        if (!node['source'] && isIdentifier(method) && !this.localOf(method))
        {
            const fn = this.functions.get(method['name']);
            return fn ? { fn } : undefined;
        }
        // `xs.find(f)` was rewritten into a function given `xs`
        const found = method?.['rewrittenFrom'] === 'find';
        const receiver: Node | undefined = found ? node['arguments'][0] : node['source'] ?? (method?.type === 'member' ? method['source'] : undefined);
        if (!receiver)
            return undefined;
        const className = this.placeClass(receiver);
        const name = found ? 'find' : memberName(node['source'] ? method : method['member']);
        const target = className === undefined ? undefined : this.classes.get(className)!.methods.get(name);
        if (target?.node['ownershipCallback'])
        {
            const called = this.callbackMethod(node, target);
            return { fn: called.node, receiver, method: called };
        }
        return target && { fn: target.node, receiver, method: target };
    }

    /** the callback given to one of an owning array's methods, by the call `node` */
    private callbackOf(node: Node): Node | undefined
    {
        if (node['method']?.['rewrittenFrom'] !== 'find')
            return node['arguments'][0];
        let callback: Node | undefined;
        visit(node['method']['body'], inner =>
        {
            const method = inner['method'];
            if (inner['type'] === 'call' && method && memberName(method['type'] === 'member' ? method['member'] : method) === 'findIndex')
                callback = inner['arguments'][0];
        });
        return callback;
    }

    /**
     * What this call of `target` is: its callback decides whether the array is lent exclusively, and for `map`, `flatMap`
     * and `reduce` what comes back
     */
    private callbackMethod(node: Node, target: Method): Method
    {
        let called = this.callbackMethods.get(node);
        if (called)
            return called;
        const callback = this.callbackOf(node);
        const fn = callback && (isFunction(callback) ? callback : isIdentifier(callback) ? this.functions.get(callback['name']) ?? undefined : undefined);
        const name = target.node['name'] as string;
        // an element parameter borrows the array: readonly unless the callback says `borrow`
        if (fn && isFunction(callback!))
            for (const index of target.node['ownershipCallback'] as number[])
            {
                const parameter = fn['parameters'][index];
                if (parameter && !parameter.borrow && this.classNameOf(parameter.declaredType))
                    parameter.borrow = 'shared';
            }
        const exclusive = target.exclusive || (target.node['ownershipCallback'] as number[]).some(index => fn?.['parameters'][index]?.borrow === 'exclusive');
        const signature: Node = { ...target.node };
        const returned = fn?.['returnType'] as Node | undefined;
        const resultClass = this.classNameOf(returned);
        if (name === 'map' && this.isSole(resultClass))
            signature['returnType'] = { name: `${resultClass}[]` };
        else if (name === 'flatMap' && this.isSole(resultClass))
            signature['returnType'] = { name: resultClass };
        else if (name === 'reduce' && this.isSole(resultClass))
        {
            signature['returnType'] = { name: resultClass };
            signature['parameters'] = [{ name: 'initial', declaredType: { name: resultClass } }];
        }
        called = { ...target, node: signature, exclusive };
        this.callbackMethods.set(node, called);
        return called;
    }

    /**
     * The callback is checked as an owned function lent the elements, so it cannot keep one. It takes nothing from the
     * scope it is written in: it sees copy values only.
     */
    private checkCallback(node: Node, callee: Node): void
    {
        const callback = this.callbackOf(node);
        const name = callee['name'] as string;
        const elements = callee['ownershipCallback'] as number[];
        const searched = callback?.['rewrittenFrom'] as string | undefined;
        if (callback && isFunction(callback))
        {
            const declared = countDeclarations(callback);
            visit(callback['body'], inner =>
            {
                const local = isIdentifier(inner) && !declared.has(inner['name']) ? this.localOf(inner) : undefined;
                if (!local)
                    return;
                if (searched)
                    this.touch(inner, 'read');
                else if (local.ref || !local.info.copy)
                    this.error(inner, `A callback cannot capture '${inner['name']}': only copy values`);
            });
            if (searched || this.checkedCallbacks.has(callback))
                return;
            this.checkedCallbacks.add(callback);
            new FunctionAnalysis(callback, this.classes, this.functions, this.external, this.checked, undefined, undefined, this.reportTo).run();
            return;
        }
        const fn = callback && isIdentifier(callback) && !this.localOf(callback) ? this.functions.get(callback['name']) : undefined;
        if (!fn || !this.checked.has(fn))
            return this.error(callback ?? node, `'${name}' takes a callback written here or an 'owned' function: what another one keeps is unknown`);
        for (const index of elements)
        {
            const parameter = fn['parameters'][index];
            if (parameter && !parameter.borrow && this.isSole(this.classNameOf(parameter.declaredType)))
                this.error(callback!, `'${fn['name']}' takes ownership of '${parameter.name}': as a callback of '${name}' it can only borrow it`);
        }
    }

    private returnsBorrow(node: Node | undefined): boolean
    {
        return node?.['type'] === 'call' && !!this.calleeOf(node)?.fn['returnBorrow'];
    }

    /**
     * The class of what a place names, when it can be borrowed: a local, a field of a place holding an object, or the
     * result of a call returning a borrow.
     */
    private placeClass(node: Node | undefined): string | undefined
    {
        if (!node)
            return undefined;
        if (isIdentifier(node))
            return this.localOf(node)?.className;
        if (node['type'] === 'member')
        {
            const source = this.placeClass(node['source']);
            const info = source === undefined ? undefined : this.classes.get(source);
            const field = memberName(node['member']);
            const name = elementClass(info, node['member']) ?? info?.borrowFields.get(field)?.className ?? info?.fieldClasses.get(field);
            return name !== undefined && this.classes.has(name) ? name : undefined;
        }
        return this.returnsBorrow(node) ? this.classNameOf(this.calleeOf(node)!.fn['returnType']) : undefined;
    }

    /** whether the value of this expression is a reference */
    private isReference(node: Node | undefined): boolean
    {
        if (!node)
            return false;
        if (this.borrowField(node))
            return true;
        if (isBorrow(node))
            return this.placeClass(node['operand']) !== undefined;
        if (node['type'] === 'ternary')
            return this.isReference(node['second']) && this.isReference(node['third']);
        return !!this.localOf(node)?.ref || this.returnsBorrow(node);
    }

    /** the reference held by a borrow field, as read through its holder */
    private readField(node: Node, field: { local: Local, exclusive: boolean, className: string }): Reference
    {
        const root = rootOf(node);
        this.touch(root, 'read');
        const holder = root['name'];
        const own = this.state?.loans.get(holder)?.owners ?? [];
        // through a reference, the value referred to; through the value itself, what it borrows
        const owners = this.closure(field.local.ref ? own : [holder, ...own]);
        if (!field.local.ref)
            owners.delete(holder);
        const exclusive = field.exclusive && (!field.local.ref || !!this.state?.loans.get(holder)?.exclusive);
        // only one exclusive reference taken from the field at a time
        if (exclusive)
            for (const owner of owners)
                this.access(owner, 'borrowed again', node, this.lineage(holder));
        return { owners, exclusive, className: field.className, parents: this.lineage(holder) };
    }

    /**
     * Borrows what a place names. `reserve`: other readers are not ended yet, as for a receiver while the arguments are
     * evaluated. `refusal` replaces the message when only a readonly borrow of the place is at hand.
     */
    private lend(node: Node, exclusive: boolean, reserve: boolean = false, refusal?: string): Reference | undefined
    {
        const field = this.borrowField(node);
        if (field || node['type'] === 'call')
        {
            const reference = field ? this.readField(node, field) : this.call(node);
            if (reference && exclusive && !reference.exclusive)
            {
                this.needsExclusive(reference.owners);
                this.error(node, refusal ?? 'Cannot borrow exclusively through a readonly borrow');
            }
            return reference && { ...reference, exclusive };
        }
        if (node['type'] === 'member')
        {
            const base = this.lend(node['source'], exclusive, reserve, refusal);
            return base && { ...base, className: this.placeClass(node)! };
        }
        const local = this.localOf(node)!;
        const name = node['name'];
        const current = this.state?.loans.get(name);
        this.check(node);
        if (local.ref && exclusive && !current?.exclusive)
        {
            this.needsExclusive(current?.owners);
            this.error(node, (refusal ?? `Cannot borrow '${name}' exclusively: it is a readonly borrow`) + this.describe(name));
        }
        const owners = new Set(local.ref ? current?.owners : [name]);
        const parents = this.lineage(name);
        for (const owner of owners)
            this.access(owner, exclusive && !reserve ? 'borrowed again' : 'read', node, parents);
        // a reference to a value holding borrows needs what it borrows too
        return { owners: this.closure(owners), exclusive, className: local.className, parents, ...(local.ref ? { from: name, via: name } : {}) };
    }

    /**
     * The reference an expression makes: `borrow x`, a reference handed on by name, the result of a function returning
     * a borrow, or a choice between those. `undefined`, with nothing evaluated, when it is none of them.
     */
    private borrowOf(node: Node): Reference | undefined
    {
        if (!this.isReference(node))
            return undefined;
        if (node['type'] === 'call')
            return this.call(node);
        const field = this.borrowField(node);
        if (field)
            return this.readField(node, field);
        if (node['type'] === 'ternary')
        {
            this.read(node['first']);
            const branches: Reference[] = [];
            const branch = (value: Node) =>
            {
                const reference = this.borrowOf(value);
                if (reference)
                    branches.push(reference);
            };
            this.either(() => branch(node['second']), () => branch(node['third']));
            if (!branches.length)
                return undefined;
            return {
                owners: union(branches.map(reference => reference.owners)),
                parents: union(branches.map(reference => reference.parents)),
                exclusive: branches.every(reference => reference.exclusive),
                className: branches[0]!.className,
            };
        }
        if (isBorrow(node))
            return this.lend(node['operand'], node['operator'] === 'borrow');
        // handed on by name: it stands for the same borrow, not for one taken through it
        const current = this.state?.loans.get(node['name']);
        const reference = this.lend(node, !!current?.exclusive);
        return reference && { ...reference, parents: current?.parents, via: current?.via };
    }

    /** `let r = ...` or `r = ...` where the value is a reference; `false` when it is not one */
    private bindReference(name: string, node: Node, value: Node | undefined): boolean
    {
        if (!this.isReference(value))
            return false;
        const loan = this.borrowOf(value!);
        if (!loan)
            return true;
        // an exclusive reference is not duplicated: handing it on by name empties the one it came from
        if (isIdentifier(value) && loan.exclusive)
            this.state?.moved.set(loan.from!, { how: `handed on to '${name}' (an exclusive borrow is not duplicated)`, at: positionOf(value) });

        const existing = this.locals.get(name);
        if (existing && !existing.ref)
        {
            this.error(node, `'${name}' owns its value: it cannot hold a borrow`);
            return true;
        }
        const local = existing ?? this.declare(name, loan.className);
        if (!local)
        {
            // an untracked alias
            this.keep(node, loan.owners);
            return true;
        }
        local.ref = true;
        this.state?.moved.set(name, undefined);
        this.setLoan(name, { owners: loan.owners, exclusive: loan.exclusive, parents: loan.parents, via: loan.via, at: positionOf(value) });
        return true;
    }

    // --- calls ---

    /** Evaluates a call. The result is the reference it returns, when the function returns a borrow. */
    private lendCall(node: Node): LendCall | undefined
    {
        return lendCall(node, receiver => this.placeClass(receiver));
    }

    /** a `Lend` operation: the handle is only looked at, and `of` is given its value */
    private lendOperation(node: Node, call: LendCall): void
    {
        if (call.handle)
            this.read(call.handle);
        else if (call.op === 'of')
        {
            const held = lentType(call.result);
            this.value(node['arguments'][0], false, this.isSole(held) ? { expected: held } : undefined);
        }
    }

    private call(node: Node): Reference | undefined
    {
        const lend = this.lendCall(node);
        if (lend)
        {
            this.lendOperation(node, lend);
            return undefined;
        }
        const resolved = this.calleeOf(node);
        const callee = resolved?.fn;
        if (resolved?.method && callee!['name'] === 'drop' && this.isSole(resolved.method.className))
            this.error(node, `'drop()' runs by itself when a '${resolved.method.className}' is destroyed: use 'drop <value>' to destroy it early`);
        if (!resolved?.method)
            this.unknownReceiver(node);

        const method = node['method'];
        // a module function that is not owned, or `std:libc`: what they get is out of reach of these checks
        if (!node['source'] && isIdentifier(method) && !this.localOf(method) && !this.declarations.has(method['name'])
            && (callee ? !this.checked.has(callee) : this.external.has(method['name'])))
            for (const argument of node['arguments'] as Node[])
                this.keptOutside(argument, method['name']);

        let list = node['arguments'] as Node[];
        if (callee?.['ownershipCallback'])
        {
            this.checkCallback(node, callee);
            // (what follows the callback: the first value of `reduce`)
            list = method?.['rewrittenFrom'] === 'find' ? [] : list.slice(1);
        }
        const borrowed = this.arguments(list, callee, resolved?.method && { node: resolved.receiver!, method: resolved.method });

        if (!callee?.['returnBorrow'])
            return undefined;
        // the result keeps borrowed whatever was borrowed for the parameters it may come from
        const sources = returnSources(callee);
        const from = typeof sources === 'string' ? [] : sources.map(source => borrowed.get(source));
        const owners = union(from.map(value => value?.owners));
        const className = this.classNameOf(callee['returnType']);
        if (!className)
        {
            this.keep(node, owners);
            return undefined;
        }
        return { owners, parents: union(from.map(value => value?.parents)), exclusive: callee['returnBorrow'].exclusive, className };
    }

    /** `argument` is given to `name`, which is not owned: only copies and pointers may be */
    private keptOutside(argument: Node, name: string): void
    {
        const value = argument['type'] === 'unary' && argument['operator'] === 'move' ? argument['operand'] : argument;
        const local = this.localOf(value);
        const method = value['callExpression']?.method;
        const className = local ? (local.ref ? undefined : local.className)
            : value['type'] === 'instantiate' ? method?.name ?? method?.value : this.clonedClass(value);
        const info = className === undefined ? undefined : this.classes.get(className);
        if (info && !info.copy && !isLend(className))
            this.error(argument, `'${name}' is not owned: it cannot be given ${local ? `'${value['name']}'` : `a new '${className}'`}, only copy values and pointers`);
    }

    /** what a call this analysis does not follow does to the object it is made on, if any */
    private unknownReceiver(node: Node): void
    {
        const method = node['method'];
        const receiver: Node | undefined = node['source'] ?? (method?.type === 'member' ? method['source'] : undefined);
        const root = receiver && rootOf(receiver);
        const target = root && this.localOf(root);
        if (!target)
        {
            this.evaluate(node['source']);
            this.evaluate(method);
            return;
        }
        if (target.ref)
        {
            let first = receiver!;
            while (first !== root && first['source'] !== root)
                first = first['source'];
            const field = memberName(first === root ? (node['source'] ? method : method['member']) : first['member']);
            // the method of a field gets that object, and a function held by a field gets none: the borrowed one is not kept
            if (target.info.fields.has(field) && !target.info.borrowFields.has(field))
            {
                if (first === root || target.info.scalarFields.has(field))
                    return this.touch(root!, 'read');
                const loan = this.state?.loans.get(root!['name']);
                if (!loan?.exclusive)
                {
                    this.needsExclusive(loan?.owners);
                    this.error(root!, `Cannot call a method through the readonly borrow '${root!['name']}': it may change it${this.describe(root!['name'])}`);
                }
                return this.touch(root!, 'changed');
            }
        }
        // an unknown method may keep the object
        this.escape(root!, target);
    }

    /**
     * Evaluates the arguments of a call to `callee` (a function, method or constructor of this module, when known). The
     * result maps each parameter that was given a reference, and `this`, to what that reference points into.
     */
    private arguments(list: Node[], callee: Node | undefined, receiver?: { node: Node, method: Method }): Map<string, Borrowed>
    {
        const call = callee ? ` to '${callee['name']}'` : '';
        const temporaries: [string, Node, boolean][] = [];
        /** per parameter name: what its borrowed argument points into */
        const borrowed = new Map<string, Borrowed>();
        const hold = (node: Node, loan: Loan, self: boolean) =>
        {
            const temporary = `#${this.temporaries++}`;
            this.state?.loans.set(temporary, loan);
            temporaries.push([temporary, node, self]);
            return temporary;
        };

        // the receiver comes first, only reserved: the arguments may still read it
        let activate: (() => void) | undefined;
        if (receiver)
        {
            const { node, method } = receiver;
            const reference = this.lend(node, method.exclusive, true, `Cannot call '${method.node['name']}' on a readonly borrow: it changes 'this'`);
            if (reference)
            {
                const parents = reference.parents ?? new Set<string>();
                const temporary = hold(node, { owners: reference.owners, exclusive: false, parents, at: positionOf(node) }, true);
                borrowed.set('this', { owners: reference.owners, parents });
                const local = this.localOf(node);
                // (an array either way: arrays and Sets share no iteration in the self-compiled compiler)
                const direct: string[] = [];
                if (local && !local.ref)
                    direct.push(node['name'] as string);
                else
                    for (const owner of reference.owners)
                        direct.push(owner);
                if (method.exclusive)
                    activate = () =>
                    {
                        for (const owner of direct)
                            this.access(owner, 'changed', node, new Set([temporary, ...parents]));
                    };
            }
        }

        list.forEach((argument, index) =>
        {
            const parameter = callee?.['parameters'][index];
            const owner = this.localOf(argument);
            // a copy class reference given to a parameter taking a value is copied
            const copied = owner?.ref && owner.info.copy && !parameter?.borrow;
            const loan = copied ? undefined : this.borrowOf(argument);
            if (!loan)
            {
                if (parameter?.borrow && owner)
                    this.error(argument, `'${argument['name']}' is borrowed by the parameter '${parameter.name}': pass 'borrow ${argument['name']}'`);
                const followed = callee && this.followed(callee) && !callee['isAsync'] && parameter && !parameter.borrow;
                const expected = followed ? this.classNameOf(parameter.declaredType) : undefined;
                this.value(argument, false, this.isSole(expected) ? { expected } : undefined);
                return;
            }
            if (!callee || !this.followed(callee))
                this.error(argument, 'A borrow can only be passed to an owned function of this module');
            else if (!parameter?.borrow)
                this.error(argument, `Cannot move out of a borrow: parameter '${parameter?.name}' takes ownership`);
            else if (parameter.borrow === 'exclusive' && !loan.exclusive)
            {
                this.needsExclusive(loan.owners);
                const hint = isBorrow(argument) ? `: write 'borrow' instead of 'borrow readonly'` : this.describe(argument['name']);
                this.error(argument, `Parameter '${parameter.name}' needs an exclusive borrow, not a readonly one${hint}`);
            }
            // only a parameter whose uses are checked is known not to keep what it is given
            else if (!this.isChecked(callee, parameter))
                this.keep(argument, loan.owners);
            if (parameter)
                borrowed.set(parameter.name, { owners: loan.owners, parents: loan.parents ?? new Set() });
            hold(argument, { owners: loan.owners, exclusive: parameter?.borrow ? parameter.borrow === 'exclusive' : loan.exclusive, parents: loan.parents, at: positionOf(argument) }, false);
        });

        // the call starts: from here an exclusive receiver excludes everything else
        activate?.();

        // every borrowed argument must have survived the evaluation of the others
        for (const [temporary, node, self] of temporaries)
        {
            const loan = this.state?.loans.get(temporary);
            const dead = loan?.dead;
            if (dead)
            {
                const owner = unmarked(dead.owner);
                const holder = self ? 'the receiver of this call' : 'this argument';
                this.error(node, `'${owner}' is borrowed by ${holder} and ${dead.what} by another ${self ? 'part' : 'one'} of the same call${call}`
                    + note(loan.at, `'${owner}' is borrowed here, by ${holder}`)
                    // the call itself, when it is the exclusive receiver that conflicts with an argument
                    + note(dead.at, `'${owner}' is ${dead.what} here`)
                    + `\n  in this call:`);
            }
            this.state?.loans.delete(temporary);
        }
        return borrowed;
    }

    /** its ownership of arguments and results is known: checked here, or trusted */
    private followed(callee: Node): boolean
    {
        return this.checked.has(callee) || !!callee['ownershipTrusted'];
    }

    private isChecked(callee: Node, parameter: Node): boolean
    {
        return !callee['isAsync'] && !!callee['body'] && !!this.classNameOf(parameter['declaredType']) && countDeclarations(callee).get(parameter['name']) === 1;
    }

    // --- returns ---

    /** `return` in a function with a `borrow` return type: a reference into the parameters it names, and nothing else */
    private returnReference(statement: Node): void
    {
        const returned = statement['value'];
        const loan = returned ? this.borrowOf(returned) : undefined;
        if (!loan)
        {
            this.value(returned);
            this.error(statement, `'${this.fn['name']}' returns a borrow: this does not return one`);
            return;
        }
        if ((this.fn['returnBorrow'] as Node)['exclusive'] && !loan.exclusive)
        {
            this.needsExclusive(loan.owners);
            this.error(returned, `'${this.fn['name']}' returns an exclusive borrow, not a readonly one`);
        }
        const through = isIdentifier(returned) ? ` through '${returned['name']}'` : '';
        for (const owner of loan.owners)
            if (!owner.startsWith('@'))
                this.error(returned, `Returns a borrow of the local '${owner}'${through}, which is released when '${this.fn['name']}' returns`);
            else if (this.sources.length && !this.sources.includes(owner.substring(1)))
                this.error(returned, `Returns a borrow of '${owner.substring(1)}', which is not in the 'borrow(${this.sources.join(', ')})' of the return type${through && ` (returned${through})`}`);
    }

    // --- expressions ---

    /** an expression whose value is taken (initializer, argument, returned value, ...) */
    private value(node: Node | undefined, intoLocal: boolean = false, sink?: Sink): Origin
    {
        if (!node)
            return undefined;
        const local = this.localOf(node);
        if (local)
        {
            if (local.info.sole && !local.ref && !sink)
                this.shared(node, local.className, `'${node['name']}' cannot be given away here, only to a local, an owned field, an owned parameter or the caller`);
            if (this.holdsBorrows(local) && !intoLocal)
            {
                // first, as only one error is reported per node and this one says what to change
                this.error(node, `'${node['name']}' holds borrows: it can only be kept in a local or lent, not passed, returned or stored yet`);
                this.escape(node, local);
                return undefined;
            }
            return this.take(node, local, 'move');
        }
        if (this.borrowField(node))
        {
            this.borrowOf(node);
            this.error(node, 'Cannot move out of a borrow field');
            return undefined;
        }
        const cloned = this.clonedClass(node);
        if (cloned)
        {
            if (this.isSole(cloned) && !sink)
                this.shared(node, cloned, 'this clone would have no owner here: bind it to a local first');
            return this.clone(node, cloned);
        }
        const owning = this.owningField(node);
        if (owning)
        {
            this.look(node);
            this.shared(node, owning, `it cannot be taken out of the field '${memberName(node['member'])}': borrow it`);
            return undefined;
        }
        if (node['type'] === 'unary' && node['operator'] === 'move')
        {
            const moved = this.localOf(node['operand']);
            if (!moved || this.holdsBorrows(moved))
                return this.value(node['operand'], intoLocal, sink);
            if (moved.info.sole && !moved.ref && !sink)
                this.shared(node['operand'], moved.className, `'${node['operand']['name']}' cannot be given away here, only to a local, an owned field, an owned parameter or the caller`);
            return this.take(node['operand'], moved, 'move', true);
        }
        if (this.returnsBorrow(node))
        {
            this.call(node);
            this.error(node, `Cannot move out of a borrow: '${this.calleeOf(node)!.fn['name']}' returns one`);
            return undefined;
        }
        if (isBorrow(node) && this.placeClass(node['operand']) !== undefined)
        {
            this.error(node, 'A borrow cannot be stored or returned yet');
            return undefined;
        }
        if (isArrayLiteral(node))
        {
            const array = this.literal(node, sink);
            if (array)
                return { from: 'new', className: array };
        }
        if (node['type'] === 'instantiate')
        {
            const { className, dependencies } = this.construct(node);
            if (dependencies && !intoLocal)
            {
                this.error(node, `A '${className}' holds borrows: it can only be kept in a local, not passed, returned or stored yet`);
                this.keep(node, dependencies.owners);
            }
            if (this.isSole(className) && !sink)
                this.shared(node, className!, 'this new one would have no owner here: bind it to a local first');
            return className ? { from: 'new', className, dependencies } : undefined;
        }
        if (node['type'] === 'ternary')
        {
            this.read(node['first']);
            let first: Origin, second: Origin;
            this.either(() => first = this.value(node['second'], false, sink), () => second = this.value(node['third'], false, sink));
            return this.eitherOrigin(first, second);
        }
        if (node['type'] === 'binary' && logical.has(node['operator']))
        {
            const first = this.value(node['left'], false, sink);
            let second: Origin;
            this.either(() => second = this.value(node['right'], false, sink), () => { });
            return this.eitherOrigin(first, second);
        }
        const lend = this.lendCall(node);
        if (lend)
        {
            this.call(node);
            if (this.isSole(lend.result) && !sink)
                this.shared(node, lend.result, 'this result would have no owner here: bind it to a local first');
            return this.classes.has(lend.result) ? { from: 'new', className: lend.result } : undefined;
        }
        // the result of an owned function of this module that returns a destructible value: a new owner
        if (node['type'] === 'call')
        {
            const callee = this.calleeOf(node)?.fn;
            const className = callee && this.followed(callee) && !callee['isAsync'] ? this.classNameOf(callee['returnType']) : undefined;
            if (this.isSole(className))
            {
                this.call(node);
                if (!sink)
                    this.shared(node, className!, 'this result would have no owner here: bind it to a local first');
                return { from: 'new', className: className! };
            }
        }
        this.evaluate(node);
        if (sink?.expected && node['value'] !== null && !(isIdentifier(node) && (node['name'] === 'null' || node['name'] === 'undefined')))
            this.shared(node, sink.expected, 'this value may be shared (it does not come from `new`, a local or an owned function of this module)');
        return undefined;
    }

    /**
     * `[a, new C()]` that is an owning array: its entries are moved in. It is one when it goes where one is declared, or
     * when what it is given is destructible
     */
    private literal(node: Node, sink: Sink | undefined): string | undefined
    {
        const expected = sink?.expected === undefined ? undefined : this.classes.get(sink.expected)?.element;
        const entries = node['init'] as Node[];
        let element = expected;
        for (const entry of entries)
        {
            const value = entry['source'] as Node;
            const source = value['type'] === 'unary' && value['operator'] === 'move' ? value['operand'] : value;
            const method = source['callExpression']?.method;
            const className = this.localOf(source)?.className ?? (source['type'] === 'instantiate' ? method?.name ?? method?.value : undefined);
            if (element === undefined && this.isSole(className) && this.classes.has(`${className}[]`))
                element = className;
        }
        if (element === undefined)
            return undefined;
        for (const entry of entries)
            this.value(entry['source'], false, { expected: element });
        if (!sink)
            this.shared(node, element, 'this array would have no owner here: bind it to a local first');
        return `${element}[]`;
    }

    /** the origin of a choice between two values: only destructible ones need to be remembered */
    private eitherOrigin(first: Origin, second: Origin): Origin
    {
        const className = (origin: Origin) => origin?.from === 'new' ? origin.className : origin?.from === 'local' ? this.locals.get(origin.name)!.className : undefined;
        const sole = [className(first), className(second)].find(name => this.isSole(name));
        return sole === undefined ? undefined : { from: 'new', className: sole };
    }

    /** an expression that only looks at the object: a condition, a comparison */
    private read(node: Node | undefined): void
    {
        if (!node)
            return;
        if (this.localOf(node))
            this.touch(node, 'read');
        else if (node['type'] === 'call')
        {
            const result = this.call(node);
            if (!result)
                this.discarded(node, this.resultClass(node));
        }
        else if (this.owningField(node))
            this.look(node);
        else
            this.evaluate(node);
    }

    /** the class of what a call hands over to its caller */
    private resultClass(node: Node): string | undefined
    {
        const lend = this.lendCall(node);
        if (lend)
            return this.classes.has(lend.result) ? lend.result : undefined;
        const callee = this.calleeOf(node)?.fn;
        return callee && !callee['returnBorrow'] ? this.classNameOf(callee['returnType']) : undefined;
    }

    private evaluate(node: Node | undefined): void
    {
        if (!node)
            return;
        const local = this.localOf(node);
        // a use this analysis does not know: the pointer may be kept
        if (local)
            return this.escape(node, local);

        if (isFunction(node))
        {
            // a closure captures the pointer and may outlive the scope, whatever it does with it
            visit(node['body'], inner =>
            {
                const captured = this.localOf(inner);
                if (captured)
                    this.escape(inner, captured);
            });
            return;
        }

        if (this.borrowField(node))
        {
            // an unknown use of what a field borrows
            const reference = this.borrowOf(node);
            if (reference)
                this.keep(node, reference.owners);
            return;
        }

        const owning = this.owningField(node);
        if (owning)
        {
            this.look(node);
            this.shared(node, owning, `it cannot be taken out of the field '${memberName(node['member'])}': borrow it`);
            return;
        }

        switch (node['type'])
        {
            case 'member': {
                const target = this.localOf(node['source']);
                const member = node['member'];
                if (target)
                {
                    const field = member?.value ?? member?.name;
                    this.touch(node['source'], 'read');
                    // an owner: anything but a scalar field can hand a pointer on. A reference: only a method can hand on the object
                    if (!target.ref && !target.info.scalarFields.has(field))
                    {
                        // anything but a field, a method taken as a value for instance, keeps the object
                        if (target.info.sole && !target.info.fields.has(field))
                            this.shared(node, target.className, `'${node['source']['name']}.${field}' would keep it`);
                        target.escapes = true;
                    }
                    if (target.ref && !target.info.fields.has(field))
                        this.keep(node['source'], this.state?.loans.get(node['source']['name'])?.owners ?? []);
                }
                else if (this.borrowField(node['source']))
                    // reading through a borrow field: only a method could hand the object on
                    {
                        const reference = this.borrowOf(node['source']);
                        if (reference && !this.classes.get(reference.className)!.fields.has(member?.value ?? member?.name))
                            this.keep(node, reference.owners);
                    }
                else if (this.owningField(node['source']))
                    this.look(node['source']);
                else if (this.returnsBorrow(node['source']))
                {
                    const result = this.call(node['source']);
                    // reading a field of the result is fine, a method of it may keep it
                    if (result && !this.classes.get(result.className)!.fields.has(memberName(member)))
                        this.keep(node, result.owners);
                }
                else
                    this.evaluate(node['source']);
                if (member?.type !== 'const')
                    this.evaluate(member);
                return;
            }
            case 'call': {
                const result = this.call(node);
                if (result)
                    this.keep(node, result.owners);
                else
                    this.discarded(node, this.resultClass(node));
                return;
            }
            case 'instantiate': {
                const { className, dependencies } = this.construct(node);
                this.discarded(node, className);
                if (dependencies)
                    this.keep(node, dependencies.owners);
                return;
            }
            case 'new':
                // an array or object literal: each entry is `{ source: value, member: index or key }`
                for (const entry of node['init'] as Node[])
                    this.value(entry['source']);
                return;
            case 'assign':
                return this.assign(node);
            case 'binary': {
                if (node['operator'] === '=')
                    return this.assign(node);
                if (logical.has(node['operator']))
                {
                    this.read(node['left']);
                    this.either(() => this.read(node['right']), () => { });
                    return;
                }
                if (comparisons.has(node['operator']))
                {
                    this.read(node['left']);
                    this.read(node['right']);
                    return;
                }
                break;
            }
            case 'held':
                // the target is the node the body reads and writes: seen there
                this.evaluate(node['body']);
                return;
            case 'ternary':
                this.read(node['first']);
                this.either(() => this.evaluate(node['second']), () => this.evaluate(node['third']));
                return;
            case 'unary': {
                const operator = node['operator'];
                if (operator === 'move')
                {
                    this.value(node['operand']);
                    return;
                }
                const cloned = this.clonedClass(node);
                if (cloned)
                {
                    this.clone(node, cloned);
                    this.discarded(node, cloned);
                    return;
                }
                if (operator === '!' || operator === 'typeof')
                    return this.read(node['operand']);
                if (operator === 'drop' && this.localOf(node['operand']))
                    this.report(`'drop ${node['operand'].name}' has no value: it must be a statement of its own`, node['loc']);
                if (lendingOperators.has(operator))
                    return this.evaluate(node['operand']);
                break;
            }
        }
        for (const child of childrenOf(node))
            this.evaluate(child);
    }

    private assign(node: Node): void
    {
        const target = node['left'];
        const local = this.localOf(target);
        if (isIdentifier(target) && this.bindReference(target['name'], node, node['right']))
            return;
        if (local)
        {
            if (local.ref)
                this.error(node, `'${target['name']}' is a borrow: it can only be assigned another borrow`);
            const origin = this.value(node['right'], !local.ref, local.ref ? undefined : local.info.sole ? { expected: local.className } : {});
            const dependencies = this.dependenciesOf(origin);
            this.addOrigin(local, origin);
            this.access(target['name'], 'changed', target);
            this.assignments.push({ node, name: target['name'] });
            this.state?.moved.set(target['name'], undefined);
            if (dependencies)
                this.setLoan(target['name'], { ...dependencies, at: positionOf(node) });
            return;
        }
        const field = thisField(target);
        const stored = field === undefined ? undefined : this.constructedClass?.borrowFields.get(field);
        if (stored)
            return this.storeBorrow(node, field!, stored.exclusive);
        if (target?.type === 'member' && this.borrowField(target))
            this.error(target, 'A borrow field is only set by the constructor');
        const array = target?.type === 'member' ? this.classes.get(this.placeClass(target['source']) ?? '') : undefined;
        if (array?.element !== undefined)
        {
            if (elementClass(array, target['member']) === undefined)
                this.error(node, `'${memberName(target['member'])}' of an array that owns its elements cannot be set`);
            // the index is evaluated again to destroy the element it replaces
            else if (target['member']['type'] !== 'const' && target['member']['type'] !== 'param')
                this.error(node, 'Index an array that owns its elements with a number or a variable to assign to it');
        }
        // the value first: it may read what is written
        const field_ = this.owningField(target);
        this.value(node['right'], false, field_ ? { expected: field_ } : undefined);
        if (field_)
        {
            // the previous object of the field is destroyed, which needs the path to it a second time
            for (let step: Node = target; step['type'] !== 'param'; step = step['source'])
                if (step['type'] !== 'member')
                {
                    this.error(node, 'Assign an owned field through a local, not through a call');
                    break;
                }
            this.fieldAssignments.push({ node, className: field_ });
        }
        // `a.x = v` writes through `a`, which must still be there
        const root = target?.type === 'member' ? rootOf(target) : undefined;
        const written = root && this.localOf(root);
        if (root && this.returnsBorrow(root))
        {
            const name = this.calleeOf(root)!.fn['name'];
            if (this.call(root)?.exclusive === false)
                this.error(root, `Cannot write through the readonly borrow returned by '${name}'`);
            return;
        }
        // writing past a borrow field goes into what it borrows
        for (let step = target?.type === 'member' ? target.source : undefined; step?.type === 'member'; step = step.source)
            if (this.borrowField(step))
            {
                const reference = this.borrowOf(step);
                if (!reference?.exclusive)
                {
                    this.needsExclusive(reference?.owners);
                    this.error(root!, 'Cannot write through a readonly borrow field');
                }
                return;
            }
        if (!written)
            return this.evaluate(target);
        const loan = this.state?.loans.get(root!['name']);
        if (written.ref && loan?.exclusive === false)
        {
            this.needsExclusive(loan.owners);
            this.error(root!, `Cannot write through the readonly borrow '${root!['name']}'${this.describe(root!['name'])}`);
        }
        this.touch(root!, 'changed');
    }

    /** `this.field = parameter` in a constructor: the new value may keep what its borrow parameters point to */
    private storeBorrow(node: Node, field: string, exclusive: boolean): void
    {
        const reference = this.borrowOf(node['right']);
        if (!reference)
        {
            this.value(node['right']);
            this.error(node, `The borrow field '${field}' needs a borrow`);
            return;
        }
        if (exclusive && !reference.exclusive)
            this.error(node, `The borrow field '${field}' needs an exclusive borrow, not a readonly one`);
        for (const owner of reference.owners)
            if (!owner.startsWith('@'))
                this.error(node, `The borrow field '${field}' would borrow the local '${owner}'`);
    }

    private addOrigin(local: Local, origin: Origin): void
    {
        if (origin?.from === 'local')
            local.origins.add(origin.name);
        else if (origin?.from !== 'new')
            local.unknownOrigin = true;
    }

    // --- control flow ---

    private fork(state: State | undefined): State | undefined
    {
        return state && { moved: new Map(state.moved), loans: new Map(state.loans) };
    }

    private join(left: State | undefined, right: State | undefined): State | undefined
    {
        if (!left || !right)
            return left ?? right;
        const result = this.fork(left)!;
        for (const [name, moved] of right.moved)
            result.moved.set(name, result.moved.get(name) ?? moved);
        for (const [name, loan] of right.loans)
        {
            const other = result.loans.get(name);
            if (!other)
            {
                result.loans.set(name, loan);
                continue;
            }
            const conflicting = other.dead || !loan.dead ? other : loan;
            result.loans.set(name, { ...conflicting, owners: union([other.owners, loan.owners]), parents: union([other.parents, loan.parents]), exclusive: other.exclusive });
        }
        return result;
    }

    private either(first: () => unknown, second: () => unknown): void
    {
        const before = this.fork(this.state);
        first();
        const afterFirst = this.state;
        this.state = before;
        second();
        this.state = this.join(afterFirst, this.state);
    }

    private same(left: State | undefined, right: State | undefined): boolean
    {
        // joins only add moves, owners and invalidations
        const summary = (state: State | undefined) => state && [
            ...[...state.moved].filter(([, moved]) => moved).map(([name]) => name).sort(),
            ...[...state.loans].map(([name, loan]) => `${name}:${[...loan.owners].sort()}:${sortedNames(loan.parents)}:${!!loan.dead}`).sort(),
        ].join();
        return summary(left) === summary(right);
    }

    /** runs `iteration` until the state at the head of the loop is stable; it returns the state when the loop exits */
    private loop(iteration: (jumps: Jumps) => State | undefined): void
    {
        let head = this.state;
        while (true)
        {
            const jumps: Jumps = { breaks: [], continues: [], depth: this.scopes.length };
            this.state = this.fork(head);
            this.jumps.push(jumps);
            let exit = iteration(jumps);
            this.jumps.pop();
            const next = this.join(head, this.state);
            if (this.same(head, next))
            {
                for (const state of jumps.breaks)
                    exit = this.join(exit, state);
                this.state = exit;
                return;
            }
            head = next;
        }
    }

    /**
     * `for (const x of xs)` over an owning array: `x` borrows from it (exclusively with `of borrow xs`), and the array
     * cannot change until the loop is left, whether `x` is still used or not. `false` for any other loop
     */
    private elementsLoop(statement: Node): boolean
    {
        const iterable = statement['iterable'] as Node;
        const array = isBorrow(iterable) ? iterable['operand'] as Node : iterable;
        const element = this.classes.get(this.placeClass(array) ?? '')?.element;
        const name = statement['variable'] as string;
        if (element === undefined)
            return false;
        const reference = this.lend(array, isBorrow(iterable) && iterable['operator'] === 'borrow');
        if (!reference)
            return true;
        if (this.declarations.has(name) && !this.loopNames.has(name))
        {
            this.error(statement, `'${name}' is declared twice: an element of an array that owns it cannot be tracked under a reused name`);
            return true;
        }
        this.declarations.set(name, 1);
        this.loopNames.add(name);
        this.locals.delete(name);
        const local = this.declare(name, element)!;
        local.ref = true;

        const held = `#${this.temporaries++}`;
        this.state?.loans.set(held, { owners: reference.owners, exclusive: false, parents: reference.parents, at: positionOf(iterable) });
        const stillThere = (state: State | undefined) =>
        {
            const dead = state?.loans.get(held)?.dead;
            if (dead)
                this.error(statement['iterable'], `'${unmarked(dead.owner)}' is ${dead.what} while it is iterated over` + note(dead.at, `'${unmarked(dead.owner)}' is ${dead.what} here`));
        };
        this.loop(jumps =>
        {
            const exit = this.fork(this.state);
            this.state?.moved.set(name, undefined);
            this.setLoan(name, { owners: reference.owners, exclusive: reference.exclusive, parents: new Set([held, ...reference.parents ?? []]), at: positionOf(iterable) });
            this.statement(statement['body']);
            for (const state of jumps.continues)
                this.state = this.join(this.state, state);
            stillThere(this.state);
            for (const state of jumps.breaks)
                stillThere(state);
            return exit;
        });
        this.state?.loans.delete(held);
        this.state?.loans.delete(name);
        return true;
    }

    private statements(statements: Node[]): void
    {
        for (const statement of statements)
            this.statement(statement);
    }

    private statement(statement: Node | undefined): void
    {
        if (!statement || !this.state)
            return;
        switch (statement['statementKind'])
        {
            case 'block': {
                const declared: string[] = [];
                this.scopes.push(declared);
                for (const child of statement['statements'] as Node[])
                {
                    this.statement(child);
                    if (child['statementKind'] === 'variable-declaration' && this.locals.has(child['name']))
                        declared.push(child['name']);
                }
                this.leave(this.scopes.length - 1, statement);
                this.scopes.pop();
                for (const name of declared)
                    this.state?.loans.delete(name);
                return;
            }
            case 'variable-declaration':
                return this.declaration(statement);
            case 'expression': {
                const expression = statement['expression'];
                if (expression.type === 'unary' && expression.operator === 'drop')
                {
                    const local = this.localOf(expression.operand);
                    if (local)
                    {
                        this.take(expression.operand, local, 'drop', true);
                        return;
                    }
                }
                return this.read(expression);
            }
            case 'if':
                this.read(statement['condition']);
                return this.either(() => this.statement(statement['thenBranch']), () => this.statement(statement['elseBranch']));
            case 'while':
                return this.loop(jumps =>
                {
                    this.read(statement['condition']);
                    const exit = this.fork(this.state);
                    this.statement(statement['body']);
                    for (const state of jumps.continues)
                        this.state = this.join(this.state, state);
                    return exit;
                });
            case 'do-while':
                return this.loop(jumps =>
                {
                    this.statement(statement['body']);
                    for (const state of jumps.continues)
                        this.state = this.join(this.state, state);
                    this.read(statement['condition']);
                    return this.fork(this.state);
                });
            case 'for': {
                const initializer = statement['initializer'];
                if (initializer?.statementKind)
                    for (const declaration of declarationsOf(initializer as never))
                        this.statement(declaration as never);
                else
                    this.read(initializer);
                if (statement['loopType'] === 'for-of' && this.elementsLoop(statement))
                    return;
                this.read(statement['object'] ?? statement['iterable']);
                return this.loop(jumps =>
                {
                    this.read(statement['condition']);
                    const exit = this.fork(this.state);
                    this.statement(statement['body']);
                    for (const state of jumps.continues)
                        this.state = this.join(this.state, state);
                    if (this.state)
                        this.read(statement['increment']);
                    return exit;
                });
            }
            case 'switch': {
                this.read(statement['expression']);
                const entry = this.state;
                // `continue` belongs to the enclosing loop
                const jumps: Jumps = { breaks: [], continues: this.jumps.at(-1)?.continues ?? [], depth: this.scopes.length };
                this.jumps.push(jumps);
                let fallThrough: State | undefined;
                const clauses: Node[][] = (statement['cases'] as Node[]).map(clause => clause['body']);
                if (statement['defaultCase'])
                    clauses.push(statement['defaultCase']);
                for (const body of clauses)
                {
                    this.state = this.join(this.fork(entry), fallThrough);
                    this.statements(body);
                    fallThrough = this.state;
                }
                this.jumps.pop();
                let exit = this.join(fallThrough, statement['defaultCase'] ? undefined : entry);
                for (const state of jumps.breaks)
                    exit = this.join(exit, state);
                this.state = exit;
                return;
            }
            case 'break':
            case 'continue': {
                if (statement['label'])
                    this.error(statement, `Labelled 'break' / 'continue' is not supported in owned code`);
                const jumps = this.jumps.at(-1);
                if (jumps)
                {
                    this.leave(jumps.depth, statement);
                    jumps[statement['statementKind'] === 'break' ? 'breaks' : 'continues'].push(this.state);
                }
                this.state = undefined;
                return;
            }
            case 'return':
            case 'throw': {
                const returned = statement['value'];
                if (statement['statementKind'] === 'return' && this.fn['returnBorrow'])
                    this.returnReference(statement);
                else
                {
                    if (returned && this.isReference(returned) && !this.localOf(returned)?.info.copy)
                        this.error(returned, `Returning a borrow needs a 'borrow' return type`);
                    const sink = statement['statementKind'] === 'return' && !this.fn['isAsync'] ? this.sinkFor(this.fn['returnType']) : undefined;
                    this.value(returned ?? statement['expression'], false, sink?.expected ? sink : undefined);
                }
                this.state = undefined;
                return;
            }
            case 'try': {
                const before = this.fork(this.state);
                this.statement(statement['body']);
                const afterBody = this.state;
                // the exception may come before or after any move of the body
                this.state = this.join(before, this.fork(afterBody));
                this.statement(statement['catchBody']);
                this.state = this.join(afterBody, this.state);
                return this.statement(statement['finallyBody']);
            }
            default:
                return this.evaluate(statement);
        }
    }

    /** the locals of the blocks from `depth` inwards are released here: references to them end */
    private leave(depth: number, statement: Node): void
    {
        for (const scope of this.scopes.slice(depth))
            for (const name of scope)
                if (!this.locals.get(name)!.ref)
                    this.access(name, 'released at the end of its scope', statement);
    }

    /** what a value taken into a local borrows: from `new`, or moved along with another local */
    private dependenciesOf(origin: Origin): Loan | undefined
    {
        if (origin?.from === 'new')
            return origin.dependencies;
        const loan = origin?.from === 'local' && this.holdsBorrows(this.locals.get(origin.name)) ? this.state?.loans.get(origin.name) : undefined;
        return loan && { owners: loan.owners, parents: loan.parents, exclusive: loan.exclusive };
    }

    private declaration(statement: Node): void
    {
        const initializer = statement['initializer'];
        const name = statement['name'];
        if (typeof name === 'string' && this.bindReference(name, statement, initializer))
            return;
        const declared = this.classNameOf(statement['declaredType']);
        if (!initializer && this.isSole(declared))
            this.shared(statement, declared!, `'${name}' needs a value where it is declared (null will do)`);
        const origin = this.value(initializer, true, this.sinkFor(statement['declaredType']));
        const dependencies = this.dependenciesOf(origin);
        const className = origin?.from === 'new' ? origin.className
            : origin?.from === 'local' ? this.locals.get(origin.name)!.className
                : this.classNameOf(statement['declaredType']);
        if (!className)
            return;
        const local = this.declare(name, className);
        if (!local)
        {
            if (dependencies)
                this.keep(statement, dependencies.owners);
            if (this.isSole(className))
                this.shared(statement, className, `'${String(name)}' is declared twice, and cannot be tracked under a reused name`);
            return;
        }
        if (dependencies)
            this.setLoan(name, { ...dependencies, at: positionOf(statement) });
        local.declaration = statement;
        this.addOrigin(local, origin);
    }

    // --- result ---

    /** the locals this function may release */
    private releasable(): Set<string>
    {
        // a destructible one is always released: everything that would have made that unsafe is an error
        const result = new Set([...this.locals].filter(([, local]) => local.declaration && !local.ref && !isLend(local.className) && (local.info.sole || !local.escapes && !local.unknownOrigin)).map(([name]) => name));
        // moved from a local that may be shared: shared as well. A copy is a new instance whatever it was copied from.
        let changed = true;
        while (changed)
        {
            changed = false;
            for (const name of result)
            {
                const local = this.locals.get(name)!;
                if (local.info.sole)
                    continue;
                for (const origin of local.origins)
                    if (!this.locals.get(origin)!.info.copy && !result.has(origin))
                        changed = result.delete(name) || changed;
            }
        }
        return result;
    }

    private mark(): void
    {
        const releasable = this.releasable();
        const glue = (name: string) =>
        {
            const { info, className } = this.locals.get(name)!;
            return info.sole || info.plain ? className : undefined;
        };
        for (const name of releasable)
            {
                // (stored apart: a string and `true` share no slot in the self-compiled compiler)
                const declaration: any = this.locals.get(name)!.declaration;
                const dropper = glue(name);
                if (dropper)
                    declaration['ownershipDrop'] = dropper;
                else
                    declaration['ownershipDrop'] = true;
            }
        for (const { node, name, use } of this.uses)
            // a copy is part of the meaning; the others only matter for a local that gets released
            if (use === 'copy' || releasable.has(name))
            {
                node['ownershipUse'] = use;
                if (glue(name))
                    node['ownershipGlue'] = glue(name);
            }
        for (const { node, name } of this.assignments)
            if (releasable.has(name))
            {
                node['ownershipRelease'] = name;
                if (glue(name))
                    node['ownershipGlue'] = glue(name);
            }
        for (const { node, className, how } of this.clones)
            node['ownershipClone'] = { className, how };
        for (const { node, className } of this.fieldAssignments)
            node['ownershipReleaseField'] = className;
    }
}

function sortedNames(names: Set<string> | undefined): string[]
{
    const sorted: string[] = [];
    if (names)
        for (const name of names)
            sorted.push(name);
    sorted.sort();
    return sorted;
}
