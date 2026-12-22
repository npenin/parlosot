/** The modules of a crate: what each name stands for, `use`, and who may see what. */
import type { SourceSpan } from '../../parser/types.js';
import type { ConstantItem, FunctionItem, ImplItem, RustItem, StaticItem, StructItem, UseItem, Visibility } from './ast.js';
import type { ConstantValue } from './check.js';
import { type LibraryFunction, libraryFunctions } from './known.js';
import { mangledPath, type PathElement } from './symbols.js';
import { implementsTrait, namedTypes, type RustType, type StructType, tupleType, unitType } from './types.js';

export interface Constant { kind: 'constant'; item: ConstantItem; type: RustType; value?: ConstantValue }
export interface Static { kind: 'static'; item: StaticItem; type: RustType; value?: ConstantValue }
export interface CrateFunction { kind: 'function'; item: FunctionItem }
/** the name of a `struct A;` or `struct A(…);`, as a value */
export interface Constructor { kind: 'constructor'; type: StructType }
export type Value = Constant | Static | CrateFunction | LibraryFunction | Constructor;
export interface Alias { kind: 'alias'; type: RustType; module: Module }

type Named = Module | Alias | StructType;

/** what a name of a module stands for, and the module that (with what is in it) may use it: none for everyone */
interface Entry<T> { target: T; visibleIn: Module | undefined; glob?: boolean; /** by a `use` */ imported?: boolean; loc: SourceSpan }

export class Module
{
    readonly kind = 'module';
    readonly types = new Map<string, Entry<Named>>();
    readonly values = new Map<string, Entry<Value>>();
    /** the names two `use a::*` give different things */
    readonly ambiguous = new Set<string>();

    constructor(readonly name: string, readonly parent: Module | undefined, readonly path: PathElement[], /** the items of a block, not a `mod` */ readonly block = false) { }

    /** the closest `mod` */
    get enclosing(): Module
    {
        return this.block ? this.parent!.enclosing : this;
    }

    isIn(other: Module): boolean
    {
        for (let module: Module | undefined = this; module; module = module.parent)
            if (module === other)
                return true;
        return false;
    }
}

export type Report = (message: string, at: SourceSpan | SourceSpan['start']) => void;

/** the modules of the standard library a program can name */
function libraryModules(): Module
{
    const std = new Module('std', undefined, []);
    const loc = { start: { offset: 0 }, end: { offset: 0 } } as SourceSpan;
    for (const item of libraryFunctions)
    {
        let module = std;
        for (const segment of item.path.slice(1, -1))
        {
            if (!module.types.has(segment))
                module.types.set(segment, { target: new Module(segment, module, []), visibleIn: undefined, loc });
            module = module.types.get(segment)!.target as Module;
        }
        module.values.set(item.path.at(-1)!, { target: item, visibleIn: undefined, loc });
    }
    return std;
}

export class Crate
{
    readonly root = new Module('crate', undefined, []);
    private readonly std = libraryModules();
    private readonly uses: { use: UseItem; module: Module; done?: boolean }[] = [];
    /** how many items of one name a parent has: the later ones say so in their symbol */
    private readonly names = new Map<string, number>();
    readonly functions: FunctionItem[] = [];
    readonly constants: Constant[] = [];
    readonly statics: Static[] = [];

    constructor(private readonly crate: string, private readonly edition: number, private readonly report: Report)
    {
        // (2015: the standard library is an item of the crate; later, a name that is always there)
        if (edition < 2018)
            this.root.types.set('std', { target: this.std, visibleIn: this.root, loc: { start: { offset: 0 }, end: { offset: 0 } } as SourceSpan });
    }

    private element(namespace: PathElement['namespace'], name: string, parent: PathElement[]): PathElement[]
    {
        const key = JSON.stringify([parent, namespace, name]);
        const index = this.names.get(key) ?? 0;
        this.names.set(key, index + 1);
        return [...parent, { namespace, name, index }];
    }

