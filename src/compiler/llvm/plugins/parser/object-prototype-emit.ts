import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { CallExpression } from '../../../../parser/expressions/call-expression.js';
import { isValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { prototypeFunctions } from '../../../runtime-classes.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { CompilerResult, ILLVMEmitPlugin } from '../../emit-plugin.js';
import { asPlainObject, asPointer, call as callRuntime, jsObjectPointer } from '../statements/plain-class.js';
import { boxValue, boxingEnabled, callBoxRuntime, isValuePointer, valuePointer } from '../value-emit.js';

/**
 * `Object.create(proto)` and `Object.getPrototypeOf(o)`. The object runtime does it for what is typed as an object; what is only known at run
 * time goes to the function the extension registered (`null` as a prototype, a function's). Plain JavaScript always asks that one for a
 * prototype: an object without one of its own has the last of every chain, which is linked with it.
 */
export function emitPrototypeOperation(expression: Located & CallExpression<any, any>, operation: 'create' | 'getPrototypeOf', context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
{
    const operand = walker.emit(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
    if (!operand.success || !isValue(operand.output))
        return operand.success ? context.reportRecoverableError(`Object.${operation} argument did not produce a value`, expression.loc) : operand;
    const value = operand.output;
    const object = asPlainObject(context, value);
    const dynamic = isValuePointer(value.type) || (value as { nullLiteral?: boolean }).nullLiteral || !object
        || operation === 'getPrototypeOf' && /\.[cm]?js$/.test(context.options.source ?? '');
    const runtime = prototypeFunctions()?.[operation];
    if (dynamic && runtime && boxingEnabled(context))
    {
        const boxed = boxValue(context, value);
        if (boxed)
            return context.pass(callBoxRuntime(context, runtime, [boxed], operation === 'create' ? jsObjectPointer : valuePointer));
    }
    if (!object)
        return context.reportRecoverableError(`Object.${operation} needs an object`, expression.loc);
    return context.pass(callRuntime(context, `JSObject.${operation}`, [asPointer(context, object, jsObjectPointer)], jsObjectPointer)!);
}
