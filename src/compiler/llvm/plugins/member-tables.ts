/**
 * Member tables a module installs when it starts: those of the native classes that code without types can get from it although nothing in the module makes a
 * value of an instance (`boxValue` gives the table where one does).
 */
import { calledMembersOf, classKindOf, nativeMembersOf } from '../../runtime-classes.js';
import { f64Type, i8Type, type LLVMIRType } from '../../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from '../codeGenContext.js';
import { moduleInitBlock } from './statements/variable-declaration-emit.js';
import { callBoxRuntime, dynamicMembersEnabled } from './value-emit.js';

const bytePointer: LLVMIRType = { kind: 'ptr', to: i8Type };
const installed = new WeakMap<object, Set<string>>();

/** runs `emit` in the initialisation of the module, once for each `key` */
function atStart(context: LLVMCodeGenContext, key: string, emit: () => void): void
{
    const known = installed.get(context.module) ?? new Set<string>();
    installed.set(context.module, known);
    if (known.has(key))
        return;
    known.add(key);
    const outer = context.currentBlock;
    context.currentBlock = moduleInitBlock(context);
    try
    {
        emit();
    }
    finally
    {
        context.currentBlock = outer;
    }
}

/** a function that returns `type` becomes a value: a caller that knows no types gets the bare object, and finds its members by the kind the function says it returns */
export function installReturnedMembers(context: LLVMCodeGenContext, type: LLVMIRType): void
{
    const struct = type.kind === 'ptr' && type.to.kind === 'struct' ? type.to.name : undefined;
    const table = struct && dynamicMembersEnabled(context) ? nativeMembersOf(struct) : undefined;
    if (!struct || !table)
        return;
    atStart(context, struct, () =>
    {
        const members = callBoxRuntime(context, table, [], bytePointer);
        callBoxRuntime(context, 'Value.registerMembers', [{ kind: 'const-float', value: classKindOf(struct)!, type: f64Type }, members], bytePointer);
    });
}

/** a method `name` is called on a value of unknown type: what it gives may need a table of its own */
export function installCalledMembers(context: LLVMCodeGenContext, name: string): void
{
    const install = dynamicMembersEnabled(context) ? calledMembersOf(name) : undefined;
    if (install)
        atStart(context, install, () => void callBoxRuntime(context, install, [], { kind: 'void' }));
}
