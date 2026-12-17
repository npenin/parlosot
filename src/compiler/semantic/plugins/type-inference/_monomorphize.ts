import { ConstantExpression, ParameterExpression } from '../../../../parser/expressions/index.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';
import { isNativeElementType, typedArrayOf, type Type } from './_types.js';
/**
 * Monomorphization of generic native classes, and of the generic functions / methods that cannot be erased.
 *
 * `native class Box<T>` used as `Box<number>` / `new Box<string>(..)` is cloned once per distinct list of type
 * arguments (`Box$number`, `Box$string`), with every `T` replaced by the argument, and the use sites are renamed.
 * The clone is an ordinary non-generic native class, so `this.v.toString()` on a `T` works, fields get their real layout, etc.
 *
 * A generic function, or a generic method of a native class, is a template too when erasing its type parameters
 * would break it: a parameter is a callback over them (`f: () => T` returns a raw pointer, not a boxed value), or it
 * names a generic native class of them (`new Box<R>(..)`). It is cloned per list of type arguments at its call sites,
 * during inference, where inferred arguments are known (see `_generic-calls.ts`). A method becomes a free function
 * whose first parameter is `this` (static dispatch: an overridden method is left alone).
 *
 * An exported generic class written `native class` is instantiated by the modules that import it too: see
 * `_templates.ts`. Its clones are written in each module that uses them and merged by the linker, so they are
 * told apart by the names of their type arguments only.
 *
 * Runs on the AST of one module before inference. Limits: template functions must be declared in the same module
 * and not exported, and so must a class that is not generic for its template methods; a template function / method
 * needs a written return type; a generic function used as a value is left erased. Class type arguments must be
 * concrete and, for `new Box(5)` with no explicit arguments, the erased template is used (kept when it is not fully
 * specialized), except for exported classes and classes with template methods.
 */

import { relative, dirname } from 'node:path';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { hiddenConstructorArgumentsOf } from '../../../runtime-classes.js';
import { declaredName, dependenciesOf, listedExports, templatesOf, type ClassTemplate, type ImportSpecifierNode, type Instantiation, type TemplateHost } from './_templates.js';
import { formatType } from './_type-match.js';

export type Node = Record<string, unknown>;

export const isObject = (value: unknown): value is Node => typeof value === 'object' && value !== null;
/** type nodes that are shared leaves: never cloned, never visited */
const keepsErased = (name: string): boolean => hiddenConstructorArgumentsOf(name) !== undefined;
/** value types have a representation of their own (C#: one copy each); everything else is a reference, held as a slot */
const VALUE_TYPE = /^(number|boolean|bigint|[iuf](8|16|32|64))$/;
const LEAF_KINDS = new Set(['class', 'primitive', 'native']);
const SKIPPED_KEYS = new Set(['loc', 'parent', 'overloads']);
/** past this many clones of one template, it is taken to instantiate itself forever (`f<T>` calling `f<Box<T>>`) */
const MAX_CLONES = 64;

function classDeclarationOf(statement: unknown): Node | undefined
{
    if (!isObject(statement))
        return undefined;
    const declaration = statement.statementKind === 'export-declaration' && isObject(statement.declaration) ? statement.declaration : statement;
    return declaration.statementKind === 'class-declaration' ? declaration : undefined;
}

/** names of every type parameter declared anywhere in the module (an argument naming one is not concrete) */
function declaredTypeParams(root: unknown): Set<string>
{
    const names = new Set<string>();
    const seen = new Set<object>();
    const visit = (value: unknown): void =>
    {
        if (!isObject(value) || seen.has(value) || LEAF_KINDS.has(value.kind as string))
            return;
        seen.add(value);
        for (const key of ['types', 'generic'])
            if (Array.isArray(value[key]))
                for (const param of value[key] as Node[])
                    if (isObject(param) && typeof param.name === 'string')
                        names.add(param.name);
        for (const [key, child] of Object.entries(value))
            if (!SKIPPED_KEYS.has(key))
                visit(child);
    };
    visit(root);
    return names;
}

