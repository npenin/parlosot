import { boxingEnabled, boxValue, callBoxRuntime, callValueFunction, isValuePointer, valuePointer } from '../../llvm/plugins/value-emit.js';
import { ensureFunctionDeclared } from '../../llvm/plugins/statements/vtable.js';
import { coerceNumeric } from '../../llvm/numeric-coerce.js';
import { emitNumberBitOp, emitPower } from '../../llvm/int32.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { ParameterExpression } from '../../../parser/expressions/parameter-expression.js';
import { f64Type, i1Type, type LLVMIRBinaryOp, type LLVMIRFCmp, type LLVMIRICmp, type LLVMIRType, type LLVMIRValue } from '../../../llvm-adapter/llvm-ir-ast.js';
import { type CompilerResult } from '../../llvm/emit-plugin.js';
import type { LLVMCodeGenContext } from '../../llvm/codeGenContext.js';
import { isPointer } from '../../../llvm-adapter/llvm-ir-ast.js';
import { bothOperands, type BinaryOperands, type BinaryOperatorEmit } from '../../llvm/binary-operands.js';

/** what tells the scalar operators apart: how the operands are compared, or which instruction computes the result */
interface ScalarKind
{
    readonly equality?: 'equal' | 'notEqual';
    readonly ordering?: boolean;
    emit(operation: ScalarOperation): CompilerResult;
}

/** the operands brought to one type */
interface ScalarOperation
{
    readonly context: LLVMCodeGenContext;
    readonly expression: BinaryExpression<ExpressionLite>;
    /** as they were emitted */
    readonly left: LLVMIRValue;
    readonly right: LLVMIRValue;
    readonly operandType: LLVMIRType;
    readonly resultType: LLVMIRType;
    readonly coercedLeft: LLVMIRValue;
    readonly coercedRight: LLVMIRValue;
}

const isFloatingPoint = (type: LLVMIRType): boolean => type.kind === 'float' || type.kind === 'double';

function emitScalar(context: LLVMCodeGenContext, left: LLVMIRValue, right: LLVMIRValue, expression: BinaryExpression<ExpressionLite>, kind: ScalarKind): CompilerResult
{
    const leftIsUndefined = expression.left instanceof ParameterExpression && expression.left.name === 'undefined';
    const rightIsUndefined = expression.right instanceof ParameterExpression && expression.right.name === 'undefined';
    let operandType: LLVMIRType | undefined = leftIsUndefined
        ? right.type
        : context.getType(expression.left) ?? left.type;
    // `0 - x` with a floating-point `x`: the whole operation is floating-point.
    const rightType = rightIsUndefined ? undefined : context.getType(expression.right) ?? right.type;
    if (operandType && rightType && !leftIsUndefined
        && (rightType.kind === 'float' || rightType.kind === 'double')
        && operandType.kind !== 'float' && operandType.kind !== 'double' && !isPointer(operandType))
        operandType = rightType;
    // two operands that may both be text (`any < any`, `any < string`): the runtime orders them
    if (kind.ordering && boxingEnabled(context) && (isValuePointer(left.type) || isValuePointer(right.type))
        && isPointer(left.type) && isPointer(right.type))
        return boxedOrdering(context, expression, left, right, kind);
    // a boxed operand (`number | undefined`, `any`) is a number here, not a word: `undefined < 1` is false, and `2 * x` keeps the fraction of `x`
    if (!kind.equality && boxingEnabled(context)
        && (isValuePointer(left.type) || isValuePointer(right.type)))
    {
        operandType = f64Type;
        // (`x++` is `x - -1`, which steps a BigInt too; a relation accepts the mix)
        if (!kind.ordering && isValuePointer(left.type) !== isValuePointer(right.type) && !(expression as { steps?: boolean }).steps)
        {
            left = besideNumber(context, left);
            right = besideNumber(context, right);
        }
    }
    if (!operandType)
        return context.reportRecoverableError(`Unable to determine operand type for '${expression.operator}'`, expression.loc);

    const pointerComparison = isPointer(operandType)
        && !!kind.equality;
    const leftValue = pointerComparison && leftIsUndefined
        ? { kind: 'const-null' as const, type: operandType }
        : left;
    // `undefined` for a number is NaN (what a caller passes for a missing numeric argument)
    if ((leftIsUndefined || rightIsUndefined) && (operandType.kind === 'double' || operandType.kind === 'float')
        && kind.equality)
    {
        const other = leftIsUndefined ? right : left;
        const tested = coerceNumeric(other, operandType, context) ?? other;
        const unordered = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'fcmp', result: unordered, type: operandType,
            cond: kind.equality === 'notEqual' ? 'ord' : 'uno', left: tested, right: tested,
        });
        return context.pass({ kind: 'ssa', name: unordered, type: i1Type });
    }
    const rightValue = pointerComparison && rightIsUndefined
        ? { kind: 'const-null' as const, type: operandType }
        : coerceNumeric(right, operandType, context);
    const coercedLeftValue = pointerComparison && rightIsUndefined
        ? leftValue
        : leftIsUndefined
            ? leftValue
            : coerceNumeric(leftValue, operandType, context);
    if (!rightValue || !coercedLeftValue)
        return context.reportRecoverableError(`Operands of '${expression.operator}' have incompatible types`, expression.loc);

    const resultType = context.getType(expression);
    if (!resultType)
        return context.reportRecoverableError(`Unable to determine result type for '${expression.operator}'`, expression.loc);

    return kind.emit({ context, expression, left, right, operandType, resultType, coercedLeft: coercedLeftValue, coercedRight: rightValue });
}