    private visibleIn(visibility: Visibility, module: Module, at: SourceSpan): Module | undefined
    {
        if (visibility === 'pub')
            return undefined;
        const own = module.block ? module : module.enclosing;
        if (!visibility)
            return own;
        let scope: Module | undefined = module.enclosing;
        for (const [index, segment] of visibility.entries())
        {
            const next: Named | undefined = segment === 'crate' && !index ? this.root : segment === 'self' && !index ? scope : segment === 'super' ? scope?.parent?.enclosing
                // (a path of the 2015 edition starts at the root)
                : index ? scope?.types.get(segment)?.target : this.edition < 2018 ? this.root.types.get(segment)?.target : undefined;
            scope = next?.kind === 'module' ? next : undefined;
        }
        if (!scope || !module.enclosing.isIn(scope))
        {
            this.report('visibilities can only be restricted to ancestor modules', at);
            return own;
        }
        return scope;
    }

    private add<T>(names: Map<string, Entry<T>>, name: string, entry: Entry<T>): void
    {
        const known = names.get(name);
        if (known && !known.glob)
            this.report(`the name '${name}' is defined multiple times`, entry.loc);
        else if (known && entry.imported)
            this.shadows(name, known.target, entry.target, entry.loc);
        names.set(name, entry);
    }

    /** a `use` of a name that a `use …::*` gives too: which one other imports meant can depend on their order */
    private shadows(name: string, one: unknown, other: unknown, at: SourceSpan): void
    {
        if (one !== other)
            this.report(`'${name}' is imported by its name and by '*': this is not supported`, at);
    }

    /** gives each item its module and symbol, and its name to the module */
    collect(items: RustItem[], module: Module): void
    {
        for (const item of items)
        {
            item.module = module;
            const entry = { visibleIn: item.statementKind === 'rust-use' ? undefined : this.visibleIn(item.visibility, module, item.loc), loc: item.loc };
            switch (item.statementKind)
            {
                case 'rust-fn':
                {
                    this.addFunction(item, module.path);
                    this.add<Value>(module.values, item.name, { target: { kind: 'function', item }, ...entry });
                    break;
                }
                case 'rust-const':
                {
                    const constant: Constant = { kind: 'constant', item, type: item.type };
                    this.constants.push(constant);
                    if (item.name !== '_')
                        this.add<Value>(module.values, item.name, { target: constant, ...entry });
                    break;
                }
                case 'rust-static':
                {
                    this.paths.set(item, this.element('v', item.name, module.path));
                    const found: Static = { kind: 'static', item, type: item.type };
                    this.statics.push(found);
                    this.add<Value>(module.values, item.name, { target: found, ...entry });
                    break;
                }
                case 'rust-struct':
                    this.addStruct(item, module, entry);
                    break;
                case 'rust-impl':
                {
                    const path = this.element('impl', '', module.path);
                    this.impls.push({ item, element: path.at(-1)! });
                    for (const inner of item.items)
                    {
                        inner.module = module;
                        if (inner.statementKind === 'rust-fn')
                            this.addFunction(inner, path);
                    }
                    break;
                }
                case 'rust-type':
                    this.add<Named>(module.types, item.name, { target: { kind: 'alias', type: item.type, module }, ...entry });
                    break;
                case 'rust-mod':
                {
                    const inner = new Module(item.name, module, this.element('t', item.name, module.path));
                    this.add<Named>(module.types, item.name, { target: inner, ...entry });
                    this.collect(item.items, inner);
                    break;
                }
                case 'rust-use':
                    this.uses.push({ use: item, module });
                    break;
            }
        }
    }

    /** the path of each function and static: what is written in it starts there */
    readonly paths = new Map<FunctionItem | StaticItem, PathElement[]>();

    private addFunction(item: FunctionItem, parent: PathElement[]): void
    {
        this.paths.set(item, this.element('v', item.name, parent));
        this.functions.push(item);
    }

    readonly structs: StructType[] = [];
    private readonly impls: { item: ImplItem; element: PathElement }[] = [];
    /** the functions and constants `impl` blocks give a struct */
    private readonly associated = new Map<StructItem, Map<string, Entry<Constant | CrateFunction>>>();

