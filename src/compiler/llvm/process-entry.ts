import type { LLVMIRFunction, LLVMIRModule, LLVMIRType } from '../../llvm-adapter/llvm-ir-ast.js';

const bytePointer: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
const argvType: LLVMIRType = { kind: 'ptr', to: bytePointer };
const i32: LLVMIRType = { kind: 'i32' };

/** a program that uses timers or promises runs the event loop before its entry function returns */
export function installEventLoop(module: LLVMIRModule, entryPoint: string): void
{
    const entry = module.functions.find(func => func.name === entryPoint && func.blocks.length > 0);
    if (!entry)
        return;
    const name = '__runEventLoop';
    const type: LLVMIRType = { kind: 'function', returnType: { kind: 'void' }, parameters: [] };
    for (const block of entry.blocks)
        for (let index = 0; index < block.instructions.length; index++)
            if (block.instructions[index]!.kind === 'ret')
                block.instructions.splice(index++, 0, { kind: 'call', func: { kind: 'var', name, type }, args: [], type: { kind: 'void' } });
    if (!module.functions.some(func => func.name === name))
        module.functions.push({ kind: 'function', name, returnType: { kind: 'void' }, parameters: [], blocks: [], linkage: 'external' });
}

/**
 * `process.argv` support: the entry function `main()` receives `(argc, argv)` and keeps them in module globals.
 * Two helper functions, `tsn_process_argc()` and `tsn_process_argv_at(i)`, are what the `node:process` shim calls
 * (they are listed under `std:libc` in `stdlib-handler.ts`). Does nothing for a module without a bare `main()`.
 */
export function installProcessEntry(module: LLVMIRModule, entryPoint: string): void
{
    const entry = module.functions.find(func => func.name === entryPoint && func.blocks.length > 0 && func.parameters.length === 0);
    if (!entry)
        return;

    entry.parameters = [{ name: 'argc', type: i32 }, { name: 'argv', type: argvType }];
    entry.blocks[0]!.instructions.unshift(
        { kind: 'store', value: { kind: 'ssa', name: 'argc', type: i32 }, ptr: { kind: 'var', name: 'tsn_process_argc_value', type: { kind: 'ptr', to: i32 } } },
        { kind: 'store', value: { kind: 'ssa', name: 'argv', type: argvType }, ptr: { kind: 'var', name: 'tsn_process_argv_value', type: { kind: 'ptr', to: argvType } } },
    );

    module.globals.push(
        { kind: 'global', name: 'tsn_process_argc_value', type: i32, value: { kind: 'const-int', value: 0, type: i32 } },
        { kind: 'global', name: 'tsn_process_argv_value', type: argvType, value: { kind: 'const-null', type: argvType } },
    );

    const argcFunction: LLVMIRFunction = {
        kind: 'function', name: 'tsn_process_argc', returnType: i32, parameters: [],
        blocks: [{
            kind: 'block', label: 'entry', instructions: [
                { kind: 'load', result: 'count', type: i32, ptr: { kind: 'var', name: 'tsn_process_argc_value', type: { kind: 'ptr', to: i32 } } },
                { kind: 'ret', value: { kind: 'ssa', name: 'count', type: i32 } },
            ]
        }],
    };
    const argvAtFunction: LLVMIRFunction = {
        kind: 'function', name: 'tsn_process_argv_at', returnType: bytePointer, parameters: [{ name: 'index', type: i32 }],
        blocks: [{
            kind: 'block', label: 'entry', instructions: [
                { kind: 'load', result: 'vector', type: argvType, ptr: { kind: 'var', name: 'tsn_process_argv_value', type: { kind: 'ptr', to: argvType } } },
                { kind: 'gep', result: 'slot', type: bytePointer, ptr: { kind: 'ssa', name: 'vector', type: argvType }, indices: [{ kind: 'ssa', name: 'index', type: i32 }] },
                { kind: 'load', result: 'item', type: bytePointer, ptr: { kind: 'ssa', name: 'slot', type: argvType } },
                { kind: 'ret', value: { kind: 'ssa', name: 'item', type: bytePointer } },
            ]
        }],
    };
    module.functions.push(argcFunction, argvAtFunction);
}

/** the text of `tsn_target_triple()`, which the `node:os` shim calls (listed under `std:libc` like the ones above) */
export function targetTripleDefinition(triple: string): string
{
    const type = `[${triple.length + 1} x i8]`;
    return `\n@.tsn.triple = private constant ${type} c"${triple}\\00"\n`
        + `define i8* @tsn_target_triple() {\n  ret i8* getelementptr inbounds (${type}, ${type}* @.tsn.triple, i64 0, i64 0)\n}\n`;
}