/** an operand only known at run time, where the other one is a number: a BigInt is refused there */
function besideNumber(context: LLVMCodeGenContext, value: LLVMIRValue): LLVMIRValue
{
    return isValuePointer(value.type) ? callBoxRuntime(context, 'NumericOperand.of', [value], f64Type) : value;
}

/** `Value.order` of the two boxes, then the relation against 0 (false for the NaN of an unordered pair) */
function boxedOrdering(context: LLVMCodeGenContext, expression: BinaryExpression<ExpressionLite>, leftValue: LLVMIRValue, rightValue: LLVMIRValue, kind: ScalarKind): CompilerResult
{
    const left = boxValue(context, leftValue);
    const right = boxValue(context, rightValue);
    const resultType = context.getType(expression);
    if (!left || !right || !resultType)
        return context.reportRecoverableError(`Operands of '${expression.operator}' cannot be boxed`, expression.loc);
    const order = callValueFunction(context, 'order', [left, right], f64Type);
    const zero: LLVMIRValue = { kind: 'const-float', value: 0, type: f64Type };
    return kind.emit({ context, expression, left: order, right: zero, operandType: f64Type, resultType, coercedLeft: order, coercedRight: zero });
}

/** an operator on two scalars: both evaluated, brought to one type, then `kind` */
function scalarOperator(kind: ScalarKind): BinaryOperatorEmit
{
    return (context, operands, expression) =>
    {
        const values = bothOperands(operands);
        return 'failure' in values ? values.failure : emitScalar(context, values.left, values.right, expression, kind);
    };
}

function comparison(operation: ScalarOperation, integer: (unsigned: boolean) => LLVMIRICmp['cond'], float: LLVMIRFCmp['cond']): CompilerResult
{
    const { context, operandType, coercedLeft, coercedRight } = operation;
    const result = context.nextSSA();
    const instruction: LLVMIRICmp | LLVMIRFCmp = isFloatingPoint(operandType)
        ? { kind: 'fcmp', result, type: operandType, cond: float, left: coercedLeft, right: coercedRight }
        : { kind: 'icmp', result, type: operandType, cond: integer(operandType.kind.startsWith('u')), left: coercedLeft, right: coercedRight };
    context.currentBlock!.instructions.push(instruction);
    return context.pass({ kind: 'ssa', name: result, type: i1Type });
}