    private addStruct(item: StructItem, module: Module, entry: Omit<Entry<never>, 'target'>): void
    {
        const type: StructType = { kind: 'struct', name: item.name, item, path: this.element('t', item.name, module.path) };
        item.visibleIn = entry.visibleIn;
        this.structs.push(type);
        this.add<Named>(module.types, item.name, { target: type, ...entry });
        let { visibleIn } = entry;
        for (const field of item.fields)
        {
            field.visibleIn = this.visibleIn(field.visibility, module, item.loc);
            // (who can make one has to see every field)
            if (field.visibleIn && (!visibleIn || field.visibleIn.isIn(visibleIn)))
                visibleIn = field.visibleIn;
        }
        if (item.form !== 'named')
            this.add<Value>(module.values, item.name, { ...entry, target: { kind: 'constructor', type }, visibleIn });
    }

    /** the types of the structs, what each `impl` is for, then the symbols: they need the path of that type */
    resolveStructs(): void
    {
        for (const { item } of this.structs)
        {
            const names = new Set<string>();
            for (const field of item.fields)
            {
                field.type = this.type(field.type, item.module!);
                if (names.has(field.name))
                    this.report(`field '${field.name}' is already declared`, item.loc);
                names.add(field.name);
                if (field.type.kind === 'never')
                    this.report("a field of type '!' is not supported", item.loc);
            }
        }
        for (const { item } of this.structs)
        {
            if (this.contains(item, item, new Set()))
            {
                this.report(`the type '${item.name}' has an infinite size`, item.loc);
                return;
            }
            for (const [trait, needed] of [['Copy', 'Clone'], ['Eq', 'PartialEq'], ['PartialOrd', 'PartialEq'], ['Ord', 'Eq'], ['Ord', 'PartialOrd']] as const)
                if (item.derives.includes(trait) && !item.derives.includes(needed))
                    this.report(`'${trait}' needs '${needed}' too`, item.loc);
        }
        for (const { item } of this.structs)
            for (const trait of item.derives)
                for (const field of item.fields)
                    if (!implementsTrait(field.type, trait))
                        this.report(`'${item.name}' cannot derive '${trait}': '${field.type.name}' does not implement it`, item.loc);
        for (const { item, element } of this.impls)
        {
            const type = this.type(item.type, item.module!);
            if (type.kind !== 'struct')
            {
                this.report(`an 'impl' for '${type.name}' is not supported`, item.loc);
                return;
            }
            element.type = type;
            let members = this.associated.get(type.item);
            if (!members)
                this.associated.set(type.item, members = new Map());
            for (const inner of item.items)
            {
                inner.self = type;
                const entry = { visibleIn: this.visibleIn(inner.visibility, inner.module!, inner.loc), loc: inner.loc };
                if (inner.statementKind === 'rust-fn')
                {
                    this.add<Constant | CrateFunction>(members, inner.name, { target: { kind: 'function', item: inner }, ...entry });
                    continue;
                }
                const constant: Constant = { kind: 'constant', item: inner, type: inner.type };
                this.constants.push(constant);
                this.add<Constant | CrateFunction>(members, inner.name, { target: constant, ...entry });
            }
        }
        for (const [item, path] of this.paths)
            item.symbol = item.statementKind === 'rust-fn' && !item.body ? item.name : mangledPath(this.crate, path, item.statementKind === 'rust-fn' && item.inline === 'hint');
    }

    /** can code of a module have values of a type? (another name, or a function, may give one it cannot name) */
    seesType(type: RustType, from: Module): boolean
    {
        return type.kind === 'tuple' ? type.elements.every(element => this.seesType(element, from))
            : type.kind !== 'struct' || !type.item.visibleIn || from.isIn(type.item.visibleIn);
    }

    private contains(item: StructItem, wanted: StructItem, seen: Set<StructItem>): boolean
    {
        const parts = (type: RustType): boolean => type.kind === 'tuple' ? type.elements.some(parts)
            : type.kind === 'struct' && (type.item === wanted || !seen.has(type.item) && this.contains(seen.add(type.item) && type.item, wanted, seen));
        return item.fields.some(field => parts(field.type));
    }

    /** a function or constant of a struct */
    member(type: StructType, name: string, from: Module, at: SourceSpan): Constant | CrateFunction | undefined
    {
        const entry = this.associated.get(type.item)?.get(name);
        if (entry && this.sees(from, entry))
            return entry.target;
        return void this.report(entry ? `'${name}' is private` : `'${type.name}' has no function or constant '${name}' that is supported`, at);
    }

