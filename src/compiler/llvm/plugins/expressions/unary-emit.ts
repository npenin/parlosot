import { emitClone, type CloneMark } from '../ownership/drops.js';
import { boxValue } from '../value-emit.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { UnaryExpression } from '../../../../parser/expressions/unary-expression.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { Operator } from '../../../semantic/plugins/type-inference/_types.js';
import { i1Type, isValue, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import type { ASTNode } from '../../../../shared/extensions.js';
import { asPlainObject, functionProps, isFunctionValue, emitWriteTarget, callMethod, emitDeleteProperty, emitDynamicKey, plainClassOf } from '../statements/plain-class.js';
import type { PipelineContext } from '../../../../pipeline/types.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';

type UnaryExpressionWithOverloads = UnaryExpression & {
    overloads?: Operator<any, ExpressionLite>[];
};

function isLLVMIRValue(value: unknown): value is LLVMIRValue
{
    if (typeof value !== 'object' || value === null || !('kind' in value))
        return false;
    switch (value.kind)
    {
        case 'const-int':
        case 'const-float':
        case 'const-bool':
        case 'const-null':
        case 'var':
        case 'ssa':
            return true;
        default:
            return false;
    }
}

import { constantStringOf } from '../parser/member-emit.js';
import { emitCStringLiteral } from '../operators/ecmascript-string-cstring.js';

export class UnaryExpressionEmitPlugin extends LLVMEmitPlugin<Located & UnaryExpressionWithOverloads>
{
    can_emit(node: LocatedASTNode, _context: PipelineContext<any>): node is Located & UnaryExpressionWithOverloads
    {
        return 'type' in node
            && node.type === ExpressionType.UnaryExpression
            && 'overloads' in node
            && Array.isArray(node.overloads)
            && node.overloads.some(operator => typeof operator.emit === 'function');
    }

    emit(expression: Located & UnaryExpressionWithOverloads, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        if (expression.operator === 'delete')
            return this.emitDelete(expression, context, walker);
        const operator = expression.overloads?.find(candidate => typeof candidate.emit === 'function');
        if (!operator?.emit)
            return context.reportRecoverableError(`Unary operator '${expression.operator}' has no LLVM emit handler`, expression.loc);

        // text known at compile time (`"x"`, `Gesture.Tap`) read as a `cstring`: bytes in the program, no string object built
        const converted = (operator as { returnType?: { kind?: string; native?: { kind?: string } } }).returnType;
        if (expression.operator === '<>' && converted?.kind === 'native' && converted.native?.kind === 'cstring')
        {
            const text = constantStringOf(expression.operand, context);
            if (text !== undefined)
                return context.pass(emitCStringLiteral(context, text));
        }

        const operandResult = walker.emit(expression.operand, context, walker);
        if (!operandResult.success)
            return operandResult;
        if (!isLLVMIRValue(operandResult.output))
            return context.reportRecoverableError(`Operand of '${expression.operator}' did not produce an LLVM value`, expression.loc);

        // `clone` of an object: the ownership analysis says how to duplicate it
        const clone = (expression as { ownershipClone?: CloneMark }).ownershipClone;
        if (clone)
            return context.pass(emitClone(context, operandResult.output, clone));

        // Emitting an identifier already loads it from its stack slot, so only a
        // `var` value (not yet loaded) still refers to the variable's storage.
        const isVariableReference = operandResult.output.kind === 'var';
        const emitHook = operator.emit as unknown as (context: unknown, operand: unknown, expression: unknown, options: { isVariableReference: boolean }) => unknown;
        const emitted = emitHook(context, operandResult.output, expression.operand, { isVariableReference });
        if (!isLLVMIRValue(emitted))
        {
            if (typeof emitted === 'object'
                && emitted !== null
                && 'error' in emitted
                && typeof emitted.error === 'string')
                return context.reportRecoverableError(emitted.error, expression.loc);
            return context.reportRecoverableError(`Unary operator '${expression.operator}' did not produce an LLVM value`, expression.loc);
        }

        return context.pass(emitted);
    }

    /** `delete o.name` / `delete o[key]`: `__delete(key)` when the class defines that hook, else the removal of an own property of a plain object */
    private emitDelete(expression: Located & UnaryExpressionWithOverloads, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const target = expression.operand as unknown;
        if (!(target instanceof MemberExpression))
            return context.reportRecoverableError("'delete' needs a property access (`delete o.x` or `delete o[k]`)", expression.loc);
        const objectResult = walker.emit(target.source as ASTNode as LocatedASTNode, context, walker);
        if (!objectResult.success || !isValue(objectResult.output))
            return objectResult.success ? context.reportRecoverableError("The object of 'delete' did not produce a value", expression.loc) : objectResult;
        const keyResult = walker.emit(target.member as ASTNode as LocatedASTNode, context, walker);
        if (!keyResult.success || !isValue(keyResult.output))
            return keyResult.success ? context.reportRecoverableError("The property key of 'delete' did not produce a value", expression.loc) : keyResult;
        const cls = plainClassOf(context, target.source);
        if (cls?.instanceType.kind === 'object' && cls.instanceType.properties.has('__delete'))
            return context.pass(callMethod(context, objectResult.output, '__delete', i1Type, [{ name: 'key', type: keyResult.output.type }], [keyResult.output])!);
        const held = isFunctionValue(context, target.source) ? functionProps(context, objectResult.output) : objectResult.output;
        if (asPlainObject(context, held) || held !== objectResult.output)
        {
            // (a number names the property its text names)
            const given = keyResult.output.type.kind === 'ptr' ? keyResult.output : boxValue(context, keyResult.output) ?? keyResult.output;
            const key = emitDynamicKey(context, given);
            return context.pass(emitDeleteProperty(context, emitWriteTarget(context, held, () => key, true), key));
        }
        return context.reportRecoverableError("'delete' is only supported on a property of a plain object", expression.loc);
    }
}