/** one instruction on the result type, which both operands are converted to */
function instruction(operation: ScalarOperation, choose: (type: LLVMIRType) => LLVMIRBinaryOp['op']): CompilerResult
{
    const { context, expression, operandType, resultType, coercedLeft, coercedRight } = operation;
    // numbers whose result is stored as an integer (`const j: i32 = i / x`, `x` an `any`): computed as the numbers they are, then cut
    const type = isFloatingPoint(operandType) && !isFloatingPoint(resultType) ? operandType : resultType;
    // `0 - 1` (int literals) typed `number`: the instruction is chosen by the result type
    const op = choose(isFloatingPoint(type) ? type : operandType);
    // (e.g. an i32 variable used in an expression inferred as i64)
    const left = coerceNumeric(coercedLeft, type, context);
    const right = coerceNumeric(coercedRight, type, context);
    if (!left || !right)
        return context.reportRecoverableError(`Operands of '${expression.operator}' cannot be converted to ${type.kind}`, expression.loc);
    // Allocated after the casts above: unnamed LLVM values must be numbered in definition order.
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'binop', op, result, type, left, right });
    return type === resultType ? context.pass({ kind: 'ssa', name: result, type }) : computed(operation, { kind: 'ssa', name: result, type });
}

function computed(operation: ScalarOperation, value: LLVMIRValue | undefined): CompilerResult
{
    const { context, expression, resultType } = operation;
    const converted = value && coerceNumeric(value, resultType, context);
    return converted ? context.pass(converted) : context.reportRecoverableError(`Operands of '${expression.operator}' must be numbers`, expression.loc);
}

const sum: ScalarKind = { emit: operation => instruction(operation, type => isFloatingPoint(type) ? 'fadd' : 'add') };
export const emitSubtract = scalarOperator({ emit: operation => instruction(operation, type => isFloatingPoint(type) ? 'fsub' : 'sub') });
export const emitMultiply = scalarOperator({ emit: operation => instruction(operation, type => isFloatingPoint(type) ? 'fmul' : 'mul') });
export const emitDivide = scalarOperator({ emit: operation => instruction(operation, type => isFloatingPoint(type) ? 'fdiv' : type.kind.startsWith('u') ? 'udiv' : 'sdiv') });
export const emitRemainder = scalarOperator({ emit: operation => instruction(operation, type => isFloatingPoint(type) ? 'frem' : type.kind.startsWith('u') ? 'urem' : 'srem') });

export const emitExponent = scalarOperator({ emit: operation => computed(operation, emitPower(operation.left, operation.right, operation.context)) });

/** a bit operator: on a `number` result it is not one instruction on a double */
function bitOperator(symbol: string, choose: (type: LLVMIRType) => LLVMIRBinaryOp['op']): BinaryOperatorEmit
{
    return scalarOperator({
        emit: operation => isFloatingPoint(operation.resultType)
            ? computed(operation, emitNumberBitOp(symbol, operation.left, operation.right, operation.context))
            : instruction(operation, choose),
    });
}

export const emitBitAnd = bitOperator('&', () => 'and');
export const emitBitOr = bitOperator('|', () => 'or');
export const emitBitXor = bitOperator('^', () => 'xor');
export const emitShiftLeft = bitOperator('<<', () => 'shl');
export const emitShiftRight = bitOperator('>>', type => type.kind.startsWith('u') ? 'lshr' : 'ashr');
export const emitUnsignedShiftRight = bitOperator('>>>', () => 'lshr');

function ordering(signed: LLVMIRICmp['cond'], unsigned: LLVMIRICmp['cond'], float: LLVMIRFCmp['cond']): BinaryOperatorEmit
{
    return scalarOperator({ ordering: true, emit: operation => comparison(operation, isUnsigned => isUnsigned ? unsigned : signed, float) });
}

export const emitLessThan = ordering('slt', 'ult', 'olt');
export const emitLessOrEqual = ordering('sle', 'ule', 'ole');
export const emitGreaterThan = ordering('sgt', 'ugt', 'ogt');
export const emitGreaterOrEqual = ordering('sge', 'uge', 'oge');