    /** the struct the start of a path names (`A` in `A::new`) */
    structNamed(path: string[], from: Module, self: StructType | undefined): StructType | undefined
    {
        if (path.length === 1 && path[0] === 'Self')
            return self;
        const loc = undefined as unknown as SourceSpan;
        const target = this.find(path, from, module => module.types, loc, true);
        const type = target?.kind === 'alias' ? this.type(target.type, target.module) : target;
        return type?.kind === 'struct' ? type : undefined;
    }

    /** the position of a field, when it exists and can be used here */
    fieldOf(type: RustType, name: string, from: Module, at: SourceSpan | SourceSpan['start']): number | undefined
    {
        const index = type.kind === 'tuple' ? type.elements[Number(name)] ? Number(name) : -1
            : type.kind === 'struct' ? type.item.fields.findIndex(field => field.name === name) : -1;
        if (index < 0)
            return void this.report(`no field '${name}' on type '${type.name}'`, at);
        const visibleIn = type.kind === 'struct' ? type.item.fields[index]!.visibleIn : undefined;
        if (visibleIn && !from.isIn(visibleIn))
            return void this.report(`field '${name}' of '${type.name}' is private`, at);
        return index;
    }

    /** resolves the `use` declarations: one can need another, so until none gives a new name */
    import(): void
    {
        const waiting = this.uses.splice(0);
        for (let changed = true; changed;)
        {
            changed = false;
            for (const entry of waiting)
                if (!entry.done || entry.use.glob)
                    changed = this.importOne(entry) || changed;
        }
        for (const { use, module, done } of waiting)
            if (!done)
                this.report(`unresolved import '${use.path.join('::')}'`, use.loc);
            else if (!use.glob)
            {
                const scope = this.importScope(use, module);
                const name = use.path.at(-1)!;
                if (scope?.ambiguous.has(name) && (scope.types.get(name) ?? scope.values.get(name))?.glob)
                    this.report(`'${name}' is ambiguous`, use.loc);
                // (each `derive` would have to know which one it is)
                if (use.name === 'derive')
                    this.report("importing something as 'derive' is not supported", use.loc);
                this.checkReexport(use, module);
            }
    }

    private importOne(entry: { use: UseItem; module: Module; done?: boolean }): boolean
    {
        const { use, module } = entry;
        const scope = this.importScope(use, module);
        if (!scope || use.glob && scope === module && !use.empty)
            return false;
        if (use.empty)
        {
            entry.done = true;
            return false;
        }
        const visibleIn = this.visibleIn(use.visibility, module, use.loc);
        if (use.glob)
        {
            entry.done = true;
            let changed = false;
            const copy = <T>(from: Map<string, Entry<T>>, to: Map<string, Entry<T>>): void =>
            {
                for (const [name, found] of from)
                {
                    if (!this.sees(module, found))
                        continue;
                    const known = to.get(name);
                    if (scope.ambiguous.has(name) && !module.ambiguous.has(name) && (!known || known.glob))
                    {
                        module.ambiguous.add(name);
                        changed = true;
                    }
                    if (known?.imported)
                        this.shadows(name, known.target, found.target, use.loc);
                    if (known?.glob && known.target !== found.target)
                        module.ambiguous.add(name);
                    if (known)
                        continue;
                    to.set(name, { target: found.target, visibleIn: visibleIn ?? found.visibleIn, glob: true, loc: use.loc });
                    changed = true;
                }
            };
            copy(scope.types, module.types);
            copy(scope.values, module.values);
            return changed;
        }
        const name = use.path.at(-1)!;
        // (`use a::{self}` is the module only)
        const type = this.itself(use) ?? this.visible(scope.types, name, module);
        const value = use.moduleOnly ? undefined : this.visible(scope.values, name, module);
        if (!type && !value)
            return false;
        entry.done = true;
        if (use.name === '_')
            return true;
        if (type)
            this.add<Named>(module.types, use.name, { target: type, visibleIn, imported: true, loc: use.loc });
        if (value)
            this.add<Value>(module.values, use.name, { target: value, visibleIn, imported: true, loc: use.loc });
        return true;
    }