/** a stable textual key for a concrete type argument, or undefined when it cannot be written down (or is not concrete) */
function typeKey(type: unknown, params: Set<string>): string | undefined
{
    if (!isObject(type))
        return undefined;
    switch (type.kind)
    {
        case 'primitive':
        case 'class':
            return typeof type.name === 'string' ? type.name : undefined;
        case 'native':
            return isObject(type.native) && typeof type.native.kind === 'string' ? type.native.kind : undefined;
        case 'typeRef':
        {
            if (typeof type.name !== 'string' || type.base || params.has(type.name) || /\$(box|obj)$/.test(type.name))
                return undefined;
            // (`T['kind']`, `keyof T` and such are not names a clone can be called after)
            if (!/^[\w$.]+$/.test(type.name))
                return undefined;
            const args = (type.typeArgs as unknown[] | undefined) ?? [];
            const keys = args.map(arg => typeKey(arg, params));
            return keys.some(key => key === undefined) ? undefined : keys.length ? `${type.name}$${keys.join('$')}` : type.name;
        }
        default:
            return undefined;
    }
}

/** deep clone of a template, replacing the type parameters in `bindings` */
export function cloneWith(value: unknown, bindings: Map<string, unknown>, memo = new Map<object, unknown>(), nativeArrays = false): unknown
{
    if (!isObject(value))
        return value;
    if (Array.isArray(value))
        return value.map(item => cloneWith(item, bindings, memo, nativeArrays));
    if (LEAF_KINDS.has(value.kind as string))
        return value;
    if (memo.has(value))
        return memo.get(value);
    if ((value.kind === 'typeRef' || value.kind === 'typeParam') && typeof value.name === 'string' && !value.base && bindings.has(value.name))
        return bindings.get(value.name);
    // the types a template already holds keep their members in maps: an object made from the prototype alone is not one
    if (value instanceof Map)
    {
        const map = new Map<unknown, unknown>();
        memo.set(value, map);
        (value as unknown as Map<unknown, unknown>).forEach((child, key) => map.set(key, cloneWith(child, bindings, memo, nativeArrays)));
        return map;
    }
    // keep the prototype: expression nodes are class instances whose `type` is a getter
    const copy: Node = Object.create(Object.getPrototypeOf(value));
    memo.set(value, copy);
    for (const [key, child] of Object.entries(value))
        copy[key] = SKIPPED_KEYS.has(key) ? child : cloneWith(child, bindings, memo, nativeArrays);
    // `T[]` with a native `T` is what `i32[]` is where it is written: a `TypedArray`
    if (nativeArrays && copy.kind === 'typeRef' && typeof copy.name === 'string' && copy.name.endsWith('[]'))
    {
        const element = (copy.typeArgs as Type<any>[] | undefined)?.[0];
        if (element && isNativeElementType(element as never))
            return typedArrayOf(element);
    }
    return copy;
}

/** calls `found` on every node under `root` until it returns true */
export function some(root: unknown, found: (node: Node) => boolean): boolean
{
    const seen = new Set<object>();
    const visit = (value: unknown): boolean =>
    {
        if (!isObject(value) || seen.has(value) || LEAF_KINDS.has(value.kind as string))
            return false;
        seen.add(value);
        if (!Array.isArray(value) && found(value))
            return true;
        return Object.entries(value).some(([key, child]) => !SKIPPED_KEYS.has(key) && visit(child));
    };
    return visit(root);
}

function namesAny(root: unknown, names: Set<string>): boolean
{
    return some(root, node => (node.kind === 'typeRef' || node.kind === 'typeParam') && names.has(node.name as string));
}

