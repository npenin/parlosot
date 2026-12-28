import type { CompilerResult, ILLVMEmitPlugin, LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../index.js';
import type { CallExpression } from '../../../../parser/expressions/call-expression.js';
import { f64Type, i1Type, i64Type, isValue, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { propertyKeyFunctionOf } from '../../../runtime-classes.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { concreteForSlot, convertArgument, convertResult } from '../erasure.js';
import { slotType } from '../slots.js';
import { bytePointer } from '../statements/closure-types.js';
import { callClosure, closurePointer, closureReturnKind, slotName } from '../statements/closure.js';
import { asPlainObject, asPointer, emitDynamicKey, ensureJSObjectRuntime, jsObjectPointer, readPropertyByKey } from '../statements/plain-class.js';
import { emitPresence } from './optional-chain.js';
import { getSemanticType } from '../type-inference/inferred-type.js';
import { boxingEnabled, callBoxRuntime, callValueFunction, dynamicMembersEnabled, isValuePointer, valuePointer } from '../value-emit.js';

/**
 * `o[key](args)` / `o[key]?.(args)`: the closure stored under a name computed at run time. Arguments go in as slots (by their static
 * type), the result comes back as a slot that the closure's own return kind boxes (`Value.fromDynamic`): the call is an `unknown` value.
 * In JavaScript's order: the object, the key, the read of the callee, the arguments, and only then the TypeError when the callee is no
 * function. `?.(` gives `undefined` without evaluating the arguments when the callee is `undefined` or `null`.
 */
export function emitDynamicCall(expression: Located & CallExpression<any, any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin, emittedObject?: LLVMIRValue): CompilerResult
{
    ensureJSObjectRuntime(context);
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    let objectValue: LLVMIRValue | undefined = emittedObject;
    if (!objectValue)
    {
        const objectResult = walker.emit(expression.source as ASTNode as LocatedASTNode, context, walker);
        if (!objectResult?.success || !objectResult.output || !isValue(objectResult.output))
            return objectResult ?? context.reportRecoverableError('Failed to emit the object of a dynamic call', expression.loc);
        objectValue = objectResult.output;
    }
    // a tagged box may hold an array (`fns[i]()`): the runtime looks the callee up by what the box holds
    const taggedObject = isValuePointer(objectValue.type) && dynamicMembersEnabled(context);
    const object = taggedObject ? objectValue : asPlainObject(context, objectValue);
    if (!object)
        return context.reportRecoverableError('A call through a computed name is only supported on plain objects', expression.loc);
    const keyResult = walker.emit(expression.method as ASTNode as LocatedASTNode, context, walker);
    if (!keyResult?.success || !keyResult.output || !isValue(keyResult.output))
        return keyResult ?? context.reportRecoverableError('Failed to emit the name of a dynamic call', expression.loc);
    const keyType = keyResult.output.type;
    if (!(keyType.kind === 'ptr' && keyType.to.kind === 'struct' && (keyType.to.name === 'class.ECMAScriptString' || keyType.to.name === 'class.Value' || keyType.to.name === 'class.Symbol')) && !(taggedObject && (keyType.kind === 'i32' || keyType.kind === 'double')))
        return context.reportRecoverableError(`A call through a computed name needs a string key, got ${keyType.kind === 'ptr' && keyType.to.kind === 'struct' ? keyType.to.name : keyType.kind}`, expression.loc);
    // (a string needs no box to look a plain object up, nor to name what is missing)
    const isText = !taggedObject && !isValuePointer(keyType) && keyType.kind === 'ptr' && keyType.to.kind === 'struct' && !propertyKeyFunctionOf(String(keyType.to.name));
    const key = isText ? keyResult.output : convertArgument(context, keyResult.output, valuePointer);
    const callee = taggedObject
        ? callBoxRuntime(context, 'AnyMembers.readByKey', [object, key], valuePointer)
        : readPropertyByKey(context, object, emitDynamicKey(context, keyResult.output), valuePointer);
    const instructions = () => context.currentBlock!.instructions;
    const present = expression.optionalCallee ? emitPresence(callee, context) : undefined;
    const slot = present ? context.nextSSA() : '';
    const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: valuePointer } };
    const endLabel = present ? context.nextLabel('dyncall_end') : '';
    if (present)
    {
        const bodyLabel = context.nextLabel('dyncall_body');
        instructions().push({ kind: 'alloca', result: slot, type: valuePointer }, { kind: 'store', value: { kind: 'const-null', type: valuePointer }, ptr: slotValue },
            { kind: 'condbr', condition: present, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: bodyLabel });
    }
    const args: LLVMIRValue[] = [];
    for (let i = 0; i < expression.arguments.length; i++)
    {
        const argument = expression.arguments[i] as ASTNode as LocatedASTNode;
        const emitted = walker.emit(argument, context, walker);
        if (!emitted?.success || !emitted.output || !isValue(emitted.output))
            return emitted ?? context.reportRecoverableError(`Failed to emit argument ${i}`, expression.loc);
        // (a boxed `any` argument goes in as the value itself: the callee's parameter is typed, see `Value.rawSlot`)
        const slotArgument = boxingEnabled(context) && isValuePointer(emitted.output.type)
            ? callValueFunction(context, 'rawSlot', [emitted.output], slotType)
            : concreteForSlot(context, emitted.output, typeContext ? getSemanticType(typeContext, argument) : undefined);
        args.push(convertArgument(context, slotArgument, slotType));
    }
    const closure = asPointer(context, callBoxRuntime(context, isText ? 'CalledMember.byText' : 'CalledMember.byKey', [callee, key], bytePointer), closurePointer);
    const result = callClosure(context, closure, slotType, args.map((arg, i) => ({ name: slotName(i), type: slotType })), args, asPointer(context, object, jsObjectPointer), args.length)!;
    // the slot, read as a number and as a boolean, and the kind the closure declared
    const bits = context.nextSSA();
    instructions().push({ kind: 'cast', op: 'ptrtoint', result: bits, value: result, toType: i64Type });
    const asNumber = context.nextSSA();
    instructions().push({ kind: 'cast', op: 'bitcast', result: asNumber, value: { kind: 'ssa', name: bits, type: i64Type }, toType: f64Type });
    const asFlag = context.nextSSA();
    instructions().push({ kind: 'icmp', result: asFlag, type: i64Type, cond: 'ne', left: { kind: 'ssa', name: bits, type: i64Type }, right: { kind: 'const-int', value: 0, type: i64Type } });
    const kind = closureReturnKind(context, closure);
    const kindNumber: LLVMIRValue = coerceNumeric(kind, f64Type, context) ?? kind;
    const boxed = callValueFunction(context, 'fromDynamic', [kindNumber, result, { kind: 'ssa', name: asNumber, type: f64Type }, { kind: 'ssa', name: asFlag, type: i1Type }], valuePointer);
    const expected = (context.getType(expression) ?? valuePointer) as LLVMIRType;
    if (!present)
        return context.pass(convertResult(context, boxed, expected));
    instructions().push({ kind: 'store', value: boxed, ptr: slotValue }, { kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
    const loaded = context.nextSSA();
    instructions().push({ kind: 'load', result: loaded, type: valuePointer, ptr: slotValue });
    return context.pass(convertResult(context, { kind: 'ssa', name: loaded, type: valuePointer }, expected));
}
