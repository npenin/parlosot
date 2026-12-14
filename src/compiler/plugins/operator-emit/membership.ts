import { declareRuntimeFunction } from '../../llvm/plugins/runtime-declare.js';
import { callValueFunction, isValuePointer } from '../../llvm/plugins/value-emit.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { emitInstanceOf, asPlainObject, emitHasProperty, callMethod, emitDynamicKey, plainClassOf } from '../../llvm/plugins/statements/plain-class.js';
import { lookupRegisteredClass } from '../../semantic/plugins/type-inference/_inheritance.js';
import { i1Type, isValue, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import { type CompilerResult } from '../../llvm/emit-plugin.js';
import type { LLVMCodeGenContext } from '../../llvm/codeGenContext.js';
import { bothOperands, type BinaryOperands } from '../../llvm/binary-operands.js';

/** `x instanceof Foo` */
export function emitInstanceofOperator(context: LLVMCodeGenContext, operands: BinaryOperands, expression: BinaryExpression<ExpressionLite>): CompilerResult
{
        // `x instanceof Foo`: is `Foo.prototype` on x's prototype chain (plain classes)
        const className = (expression.right as unknown as { name?: unknown }).name;
        const cls = typeof className === 'string' ? lookupRegisteredClass(className) : undefined;
        // a native class has no prototype: a value (`any`) may still tell, when the runtime has a test for it (`Value.isMap`)
        if (cls?.native !== false && typeof className === 'string' && declareRuntimeFunction(context, `Value.is${className}`))
        {
            const value = operands.left();
            if (!value.success || !isValue((value.output as LLVMIRValue)))
                return value.success ? context.reportRecoverableError("Left operand of 'instanceof' did not produce a value", expression.loc) : value;
            if (isValuePointer((value.output as LLVMIRValue).type))
                return context.pass(callValueFunction(context, `is${className}`, [(value.output as LLVMIRValue)], i1Type));
        }
        if (cls?.native !== false)
            return context.reportRecoverableError(`'instanceof' is only supported for plain classes (not '${String(className)}')`, expression.loc);
        const operand = operands.left();
        if (!operand.success || !isValue((operand.output as LLVMIRValue)))
            return operand.success ? context.reportRecoverableError("Left operand of 'instanceof' did not produce a value", expression.loc) : operand;
        // an `any` holds its object in a box
        const boxed = isValuePointer((operand.output as LLVMIRValue).type) ? asPlainObject(context, (operand.output as LLVMIRValue)) : undefined;
        return context.pass(emitInstanceOf(context, boxed ?? (operand.output as LLVMIRValue), cls.name));
}

/** `key in object` */
export function emitInOperator(context: LLVMCodeGenContext, operands: BinaryOperands, expression: BinaryExpression<ExpressionLite>): CompilerResult
{
        // `key in object` on a plain object: `__has(key)` when the class defines that property hook, else the own / inherited property test
        const operand = bothOperands(operands);
    if ('failure' in operand)
        return operand.failure;
    const cls = plainClassOf(context, expression.right);
        if (cls?.instanceType.kind === 'object' && cls.instanceType.properties.has('__has'))
            return context.pass(callMethod(context, operand.right, '__has', i1Type, [{ name: 'key', type: operand.left.type }], [operand.left])!);
        const plain = asPlainObject(context, operand.right);
        if (plain)
            return context.pass(emitHasProperty(context, plain, emitDynamicKey(context, operand.left)));
        return context.reportRecoverableError("'in' is only supported on plain objects", expression.loc);
}
