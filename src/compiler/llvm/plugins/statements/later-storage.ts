/**
 * The storage of variables that a closure captures before their declaration (`const a = () => b(); const b = ..`): made at the start of
 * their statement list, each time it runs, so the closure and the declaration share it. The closure asks whether the declaration has run,
 * unless nothing can call it before that.
 */
import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { VariableDeclaration } from '../../../../parser/statements/index.js';
import type { NativeType } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { EarlyReach } from '../../early-reach.js';
import { capturedByLambdas } from './closure.js';
import { flagType, type LaterVariable } from './early-check.js';
import { variableLLVMType } from './variable-declaration-emit.js';

type Declaration = VariableDeclaration<LLVMIRType> & { forwardReferenced?: boolean };

/** makes the storage of what the closures of `statements`, about to be emitted in the current scope, use before its declaration */
export function declareLaterVariables(statements: readonly unknown[], context: LLVMCodeGenContext): void
{
    const captured: (Set<string> | undefined)[] = [];
    let reach: EarlyReach | undefined;
    statements.forEach((statement, index) =>
    {
        const declaration = statement as Declaration & { statementKind?: string };
        if (declaration.statementKind !== 'variable-declaration' || typeof declaration.name !== 'string' || context.isModuleLevel)
            return;
        const name = declaration.name;
        let user = -1;
        if (context.heapVariables?.has(name))
            for (let i = 0; i < index && user < 0; i++)
                if ((captured[i] ??= capturedByLambdas(statements[i])).has(name))
                    user = i;
        // (hoisted functions that call each other: see function-hoisting.ts)
        if (user < 0 && !declaration.forwardReferenced)
            return;
        const type = variableLLVMType(declaration, context);
        context.registerVariable({ name, type: { kind: 'native', native: type } as NativeType<LLVMIRType>, mutable: !!declaration.mutable, exported: false });
        const variable = context.lookupVariable(name) as LaterVariable;
        variable.forward = true;
        variable.asked = user >= 0 && fitsBeforeFlag(type) && (reach ??= new EarlyReach(statements)).mayRead(name, index);
    });
}

function fitsBeforeFlag(type: LLVMIRType): boolean
{
    return type.kind !== 'array' && type.kind !== 'struct';
}

/** a flag for each of the top-level variables of `statements`, globals already registered, that a function may read too early */
export function flagEarlyGlobals(statements: readonly unknown[], declarations: ReadonlyMap<string, object>, context: LLVMCodeGenContext): void
{
    const reach = new EarlyReach(statements);
    const positions = new Map<unknown, number>();
    statements.forEach((statement, index) =>
    {
        const written = statement as { statementKind?: string; declaration?: unknown };
        positions.set(written.statementKind === 'export-declaration' && written.declaration ? written.declaration : statement, index);
    });
    for (const [name, declaration] of declarations)
    {
        const variable = context.lookupVariable(name) as (LaterVariable & { isGlobal?: boolean; ssa?: string }) | undefined;
        const index = positions.get(declaration);
        if (!variable?.isGlobal || index === undefined || !reach.mayRead(name, index))
            continue;
        variable.declaredFlag = `${variable.ssa ?? name}.declared`;
        context.module.globals.push({ kind: 'global', name: variable.declaredFlag, type: flagType, value: { kind: 'const-int', value: 0, type: flagType }, internal: true, linkage: 'internal' } as never);
    }
}