    /** `use a::b as c`, where the whole path is `self`, `super` or `crate` */
    private itself(use: UseItem): Module | undefined
    {
        const last = use.path.at(-1)!;
        return ['self', 'super', 'crate'].includes(last) ? this.walk(use.path, use.module ?? this.root) : undefined;
    }

    private visible<T>(names: Map<string, Entry<T>>, name: string, from: Module): T | undefined
    {
        const entry = names.get(name);
        return entry && this.sees(from, entry) ? entry.target : undefined;
    }

    /** a private item cannot be given to more than those who see it */
    private checkReexport(use: UseItem, module: Module): void
    {
        const scope = this.importScope(use, module);
        const wanted = this.visibleIn(use.visibility, module, use.loc);
        if (use.visibility && this.itself(use))
            this.report(`'${use.path.join('::')}' cannot be re-exported`, use.loc);
        const entries = scope ? [scope.types.get(use.path.at(-1)!), scope.values.get(use.path.at(-1)!)].filter(entry => entry !== undefined) : [];
        if (use.visibility && entries.length && entries.every(entry => entry.visibleIn && !(wanted && wanted.isIn(entry.visibleIn))))
            this.report(`'${use.name}' is private, and cannot be re-exported`, use.loc);
    }

    /** the module the last segment of an import is looked for in */
    private importScope(use: UseItem, module: Module): Module | undefined
    {
        const path = use.glob ? use.path : use.path.slice(0, -1);
        const first = path[0] ?? (use.glob ? undefined : use.path[0]);
        const relative = first === 'self' || first === 'super' || first === 'crate';
        if (use.global && this.edition >= 2018 || !relative && this.edition < 2018)
        {
            // from the root of the crate (2015), or the name of a crate (`::std`)
            if (this.edition >= 2018)
                return path[0] === 'std' ? this.walk(path.slice(1), this.std, module) : undefined;
            return this.walk(path, this.root, module);
        }
        if (relative)
            return path.length ? this.walk(path, module, module) : module.enclosing;
        if (!path.length)
        {
            const found = use.glob ? undefined : this.lexical(module, scope => scope.types.has(first!) || scope.values.has(first!));
            this.checkCrateName(found, first!, use.loc);
            return found;
        }
        const start = this.lexical(module, scope => scope.types.has(first!));
        this.checkCrateName(start, first!, use.loc);
        if (start)
            return this.walk(path, start, module);
        return first === 'std' ? this.walk(path.slice(1), this.std, module) : undefined;
    }

    /** a name `*` brings in cannot hide that of a crate */
    private checkCrateName(scope: Module | undefined, name: string, at: SourceSpan): void
    {
        if (['std', 'core', 'alloc'].includes(name) && scope?.types.get(name)?.glob)
            this.report(`'${name}' is ambiguous`, at);
    }

    /** the first scope around `module` that has a name: its blocks, then its own `mod` */
    private lexical(module: Module, has: (scope: Module) => boolean): Module | undefined
    {
        for (let scope = module; ; scope = scope.parent!)
        {
            if (has(scope))
                return scope;
            if (!scope.block)
                return undefined;
        }
    }

    private sees(from: Module, entry: Entry<unknown>): boolean
    {
        return !entry.visibleIn || from.isIn(entry.visibleIn);
    }

    /** follows a path of modules */
    private walk(path: string[], start: Module, from = start): Module | undefined
    {
        let module: Module | undefined = start;
        for (const [index, segment] of path.entries())
        {
            if (segment === 'crate' && !index)
                module = this.root;
            else if (segment === 'self' && !index)
                module = start.enclosing;
            else if (segment === 'super')
                module = (index ? module : start.enclosing)?.parent?.enclosing;
            else
            {
                const entry: Entry<Named> | undefined = module?.types.get(segment);
                module = entry && this.sees(from, entry) && entry.target.kind === 'module' ? entry.target : undefined;
            }
            if (!module)
                return undefined;
        }
        return module;
    }

