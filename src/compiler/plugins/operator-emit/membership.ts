import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';
import { declareRuntimeFunction } from '../../llvm/plugins/runtime-declare.js';
import { boxValue, callValueFunction, isValuePointer } from '../../llvm/plugins/value-emit.js';
import { isObjectPointer } from '../../llvm/plugins/structural-emit.js';
import { emitBuiltinValue } from '../../llvm/plugins/builtin-values.js';
import { isGlobalName, isJavaScriptModule } from '../../semantic/plugins/type-inference/_javascript.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { emitInstanceOf, emitInstanceOfValue, asPlainObject, emitHasProperty, callMethod, emitDynamicKey, plainClassOf } from '../../llvm/plugins/statements/plain-class.js';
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
        // `x instanceof Object`: a built-in's value says what it made. In `.js` (the name is `any` there) every built-in is asked that way
        // (the name on the right of this operator is read as a type: no node of it was marked)
        const named = (expression as unknown as { builtinRight?: string }).builtinRight;
        const builtIn = named && isGlobalName(context.executedPhases.inferType as never, named) ? named : undefined;
        // (`WeakMap` is the runtime `Map`: only its value tells the two apart)
        const asksValue = !!builtIn && (isJavaScriptModule(context) || !!(expression.right as unknown as { writtenName?: string }).writtenName);
        if (builtIn && (asksValue || typeof className !== 'string' || !cls && !declareRuntimeFunction(context, `Value.is${builtIn}`)))
        {
            const tested = operands.left();
            if (!tested.success || !isValue((tested.output as LLVMIRValue)))
                return tested.success ? context.reportRecoverableError("Left operand of 'instanceof' did not produce a value", expression.loc) : tested;
            const value = tested.output as LLVMIRValue;
            const boxed = isValuePointer(value.type) ? value : asksValue ? boxValue(context, value) : undefined;
            if (!boxed)
                return context.reportRecoverableError(`'${builtIn}' cannot be used as a value`, expression.loc);
            return context.pass(emitInstanceOfValue(context, boxed, emitBuiltinValue(context, builtIn), builtIn));
        }
        // `x instanceof v`, where `v` is a value: the function it holds says at run time
        if (typeof className !== 'string' || cls?.capturing || !cls && !declareRuntimeFunction(context, `Value.is${className}`))
        {
            const tested = operands.left();
            if (!tested.success || !isValue((tested.output as LLVMIRValue)))
                return tested.success ? context.reportRecoverableError("Left operand of 'instanceof' did not produce a value", expression.loc) : tested;
            // the operator takes a type on its right: the name is read here as the value it is
            const read = typeof className === 'string' ? Object.assign(new ParameterExpression(className), { loc: expression.loc }) as unknown as ExpressionLite : expression.right;
            const target = operands.walker.emit(read as unknown as Parameters<typeof operands.walker.emit>[0], context, operands.walker);
            if (!target.success || !isValue((target.output as LLVMIRValue)))
                return target.success ? context.reportRecoverableError(`'${String(className)}' is not a value`, expression.loc) : target;
            return context.pass(emitInstanceOfValue(context, tested.output as LLVMIRValue, target.output as LLVMIRValue, String(className ?? 'value')));
        }
        // a native class has no prototype: a value (`any`) may still tell, when the runtime has a test for it (`Value.isMap`)
        if (cls?.native !== false && typeof className === 'string' && declareRuntimeFunction(context, `Value.is${className}`))
        {
            const value = operands.left();
            if (!value.success || !isValue((value.output as LLVMIRValue)))
                return value.success ? context.reportRecoverableError("Left operand of 'instanceof' did not produce a value", expression.loc) : value;
            // (what an object type holds is a value too: structural.tsn)
            const type = (value.output as LLVMIRValue).type;
            const held = isValuePointer(type) || isObjectPointer(type) ? boxValue(context, value.output as LLVMIRValue) : undefined;
            if (held)
                return context.pass(callValueFunction(context, `is${className}`, [held], i1Type));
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
