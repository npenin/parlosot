import { declareRuntimeFunction } from '../runtime-declare.js';
import { toSlot } from '../slots.js';
import { boxingEnabled, boxValue, callBoxRuntime, callValueFunction, isValuePointer, valuePointer } from '../value-emit.js';
import { getSemanticType } from '../type-inference/inferred-type.js';
import { ensureFunctionDeclared } from '../statements/vtable.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { arrayElementType, emitArrayFieldPointer, isLLVMArrayType, isTypedArrayStruct, slotAddress, typedArrayData, unsignedIndex, checkTypedArrayIndex } from '../parser/array-emit.js';
import { emitTruthiness } from '../../truthiness.js';
import { isStructValue, structAddress } from '../value-types.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { emitNumberBitOp, emitPower, isBitOperator } from '../../int32.js';
import type { BinaryExpression } from '../../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Operator, Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { ClassType } from '../../../semantic/plugins/type-inference/_types.js';
import { convertResult } from '../erasure.js';
import { emitFree, releaseLocal } from '../ownership/drops.js';
import { functionProps, isFunctionValue, emitInstanceOf, asPlainObject, emitHasProperty, callMethod, classOf, callAccessor, emitDynamicKey, emitSingletonAccessor, plainClassOf, writeProperty, writePropertyByKey } from '../statements/plain-class.js';
import { concreteForSlot, convertArgument, isTypeParameter, isBoxedTypeParameter } from '../erasure.js';
import { erasedSlotType } from '../type-inference/inferred-type.js';
import { emitMethodCallOn } from '../statements/vtable.js';
import { definingRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { elementAddress, inlineArrayTypeOf } from '../parser/inline-array-emit.js';
import { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import type { Statement } from '../../../../parser/statements/index.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { f64Type, i1Type, isValue, type LLVMIRBinaryOp, type LLVMIRFCmp, type LLVMIRICmp, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { PipelineContext } from '../../../../pipeline/types.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { pointeeOf, isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

const integerComparisons: Record<string, LLVMIRICmp['cond']> = {
    '==': 'eq',
    '===': 'eq',
    '!=': 'ne',
    '!==': 'ne',
};

const floatComparisons: Record<string, LLVMIRFCmp['cond']> = {
    '==': 'oeq',
    '===': 'oeq',
    // unordered: `NaN !== NaN` is true
    '!=': 'une',
    '!==': 'une',
    '<': 'olt',
    '<=': 'ole',
    '>': 'ogt',
    '>=': 'oge',
};

/** whether a value of type `value` is held as it is by a slot of type `slot` */
function isSameOperandType(value: LLVMIRType, slot: LLVMIRType): boolean
{
    if (value.kind !== slot.kind)
        return false;
    if (value.kind !== 'ptr' || slot.kind !== 'ptr')
        return true;
    return value.to.kind === 'struct' && slot.to.kind === 'struct' && value.to.name === slot.to.name;
}

export class BinaryExpressionEmitPlugin extends LLVMEmitPlugin<Located & BinaryExpression<any>>
{
    can_emit(node: LocatedASTNode, context: PipelineContext<any>): node is Located & BinaryExpression<any>
    {
        // Also handles AssignmentExpression: operators such as `++` or `+=` are
        // desugared into one during type inference, and it has the same left/right shape.
        return context.currentPhase === 'emit'
            && 'type' in node
            && (node.type === ExpressionType.BinaryExpression || node.type === ExpressionType.AssignmentExpression);
    }

    emit(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        if (expression.operator === '=' || (expression as ExpressionLite).type === ExpressionType.AssignmentExpression)
            return this.emitAssignment(expression, context, walker);
        if (expression.operator === '&&' || expression.operator === '||')
        {
            if (!(expression as { logicalAssignment?: boolean }).logicalAssignment)
                return this.emitShortCircuit(expression, context, walker);
            return this.emitLogicalAssignment(expression, context, walker);
        }
        if (expression.operator === 'instanceof')
        {
            // `x instanceof Foo`: is `Foo.prototype` on x's prototype chain (plain classes)
            const className = (expression.right as unknown as { name?: unknown }).name;
            const cls = typeof className === 'string' ? lookupRegisteredClass(className) : undefined;
            // a native class has no prototype: a value (`any`) may still tell, when the runtime has a test for it (`Value.isMap`)
            if (cls?.native !== false && typeof className === 'string' && declareRuntimeFunction(context, `Value.is${className}`))
            {
                const value = walker.emit(expression.left, context, walker);
                if (!value.success || !isValue(value.output))
                    return value.success ? context.reportRecoverableError("Left operand of 'instanceof' did not produce a value", expression.loc) : value;
                if (isValuePointer(value.output.type))
                    return context.pass(callValueFunction(context, `is${className}`, [value.output], i1Type));
            }
            if (cls?.native !== false)
                return context.reportRecoverableError(`'instanceof' is only supported for plain classes (not '${String(className)}')`, expression.loc);
            const operand = walker.emit(expression.left, context, walker);
            if (!operand.success || !isValue(operand.output))
                return operand.success ? context.reportRecoverableError("Left operand of 'instanceof' did not produce a value", expression.loc) : operand;
            // an `any` holds its object in a box
            const boxed = isValuePointer(operand.output.type) ? asPlainObject(context, operand.output) : undefined;
            return context.pass(emitInstanceOf(context, boxed ?? operand.output, cls.name));
        }

        if (expression.operator === 'in')
        {
            // `key in object` on a plain object: `__has(key)` when the class defines that property hook, else the own / inherited property test
            const keyResult = walker.emit(expression.left, context, walker);
            const objectResult = keyResult.success ? walker.emit(expression.right, context, walker) : keyResult;
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError("Left operand of 'in' did not produce a value", expression.loc) : keyResult;
            if (!objectResult.success || !isValue(objectResult.output))
                return objectResult.success ? context.reportRecoverableError("Right operand of 'in' did not produce a value", expression.loc) : objectResult;
            const cls = plainClassOf(context, expression.right);
            if (cls?.instanceType.kind === 'object' && cls.instanceType.properties.has('__has'))
                return context.pass(callMethod(context, objectResult.output, '__has', i1Type, [{ name: 'key', type: keyResult.output.type }], [keyResult.output])!);
            const plain = asPlainObject(context, objectResult.output);
            if (plain)
                return context.pass(emitHasProperty(context, plain, emitDynamicKey(context, keyResult.output)));
            return context.reportRecoverableError("'in' is only supported on plain objects", expression.loc);
        }

        const leftResult = walker.emit(expression.left, context, walker);
        if (!leftResult.success)
            return leftResult;
        if (!isValue(leftResult.output))
            return context.reportRecoverableError(`Left operand of '${expression.operator}' did not produce a value`, expression.loc);

        const rightResult = walker.emit(expression.right, context, walker);
        if (!rightResult.success)
            return rightResult;
        if (!isValue(rightResult.output))
            return context.reportRecoverableError(`Right operand of '${expression.operator}' did not produce a value`, expression.loc);

        // an operator declared with its own `emit` (`RawPointer<T> + u32`): the overload the operand types select emits itself
        const declared = (expression as { overloads?: Operator<LLVMIRType, ExpressionLite>[] }).overloads;
        if (declared?.some(candidate => typeof candidate.emit === 'function'))
        {
            const semanticContext = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType> | undefined;
            const chosen = semanticContext?.findOverloadOf?.(expression, declared, [expression.left, expression.right]) as Operator<LLVMIRType, ExpressionLite> | undefined;
            if (chosen?.emit)
            {
                const emitHook = chosen.emit as unknown as (context: LLVMCodeGenContext, left: LLVMIRValue, right: LLVMIRValue, expression: unknown) => LLVMIRValue;
                return context.pass(emitHook(context, leftResult.output, rightResult.output, expression));
            }
        }

        // an `any` / `unknown` operand: both sides are boxed and compared by tag and content (`Value.strictEquals`)
        const isEquality = ['==', '===', '!=', '!=='].includes(expression.operator);
        if (isEquality && boxingEnabled(context) && (isValuePointer(leftResult.output.type) || isValuePointer(rightResult.output.type)))
        {
            const isUndefinedLiteral = (operand: unknown): boolean => operand instanceof ParameterExpression && operand.name === 'undefined' && !(operand as { isNull?: boolean }).isNull;
            const nullValue: LLVMIRValue = { kind: 'const-null', type: valuePointer };
            const left = isUndefinedLiteral(expression.left) ? nullValue : boxValue(context, leftResult.output);
            const right = isUndefinedLiteral(expression.right) ? nullValue : boxValue(context, rightResult.output);
            if (!left || !right)
                return context.reportRecoverableError(`Operands of '${expression.operator}' cannot be boxed`, expression.loc);
            const equal = callValueFunction(context, expression.operator === '==' || expression.operator === '!=' ? 'looseEquals' : 'strictEquals', [left, right], i1Type);
            if (!expression.operator.startsWith('!'))
                return context.pass(equal);
            const negated = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'icmp', result: negated, type: i1Type, cond: 'eq', left: equal, right: { kind: 'const-int', value: 0, type: i1Type } });
            return context.pass({ kind: 'ssa', name: negated, type: i1Type });
        }

        // `a + b` with an operand only known at run time (the `any + any` overload): text or a sum, decided by `Value.add`
        if (expression.operator === '+' && boxingEnabled(context) && (isValuePointer(leftResult.output.type) || isValuePointer(rightResult.output.type)))
        {
            const left = boxValue(context, leftResult.output);
            const right = boxValue(context, rightResult.output);
            if (!left || !right)
                return context.reportRecoverableError(`Operands of '+' cannot be boxed`, expression.loc);
            return context.pass(callValueFunction(context, 'add', [left, right], valuePointer));
        }

        // `a == b` on strings the operator table did not catch (`string | undefined` operands): content equality
        const isStringPointer = (type: LLVMIRType): boolean => type.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.ECMAScriptString';
        const equalityMethod = { '==': 'equals', '===': 'equals', '!=': 'notEquals', '!==': 'notEquals' }[expression.operator];
        if (equalityMethod && isStringPointer(leftResult.output.type) && isStringPointer(rightResult.output.type))
        {
            const callee = ensureFunctionDeclared(context, `ECMAScriptString.${equalityMethod}`);
            if (callee)
            {
                const result = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'call', result,
                    func: { kind: 'var', name: callee.name, type: { kind: 'function', returnType: callee.returnType, parameters: callee.parameters } },
                    args: [leftResult.output, rightResult.output], type: callee.returnType,
                });
                return context.pass({ kind: 'ssa', name: result, type: callee.returnType });
            }
        }

        const leftIsUndefined = expression.left instanceof ParameterExpression && expression.left.name === 'undefined';
        const rightIsUndefined = expression.right instanceof ParameterExpression && expression.right.name === 'undefined';
        let operandType: LLVMIRType | undefined = leftIsUndefined
            ? rightResult.output.type
            : context.getType(expression.left) ?? leftResult.output.type;
        // `0 - x` with a floating-point `x`: the whole operation is floating-point.
        const rightType = rightIsUndefined ? undefined : context.getType(expression.right) ?? rightResult.output.type;
        if (operandType && rightType && !leftIsUndefined
            && (rightType.kind === 'float' || rightType.kind === 'double')
            && operandType.kind !== 'float' && operandType.kind !== 'double' && !isPointer(operandType))
            operandType = rightType;
        // `<` on a boxed operand (`number | undefined`, `any`) compares numbers, not the words: `undefined < 1` is false
        if (['<', '<=', '>', '>='].includes(expression.operator) && boxingEnabled(context)
            && (isValuePointer(leftResult.output.type) || isValuePointer(rightResult.output.type)))
            operandType = f64Type;
        if (!operandType)
            return context.reportRecoverableError(`Unable to determine operand type for '${expression.operator}'`, expression.loc);

        const pointerComparison = isPointer(operandType)
            && (expression.operator === '==' || expression.operator === '===' || expression.operator === '!=' || expression.operator === '!==');
        const leftValue = pointerComparison && leftIsUndefined
            ? { kind: 'const-null' as const, type: operandType }
            : leftResult.output;
        // `undefined` for a number is NaN (what a caller passes for a missing numeric argument)
        if ((leftIsUndefined || rightIsUndefined) && (operandType.kind === 'double' || operandType.kind === 'float')
            && ['===', '==', '!==', '!='].includes(expression.operator))
        {
            const other = leftIsUndefined ? rightResult.output : leftResult.output;
            const tested = this.coerceValue(other, operandType, context) ?? other;
            const unordered = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'fcmp', result: unordered, type: operandType,
                cond: expression.operator.startsWith('!') ? 'ord' : 'uno', left: tested, right: tested,
            });
            return context.pass({ kind: 'ssa', name: unordered, type: i1Type });
        }
        const rightValue = pointerComparison && rightIsUndefined
            ? { kind: 'const-null' as const, type: operandType }
            : this.coerceValue(rightResult.output, operandType, context);
        const coercedLeftValue = pointerComparison && rightIsUndefined
            ? leftValue
            : leftIsUndefined
                ? leftValue
                : this.coerceValue(leftValue, operandType, context);
        if (!rightValue || !coercedLeftValue)
            return context.reportRecoverableError(`Operands of '${expression.operator}' have incompatible types`, expression.loc);

        const resultType = context.getType(expression);
        if (!resultType)
            return context.reportRecoverableError(`Unable to determine result type for '${expression.operator}'`, expression.loc);

        // `number` bit operators and `**` are not single instructions on a double
        const numberResult = resultType.kind === 'double' || resultType.kind === 'float';
        if (expression.operator === '**' || (numberResult && isBitOperator(expression.operator)))
        {
            const computed = expression.operator === '**'
                ? emitPower(leftResult.output, rightResult.output, context)
                : emitNumberBitOp(expression.operator, leftResult.output, rightResult.output, context);
            const converted = computed && this.coerceValue(computed, resultType, context);
            return converted ? context.pass(converted) : context.reportRecoverableError(`Operands of '${expression.operator}' must be numbers`, expression.loc);
        }

        const result = context.nextSSA();
        const floatingPoint = operandType.kind === 'float' || operandType.kind === 'double';
        const unsigned = operandType.kind.startsWith('u');
        const comparison = floatingPoint
            ? floatComparisons[expression.operator]
            : integerComparisons[expression.operator]
                ?? ({
                    '<': unsigned ? 'ult' : 'slt',
                    '<=': unsigned ? 'ule' : 'sle',
                    '>': unsigned ? 'ugt' : 'sgt',
                    '>=': unsigned ? 'uge' : 'sge',
                } satisfies Partial<Record<string, LLVMIRICmp['cond']>>)[expression.operator];

        if (comparison)
        {
            const instruction: LLVMIRICmp | LLVMIRFCmp = floatingPoint
                ? { kind: 'fcmp', result, type: operandType, cond: comparison as LLVMIRFCmp['cond'], left: coercedLeftValue, right: rightValue }
                : { kind: 'icmp', result, type: operandType, cond: comparison as LLVMIRICmp['cond'], left: coercedLeftValue, right: rightValue };
            context.currentBlock!.instructions.push(instruction);
            return context.pass({ kind: 'ssa', name: result, type: i1Type });
        }

        // `0 - 1` (int literals) typed `number`: the instruction is chosen by the result type
        const op = this.getBinaryOp(expression.operator, resultType.kind === 'float' || resultType.kind === 'double' ? resultType : operandType);
        if (!op)
            return context.reportRecoverableError(`LLVM binary operator '${expression.operator}' is not supported`, expression.loc);

        // The instruction operates on `resultType`: both operands must have that type
        // (e.g. an i32 variable used in an expression inferred as i64).
        const binopLeft = this.coerceValue(coercedLeftValue, resultType, context);
        const binopRight = this.coerceValue(rightValue, resultType, context);
        if (!binopLeft || !binopRight)
            return context.reportRecoverableError(`Operands of '${expression.operator}' cannot be converted to ${resultType.kind}`, expression.loc);

        // Allocated after the casts above: unnamed LLVM values must be numbered in definition order.
        const binopResult = context.nextSSA();
        const instruction: LLVMIRBinaryOp = {
            kind: 'binop',
            op,
            result: binopResult,
            type: resultType,
            left: binopLeft,
            right: binopRight,
        };
        context.currentBlock!.instructions.push(instruction);
        return context.pass({ kind: 'ssa', name: binopResult, type: resultType });
    }

    private plainTarget(left: MemberExpression<any, any, any>, context: LLVMCodeGenContext): ClassType<any> | undefined
    {
        const isNamed = left.member.type === ExpressionType.ConstantExpression && typeof (left.member as { value?: unknown }).value === 'string';
        if (!isNamed)
            return undefined;
        const named = plainClassOf(context, left.source);
        if (named)
            return named;
        // a JSObject pointer the inference could not name (`list[i].field = v`) is still a plain object
        const type = classOf(context, left.source) ? undefined : context.getType(left.source);
        // a tagged `any` / `unknown` value (`result.loc = ..`): unboxed to its object, the slot holds a box
        return type?.kind === 'ptr' && type.to.kind === 'struct' && (type.to.name === 'class.JSObject' || type.to.name === 'class.Value')
            ? { kind: 'class', name: 'JSObject', native: false } as unknown as ClassType<any>
            : undefined;
    }

    /** `o[key] = ...` where `o` is a plain object and `key` is not a name/number constant */
    /** `a[i]` where `a` is an inline array (a field stored in the struct) */
    private inlineElementTarget(left: MemberExpression<any, any, any>, context: LLVMCodeGenContext): boolean
    {
        const member = left.member as unknown as { type: unknown; value?: unknown };
        const isIndexAccess = member.type !== ExpressionType.ConstantExpression || typeof member.value !== 'string';
        return isIndexAccess && !!inlineArrayTypeOf(left.source as ASTNode, context);
    }

    private dynamicKeyTarget(left: MemberExpression<any, any, any>, context: LLVMCodeGenContext): boolean
    {
        const member = left.member as { type?: string; value?: unknown };
        if (member.type === ExpressionType.ConstantExpression && typeof member.value !== 'undefined')
            return false;
        const memberType = context.getType(left.member);
        if (memberType?.kind === 'i32' || memberType?.kind === 'double' || memberType?.kind === 'i64' || memberType?.kind === 'i8' || memberType?.kind === 'i1')
            return false;
        const type = classOf(context, left.source) ? undefined : context.getType(left.source);
        return type?.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.JSObject';
    }

    /** `o[key] = ...` where `o` is an `any` / `unknown` box and `key` is not a number: the property is set at run time */
    private anyKeyTarget(left: MemberExpression<any, any, any>, context: LLVMCodeGenContext): boolean
    {
        const member = left.member as { type?: string; value?: unknown };
        if (member.type === ExpressionType.ConstantExpression)
            return false;
        const memberType = context.getType(left.member);
        if (!memberType || memberType.kind === 'i32' || memberType.kind === 'double' || memberType.kind === 'i64' || memberType.kind === 'i8' || memberType.kind === 'i1')
            return false;
        const type = context.getType(left.source);
        return !!type && isValuePointer(type);
    }

    /** `Class.field = ...` where `Class` is a plain class: the static property lives on its constructor object */
    private plainStaticClass(left: MemberExpression<any, any, any>, context: LLVMCodeGenContext): ClassType<any> | undefined
    {
        const source = left.source as { type?: string; name?: unknown };
        if (source.type !== 'param' || typeof source.name !== 'string' || context.lookupVariable(source.name))
            return undefined;
        const cls = lookupRegisteredClass(String(source.name).replace(/^#/, ''));
        const field = (left.member as { value?: unknown }).value;
        if (cls?.native !== false || typeof field !== 'string' || cls.staticType.kind !== 'object')
            return undefined;
        const descriptor = cls.staticType.properties.get(field);
        if (descriptor && (descriptor.type.kind !== 'function' || cls.staticFields?.has(field)))
            return cls;
        return undefined;
    }

    /** `Class.field = ...` on a static property: the name of the global holding it. */
    private staticTarget(left: MemberExpression<any, any, any>, context: LLVMCodeGenContext): string | undefined
    {
        const source = left.source as { type?: string; name?: unknown };
        if (source.type !== 'param' || typeof source.name !== 'string' || context.lookupVariable(source.name))
            return undefined;
        const cls = lookupRegisteredClass(String(source.name).replace(/^#/, ''));
        const field = (left.member as { value?: unknown }).value;
        if (!cls || typeof field !== 'string' || cls.staticType.kind !== 'object')
            return undefined;
        const descriptor = cls.staticType.properties.get(field);
        return descriptor && (descriptor.type.kind !== 'function' || cls.staticFields?.has(field)) ? `${cls.name}.${field}` : undefined;
    }

    /** `a && b` / `a || b` on any operands (JS truthiness); `b` is only evaluated when `a` does not decide */
    /**
     * `a && b` is `b` when `a` is truthy, else `a` (`""`, `0`) if the result can hold it, else the absent value;
     * `a || b` is `a` when truthy, else `b`: the value lives in a slot of the result type
     */
    private emitShortCircuitValue(expression: BinaryExpression<ExpressionLite>, left: LLVMIRValue, leftTruth: LLVMIRValue, resultType: LLVMIRType, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const instructions = () => context.currentBlock!.instructions;
        const slot = context.nextSSA();
        instructions().push({ kind: 'alloca', result: slot, type: resultType });
        const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: resultType } };
        const absent: LLVMIRValue = isPointer(resultType) ? { kind: 'const-null', type: resultType } : resultType.kind === 'double' || resultType.kind === 'float' ? { kind: 'const-float', value: 0, type: resultType } : { kind: 'const-int', value: 0, type: resultType } as LLVMIRValue;
        const isAnd = expression.operator === '&&';
        // the `undefined` literal is the absent value of a pointer result. A number constant is not (`n || 7`): it goes
        // there as the double a `number` is, never as the pointer 7
        const constantBase = (node: ExpressionLite): string | undefined =>
        {
            const type = this.semanticTypeOf(node, context);
            const base = type?.kind === 'literal' ? type.parent as Type<any> : type;
            return base?.kind === 'primitive' ? base.name : undefined;
        };
        const toResult = (value: LLVMIRValue, node: ExpressionLite): LLVMIRValue =>
        {
            const name = constantBase(node);
            if (value.kind === 'const-int' && isPointer(resultType) && name !== 'number' && name !== 'boolean')
                return { kind: 'const-null', type: resultType };
            if ((name === 'number' || resultType.kind === 'double') && value.type.kind !== 'double' && value.type.kind !== 'i1' && !isPointer(value.type))
                value = coerceNumeric(value, f64Type, context) ?? value;
            return isValuePointer(resultType) && !isValuePointer(value.type) ? convertArgument(context, value, resultType) : convertResult(context, value, resultType);
        };
        // the operand kept as the result when the test decides. An `a` of another type (`flag && name`) has no
        // place in the slot of `b`'s type: the absent value stands for it
        const keepsLeft = !isAnd || isValuePointer(resultType) || isSameOperandType(left.type, resultType);
        instructions().push({ kind: 'store', value: keepsLeft ? toResult(left, expression.left) : absent, ptr: slotValue });
        const rightLabel = context.nextLabel('sc_right'), endLabel = context.nextLabel('sc_end');
        instructions().push(isAnd
            ? { kind: 'condbr', condition: leftTruth, thenLabel: rightLabel, elseLabel: endLabel }
            : { kind: 'condbr', condition: leftTruth, thenLabel: endLabel, elseLabel: rightLabel }, { kind: 'label', text: rightLabel });
        const right = walker.emit(expression.right, context, walker);
        if (!right.success || !isValue(right.output))
            return right.success ? context.reportRecoverableError(`Right operand of '${expression.operator}' did not produce a value`, expression.loc) : right;
        instructions().push({ kind: 'store', value: toResult(right.output, expression.right), ptr: slotValue }, { kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
        const result = context.nextSSA();
        instructions().push({ kind: 'load', result, type: resultType, ptr: slotValue });
        return context.pass({ kind: 'ssa', name: result, type: resultType });
    }

    /**
     * `o().p ||= v` reads and writes the same place: the object and the key of the target are evaluated here, once
     * (`context.precomputed`), before the branch. Constants (`.name`) and class names (`Class.field`) are not values.
     */
    private emitLogicalAssignment(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const held: object[] = [];
        try
        {
            const left = expression.left as ExpressionLite;
            const parts = left instanceof MemberExpression ? [left.source, left.member] as unknown as (LocatedASTNode & { type?: string; name?: unknown })[] : [];
            for (const part of parts)
            {
                if (part.type === ExpressionType.ConstantExpression || part instanceof ParameterExpression && !context.lookupVariable(String(part.name)))
                    continue;
                const result = walker.emit(part, context, walker);
                if (!result.success || !isValue(result.output))
                    return result.success ? context.reportRecoverableError('Assignment target did not produce a value', expression.loc) : result;
                context.precomputed.set(part, result.output);
                held.push(part);
            }
            return this.emitShortCircuit(expression, context, walker);
        }
        finally
        {
            for (const part of held)
                context.precomputed.delete(part);
        }
    }

    private emitShortCircuit(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const left = walker.emit(expression.left, context, walker);
        if (!left.success || !isValue(left.output))
            return left.success ? context.reportRecoverableError(`Left operand of '${expression.operator}' did not produce a value`, expression.loc) : left;
        const leftTruth = emitTruthiness(left.output, context);
        if (!leftTruth)
            return context.reportRecoverableError(`Left operand of '${expression.operator}' cannot be used as a condition`, expression.loc);
        const instructions = () => context.currentBlock!.instructions;
        // `x && f(x)` / `x || y` on operands that are not booleans: the result is the value of one operand
        const resultType = context.getType(expression) as LLVMIRType | undefined;
        if (resultType && resultType.kind !== 'i1' && resultType.kind !== 'void' && resultType.kind !== 'opaque')
            return this.emitShortCircuitValue(expression, left.output, leftTruth, resultType, context, walker);
        const slot = context.nextSSA();
        instructions().push({ kind: 'alloca', result: slot, type: i1Type });
        const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: i1Type } };
        instructions().push({ kind: 'store', value: leftTruth, ptr: slotValue });
        const rightLabel = context.nextLabel('sc_right'), endLabel = context.nextLabel('sc_end');
        instructions().push(expression.operator === '&&'
            ? { kind: 'condbr', condition: leftTruth, thenLabel: rightLabel, elseLabel: endLabel }
            : { kind: 'condbr', condition: leftTruth, thenLabel: endLabel, elseLabel: rightLabel }, { kind: 'label', text: rightLabel });
        const right = walker.emit(expression.right, context, walker);
        if (!right.success || !isValue(right.output))
            return right.success ? context.reportRecoverableError(`Right operand of '${expression.operator}' did not produce a value`, expression.loc) : right;
        const rightTruth = emitTruthiness(right.output, context);
        if (!rightTruth)
            return context.reportRecoverableError(`Right operand of '${expression.operator}' cannot be used as a condition`, expression.loc);
        instructions().push({ kind: 'store', value: rightTruth, ptr: slotValue }, { kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
        const result = context.nextSSA();
        instructions().push({ kind: 'load', result, type: i1Type, ptr: slotValue });
        return context.pass({ kind: 'ssa', name: result, type: i1Type });
    }

    /** the plain class of `left.source` when it defines `__set` and does not declare the assigned name */
    private setHookTarget(left: MemberExpression<any, any, any>, context: LLVMCodeGenContext): boolean
    {
        const cls = plainClassOf(context, left.source);
        if (cls?.instanceType.kind !== 'object' || !cls.instanceType.properties.has('__set'))
            return false;
        const member = left.member as { type?: string; value?: unknown };
        const name = member.type === ExpressionType.ConstantExpression ? member.value : undefined;
        return !(typeof name === 'string' && (cls.instanceType.properties.has(name) || name.startsWith('__') || cls.accessors?.has(name)));
    }

    /** the assigned location is typed `unknown` / `any` (a record value, a field): its slot holds a tagged box (the read side expects a `Value*`) */
    private holdsBoxes(left: ExpressionLite, context: LLVMCodeGenContext): boolean
    {
        if (!boxingEnabled(context))
            return false;
        const type = this.semanticTypeOf(left, context);
        return isValuePointer(context.getType(left)) || type?.kind === 'primitive' && (type.name === 'unknown' || type.name === 'any');
    }

    private semanticTypeOf(node: ExpressionLite, context: LLVMCodeGenContext): Type<any> | undefined
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        return typeContext ? getSemanticType(typeContext, node as unknown as LocatedASTNode) : undefined;
    }

    private emitAssignment(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        // `x++` / `x--` evaluate to the value before the update
        let previousValue: LLVMIRValue | undefined;
        if ((expression as { postfix?: boolean }).postfix)
        {
            const previousResult = walker.emit(expression.left, context, walker);
            if (!previousResult.success)
                return previousResult;
            if (isValue(previousResult.output))
                previousValue = previousResult.output;
        }

        const rightResult = walker.emit(expression.right, context, walker);
        if (!rightResult.success)
            return rightResult;
        if (!isValue(rightResult.output))
            return context.reportRecoverableError('Assignment value did not produce an LLVM value', expression.loc);

        // the ownership analysis: the previous value goes away, after the new one is computed
        const released = (expression as { ownershipRelease?: string }).ownershipRelease;
        if (released)
            releaseLocal(context, walker, released, (expression as { loc?: unknown }).loc, (expression as { ownershipGlue?: string }).ownershipGlue);
        // same for the object an owned field held
        const releasedField = (expression as { ownershipReleaseField?: string }).ownershipReleaseField;
        if (releasedField)
        {
            const previous = walker.emit(expression.left, context, walker);
            if (!previous.success || !isValue(previous.output))
                return context.reportRecoverableError('Cannot release the previous value of the field', (expression as unknown as { loc?: never }).loc);
            emitFree(context, previous.output, releasedField);
        }

        let pointer: LLVMIRValue | undefined;
        let targetType: LLVMIRType | undefined;
        let storedValue: LLVMIRValue | undefined;
        let slotStorage = false;

        if (expression.left instanceof ParameterExpression)
        {
            const variable = context.lookupVariable(expression.left.name);
            const ssa = context.getVariableSSA(expression.left.name);
            if (!variable || !ssa)
                return context.reportRecoverableError(`Cannot assign to unknown variable '${expression.left.name}'`, expression.left.loc);
            targetType = variable.type.kind === 'native' ? variable.type.native : undefined;
            pointer = context.variablePointer(expression.left.name, targetType ?? rightResult.output.type) as typeof pointer;
        }
        else if (expression.left instanceof MemberExpression && this.plainStaticClass(expression.left, context))
        {
            const cls = this.plainStaticClass(expression.left, context)!;
            const field = String((expression.left.member as { value?: unknown }).value);
            writeProperty(context, emitSingletonAccessor(context, cls.name, '__ctor'), field, rightResult.output, this.semanticTypeOf(expression.right, context));
            return context.pass(previousValue ?? rightResult.output);
        }
        else if (expression.left instanceof MemberExpression && this.setHookTarget(expression.left, context))
        {
            // property hook: `o[k] = v` / `o.name = v` on a plain class that defines `__set(key, value)` (`Proxy`) for a name the class does not declare
            const objectResult = walker.emit(expression.left.source, context, walker);
            const keyResult = walker.emit(expression.left.member as ASTNode as LocatedASTNode, context, walker);
            if (!objectResult.success || !isValue(objectResult.output))
                return objectResult.success ? context.reportRecoverableError('Assignment target source did not produce a value', expression.left.loc) : objectResult;
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError('The property key did not produce a value', expression.left.loc) : keyResult;
            const boxedValue = convertArgument(context, concreteForSlot(context, rightResult.output, this.semanticTypeOf(expression.right, context)), valuePointer);
            callMethod(context, objectResult.output, '__set', i1Type,
                [{ name: 'key', type: keyResult.output.type }, { name: 'value', type: valuePointer }], [keyResult.output, boxedValue]);
            return context.pass(previousValue ?? rightResult.output);
        }
        else if (expression.left instanceof MemberExpression && isFunctionValue(context, expression.left.source)
            && expression.left.member.type === ExpressionType.ConstantExpression && typeof (expression.left.member as { value?: unknown }).value === 'string')
        {
            // `f.name = value` on a function value: stored in its property bag
            const field = String((expression.left.member as { value?: unknown }).value);
            const functionResult = walker.emit(expression.left.source, context, walker);
            if (!functionResult.success || !isValue(functionResult.output))
                return functionResult.success ? context.reportRecoverableError('Assignment target source did not produce a value', expression.left.loc) : functionResult;
            writeProperty(context, functionProps(context, functionResult.output), field, rightResult.output, this.semanticTypeOf(expression.right, context));
            return context.pass(previousValue ?? rightResult.output);
        }
        else if (expression.left instanceof MemberExpression && this.plainTarget(expression.left, context))
        {
            // `object.name = value` on a plain class instance: setter through the prototype chain, else an own property
            const cls = this.plainTarget(expression.left, context)!;
            const field = String((expression.left.member as { value?: unknown }).value);
            const objectResult = walker.emit(expression.left.source, context, walker);
            if (!objectResult.success || !isValue(objectResult.output))
                return objectResult.success ? context.reportRecoverableError('Assignment target source did not produce a value', expression.left.loc) : objectResult;
            const semantic = this.semanticTypeOf(expression.right, context);
            if (cls.accessors?.get(field)?.set && !cls.accessors.get(field)!.static)
            {
                const argument = concreteForSlot(context, rightResult.output, semantic);
                callAccessor(context, objectResult.output, '__set_', field, { kind: 'void' }, [argument]);
            }
            else
            {
                // a field declared with a type parameter of a plain class holds a tagged box
                const declaredField = cls?.instanceType?.kind === 'object' ? cls.instanceType.properties.get(field)?.type : undefined;
                const boxed = isBoxedTypeParameter(declaredField) || this.holdsBoxes(expression.left, context) || (context.getType(expression.left.source) as { to?: { name?: string } } | undefined)?.to?.name === 'class.Value';
                const stored = boxed
                    ? convertArgument(context, concreteForSlot(context, rightResult.output, semantic), valuePointer)
                    : rightResult.output;
                writeProperty(context, asPlainObject(context, objectResult.output) ?? objectResult.output, field, stored, boxed ? undefined : semantic);
            }
            return context.pass(previousValue ?? rightResult.output);
        }
        else if (expression.left instanceof MemberExpression && this.dynamicKeyTarget(expression.left, context))
        {
            // `object[key] = value` on a plain object with a runtime key
            const objectResult = walker.emit(expression.left.source, context, walker);
            const keyResult = walker.emit(expression.left.member as ASTNode as LocatedASTNode, context, walker);
            if (!objectResult.success || !isValue(objectResult.output))
                return objectResult.success ? context.reportRecoverableError('Assignment target source did not produce a value', expression.left.loc) : objectResult;
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError('The property key did not produce a value', expression.left.loc) : keyResult;
            const holdsBoxes = this.holdsBoxes(expression.left, context);
            const semantic = this.semanticTypeOf(expression.right, context);
            const stored = holdsBoxes ? convertArgument(context, concreteForSlot(context, rightResult.output, semantic), valuePointer) : rightResult.output;
            writePropertyByKey(context, objectResult.output, emitDynamicKey(context, keyResult.output), stored, holdsBoxes ? undefined : semantic);
            return context.pass(previousValue ?? rightResult.output);
        }
        else if (expression.left instanceof MemberExpression && this.anyKeyTarget(expression.left, context))
        {
            // `value[key] = v` where both are known only at run time (`var o = {}; o[k] = v` in JavaScript)
            const objectResult = walker.emit(expression.left.source, context, walker);
            const keyResult = walker.emit(expression.left.member as ASTNode as LocatedASTNode, context, walker);
            if (!objectResult.success || !isValue(objectResult.output))
                return objectResult.success ? context.reportRecoverableError('Assignment target source did not produce a value', expression.left.loc) : objectResult;
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError('The property key did not produce a value', expression.left.loc) : keyResult;
            const stored = convertArgument(context, concreteForSlot(context, rightResult.output, this.semanticTypeOf(expression.right, context)), valuePointer);
            callBoxRuntime(context, 'AnyMembers.write', [objectResult.output, emitDynamicKey(context, keyResult.output), stored], { kind: 'void' });
            return context.pass(previousValue ?? rightResult.output);
        }
        else if (expression.left instanceof MemberExpression && this.staticTarget(expression.left, context))
        {
            const target = this.staticTarget(expression.left, context)!;
            const type = context.getType(expression.left);
            if (!type)
                return context.reportRecoverableError(`Unable to determine type of static '${target}'`, expression.left.loc);
            if (!context.module.globals.some(global => global.name === target))
                context.module.globals.push({ kind: 'global', name: target, type, external: true });
            targetType = type;
            pointer = { kind: 'var', name: target, type: { kind: 'ptr', to: type } };
        }
        else if (expression.left instanceof MemberExpression && this.inlineElementTarget(expression.left, context))
        {
            // `p.id[i] = v` on an inline array: the element of the array stored in the struct
            const element = elementAddress(expression.left, context, walker);
            if ('failure' in element)
                return element.failure;
            targetType = element.element;
            pointer = element.address;
        }
        else if (expression.left instanceof MemberExpression)
        {
            let sourceType = context.getType(expression.left.source);
            const sourceResult = walker.emit(expression.left.source, context, walker);
            if (!sourceResult.success)
                return sourceResult;
            if (!isValue(sourceResult.output))
                return context.reportRecoverableError('Assignment target source did not produce a value', expression.left.loc);
            // a field of a struct value: written where the value is (its variable); `this` of a struct's method is already its address
            if (isStructValue(sourceResult.output.type))
                sourceResult.output = structAddress(context, expression.left.source, sourceResult.output);
            if (isStructValue(sourceType) && isPointer(sourceResult.output.type))
                sourceType = sourceResult.output.type;

            const assignedMember = expression.left.member as unknown as { type: unknown; value?: unknown };
            const isIndexAccess = assignedMember.type !== ExpressionType.ConstantExpression
                || typeof assignedMember.value !== 'string';
            if (isIndexAccess)
            {
                if (!sourceType || !isPointer(sourceType))
                    return context.reportRecoverableError('Indexed assignment requires a pointer-backed value', expression.left.loc);
                const pointee = pointeeOf(sourceType);
                const indexResult = walker.emit(expression.left.member, context, walker);
                if (!indexResult.success || !isValue(indexResult.output))
                    return indexResult;

                let dataPointer = sourceResult.output;
                let elementType = pointee;
                let checkedArray: { source: LLVMIRValue; structType: LLVMIRType } | undefined;
                if (pointee.kind === 'opaque')
                {
                    elementType = { kind: 'i8' };
                    const castResult = context.nextSSA();
                    context.currentBlock!.instructions.push({
                        kind: 'cast',
                        op: 'bitcast',
                        result: castResult,
                        value: sourceResult.output,
                        toType: { kind: 'ptr', to: elementType },
                    });
                    dataPointer = { kind: 'ssa', name: castResult, type: { kind: 'ptr', to: elementType } };
                }
                if (isTypedArrayStruct(pointee) && context.getType(expression.left))
                {
                    elementType = context.getType(expression.left)!;
                    dataPointer = typedArrayData(context, sourceResult.output, pointee, elementType);
                    checkedArray = { source: sourceResult.output, structType: pointee };
                }
                else if (isLLVMArrayType(sourceType))
                {
                    const arrayElement = arrayElementType(context, expression.left.source);
                    if (!arrayElement)
                        return context.reportRecoverableError('Unable to determine array element type', expression.left.loc);
                    const bytePointer = { kind: 'ptr', to: { kind: 'i8' } } as const;
                    const dataField = emitArrayFieldPointer(context, sourceResult.output, 0, bytePointer);
                    const dataValue = context.nextSSA();
                    context.currentBlock!.instructions.push({ kind: 'load', result: dataValue, type: bytePointer, ptr: dataField });
                    // every element is one slot: the store goes through `toSlot`
                    dataPointer = { kind: 'ssa', name: dataValue, type: bytePointer };
                    elementType = arrayElement;
                    slotStorage = true;
                }
                else if (pointee.kind === 'struct')
                {
                    return context.reportRecoverableError(`Indexed assignment is not supported on this value`, expression.left.loc);
                }
                const rawAssignIndex = boxingEnabled(context) && isValuePointer(indexResult.output.type)
                    ? callValueFunction(context, 'toNumber', [indexResult.output], f64Type)
                    : indexResult.output;
                // (a `number` index of a native array as 64 bits: above 2^31 it is a large index, not a negative one)
                const assignIndex = rawAssignIndex.type.kind === 'double' || rawAssignIndex.type.kind === 'float'
                    ? coerceNumeric(rawAssignIndex, { kind: checkedArray ? 'i64' : 'i32' }, context) ?? rawAssignIndex
                    : unsignedIndex(context, rawAssignIndex);
                if (checkedArray)
                    checkTypedArrayIndex(context, checkedArray.source, checkedArray.structType, assignIndex);
                targetType = elementType;
                if (slotStorage)
                    pointer = slotAddress(context, dataPointer, assignIndex, elementType);
                else
                {
                    const elementPointer = context.nextSSA();
                    context.currentBlock!.instructions.push({
                        kind: 'gep',
                        result: elementPointer,
                        type: elementType,
                        ptr: dataPointer,
                        indices: [assignIndex],
                    });
                    pointer = { kind: 'ssa', name: elementPointer, type: { kind: 'ptr', to: targetType } };
                }
            }
            else if (sourceType?.kind === 'ptr' && sourceType.to.kind === 'struct')
            {
                const fieldMember = expression.left.member as unknown as { name?: unknown; value?: unknown };
                let fieldName: string | undefined = undefined;
                if (expression.left.member instanceof ParameterExpression)
                    fieldName = fieldMember.name as string;
                else if (fieldMember.value !== undefined)
                    fieldName = String(fieldMember.value);
                if (!fieldName)
                    return context.reportRecoverableError('Assignment target field must have a name', expression.left.loc);

                const accessorClass = lookupRegisteredClass(String(sourceType.to.name).replace(/^%?class\./, ''));
                if (accessorClass?.accessors?.get(fieldName)?.set && !accessorClass.accessors.get(fieldName)!.static)
                {
                    // (asked first: a `void` setter's `undefined` result and the `null` of a missing method are one value natively)
                    if (!definingRegisteredClass(accessorClass, `__set_${fieldName}`))
                        return context.reportRecoverableError(`Unable to call setter '${fieldName}'`, expression.left.loc);
                    emitMethodCallOn(context, sourceResult.output, accessorClass, `__set_${fieldName}`, [concreteForSlot(context, rightResult.output, this.semanticTypeOf(expression.right, context))]);
                    return context.pass(rightResult.output);
                }

                targetType = context.getType(expression.left);
                if (!targetType)
                    return context.reportRecoverableError(`Unable to determine type of field '${fieldName}'`, expression.left.loc);
                // a field declared with a type parameter holds a slot
                if (accessorClass?.instanceType.kind === 'object' && isTypeParameter(accessorClass.instanceType.properties.get(fieldName)?.type))
                {
                    storedValue = convertArgument(context, concreteForSlot(context, rightResult.output, this.semanticTypeOf(expression.right, context)), erasedSlotType);
                    targetType = erasedSlotType;
                }
                const fieldPointer = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'gep',
                    result: fieldPointer,
                    type: sourceType.to,
                    ptr: sourceResult.output,
                    indices: [
                        { kind: 'const-int', value: 0, type: { kind: 'i32' } },
                        { kind: 'const-int', value: context.getFieldIndex(sourceType.to, fieldName), type: { kind: 'i32' } },
                    ],
                });
                pointer = { kind: 'ssa', name: fieldPointer, type: { kind: 'ptr', to: targetType } };
            }
            else
            {
                return context.reportRecoverableError('Assignment target is not a struct field', expression.left.loc);
            }
        }

        if (!pointer || !targetType)
        {
            // (typed here: natively `expression.left` is still the bare `T` of `BinaryExpression<T>` at this point)
            const target: LocatedASTNode = expression.left as ExpressionLite as LocatedASTNode;
            return context.reportRecoverableError('Unsupported assignment target', target.loc);
        }

        const assignedValue = this.coerceValue(storedValue ?? rightResult.output, targetType, context);
        if (!assignedValue)
            return context.reportRecoverableError(`Cannot assign this value to the assignment target`, expression.loc);

        context.currentBlock!.instructions.push({
            kind: 'store',
            value: slotStorage ? toSlot(context, assignedValue) ?? assignedValue : assignedValue,
            ptr: pointer,
        });
        return context.pass(previousValue ?? assignedValue);
    }

    private coerceValue(value: LLVMIRValue, targetType: LLVMIRType, context: LLVMCodeGenContext): LLVMIRValue | undefined
    {
        return coerceNumeric(value, targetType, context);
    }

    private getBinaryOp(operator: string, type: LLVMIRType): LLVMIRBinaryOp['op'] | undefined
    {
        const floatingPoint = type.kind === 'float' || type.kind === 'double';
        switch (operator)
        {
            case '+': return floatingPoint ? 'fadd' : 'add';
            case '-': return floatingPoint ? 'fsub' : 'sub';
            case '*': return floatingPoint ? 'fmul' : 'mul';
            case '/': return floatingPoint ? 'fdiv' : type.kind.startsWith('u') ? 'udiv' : 'sdiv';
            case '%': return floatingPoint ? 'frem' : type.kind.startsWith('u') ? 'urem' : 'srem';
            case '&': return 'and';
            case '|': return 'or';
            case '^': return 'xor';
            case '<<': return 'shl';
            case '>>': return type.kind.startsWith('u') ? 'lshr' : 'ashr';
            case '>>>': return 'lshr';
            case '&&': return 'and';
            case '||': return 'or';
            default: return undefined;
        }
    }
}
