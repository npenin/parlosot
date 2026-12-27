import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { i32Type, i8Type, type LLVMIRGlobal, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ClassType } from '../../../semantic/plugins/type-inference/_types.js';
import { slotImplementation, vtableType } from './vtable.js';

const bytePointer: LLVMIRType = { kind: 'ptr', to: i8Type };

/** the global that holds the dispatch table of `className`; the instances made under another name of the class have a table of their own */
function tableName(className: string, writtenName?: string): string
{
    return writtenName ? `${className}.__methods.${writtenName}` : `${className}.__methods`;
}

/** one function pointer per slot (a class without a slot still has one word) */
function tableType(slots: readonly string[]): LLVMIRType
{
    const fields: LLVMIRType[] = slots.map(() => bytePointer);
    return { kind: 'type', fields: fields.length ? fields : [bytePointer] } as LLVMIRType;
}

/** Defines the dispatch table `name` of `cls` in this module: data, filled by the linker. */
function defineTable(context: LLVMCodeGenContext, name: string, cls: ClassType<any>): LLVMIRGlobal
{
    const slots = cls.virtualSlots ?? [];
    const type = tableType(slots);
    const fields: LLVMIRValue[] = slots.map(slot =>
    {
        const implementation = slotImplementation(context, cls, slot);
        if (!implementation)
            return { kind: 'const-null', type: bytePointer };
        const functionPointer: LLVMIRType = { kind: 'ptr', to: { kind: 'function', returnType: implementation.returnType, parameters: implementation.parameters } };
        return { kind: 'const-offset', of: { kind: 'var', name: implementation.name, type: functionPointer }, offset: 0, type: bytePointer };
    });
    const table: LLVMIRGlobal = {
        kind: 'global', name, type,
        value: { kind: 'const-struct', fields: fields.length ? fields : [{ kind: 'const-null', type: bytePointer }], type },
    };
    // (a use before the class only declared it)
    const index = context.module.globals.findIndex(global => global.name === name);
    if (index >= 0)
        context.module.globals[index] = table;
    else
        context.module.globals.push(table);
    return table;
}

/** Defines the table that all the instances of the native class `className` share, in the module of the class. */
export function emitMethodTable(context: LLVMCodeGenContext, className: string, cls: ClassType<any>): void
{
    defineTable(context, tableName(className), cls);
}

/**
 * Gives a new instance its dispatch table, before the constructor runs (so a constructor already sees its own class's overrides).
 * `writtenName`: the name the program used, when it is another one of the class.
 */
export function storeMethodTable(context: LLVMCodeGenContext, instance: LLVMIRValue, className: string, cls: ClassType<any>, writtenName?: string): void
{
    const name = tableName(className, writtenName);
    if (!context.module.globals.some(global => global.name === name))
    {
        // the module of the class does not know its other names: each module that uses one defines that table, the linker keeps one
        if (writtenName)
            defineTable(context, name, cls).linkage = 'linkonce_odr';
        else
            context.module.globals.push({ kind: 'global', name, type: tableType(cls.virtualSlots ?? []), external: true });
    }
    const structType = instance.type.kind === 'ptr' ? instance.type.to : undefined;
    const field = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result: field, type: structType!, ptr: instance,
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: 0, type: i32Type }],
    });
    context.currentBlock!.instructions.push({
        kind: 'store', value: { kind: 'var', name, type: vtableType },
        ptr: { kind: 'ssa', name: field, type: { kind: 'ptr', to: vtableType } },
    });
}
