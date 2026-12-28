/**
 * A closure can use a variable its statement list declares further down (`const a = () => b(); const b = ..`). Inference walks a list in
 * order, so such a declaration is inferred on demand, in the scope of its list, when a function met before it names it.
 */
import type { Statement, VariableDeclaration } from '../../../../parser/statements/index.js';
import type { SemanticContext } from '../../../../shared/SemanticContext.js';
import type { Located } from '../../../../shared/extensions.js';
import { inferInScope } from './_pending.js';
import type { Type } from './_types.js';

type Declaration = Located & VariableDeclaration<any>;

interface StatementList
{
    scope: object;
    /** how many functions are being inferred around the list: a use met deeper than that is inside a function of the list */
    functions: number;
    waiting: Map<string, Declaration>;
    /** a declaration of the list is being inferred early: what it names itself may be further down too */
    early: boolean;
}

export interface LaterInList
{
    functionStack?: unknown[];
    statementLists?: StatementList[] | undefined;
}

type Context = SemanticContext<any, any> & LaterInList;

/** infers the statements of a list, whose scope is the current one, with `infer`: what they declare can be used by a closure before it */
export function inferList(context: Context, statements: readonly Statement[], infer: () => void): void
{
    const waiting = new Map<string, Declaration>();
    for (const statement of statements)
    {
        const declaration = statement as unknown as { statementKind?: string; name?: unknown };
        if (declaration.statementKind === 'variable-declaration' && typeof declaration.name === 'string')
            waiting.set(declaration.name, statement as unknown as Declaration);
    }
    if (!waiting.size)
        return infer();
    const lists = context.statementLists ??= [];
    lists.push({ scope: context.currentScope, functions: context.functionStack?.length ?? 0, waiting, early: false });
    try
    {
        infer();
    }
    finally
    {
        lists.pop();
    }
}

/** the walk reached the declaration: a use of its name is no longer an early one */
export function reachDeclaration(context: Context, declaration: Declaration): void
{
    const list = context.statementLists?.at(-1);
    if (list?.scope === context.currentScope && list.waiting.get(declaration.name as string) === declaration)
        list.waiting.delete(declaration.name as string);
}

/**
 * Makes `name` known if the nearest scope that has it is a list that declares it further down: with the type it is declared with, else
 * by inferring its declaration now.
 */
export function resolveLaterInList(context: Context, name: string, infer: (declaration: Declaration) => unknown): void
{
    const lists = context.statementLists;
    if (!lists?.some(list => list.waiting.has(name)))
        return;
    for (let depth = context.scopeStack.length - 1; depth >= 0; depth--)
    {
        const scope = context.scopeStack[depth]!;
        const list = lists.find(candidate => candidate.scope === scope);
        const declaration = list?.waiting.get(name);
        if (list && declaration && ((context.functionStack?.length ?? 0) > list.functions || list.early))
        {
            // (a function with its whole signature written is registered before the walk of the list)
            if (scope.variables.has(name))
                return;
            inferEarly(context, list, declaration, depth, infer);
            return;
        }
        if (scope.variables.has(name))
            return;
    }
}

function inferEarly(context: Context, list: StatementList, declaration: Declaration, depth: number, infer: (declaration: Declaration) => unknown): void
{
    const written = declaration.declaredType as Type<any> | undefined;
    // (`typeof x`, `keyof typeof x`: the walk of the declaration says what that is)
    if (written && !(written as { typeQuery?: unknown }).typeQuery && !(written as { keyOf?: unknown }).keyOf)
    {
        // the declaration itself is walked where it is written
        context.scopeStack[depth]!.variables.set(declaration.name as string, {
            name: declaration.name as string, type: written, mutable: !!declaration.mutable, exported: false,
        } as never);
        return;
    }
    const outer = list.early;
    list.early = true;
    // (a `return` or an `await` of the closure is not one of the list)
    const inner = context.functionStack?.splice(list.functions);
    const deeper = context.statementLists!.splice(context.statementLists!.indexOf(list) + 1);
    try
    {
        inferInScope(context, depth, declaration, infer);
    }
    finally
    {
        context.statementLists!.push(...deeper);
        if (inner)
            context.functionStack!.push(...inner);
        list.early = outer;
    }
}