/** whether erasing the type parameters of this generic function / method would break it (see the file comment) */
export function needsMonomorphization(declaration: Node, classTemplates: { has(name: string): boolean }): boolean
{
    const generic = declaration.generic as { name: string }[] | undefined;
    if (!generic?.length || !declaration.returnType || !declaration.body)
        return false;
    const names = new Set(generic.map(param => param.name));
    const parameters = (declaration.parameters ?? []) as Node[];
    if (parameters.some(parameter => some(parameter.declaredType, node => node.kind === 'function' && namesAny(node, names))))
        return true;
    return some([parameters, declaration.returnType, declaration.body], node =>
    {
        // `Box<R>` as a type, `new Box<R>(..)`
        const base = node.base as Node | undefined;
        const method = node.method as Node | undefined;
        const name = node.kind === 'typeRef' ? base?.name : method?.name;
        return typeof name === 'string' && classTemplates.has(name) && namesAny(node.typeArgs, names);
    });
}

function functionDeclarationOf(statement: unknown): Node | undefined
{
    if (!isObject(statement))
        return undefined;
    // a plain `function f() {}` statement is parsed as an expression statement holding the declaration
    const declaration = statement.statementKind === 'expression' && isObject(statement.expression) ? statement.expression : statement;
    return declaration.type === 'function-declaration' && typeof declaration.name === 'string' ? declaration : undefined;
}

/** whether `name` is used otherwise than as the callee of a call (a function value cannot be specialized) */
function usedAsValue(root: unknown, name: string): boolean
{
    const callees = new Set<unknown>();
    some(root, node =>
    {
        if (!node.source && isObject(node.method) && 'arguments' in node)
            callees.add(node.method);
        return false;
    });
    return some(root, node => node.type === ExpressionType.ParameterExpression && node.name === name && !callees.has(node));
}

/** whether something under `root` still names `name`: as a type, a value or after `new` */
function usesName(root: unknown, name: string): boolean
{
    return some(root, node => (node.kind === 'typeRef' || node.type === ExpressionType.ParameterExpression) && node.name === name);
}

export interface MethodTemplate
{
    node: Node;
    isStatic: boolean;
}

export class Monomorphizer
{
    /** untouched copies of the generic native classes of the module, and of the imported ones it can instantiate */
    readonly classTemplates = new Map<string, Node>();
    readonly functionTemplates = new Map<string, Node>();
    /** template methods by the name of the class that declares them (removed from its declaration) */
    readonly methodTemplates = new Map<string, Map<string, MethodTemplate>>();
    /** specialized class -> the template and the type arguments it was made from */
    readonly classes = new Map<string, { template: string; typeArgs: unknown[]; node: Node }>();
    /** specialized function -> its signature (`undefined` until registered) */
    readonly functions = new Map<string, Node>();
    /** classes made during inference, still to be inferred */
    readonly pendingClasses: Node[] = [];
    /** imports the clones of imported templates need, added during inference and still to be inferred */
    readonly pendingImports: Node[] = [];
    private readonly linked: { source: string; specifier: ImportSpecifierNode }[] = [];
    /** templates that cannot be instantiated here, to report */
    readonly errors: string[] = [];

    private params = new Set<string>();
    private readonly unkeyable = new Map<string, number>();
    private readonly cloneCounts = new Map<string, number>();
    private prepassDone = false;
    /** where the clones of each class template go: classes are emitted before their uses */
    private readonly classAnchors = new Map<string, unknown>();
    private readonly lateClasses: { template: string; node: Node }[] = [];
    private readonly lateFunctions: Node[] = [];
    /** the templates in use, and where each comes from */
    private readonly adopted = new Map<string, ClassTemplate>();
    /** local name of an imported template -> its declared name */
    private readonly aliases = new Map<string, string>();
    /** the local names of `slice` from `std:unsafe` */
    private readonly sliceNames = new Set<string>();
    /** imported names for a template applied to its arguments (`Uint8Array` for `TypedArray<u8>`): written as the copy they name */
    private readonly instantiations = new Map<string, Instantiation>();
    private path = '';
    private program: { statements?: unknown[] } = {};
    private host: TemplateHost | undefined;

