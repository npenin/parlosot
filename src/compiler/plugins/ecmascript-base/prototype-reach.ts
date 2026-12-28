import { ExpressionType } from '../../../parser/expressions/expression-type.js';
import type { Program } from '../../../parser/statements/index.js';

/** the fields of the nodes this file looks at */
interface Node
{
    readonly type?: unknown;
    readonly kind?: unknown;
    readonly statementKind?: unknown;
    readonly loopType?: unknown;
    readonly variableDeclarationGroup?: unknown;
    readonly exported?: unknown;
    readonly name?: unknown;
    readonly value?: unknown;
    readonly operator?: unknown;
    readonly condition?: unknown;
    readonly expression?: unknown;
    readonly initializer?: unknown;
    readonly statements?: unknown;
    readonly left?: unknown;
    readonly right?: unknown;
    readonly source?: unknown;
    readonly member?: unknown;
    readonly method?: unknown;
    readonly arguments?: unknown;
}

const owner = 'Object';
const reader = 'getPrototypeOf';
/** the functions of `Object` that give nothing of the prototype they are given that can change it (another prototype is a call of its own) */
const harmless = ['getOwnPropertyNames', reader];

/**
 * Whether a module may hold on to a prototype it asks for with `Object.getPrototypeOf(x)`, and so change the prototype of a built-in. Every call counts,
 * but one that is the argument of `Object.create`, which makes an object of its own, and one whose result only goes to a variable that is only used as a
 * condition or as an argument of `Object.getOwnPropertyNames` / `Object.getPrototypeOf` (a walk up the chain that reads names). A member of that name read
 * from something else than `Object` does not count: it is no call, and what `Object` gives through another name knows no prototype of a built-in
 * (`prototypeOf` in intrinsic-constructors.tsn).
 */
export function mayHoldPrototype(program: Program, isBuiltin: (name: string) => boolean): boolean
{
    const seen = new Set<object>();
    const safe = isBuiltin(owner) && !isHidden(program.statements, owner, new Set<object>());
    /** `blocks`: the blocks around the value, the innermost last */
    const holds = (value: unknown, blocks: Node[]): boolean =>
    {
        if (typeof value !== 'object' || value === null || seen.has(value))
            return false;
        seen.add(value);
        if (Array.isArray(value))
        {
            const items: any = value;
            for (let i = 0; i < items.length; i++)
                if (holds(items[i], blocks))
                    return true;
            return false;
        }
        if (value instanceof Map || value instanceof Set || value instanceof RegExp)
            return false;
        const node = value as Node;
        if (safe)
        {
            const stored = storedCall(node);
            if (stored && onlyWalked(stored.name, blocks))
                return holds((stored.call as Node).arguments, blocks);
        }
        if (isCallOf(node, 'create'))
        {
            const given = node.arguments as unknown[];
            for (let i = 0; i < given.length; i++)
            {
                const argument: unknown = given[i];
                if (holds(isCallOf(argument, reader) ? (argument as Node).arguments : argument, blocks))
                    return true;
            }
            return holds(node.source, blocks);
        }
        if (isCallOf(node, reader))
            return true;
        if (node.type === ExpressionType.MemberExpression && (node.member as Node | undefined)?.value === reader && isName(node.source, owner))
            return true;
        const inner = node.statementKind === 'block' && !node.variableDeclarationGroup ? [...blocks, node] : blocks;
        for (const [, child] of Object.entries(value))
            if (holds(child, inner))
                return true;
        return false;
    };
    return holds(program.statements, []);
}

function isName(value: unknown, name: string): boolean
{
    const node = value as Node | undefined;
    return node?.type === ExpressionType.ParameterExpression && node.name === name;
}

function isCallOf(value: unknown, name: string): boolean
{
    const node = value as Node | undefined;
    return node?.type === ExpressionType.CallExpression && (node.method as Node | undefined)?.value === name && Array.isArray(node.arguments);
}

function isOwnCall(value: unknown, name: string): boolean
{
    return isCallOf(value, name) && isName((value as Node).source, owner);
}

/** `let v = Object.getPrototypeOf(x)` or the statement `v = Object.getPrototypeOf(x)` */
function storedCall(node: Node): { name: string; call: unknown } | undefined
{
    if (node.statementKind === 'variable-declaration' && typeof node.name === 'string' && isOwnCall(node.initializer, reader))
        return { name: node.name, call: node.initializer };
    const name = assignedName(node);
    const call = name === undefined ? undefined : (node.expression as Node).right;
    return name !== undefined && isOwnCall(call, reader) ? { name, call } : undefined;
}

/** the variable a statement `v = ..` writes: what the assignment itself gives goes nowhere */
function assignedName(node: Node): string | undefined
{
    const written = node.statementKind === 'expression' ? node.expression as Node | undefined : undefined;
    const target = written?.operator === '=' ? written.left as Node | undefined : undefined;
    return target?.type === ExpressionType.ParameterExpression && typeof target.name === 'string' ? target.name : undefined;
}

/** whether the variable `name` belongs to one of `blocks`, and every use of it there is harmless. (A variable of the module, a parameter or the variable of a loop is not looked for.) */
function onlyWalked(name: string, blocks: Node[]): boolean
{
    for (let i = blocks.length - 1; i >= 0; i--)
    {
        const statements = blocks[i]!.statements as Node[];
        const declarations = statements.filter(statement => statement.statementKind === 'variable-declaration' && statement.name === name);
        if (declarations.length > 0)
            return declarations.length === 1 && !declarations[0]!.exported && !usedOtherwise(statements, name, declarations[0]!, new Set<object>());
    }
    return false;
}

function usedOtherwise(value: unknown, name: string, declaration: Node, seen: Set<object>): boolean
{
    if (typeof value === 'string')
        return value === name;
    if (typeof value !== 'object' || value === null || seen.has(value))
        return false;
    seen.add(value);
    const node = value as Node;
    if (value === declaration)
        return usedOtherwise(node.initializer, name, declaration, seen);
    if (assignedName(node) === name)
        return usedOtherwise((node.expression as Node).right, name, declaration, seen);
    const isCondition = node.statementKind === 'while' || node.statementKind === 'do-while' || node.statementKind === 'if' || node.statementKind === 'for' && node.loopType === 'traditional';
    const isHarmless = harmless.some(called => isOwnCall(value, called));
    for (const [key, child] of Object.entries(value))
    {
        if (isCondition && key === 'condition' && isName(child, name))
            continue;
        const left: unknown = isHarmless && key === 'arguments' ? (child as unknown[]).filter(argument => !isName(argument, name)) : child;
        if (usedOtherwise(left, name, declaration, seen))
            return true;
    }
    return false;
}

/** whether `name` is written as something else than a reference or a type: a declaration of the module may hide the built-in */
function isHidden(value: unknown, name: string, seen: Set<object>): boolean
{
    if (typeof value === 'string')
        return value === name;
    if (typeof value !== 'object' || value === null || seen.has(value))
        return false;
    seen.add(value);
    const node = value as Node;
    if (node.name === name && (node.type === ExpressionType.ParameterExpression || node.kind !== undefined))
        return false;
    for (const [, child] of Object.entries(value))
        if (isHidden(child, name, seen))
            return true;
    return false;
}
