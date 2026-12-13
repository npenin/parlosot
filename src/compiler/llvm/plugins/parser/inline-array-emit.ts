/**
 * Inline arrays (`inline id: u8[33]` in a native class): the array is stored in the struct, so it is reached by address.
 * `p.id` is the address of the field, `t.rows[r]` the address of a row, and an element is read or written through the address.
 */

import { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import type { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { i32Type, isValue, type LLVMIRArrayType, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { ILLVMEmitPlugin, CompilerResult } from '../../emit-plugin.js';
import { coerceNumeric } from '../../numeric-coerce.js';

/** the array type when `expression` is an inline array (typed `[N x T]`, not a pointer to an array object) */
export function inlineArrayTypeOf(expression: ASTNode, context: LLVMCodeGenContext): LLVMIRArrayType | undefined
{
    const type = context.getType(expression as any);
    return type?.kind === 'array' ? type : undefined;
}

export type InlineAddress =
    | { readonly address: LLVMIRValue; readonly type: LLVMIRArrayType }
    | { readonly failure: CompilerResult };

/** The address (`[N x T]*`) of an inline array expression: `p.id`, `t.rows[r]`. */
export function inlineArrayAddress(expression: MemberExpression<any, any, any> | ParameterExpression<any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): InlineAddress
{
    const arrayType = inlineArrayTypeOf(expression, context)!;
    // a variable (`inline let b: u8[16]`): evaluating the name gives the address of the storage
    if ((expression as { type?: unknown }).type === ExpressionType.ParameterExpression)
    {
        const named = walker.emit(expression as ASTNode as LocatedASTNode, context, walker);
        return !named.success || !isValue(named.output)
            ? { failure: named.success ? context.reportRecoverableError('An inline variable did not produce an address', expression.loc) : named }
            : { address: named.output, type: arrayType };
    }
    const access = expression as MemberExpression<any, any, any>;
    const isIndex = access.member.type !== ExpressionType.ConstantExpression || typeof (access.member as ConstantExpression<unknown>).value !== 'string';

    if (isIndex)
    {
        const row = elementAddress(access, context, walker);
        return 'failure' in row ? row : { address: row.address, type: arrayType };
    }

    const source = walker.emit(access.source as ASTNode as LocatedASTNode, context, walker);
    if (!source.success || !isValue(source.output))
        return { failure: source.success ? context.reportRecoverableError('An inline array has no owner to read it from', expression.loc) : source };
    const owner = source.output.type;
    if (owner.kind !== 'ptr' || owner.to.kind !== 'struct')
        return { failure: context.reportRecoverableError('An inline array lives in a native class', expression.loc) };
    const name = String((access.member as ConstantExpression<unknown>).value);
    const field = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result: field, type: owner.to, ptr: source.output,
        indices: [
            { kind: 'const-int', value: 0, type: i32Type },
            { kind: 'const-int', value: context.getFieldIndex(owner.to, name), type: i32Type },
        ],
    });
    return { address: { kind: 'ssa', name: field, type: { kind: 'ptr', to: arrayType } }, type: arrayType };
}

/** The address of `a[i]` where `a` is an inline array: a pointer to the element (itself an array for `t.rows[r]`). */
export function elementAddress(expression: MemberExpression<any, any, any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): { address: LLVMIRValue; element: LLVMIRType } | { failure: CompilerResult }
{
    const container = inlineArrayAddress(expression.source as MemberExpression<any, any, any>, context, walker);
    if ('failure' in container)
        return container;
    const index = walker.emit(expression.member as ASTNode as LocatedASTNode, context, walker);
    if (!index.success || !isValue(index.output))
        return { failure: index.success ? context.reportRecoverableError('The array index did not produce a value', expression.loc) : index };
    const asInteger = index.output.type.kind === 'double' || index.output.type.kind === 'float'
        ? coerceNumeric(index.output, i32Type, context) ?? index.output
        : index.output;
    const element = context.nextSSA();
    context.currentBlock!.instructions.push({
        kind: 'gep', result: element, type: container.type, ptr: container.address,
        indices: [{ kind: 'const-int', value: 0, type: i32Type }, asInteger],
    });
    return { address: { kind: 'ssa', name: element, type: { kind: 'ptr', to: container.type.elementType } }, element: container.type.elementType };
}

/** is the field `name` of the class struct a struct stored by value (`inline origin: Point`)? */
export function storesStructInline(context: LLVMCodeGenContext, owner: LLVMIRType, name: string): boolean
{
    if (owner.kind !== 'struct')
        return false;
    const plain = owner.name.replace(/^%/, '');
    const definition = context.module?.globals.find(global => global.type.kind === 'struct' && global.type.name.replace(/^%/, '') === plain);
    return (definition?.type as { fields?: Map<string, LLVMIRType> } | undefined)?.fields?.get(name)?.kind === 'struct';
}