    /** runs once per program: the templates are taken out of it, and the explicit uses of class templates specialized */
    prepare(program: { statements?: unknown[] }, path: string, host: TemplateHost | undefined): void
    {
        const statements = program.statements;
        if (this.prepassDone || !statements)
            return;
        this.path = path;
        this.program = program;
        this.host = host;
        const own = templatesOf(program, path, host);
        this.params = declaredTypeParams(program);
        this.errors.push(...own.errors);

        for (const template of own.classes.values())
            this.adopt(template);
        for (const [local, template] of own.imported)
            this.adopt(template, local);
        // `slice` of `std:unsafe`, under its local names: its calls are rewritten (`sliceCall`); the import binds nothing at run time
        for (const statement of statements as Node[])
            if (statement.statementKind === 'import-declaration' && statement.from === 'std:unsafe')
            {
                for (const specifier of statement.imports as ImportSpecifierNode[])
                    if (specifier.name === 'slice')
                        this.sliceNames.add(specifier.alias ?? specifier.name);
                statement.imports = (statement.imports as ImportSpecifierNode[]).map(specifier => ({ ...specifier, typeOnly: true }));
            }
        for (const [local, instantiation] of own.importedInstantiations)
        {
            this.adopt(instantiation.template);
            this.instantiations.set(local, instantiation);
        }
        // an imported template is not a value of its module: only its clones are (a copy: the module is still linked); nor is a name for one of its clones
        for (const statement of statements as Node[])
            if (statement.statementKind === 'import-declaration')
                statement.imports = (statement.imports as ImportSpecifierNode[]).map(specifier => own.imported.has(specifier.alias ?? specifier.name) || own.importedInstantiations.has(specifier.alias ?? specifier.name) ? { ...specifier, typeOnly: true } : specifier);
        for (const [name, methods] of own.methods)
        {
            const declaration = statements.map(classDeclarationOf).find(candidate => candidate?.name === name)!;
            declaration.methods = (declaration.methods as Node[]).filter(method => !methods.has(method.name as string));
            if (!own.classes.has(name))
                this.methodTemplates.set(name, methods);
        }

        const exported = listedExports(statements);
        for (const statement of [...statements])
        {
            const declaration = functionDeclarationOf(statement);
            const name = declaration?.name as string;
            if (!declaration || declaration.exported || exported.has(name) || !needsMonomorphization(declaration, this)
                || statements.filter(other => functionDeclarationOf(other)?.name === name).length > 1 || usedAsValue(statements, name))
                continue;
            this.functionTemplates.set(name, declaration);
            statements.splice(statements.indexOf(statement), 1);
        }

        const templates = new Map<string, unknown>();
        for (const name of own.classes.keys())
            templates.set(name, statements.find(statement => classDeclarationOf(statement)?.name === name));

        const others = statements.filter(statement => ![...templates.values()].includes(statement));
        this.rewrite(others);
        const specialized: Node[] = [];
        while (this.pendingClasses.length)
        {
            const clone = this.pendingClasses.shift()!;
            this.rewrite(clone);
            specialized.push(clone);
        }

        const clonesOf = (name: string): Node[] => specialized.filter(clone => this.classes.get(clone.name as string)!.template === name);
        for (const [name, statement] of templates)
        {
            const index = statements.indexOf(statement);
            const clones = clonesOf(name);
            // the erased template goes away: its generic members may not compile without a concrete `T`. An exported
            // one is instantiated by its importers, so it is only kept for a use of it left here
            if (clones.length || own.classes.get(name)!.shared && !usesName(statements.filter(other => other !== statement), name))
            {
                const before = statements[index - 1];
                // a runtime collection also stays as it is: `new Set()` where nothing says what it holds is built erased
                statements.splice(index, 1, ...(keepsErased(name) ? [statement as Node] : []), ...clones);
                this.classAnchors.set(name, clones.at(-1) ?? before);
            }
            else
                this.classAnchors.set(name, statement);
        }
        // the clones of imported templates, and what they import, go first
        const imports = this.pendingImports.splice(0);
        const foreign = [...this.adopted.keys()].filter(name => !templates.has(name));
        const clones = foreign.flatMap(clonesOf);
        statements.unshift(...imports, ...clones);
        for (const name of foreign)
            this.classAnchors.set(name, clonesOf(name).at(-1) ?? clones.at(-1) ?? imports.at(-1));
        this.prepassDone = true;
    }