    /** what a path names, or undefined after saying why not */
    private find<T>(path: string[], from: Module, pick: (module: Module) => Map<string, Entry<T>>, at: SourceSpan, quiet = false): T | undefined
    {
        const name = path.at(-1)!;
        const fail = (message: string): undefined => void (quiet || this.report(message, at));
        let scope: Module | undefined;
        if (path.length === 1)
            scope = this.lexical(from, module => pick(module).has(name));
        else
        {
            const global = path[0] === '';
            const modules = path.slice(global ? 1 : 0, -1);
            const first = modules[0];
            if (global)
                scope = this.edition < 2018 ? this.walk(modules, this.root, from) : first === 'std' ? this.walk(modules.slice(1), this.std, from) : undefined;
            else
            {
                const start = ['self', 'super', 'crate'].includes(first!) ? from : this.lexical(from, module => module.types.has(first!));
                scope = start ? this.walk(modules, start, from) : first === 'std' && this.edition >= 2018 ? this.walk(modules.slice(1), this.std, from) : undefined;
            }
        }
        const entry = scope && pick(scope).get(name);
        if (!entry)
            return fail(`cannot find '${path.join('::')}' in this scope`);
        if (scope!.ambiguous.has(name) && entry.glob)
            return fail(`'${name}' is ambiguous`);
        return this.sees(from, entry) ? entry.target : fail(`'${name}' is private`);
    }

    value(path: string[], from: Module, at: SourceSpan): Value | undefined
    {
        return this.find(path, from, module => module.values, at);
    }

    /** is there a constant, or another value a pattern can mean, of this name around here? */
    constantNamed(name: string, from: Module): boolean
    {
        const found = this.lexical(from, module => module.values.has(name))?.values.get(name)?.target;
        return found?.kind === 'constant' || found?.kind === 'static' || found?.kind === 'constructor';
    }

    /** the type a path names; an alias is what it stands for. `self`: what `Self` is */
    type(type: RustType, from: Module, self?: StructType, seen: Alias[] = []): RustType
    {
        if (type.kind === 'tuple')
        {
            const elements = type.elements.map(element => this.type(element, from, self, seen));
            if (elements.some(element => element.kind === 'never'))
                this.report("a tuple with a '!' is not supported", { offset: 0, line: 1, column: 0 } as SourceSpan['start']);
            return tupleType(elements);
        }
        if (type.kind !== 'path')
            return type;
        if (type.name === 'Self' && self)
            return self;
        const primitive = type.path.length === 1 ? namedTypes.get(type.name) : undefined;
        if (primitive && !this.lexical(from, module => module.types.has(type.name)))
            return primitive;
        const found = this.find(type.path, from, module => module.types, type.loc);
        if (found?.kind === 'struct')
            return found;
        if (found?.kind === 'module')
            this.report(`expected a type, found the module '${type.name}'`, type.loc);
        if (found?.kind !== 'alias')
            return unitType;
        if (seen.includes(found))
        {
            this.report(`cycle in the type alias '${type.name}'`, type.loc);
            return unitType;
        }
        const at = type.loc;
        const meant = this.type(found.type, found.module, undefined, [...seen, found]);
        if (!seen.length && !this.seesType(meant, from))
            this.report(`the type '${meant.name}' is private`, at);
        return meant;
    }

    /** `i32::MAX`: a constant of a type */
    typeConstant(path: string[], from: Module): { type: RustType; value: bigint } | undefined
    {
        if (path.length !== 2)
            return undefined;
        const [name, constant] = path as [string, string];
        const isPrimitive = namedTypes.has(name);
        const entry = this.lexical(from, module => module.types.has(name))?.types.get(name);
        if (entry ? entry.target.kind !== 'alias' : !isPrimitive)
            return undefined;
        const type = this.type({ kind: 'path', name, path: [name], loc: undefined as unknown as SourceSpan }, from);
        if (type.kind !== 'int')
            return undefined;
        const { bits, signed } = type;
        if (constant === 'BITS')
            return { type: namedTypes.get('u32')!, value: BigInt(bits) };
        const size = BigInt(bits - (signed ? 1 : 0));
        return constant === 'MAX' ? { type, value: (1n << size) - 1n } : constant === 'MIN' ? { type, value: signed ? -(1n << size) : 0n } : undefined;
    }
}
