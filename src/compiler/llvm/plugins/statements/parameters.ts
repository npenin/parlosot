import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { NativeType } from '../../../semantic/plugins/type-inference/_types.js';

/** names of the parameters (or any variables) the code in `node` assigns to */
export function assignedNames(node: unknown, result = new Set<string>(), seen = new Set<object>()): Set<string>
{
    if (typeof node !== 'object' || node === null || seen.has(node))
        return result;
    seen.add(node);
    const candidate = node as { type?: string; operator?: string; left?: { type?: string; name?: unknown } };
    if ((candidate.type === 'assign' || candidate.type === 'binary' && candidate.operator === '=') && candidate.left?.type === 'param' && typeof candidate.left.name === 'string')
        result.add(candidate.left.name);
    for (const child of Array.isArray(node) ? node : Object.values(node))
        assignedNames(child, result, seen);
    return result;
}

/**
 * Declares function parameter `name` in the current scope. A parameter is an SSA value; one the body assigns to
 * (default values `p = 5`, reuse as a local) gets a stack slot initialised from the incoming value.
 */
export function declareParameter(context: LLVMCodeGenContext, name: string, type: LLVMIRType, assigned: boolean, extra: object = {}): void
{
    const native = { kind: 'native', native: type } as NativeType<LLVMIRType>;
    // (a struct held by value has a slot: its fields are reached, and written, through an address)
    if (!assigned && type.kind !== 'struct')
    {
        context.registerVariable({ ...extra, name, type: native, isParameter: true, ssa: name, exported: false } as never);
        return;
    }
    context.registerVariable({ ...extra, name, type: native, mutable: true, exported: false } as never);
    context.currentBlock!.instructions.push({
        kind: 'store',
        value: { kind: 'ssa', name, type },
        ptr: { kind: 'ssa', name: context.getVariableSSA(name)!, type: { kind: 'ptr', to: type } },
    });
}