    /** makes a template (declared here or elsewhere) known under `local` */
    adopt(template: ClassTemplate, localName?: string): void
    {
        const name = template.name;
        const local = localName ?? name;
        if (local !== name)
            this.aliases.set(local, name);
        if (this.adopted.has(name))
            return;
        this.adopted.set(name, template);
        this.classTemplates.set(name, template.node);
        if (template.methods.size)
            this.methodTemplates.set(name, template.methods);
        for (const param of declaredTypeParams([template.node, ...[...template.methods.values()].map(method => method.node)]))
            this.params.add(param);
        if (template.module.program !== this.program)
            this.importDependencies(template);
    }

    private importDependencies(template: ClassTemplate): void
    {
        const { templates, imports, unreachable } = dependenciesOf(template);
        for (const { local, template: other } of templates)
            this.adopt(other, local);
        for (const name of unreachable)
            this.errors.push(`The generic class '${template.name}' is instantiated by the modules that use it: its module must export '${name}'`);
        const statements = (this.program.statements ?? []) as Node[];
        for (const { from, specifier } of imports)
        {
            const local = specifier.alias ?? specifier.name;
            // a specifier is written from the module of the template: a file is written again from here
            let source = from;
            if (from === template.module.path || from.startsWith('.'))
            {
                const target = from === template.module.path ? from : template.module.host?.load(template.module.path, from)?.path ?? from;
                // (written as the runtime's modules write theirs, `./name.js`: it resolves from a `.ts` module too)
                const path = relative(dirname(this.path), target).replace(/\.(tsn|ts|js)$/, '.js');
                source = path.startsWith('.') ? path : `./${path}`;
            }
            const bound = [...statements, ...this.pendingImports].find(statement => statement.statementKind === 'import-declaration'
                && (statement.imports as ImportSpecifierNode[]).some(other => (other.alias ?? other.name) === local));
            if (bound)
                continue;
            const own = statements.find(statement => declaredName(statement) === local);
            if (own)
            {
                // (a C function the module declares itself, `native function free(..);`, is the one the template imports: one C symbol)
                const declaration = (isObject(own.expression) ? own.expression : own) as Node;
                if (from === 'std:libc' && local === specifier.name && declaration.isExternalDeclaration)
                    continue;
                this.errors.push(`The generic class '${template.name}' uses '${local}' of its module, which this module declares too`);
                continue;
            }
            // (marked: not an import of the program's own, which other phases read as "another of its modules")
            this.pendingImports.push({ statementKind: 'import-declaration', from: source, imports: [{ ...specifier }], loc: template.node.loc, compilerAdded: true });
            this.host?.link(source, specifier);
            this.linked.push({ source, specifier });
        }
    }

    /** the imports the templates needed, bound again: a module of an import cycle is inferred once more, with new scopes */
    relink(host: TemplateHost | undefined): void
    {
        for (const { source, specifier } of this.linked)
            host?.link(source, specifier);
    }

    /** an import added during inference joins the program */
    imported(declaration: Node): void
    {
        this.program.statements!.unshift(declaration);
    }

    /** the declared name of the class template `name` refers to here */
    templateName(name: string): string
    {
        return this.aliases.get(name) ?? name;
    }

