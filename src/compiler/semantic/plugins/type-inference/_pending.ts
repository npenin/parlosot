import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { Program, Statement, VariableDeclaration } from '../../../../parser/statements/index.js';
import type { SemanticContext } from '../../../../shared/SemanticContext.js';

/**
 * Module-level variables can be used by functions / classes declared before them (`function f() { return table; }
 * ... const table = ...`). Inference walks the file in order, so such a variable is inferred on demand when the first
 * use finds it missing.
 */
export interface PendingDeclarations
{
    pendingTopLevel?: Map<string, Located & VariableDeclaration<any>> | undefined;
    /** the functions without a written return type, until their body is walked: a call before that needs what the body returns */
    pendingFunctions?: Map<string, LocatedASTNode> | undefined;
    /** what this phase inferred on demand, and need not walk again where it is written (each phase has its own: the next one has not seen it) */
    inferredEarly?: WeakSet<object> | undefined;
}

/** whether an earlier use had this phase infer `declaration` already */
export function wasInferredEarly(context: PendingDeclarations, declaration: object): boolean
{
    return !!context.inferredEarly?.has(declaration);
}

export function collectPendingDeclarations(program: Located & Program, includeClasses = false): Map<string, Located & VariableDeclaration<any>>
{
    const pending = new Map<string, Located & VariableDeclaration<any>>();
    for (const statement of program.statements as unknown as { statementKind?: string; declaration?: unknown; name?: unknown; statements?: unknown[]; variableDeclarationGroup?: boolean }[])
    {
        const declaration = (statement.statementKind === 'export-declaration' && statement.declaration ? statement.declaration : statement) as { statementKind?: string; name?: unknown };
        // a class used before its declaration (`new Later()` in an earlier class): its inference is guarded against running twice
        if ((declaration.statementKind === 'variable-declaration' || includeClasses && declaration.statementKind === 'class-declaration') && typeof declaration.name === 'string')
            pending.set(declaration.name, declaration as Located & VariableDeclaration<any>);
    }
    return pending;
}

/** What inference may meet before its declaration: the variables, the classes, and the functions that do not write what they return */
export function registerPending(context: PendingDeclarations, program: Located & Program): void
{
    context.pendingTopLevel = collectPendingDeclarations(program, true);
    const functions = new Map<string, LocatedASTNode>();
    for (const statement of program.statements as unknown as { statementKind?: string; declaration?: unknown; expression?: unknown }[])
    {
        // (a plain `function f() {}` is an expression statement that holds the declaration)
        const declaration = (statement.statementKind === 'export-declaration' && statement.declaration || statement.statementKind === 'expression' && statement.expression || statement) as { type?: string; name?: unknown; returnType?: unknown; generic?: unknown[]; hoistedSignature?: unknown };
        if (declaration.type === 'function-declaration' && typeof declaration.name === 'string' && declaration.hoistedSignature && !declaration.returnType && !declaration.generic?.length)
            functions.set(declaration.name, declaration as unknown as LocatedASTNode);
    }
    context.pendingFunctions = functions;
}

/** Infers the pending module-level variable `name` now, in the program scope. Returns whether one was found. */
export function resolvePendingDeclaration(
    context: SemanticContext<any, any> & PendingDeclarations,
    name: string,
    infer: (declaration: Located & VariableDeclaration<any>) => unknown,
): boolean
{
    const declaration = context.pendingTopLevel?.get(name);
    if (!declaration)
        return false;
    context.pendingTopLevel!.delete(name);
    inferInProgramScope(context, declaration, infer);
    return true;
}

/**
 * Infers the function `name`, declared further down without a return type, so that a call sees what it returns. A function that is
 * being inferred is no longer pending: one that calls itself, directly or not, keeps the signature it was hoisted with.
 */
export function resolvePendingFunction(context: SemanticContext<any, any> & PendingDeclarations, name: string, infer: (declaration: LocatedASTNode) => unknown): void
{
    const declaration = context.pendingFunctions?.get(name);
    // (a parameter or a local of that name is not the function)
    if (!declaration || context.lookupVariable(name) !== context.scopeStack[0]!.variables.get(name))
        return;
    inferInProgramScope(context, declaration, infer);
}

function inferInProgramScope<T extends object>(context: SemanticContext<any, any> & PendingDeclarations, declaration: T, infer: (declaration: T) => unknown): void
{
    inferInScope(context, 0, declaration, infer);
}

/** infers `declaration` in the scope at `depth` of the stack, then comes back to wherever the use is */
export function inferInScope<T extends object>(context: SemanticContext<any, any> & PendingDeclarations, depth: number, declaration: T, infer: (declaration: T) => unknown): void
{
    const inner = context.scopeStack.splice(depth + 1);
    const savedScope = context.currentScope;
    context.currentScope = context.scopeStack[depth]!;
    try
    {
        infer(declaration);
        (context.inferredEarly ??= new WeakSet()).add(declaration);
    }
    finally
    {
        context.scopeStack.push(...inner);
        context.currentScope = savedScope;
    }
}

export type { LocatedASTNode, Statement };