/** an `any` / `unknown` operand: both sides are boxed and compared by tag and content; two strings compare their contents */
function equality(negated: boolean, loose: boolean): BinaryOperatorEmit
{
    const scalar: ScalarKind = {
        equality: negated ? 'notEqual' : 'equal',
        // unordered: `NaN !== NaN` is true
        emit: operation => comparison(operation, () => negated ? 'ne' : 'eq', negated ? 'une' : 'oeq'),
    };
    return (context, operands, expression) =>
    {
        const values = bothOperands(operands);
        if ('failure' in values)
            return values.failure;
        const { left, right } = values;
        if (boxingEnabled(context) && (isValuePointer(left.type) || isValuePointer(right.type)))
            return boxedEquality(context, expression, left, right, negated, loose);
        const isStringPointer = (type: LLVMIRType): boolean => type.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.ECMAScriptString';
        const callee = isStringPointer(left.type) && isStringPointer(right.type) ? ensureFunctionDeclared(context, `ECMAScriptString.${negated ? 'notEquals' : 'equals'}`) : undefined;
        if (!callee)
            return emitScalar(context, left, right, expression, scalar);
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'call', result,
            func: { kind: 'var', name: callee.name, type: { kind: 'function', returnType: callee.returnType, parameters: callee.parameters } },
            args: [left, right], type: callee.returnType,
        });
        return context.pass({ kind: 'ssa', name: result, type: callee.returnType });
    };
}

function boxedEquality(context: LLVMCodeGenContext, expression: BinaryExpression<ExpressionLite>, leftValue: LLVMIRValue, rightValue: LLVMIRValue, negated: boolean, loose: boolean): CompilerResult
{
    const isUndefinedLiteral = (operand: unknown): boolean => operand instanceof ParameterExpression && operand.name === 'undefined' && !(operand as { isNull?: boolean }).isNull;
    const nullValue: LLVMIRValue = { kind: 'const-null', type: valuePointer };
    const left = isUndefinedLiteral(expression.left) ? nullValue : boxValue(context, leftValue);
    const right = isUndefinedLiteral(expression.right) ? nullValue : boxValue(context, rightValue);
    if (!left || !right)
        return context.reportRecoverableError(`Operands of '${expression.operator}' cannot be boxed`, expression.loc);
    const equal = callValueFunction(context, loose ? 'looseEquals' : 'strictEquals', [left, right], i1Type);
    if (!negated)
        return context.pass(equal);
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'icmp', result, type: i1Type, cond: 'eq', left: equal, right: { kind: 'const-int', value: 0, type: i1Type } });
    return context.pass({ kind: 'ssa', name: result, type: i1Type });
}

export const emitLooseEquals = equality(false, true);
export const emitStrictEquals = equality(false, false);
export const emitLooseNotEquals = equality(true, true);
export const emitStrictNotEquals = equality(true, false);

/** `a + b`: with an operand only known at run time (the `any + any` overload), text or a sum, decided by `Value.add` */
export function emitAdd(context: LLVMCodeGenContext, operands: BinaryOperands, expression: BinaryExpression<ExpressionLite>): CompilerResult
{
    const values = bothOperands(operands);
    if ('failure' in values)
        return values.failure;
    if (!boxingEnabled(context) || !isValuePointer(values.left.type) && !isValuePointer(values.right.type))
        return emitScalar(context, values.left, values.right, expression, sum);
    const left = boxValue(context, values.left);
    const right = boxValue(context, values.right);
    if (!left || !right)
        return context.reportRecoverableError(`Operands of '+' cannot be boxed`, expression.loc);
    // (a template asks an object for its text, `+` for its value first)
    const isTemplate = (expression as { isTemplate?: boolean }).isTemplate;
    return context.pass(callValueFunction(context, isTemplate ? 'addText' : 'add', [left, right], valuePointer));
}