    /** `has` for `needsMonomorphization` */
    has(name: string): boolean
    {
        return this.classTemplates.has(this.templateName(name));
    }

    /**
     * `new Box(x)` has to be specialized when `Box` has template methods (those need the type arguments), or is
     * exported (there may be no erased `Box` to use)
     */
    hasInstanceTemplates(name: string): boolean
    {
        const template = this.templateName(name);
        if (this.adopted.get(template)?.shared)
            return true;
        const methods = this.methodTemplates.get(template);
        if (!this.classTemplates.has(template) || !methods)
            return false;
        for (const method of methods.values())
            if (!method.isStatic)
                return true;
        return false;
    }

    /** a stable textual key for a type argument, also for the ones that cannot be written as a name (unions, ..) */
    keyOf(type: unknown): string
    {
        const key = typeKey(type, this.params);
        if (key !== undefined)
            return key.replace(/[^A-Za-z0-9_$]/g, '_');
        const text = formatType(type as never);
        if (!this.unkeyable.has(text))
            this.unkeyable.set(text, this.unkeyable.size);
        return `t${this.unkeyable.get(text)}`;
    }

    /** the name of the clone of a template for `keys` */
    mangle(template: string, keys: string[]): string
    {
        return `${template}$${keys.join('$')}`;
    }

    /** throws on runaway instantiation */
    private countClone(template: string): void
    {
        const count = (this.cloneCounts.get(template) ?? 0) + 1;
        if (count > MAX_CLONES)
            throw new Error(`Too many instantiations of '${template}': does it instantiate itself with ever larger type arguments?`);
        this.cloneCounts.set(template, count);
    }

    specializeClass(name: string, typeArgs: unknown[]): string | undefined
    {
        const template = this.classTemplates.get(name)!;
        const declared = template.types as { name: string }[];
        if (typeArgs.length !== declared.length)
            return undefined;
        const keys = typeArgs.map(arg => typeKey(arg, this.params));
        if (keys.some(key => key === undefined))
            return undefined;
        // A class that is told at run time what its slots hold (`hiddenConstructorArgumentsOf`) has one copy for every
        // reference type, the erased class: the call sites box and unbox (generics design, JSVALUE_REFACTOR_PLAN.md)
        if (hiddenConstructorArgumentsOf(name) && keys.some(key => !VALUE_TYPE.test(key as string)))
            return undefined;
        const mangled = this.mangle(name, keys as string[]);
        if (!this.classes.has(mangled))
        {
            this.countClone(name);
            const bindings = new Map<string, unknown>(declared.map((param, index) => [param.name, typeArgs[index]] as const));
            // (the runtime's classes hold their own `T[]` in slots)
            const clone = cloneWith(template, bindings, undefined, !isRuntimeSource(this.adopted.get(name)!.module.path)) as Node;
            clone.name = mangled;
            clone.types = undefined;
            const origin = this.adopted.get(name)!;
            // a copy of a runtime class (native code) keeps the runtime's representations wherever it is made: every module emits its own
            // copy of the same symbol, so an optional `number` must be what the runtime's copy has (a raw `double`), not a boxed value
            if (isRuntimeSource(origin.module.path))
                markRuntimeScalars(clone, typeArgs);
            // other modules can make the same clone, and call its template methods on a value they are given
            if (origin.shared)
                Object.assign(clone, { sharedLinkage: true, monomorphicOrigin: { template: origin, typeArgs } });
            this.classes.set(mangled, { template: name, typeArgs, node: clone });
            this.pendingClasses.push(clone);
            if (this.prepassDone)
                this.lateClasses.push({ template: name, node: clone });
        }
        return mangled;
    }

