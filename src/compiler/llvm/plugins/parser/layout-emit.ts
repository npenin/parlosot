/**
 * `sizeof<T>()` and `offsetof<T>("field")` over a native class: the C layout (natural alignment, pointers as wide as the target's),
 * worked out from the struct the class lowers to, as constants.
 */

import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import type { CallExpression } from '../../../../parser/expressions/call-expression.js';
import { i32Type, i64Type, isValue, type LLVMIRStructType, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ASTNode, LocatedASTNode } from '../../../../shared/extensions.js';
import type { ILLVMEmitPlugin } from '../../emit-plugin.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import type { Located } from '../../../../shared/extensions.js';
import { classStructName } from '../../../semantic/plugins/type-inference/_inheritance.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { CompilerResult } from '../../emit-plugin.js';

/** the width of a pointer on the target (`--arch wasm32` has 4 byte ones) */
const pointerSize = (context: LLVMCodeGenContext): number => context.options.pointerBytes ?? 8;

export interface Layout { readonly size: number; readonly align: number }

/** size and alignment of a stored value, as C lays it out */
export function layoutOf(type: LLVMIRType, context: LLVMCodeGenContext): Layout | undefined
{
    switch (type.kind)
    {
        case 'i1': case 'i8': case 'u8': return { size: 1, align: 1 };
        case 'i16': case 'u16': return { size: 2, align: 2 };
        case 'i32': case 'u32': case 'float': return { size: 4, align: 4 };
        case 'i64': case 'u64': case 'double': case 'jsvalue': return { size: 8, align: 8 };
        case 'i128': case 'u128': return { size: 16, align: 16 };
        case 'ptr': case 'cstring': return { size: pointerSize(context), align: pointerSize(context) };
        case 'array':
        {
            const element = layoutOf(type.elementType, context);
            return element ? { size: element.size * type.count, align: element.align } : undefined;
        }
        case 'struct':
        {
            const fields = structFields(type, context);
            return fields ? fieldOffsets(fields, context)?.layout : undefined;
        }
        default: return undefined;
    }
}

/** the fields of a struct, in declaration order (a reference to a class names it; the module holds the definition) */
function structFields(struct: LLVMIRStructType, context: LLVMCodeGenContext): LLVMIRType[] | undefined
{
    let fields = struct.fields;
    if (!fields?.size)
    {
        const plain = struct.name.replace(/^%/, '');
        const definition = context.module?.globals.find(global => global.type.kind === 'struct' && global.type.name.replace(/^%/, '') === plain);
        fields = (definition?.type as LLVMIRStructType | undefined)?.fields as Map<string, LLVMIRType>;
    }
    return fields?.size ? [...fields.values()] : undefined;
}

function fieldOffsets(fields: LLVMIRType[], context: LLVMCodeGenContext): { offsets: number[]; layout: Layout } | undefined
{
    const offsets: number[] = [];
    let offset = 0, align = 1;
    for (const field of fields)
    {
        const layout = layoutOf(field, context);
        if (!layout)
            return undefined;
        offset = Math.ceil(offset / layout.align) * layout.align;
        offsets.push(offset);
        offset += layout.size;
        align = Math.max(align, layout.align);
    }
    return { offsets, layout: { size: Math.ceil(offset / align) * align, align } };
}

/** the answer of `sizeof<T>()` / `offsetof<T>("name")` as an `i32` constant */
export function emitLayoutIntrinsic(expression: Located & CallExpression<any, any>, which: 'sizeof' | 'offsetof', context: LLVMCodeGenContext): CompilerResult
{
    const reference = expression.typeArgs![0] as { name?: string };
    const name = reference?.name;
    if (!name)
        return context.reportRecoverableError(`${which} needs a class: ${which}<Point>()`, expression.loc);
    const struct: LLVMIRStructType = { kind: 'struct', name: classStructName(name), fields: new Map() };
    const fields = structFields(struct, context);
    const defined = context.module?.globals.find(global => global.type.kind === 'struct' && global.type.name.replace(/^%/, '') === struct.name);
    if (!fields || !defined)
        return context.reportRecoverableError(`${which}<${name}>: ${name} is not a native class`, expression.loc);
    const result = fieldOffsets(fields, context);
    if (!result)
        return context.reportRecoverableError(`${which}<${name}>: the layout of ${name} is not known`, expression.loc);

    let value = result.layout.size;
    if (which === 'offsetof')
    {
        const field = expression.arguments[0] as unknown as ConstantExpression<unknown>;
        const property = typeof field?.value === 'string' ? field.value : undefined;
        const index = property === undefined ? -1 : [...(defined.type as LLVMIRStructType).fields.keys()].indexOf(property);
        if (index < 0)
            return context.reportRecoverableError(`offsetof<${name}>: ${name} has no property ${property === undefined ? '(not a string literal)' : `'${property}'`}`, expression.loc);
        value = result.offsets[index]!;
    }
    return context.pass({ kind: 'const-int', value, type: i32Type } as LLVMIRValue);
}

/** `p.add(n)` on a `ptr`: the address `n` bytes further (an integer of any width and sign is a byte count, widened to 64 bits) */
export function emitPointerAdd(expression: Located & CallExpression<any, any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
{
    const pointer = walker.emit(expression.source as ASTNode as LocatedASTNode, context, walker);
    if (!pointer.success || !isValue(pointer.output))
        return pointer.success ? context.reportRecoverableError('ptr.add: the pointer did not produce a value', expression.loc) : pointer;
    const offset = walker.emit(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
    if (!offset.success || !isValue(offset.output))
        return offset.success ? context.reportRecoverableError('ptr.add: the byte count did not produce a value', expression.loc) : offset;
    const wide = coerceNumeric(offset.output, i64Type, context);
    if (!wide)
        return context.reportRecoverableError(`ptr.add: the byte count must be an integer, not ${offset.output.type.kind}`, expression.loc);
    const moved = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'gep', result: moved, type: { kind: 'i8' }, ptr: pointer.output, indices: [wide] });
    return context.pass({ kind: 'ssa', name: moved, type: pointer.output.type } as LLVMIRValue);
}
