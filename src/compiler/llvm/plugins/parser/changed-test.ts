import { i1Type, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ReplacedMethods } from '../../../runtime-classes.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';

/** whether the program changed a method of a built-in prototype: a load of one global */
export function emitChangedTest(context: LLVMCodeGenContext, functions: ReplacedMethods): LLVMIRValue
{
    if (!context.module.globals.some(global => global.name === functions.changed))
        context.module.globals.push({ kind: 'global', name: functions.changed, type: i1Type, external: true });
    const changed = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: changed, type: i1Type, ptr: { kind: 'var', name: functions.changed, type: { kind: 'ptr', to: i1Type } } });
    return { kind: 'ssa', name: changed, type: i1Type };
}