    /** the clone of a function / method template for `bindings`, not yet inferred; `undefined` when it already exists */
    specializeFunction(mangled: string, template: string, declaration: Node, bindings: Map<string, unknown>): Node | undefined
    {
        if (this.functions.has(mangled))
            return undefined;
        this.countClone(template);
        const owner = this.adopted.get(template.split('.')[0]!);
        const clone = cloneWith(declaration, bindings, undefined, !(owner && isRuntimeSource(owner.module.path))) as Node;
        clone.name = mangled;
        clone.generic = undefined;
        clone.exported = false;
        clone.static = false;
        clone.genericOwnerIsClass = false;
        this.functions.set(mangled, clone);
        this.rewrite(clone);
        this.lateFunctions.push(clone);
        return clone;
    }

    /** puts what inference made into the program, for the later phases */
    commit(program: { statements?: unknown[] }): void
    {
        const statements = program.statements;
        if (!statements)
            return;
        for (const { template, node } of this.lateClasses.splice(0))
        {
            const anchor = this.classAnchors.get(template);
            // (no anchor: at the start)
            statements.splice(statements.indexOf(anchor) + 1, 0, node);
            this.classAnchors.set(template, node);
        }
        statements.push(...this.lateFunctions.splice(0));
    }

    /** rewrites the uses of class templates inside `root` */
    /** `slice(View, pointer, length)` of `std:unsafe`, written as a call of the view class's static method */
    private sliceCall(call: Node): void
    {
        const [view, pointer, length] = call.arguments as Node[];
        let name = (view as { name?: unknown }).name;
        const instantiation = typeof name === 'string' ? this.instantiations.get(name) : undefined;
        if (instantiation)
            name = this.specializeClass(instantiation.template.name, instantiation.typeArgs);
        if (typeof name !== 'string')
            return;
        const loc = (call as { loc?: unknown }).loc;
        const written = call as unknown as { source: unknown, method: unknown, arguments: unknown[] };
        written.source = Object.assign(new ParameterExpression(name), { loc });
        written.method = Object.assign(new ConstantExpression('overPointer'), { loc });
        written.arguments = [pointer, length];
    }

    rewrite(root: unknown): void
    {
        // a call expression is a `new` when an instantiate expression holds it
        const instantiations = new WeakSet<object>();
        some(root, node =>
        {
            if (isObject(node.callExpression))
                instantiations.add(node.callExpression);
            return false;
        });

        const seen = new Set<object>();
        const visit = (value: unknown): void =>
        {
            if (!isObject(value) || seen.has(value) || LEAF_KINDS.has(value.kind as string))
                return;
            seen.add(value);
            if (Array.isArray(value))
            {
                value.forEach(visit);
                return;
            }
            // arguments first: `Box<Box<number>>` needs the inner one renamed before it can be written down
            for (const [key, child] of Object.entries(value))
                if (!SKIPPED_KEYS.has(key))
                    visit(child);
            // `Uint8Array` (imported, `const Uint8Array = TypedArray<u8>`) as a type: the copy it names
            if (value.kind === 'typeRef' && !value.base && typeof value.name === 'string' && this.instantiations.has(value.name) && !(Array.isArray(value.typeArgs) && value.typeArgs.length))
            {
                const instantiation = this.instantiations.get(value.name)!;
                const mangled = this.specializeClass(instantiation.template.name, instantiation.typeArgs);
                if (mangled)
                {
                    value.name = mangled;
                    value.typeArgs = [];
                    return;
                }
            }
            // `Box<number>` as a type
            const base = value.base as Node | undefined;
            if (value.kind === 'typeRef' && isObject(base) && (base.kind === 'typeRef' || base.kind === 'class') && typeof base.name === 'string' && this.has(base.name) && Array.isArray(value.typeArgs) && value.typeArgs.length)
            {
                const mangled = this.specializeClass(this.templateName(base.name), value.typeArgs);
                if (mangled)
                {
                    value.base = undefined;
                    value.typeParams = undefined;
                    value.name = mangled;
                    value.typeArgs = [];
                    return;
                }
            }
            // `Box<number>` as a value (an instantiation expression: the name carries the arguments)
            if (value.type === 'param' && typeof value.name === 'string' && this.has(value.name) && Array.isArray(value.typeArgs) && value.typeArgs.length)
            {
                const mangled = this.specializeClass(this.templateName(value.name), value.typeArgs);
                if (mangled)
                {
                    value.name = mangled;
                    value.typeArgs = undefined;
                    return;
                }
            }
            // `new Box<number>(..)`
            const method = value.method as Node | undefined;
            // `slice(Int32Array, pointer, length)`: the view `Int32Array.overPointer(pointer, length)`
            if (!value.source && isObject(method) && typeof method.name === 'string' && this.sliceNames.has(method.name) && Array.isArray(value.arguments) && value.arguments.length === 3)
                this.sliceCall(value);
            // `new Uint8Array(n)` with an imported name for a copy: that copy
            if (!value.source && isObject(method) && typeof method.name === 'string' && this.instantiations.has(method.name) && 'arguments' in value && instantiations.has(value))
            {
                const instantiation = this.instantiations.get(method.name)!;
                const mangled = this.specializeClass(instantiation.template.name, instantiation.typeArgs);
                if (mangled)
                    method.name = mangled;
            }
            // (`!`: a `null` source reads as `undefined` in the natively built compiler)
            if (!value.source && isObject(method) && typeof method.name === 'string' && this.has(method.name) && Array.isArray(value.typeArgs) && value.typeArgs.length
                && 'arguments' in value && instantiations.has(value))
            {
                const mangled = this.specializeClass(this.templateName(method.name), value.typeArgs);
                if (mangled)
                {
                    method.name = mangled;
                    value.typeArgs = undefined;
                }
            }
        };
        visit(root);
    }
}

