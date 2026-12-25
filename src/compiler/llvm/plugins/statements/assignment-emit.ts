import { toSlot } from '../slots.js';
import { boxingEnabled, callBoxRuntime, callValueFunction, isValuePointer, valuePointer } from '../value-emit.js';
import { getSemanticType } from '../type-inference/inferred-type.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { arrayElementType, isLLVMArrayType, isTypedArrayStruct, slotAddress, typedArrayData, unsignedIndex, checkTypedArrayIndex } from '../parser/array-emit.js';
import { arrayData, growsArray, growToIndex } from '../parser/array-grow.js';
import { isStructValue, structAddress } from '../value-types.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import type { BinaryExpression } from '../../../../parser/expressions/binary-expression.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { ClassType } from '../../../semantic/plugins/type-inference/_types.js';
import { emitFree, releaseLocal } from '../ownership/drops.js';
import { functionProps, isFunctionValue, asPlainObject, emitKey, emitWriteTarget, callMethod, classOf, callAccessor, emitDynamicKey, emitSingletonAccessor, plainClassOf, writeProperty, writePropertyByKey } from './plain-class.js';
import { concreteForSlot, convertArgument, isTypeParameter, isBoxedTypeParameter } from '../erasure.js';
import { erasedSlotType } from '../type-inference/inferred-type.js';
import { emitMethodCallOn } from './vtable.js';
import { definingRegisteredClass, definingStaticClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { elementAddress, inlineArrayTypeOf } from '../parser/inline-array-emit.js';
import { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { f64Type, i1Type, isValue, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { PipelineContext } from '../../../../pipeline/types.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { pointeeOf, isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { BinaryOperands } from '../../binary-operands.js';

/**
 * `target = value`: every shape a target can have. The `=` operator and the `AssignmentExpression` nodes operators
 * rewrite themselves into (`+=`, `++`) both end here.
 */
export class AssignmentEmitter
{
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
        const type = context.getType(left.source);
        if (!type || !isValuePointer(type))
            return false;
        // an index of an `any` value: only the box knows whether it holds an array or an object (an `unknown` is not written through)
        const source = this.semanticTypeOf(left.source, context);
        const isAny = source?.kind === 'primitive' && source.name === 'any';
        const memberType = context.getType(left.member);
        const isNumber = memberType?.kind === 'i32' || memberType?.kind === 'double' || memberType?.kind === 'i64' || memberType?.kind === 'i8';
        if (member.type === ExpressionType.ConstantExpression)
            return isAny && typeof member.value === 'number';
        return !!memberType && memberType.kind !== 'i1' && (isAny || !isNumber);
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
        return descriptor && (descriptor.type.kind !== 'function' || cls.staticFields?.has(field)) ? `${definingStaticClass(cls, field).name}.${field}` : undefined;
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

    emit(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        // `x++` / `x--` evaluate to the value before the update
        let previousValue: LLVMIRValue | undefined;
        if ((expression as { postfix?: boolean }).postfix)
        {
            const previousResult = walker.emit(expression.left, context, walker);
            if (!previousResult.success)
                return previousResult;
            if (isValue(previousResult.output))
            {
                previousValue = (expression as { computes?: boolean }).computes ? coerceNumeric(previousResult.output, f64Type, context) ?? previousResult.output : previousResult.output;
                context.precomputed.set(expression.left as object, previousValue);
            }
        }

        const rightResult = walker.emit(expression.right, context, walker);
        context.precomputed.delete(expression.left as object);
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

        // (it is a property of the class whose member runs that JavaScript writes, not one of the parent)
        if (expression.left instanceof MemberExpression && (expression.left.source as { namedBySuper?: boolean }).namedBySuper)
            return context.reportRecoverableError("Cannot assign through 'super' in a static member: name the class", expression.left.loc);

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
                writeProperty(context, emitWriteTarget(context, objectResult.output, () => emitKey(context, field)), field, stored, boxed ? undefined : semantic);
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
            const key = emitDynamicKey(context, keyResult.output);
            writePropertyByKey(context, emitWriteTarget(context, objectResult.output, () => key), key, stored, holdsBoxes ? undefined : semantic);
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
            callBoxRuntime(context, 'AnyMembers.writeByKey', [objectResult.output, convertArgument(context, keyResult.output, valuePointer), stored], { kind: 'void' });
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
                let grownArray: LLVMIRValue | undefined;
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
                    grownArray = sourceResult.output;
                    elementType = arrayElement;
                    slotStorage = true;
                }
                else if (pointee.kind === 'struct')
                {
                    return context.reportRecoverableError(`Indexed assignment is not supported on this value`, expression.left.loc);
                }
                const grows = !!grownArray && growsArray(context, expression.left);
                const rawAssignIndex = boxingEnabled(context) && isValuePointer(indexResult.output.type)
                    ? callValueFunction(context, 'toNumber', [indexResult.output], f64Type)
                    : indexResult.output;
                // (a `number` index of a native array as 64 bits: above 2^31 it is a large index, not a negative one)
                const assignIndex = rawAssignIndex.type.kind === 'double' || rawAssignIndex.type.kind === 'float'
                    ? coerceNumeric(rawAssignIndex, { kind: checkedArray || grows ? 'i64' : 'i32' }, context) ?? rawAssignIndex
                    : unsignedIndex(context, rawAssignIndex);
                if (checkedArray)
                    checkTypedArrayIndex(context, checkedArray.source, checkedArray.structType, assignIndex);
                targetType = elementType;
                if (grownArray)
                {
                    if (grows)
                        growToIndex(context, grownArray, assignIndex, elementType);
                    pointer = slotAddress(context, arrayData(context, grownArray), assignIndex, elementType);
                }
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
}

const emitter = new AssignmentEmitter();

export function emitAssignment(context: LLVMCodeGenContext, expression: BinaryExpression<ExpressionLite>, walker: LLVMEmitPlugin): CompilerResult
{
    return emitter.emit(expression, context, walker);
}

/** `emit` of the `=` operator: the left operand is a place, not a value */
export function emitAssignmentOperator(context: LLVMCodeGenContext, operands: BinaryOperands, expression: BinaryExpression<ExpressionLite>): CompilerResult
{
    return emitAssignment(context, expression, operands.walker);
}

export class AssignmentEmitPlugin extends LLVMEmitPlugin<Located & BinaryExpression<any>>
{
    can_emit(node: LocatedASTNode, context: PipelineContext<any>): node is Located & BinaryExpression<any>
    {
        return context.currentPhase === 'emit' && 'type' in node && node.type === ExpressionType.AssignmentExpression;
    }

    emit(expression: BinaryExpression<ExpressionLite>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        return emitAssignment(context, expression, walker);
    }
}