/**
 * marks the `number` and `boolean` types written in a copy of a runtime class (not those of its type arguments): optional ones stay raw
 * (`inferred-type.ts`). Each is replaced by a marked copy: a leaf type is shared (with the template, other copies, the built-in types).
 */
function markRuntimeScalars(root: unknown, typeArgs: unknown[]): void
{
    const isScalar = (value: unknown): boolean => isObject(value) && (value.kind === 'primitive' || value.kind === 'typeRef' && !value.base)
        && (value.name === 'number' || value.name === 'boolean');
    // (the type arguments are the program's own types, held by the copy as they are: they keep the program's representation)
    const program = new Set<object>();
    const collect = (value: unknown): void =>
    {
        if (!isObject(value) || program.has(value))
            return;
        program.add(value);
        for (const child of Object.values(value))
            collect(child);
    };
    collect(typeArgs);
    const seen = new Set<object>();
    const visit = (value: unknown): void =>
    {
        if (!isObject(value) || seen.has(value) || program.has(value))
            return;
        seen.add(value);
        const container = value as Record<string, unknown>;
        for (const key of Object.keys(container))
        {
            if (key === 'loc')
                continue;
            const child = container[key];
            if (isScalar(child) && !program.has(child as object))
                container[key] = { ...(child as object), runtimeScalar: true };
            else
                visit(child);
        }
    };
    visit(root);
}

/** one per module program: a module inferred again (an import cycle) finds its templates already taken out */
const monomorphizers = new WeakMap<object, Monomorphizer>();

export function monomorphizerOf(program: object | undefined): Monomorphizer | undefined
{
    return program ? monomorphizers.get(program) : undefined;
}

export function monomorphizeNativeGenerics(program: { statements?: unknown[] }, path: string, host: TemplateHost | undefined): Monomorphizer
{
    let monomorphizer = monomorphizers.get(program);
    if (!monomorphizer)
        monomorphizers.set(program, monomorphizer = new Monomorphizer());
    else
        monomorphizer.relink(host);
    monomorphizer.prepare(program, path, host);
    return monomorphizer;
}
