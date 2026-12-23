import { declareRuntimeFunction } from '../runtime-declare.js';
import { emitPresence, guardedByChain } from './optional-chain.js';
import { isStructValue, structAddress } from '../value-types.js';
import type { CompilerResult, ILLVMEmitPlugin, LLVMEmitPlugin } from '../../emit-plugin.js';
import { bytePointer } from '../statements/closure-types.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { emitECMAScriptStringLiteral } from './string-emit.js';
import { boxingEnabled, boxValue, callBoxRuntime, callValueFunction, dynamicMembersEnabled, isValuePointer, textArgument } from '../value-emit.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';

import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import { callClosure, closureFlags, closurePointer, closureReturnKind, closureStruct, slotName } from '../statements/closure.js';
import { emitVirtualCall, ensureFunctionDeclared, semanticClass } from '../statements/vtable.js';
import { capturedSignature, readClassValue, type Signature } from '../statements/captured-class.js';
import { ensureJSObjectRuntime, asPlainObject, classOf, emitDynamicKey, readProperty, readPropertyByKey, asPointer, callMethod, call as callRuntime, jsObjectPointer, plainClassOf, unionPlainMethod, emitKey, functionProps, isFunctionValue } from '../statements/plain-class.js';
import { padArguments, concreteForSlot, convertArgument, convertResult, isSlotType, numberForSlot, undefinedFor } from '../erasure.js';
import { emitTruthiness } from '../../truthiness.js';
import { mentionsUndescribed, readCallee } from '../statements/callee-emit.js';
import { definingRegisteredClass, definingStaticClass, lookupRegisteredAlias, lookupRegisteredClass, lookupTypeAliasParams } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { substituteTypeParams } from '../../../semantic/plugins/type-inference/_type-match.js';
import { CallExpression } from '../../../../parser/expressions/call-expression.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { f64Type, i1Type, i32Type, i64Type, isValue, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { slotType, toSlot } from '../slots.js';
import { valuePointer } from '../value-emit.js';
import type { ASTNode, ASTNoPhaseSupport, Located, LocatedASTNode, PipelineContext, PipelineRunResult } from '../../../../index.js';
import { anyType, type FunctionType, type Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import { expandFunctionAlias } from '../../../semantic/plugins/type-inference/call.js';
import { typesEqual } from '../../../semantic/plugins/type-inference/_type-match.js';
import { foreignFunctions } from '../../../../shared/foreign-functions.js';
import { getStandardLibrary } from '../stdlib-handler.js';
import { bufferAddress } from '../c-buffers.js';
import { getActiveSemanticVariableType, getSemanticType, lowerSemanticType, resolveLLVMTypeReference } from '../type-inference/inferred-type.js';
import { pairArgumentAliasOf, singleArgumentAliasOf } from '../../../runtime-classes.js';
import { arrayElementType, callTypedArray, emitAppendAll, emitArrayPush, emitArrayValues, isTypedArrayStruct } from './array-emit.js';
import { arrayLayoutOf } from '../../../semantic/plugins/type-inference/_implicit-casts.js';
import { isComputedCallee, isLayoutIntrinsic } from '../../../semantic/plugins/type-inference/call.js';
import { emitLayoutIntrinsic, emitPointerAdd } from './layout-emit.js';
import { irKind, isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

/** the node an argument evaluates: `xs` for `...xs` */
/** the symbol of the function an argument names (`qsort(.., compare)`), if it names one and not a variable */
function namedFunction(node: LocatedASTNode, context: LLVMCodeGenContext): string | undefined
{
    const name = (node as { name?: unknown }).name;
    if (!('type' in node) || node.type !== 'param' || typeof name !== 'string')
        return undefined;
    const variable = context.lookupVariable(name) as { isExternal?: boolean; ssa?: string; isGlobal?: boolean } | undefined;
    if (variable && !(variable.isExternal && !variable.ssa && !variable.isGlobal))
        return undefined;
    const symbol = context.resolveName(name);
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    const semantic = typeContext ? getActiveSemanticVariableType(typeContext, name) : undefined;
    const resolved = semantic && typeContext ? resolveLLVMTypeReference(typeContext, semantic) : undefined;
    return resolved?.kind === 'function' || context.module.functions.some(func => func.name === symbol) ? symbol : undefined;
}

function argumentNode(argument: unknown): LocatedASTNode
{
    const node = argument as { type?: string; source?: unknown };
    return (node.type === 'spread' ? node.source : argument) as LocatedASTNode;
}

/** is the argument written `...xs`? */
const isSpreadArgument = (argument: unknown): boolean => (argument as { type?: string }).type === 'spread';

/** the array a rest parameter receives: the trailing arguments, with every `...xs` among them (`spread`) appended element by element */
function emitRestArray(context: LLVMCodeGenContext, values: LLVMIRValue[], spread: Set<LLVMIRValue>, elementType: LLVMIRType | undefined): LLVMIRValue
{
    let anySpread = false;
    for (const value of values)
        if (spread.has(value))
            anySpread = true;
    if (!anySpread)
        return emitArrayValues(context, elementType ? values.map(value => convertElement(context, value, elementType)) : values, elementType);
    const slot = elementType ?? bytePointer;
    const result = emitArrayValues(context, [], slot);
    for (const value of values)
    {
        if (spread.has(value))
            emitAppendAll(context, result, value, slot);
        else
            emitArrayPush(context, result, [convertElement(context, value, slot)], slot);
    }
    return result;
}

const numeric = (type: LLVMIRType): boolean => /^(?:[iu](?:8|16|32|64)|float|double)$/.test(type.kind);

/** the numeric type the elements of a rest parameter are, if they are: `push(...items: T)` with `T` replaced by `number` carries the element itself */
function numericRestElement(type: Type<any>, typeContext: LLVMTypeInferenceContext | undefined): LLVMIRType | undefined
{
    const element = restElementSemantic(type) ?? (type.kind === 'primitive' ? type : undefined);
    const lowered = element && typeContext ? lowerSemanticType(element, typeContext) : undefined;
    return lowered?.kind === 'native' && numeric(lowered.native) ? lowered.native : undefined;
}

/**
 * The argument of a rest parameter: its values in an array, or for `...values: i32[]` in the typed array the callee reads.
 * `fallback` is the element type where the parameter's type says none.
 */
function emitRestArgument(context: LLVMCodeGenContext, values: LLVMIRValue[], spread: Set<LLVMIRValue>, restType: Type<any>, typeContext: LLVMTypeInferenceContext | undefined, fallback: LLVMIRType | undefined): LLVMIRValue
{
    const layout = arrayLayoutOf(restType, undefined);
    const element = layout?.raw ? layout.element : restElementSemantic(restType);
    const lowered = element && typeContext ? lowerSemanticType(element, typeContext) : undefined;
    const array = emitRestArray(context, values, spread, lowered?.kind === 'native' ? lowered.native : fallback);
    const typed = layout?.raw && typeContext ? lowerSemanticType(restType, typeContext) : undefined;
    return typed?.kind === 'native' && typed.native.kind === 'ptr' && isTypedArrayStruct(typed.native.to)
        ? callTypedArray(context, typed.native.to, 'fromValues', typed.native, { name: 'items', type: array.type }, array)
        : array;
}

/** a number as the numeric element type of the array it goes into (`number` takes a `u8` as the same number, not as its bits) */
function convertElement(context: LLVMCodeGenContext, value: LLVMIRValue, element: LLVMIRType): LLVMIRValue
{
    if (!numeric(value.type) || !numeric(element) || irKind(value.type) === irKind(element))
        return value;
    return coerceNumeric(value, element, context) ?? value;
}

/** the name of the method a call expression calls by name (`a.m()`: a constant, `m()`: a parameter expression) */
function calleeName(expression: CallExpression<any, any>): string | undefined
{
    const method = expression.method as { name?: unknown; value?: unknown };
    return typeof method.name === 'string' ? method.name : typeof method.value === 'string' ? method.value : undefined;
}

/**
 * The element type of a rest parameter. Written `...xs: X[]` it is an array reference (`Array<X>`, element in `typeArgs[0]`);
 * the built-in `Array.push(...items: T)` carries the element itself, which may be a generic reference too (`Entry<K>`),
 * whose own type arguments are not the element.
 */
function restElementSemantic(type: Type<any>): Type<any> | undefined
{
    if (type.kind !== 'typeRef')
        return undefined;
    const isArrayReference = type.name === 'Array' || !!type.name?.endsWith('[]') || (type.base?.kind === 'class' && type.base.name === 'Array');
    if (isArrayReference)
        return type.typeArgs?.[0];
    return type.typeArgs?.length || type.base ? type : undefined;
}

/** `any[]` / `unknown[]` (the type of the rest parameter of "any function") */
function isRestOfAny(type: Type<any>, typeContext: LLVMTypeInferenceContext | undefined): boolean
{
    const element = restElementSemantic(type);
    const lowered = element ? lowerSemanticType(element, typeContext) : undefined;
    return lowered?.kind === 'native' && isValuePointer(lowered.native);
}

/** the functions of `Object` that read or change what a property is: `ObjectRuntime.<name>` (object-runtime.tsn) */
const objectAttributeFunctions = new Set(['defineProperty', 'getOwnPropertyDescriptor', 'getOwnPropertyNames', 'freeze', 'seal', 'preventExtensions', 'isFrozen', 'isSealed', 'isExtensible', 'is']);

/**
 * A call through `(...args: any[]) => any`: the callee's real shape is in its closure flags. A callee with a packed `...rest` parameter gets
 * the trailing arguments collected into an array, any other callee gets them one by one (missing ones as null, extra ones ignored).
 */
export function emitAnyFunctionCall(context: LLVMCodeGenContext, closure: LLVMIRValue, returnType: LLVMIRType, given: LLVMIRValue[], receiver?: LLVMIRValue): LLVMIRValue | undefined
{
    const instructions = () => context.currentBlock!.instructions;
    // the callee was compiled for its parameter types: each argument is checked against what the closure says it takes
    const args = dynamicChecks(context) ? given.map((value, index) => callBoxRuntime(context, 'AnyMembers.argument',
        [asPointer(context, closure, bytePointer), { kind: 'const-float', value: index, type: f64Type }, value], valuePointer)) : given;
    const positional = (): LLVMIRValue | undefined =>
    {
        const padded = args.slice();
        while (padded.length < 8)
            padded.push({ kind: 'const-null', type: valuePointer });
        return callClosure(context, closure, returnType, padded.map((_, i) => ({ name: slotName(i), type: valuePointer })), padded, receiver);
    };
    // (only a boxed result can be merged from several calls)
    if (!isValuePointer(returnType))
        return positional();

    const slot = context.nextSSA();
    instructions().push({ kind: 'alloca', result: slot, type: valuePointer });
    const slotPointer: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: valuePointer } };
    const flags = closureFlags(context, closure);
    const restBit = context.nextSSA();
    instructions().push({ kind: 'binop', op: 'and', result: restBit, type: i32Type, left: flags, right: { kind: 'const-int', value: 2, type: i32Type } });
    const isRest = context.nextSSA();
    instructions().push({ kind: 'icmp', result: isRest, type: i32Type, cond: 'ne', left: { kind: 'ssa', name: restBit, type: i32Type }, right: { kind: 'const-int', value: 0, type: i32Type } });
    const restLabel = context.nextLabel('anycall_rest'), plainLabel = context.nextLabel('anycall_plain'), endLabel = context.nextLabel('anycall_end');
    instructions().push({ kind: 'condbr', condition: { kind: 'ssa', name: isRest, type: { kind: 'i1' } }, thenLabel: restLabel, elseLabel: plainLabel }, { kind: 'label', text: restLabel });

    // the parameter count is in bits 16..23 of the flags: the packed array is its last one
    const shifted = context.nextSSA();
    instructions().push({ kind: 'binop', op: 'udiv', result: shifted, type: i32Type, left: flags, right: { kind: 'const-int', value: 65536, type: i32Type } });
    const arity = context.nextSSA();
    instructions().push({ kind: 'binop', op: 'and', result: arity, type: i32Type, left: { kind: 'ssa', name: shifted, type: i32Type }, right: { kind: 'const-int', value: 255, type: i32Type } });
    for (let fixed = 0; fixed <= args.length; fixed++)
    {
        const matches = context.nextSSA();
        instructions().push({ kind: 'icmp', result: matches, type: i32Type, cond: 'eq', left: { kind: 'ssa', name: arity, type: i32Type }, right: { kind: 'const-int', value: fixed + 1, type: i32Type } });
        const caseLabel = context.nextLabel('anycall_pack'), nextLabel = context.nextLabel('anycall_next');
        instructions().push({ kind: 'condbr', condition: { kind: 'ssa', name: matches, type: { kind: 'i1' } }, thenLabel: caseLabel, elseLabel: nextLabel }, { kind: 'label', text: caseLabel });
        const packed = args.slice(0, fixed);
        packed.push(emitArrayValues(context, args.slice(fixed), valuePointer));
        const packedResult = callClosure(context, closure, returnType, packed.map((_, i) => ({ name: slotName(i), type: i === fixed ? bytePointer : valuePointer })), packed, receiver);
        if (packedResult)
            instructions().push({ kind: 'store', value: packedResult, ptr: slotPointer });
        instructions().push({ kind: 'br', label: endLabel }, { kind: 'label', text: nextLabel });
    }
    instructions().push({ kind: 'br', label: plainLabel }, { kind: 'label', text: plainLabel });
    const plainResult = positional();
    if (plainResult)
        instructions().push({ kind: 'store', value: plainResult, ptr: slotPointer });
    instructions().push({ kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
    const loaded = context.nextSSA();
    instructions().push({ kind: 'load', result: loaded, type: valuePointer, ptr: slotPointer });
    return { kind: 'ssa', name: loaded, type: valuePointer };
}

/** the signature of a method that is a symbol (`this` left out) */
function symbolSignature(context: LLVMCodeGenContext, name: string): Signature | undefined
{
    const declared = ensureFunctionDeclared(context, name);
    return declared ? { returnType: declared.returnType, parameters: declared.parameters.slice(1) } : undefined;
}

export class CallEmitPlugin implements ILLVMEmitPlugin<Located & CallExpression<any, any>>
{
    can_walk(expression: ExpressionLite | Statement): expression is Located & (CallExpression<any, any>)
    {
        return 'type' in expression && expression.type === 'call';
    }

    walk(expression: Located & (CallExpression<any, any>), context: PipelineContext<any>, walker: ASTNoPhaseSupport): PipelineRunResult<LocatedASTNode>
    {
        if (expression.source)
        {
            const sourceResult = walker.walk(expression.source as ExpressionLite as LocatedASTNode, context, walker);
            if (!sourceResult || !sourceResult.success)
            {
                return sourceResult || { success: false, errors: [{ message: 'Failed to emit call source' }], warnings: [] };
            }
        }

        for (const arg of expression.arguments)
        {
            const argResult = walker.walk(arg as ExpressionLite as LocatedASTNode, context, walker);
            if (!argResult || !argResult.success || !argResult.output)
            {
                return argResult || context.reportRecoverableError('Failed to emit call argument');
            }
        }

        return context;
    }

    can_emit(expression: ExpressionLite | Statement | Type<any>): expression is Located & (CallExpression<any, any>)
    {
        return 'type' in expression && expression.type === 'call';
    }

    /** `Object.keys/values/entries(o)`: the arrays are built by the `ObjectRuntime` runtime from the property table */
    private emitObjectEnumeration(expression: Located & (CallExpression<any, any>), methodName: string, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        ensureJSObjectRuntime(context);
        const name = `ObjectRuntime.${this.enumerationFunction(expression, methodName, context)}`;
        const runtime = ensureFunctionDeclared(context, name);
        if (!runtime)
            return context.reportRecoverableError(`${name} is not available`, expression.loc);
        const emitted = walker.emit(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
        if (!emitted.success || !isValue(emitted.output))
            return emitted.success ? context.reportRecoverableError(`Object.${methodName} argument did not produce a value`, expression.loc) : emitted;
        // an `any` value is a tagged box: the object is what it holds
        const boxed = boxingEnabled(context) && isValuePointer(emitted.output.type);
        // (a function or a native object lists what its property bag holds)
        const argumentNode = expression.arguments[0] as ASTNode;
        const held = !boxed ? isFunctionValue(context, argumentNode) ? functionProps(context, emitted.output) : emitted.output : ensureFunctionDeclared(context, 'ObjectRuntime.listedPointer')
            ? callBoxRuntime(context, 'ObjectRuntime.listedPointer', [emitted.output], bytePointer)
            : callValueFunction(context, 'toPointer', [emitted.output], bytePointer);
        const argument = asPointer(context, held, runtime.parameters[0]!.type);
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'call', result,
            func: { kind: 'var', name, type: { kind: 'function', returnType: runtime.returnType, parameters: runtime.parameters } },
            args: [argument],
            type: runtime.returnType,
        });
        return context.pass({ kind: 'ssa', name: result, type: runtime.returnType });
    }

    /**
     * `bitcast<T>(value)`: the bits of `value` as a `T` of the same size, no conversion (`number` and `u64` / `i64`, `u64` and a pointer or a
     * `JSValue`, `f32` and `u32` ...). Lowered to the LLVM cast that keeps the bits; two sizes that differ are an error.
     */
    private emitBitcast(expression: Located & (CallExpression<any, any>), context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const emitted = walker.emit(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
        if (!emitted.success || !isValue(emitted.output))
            return emitted.success ? context.reportRecoverableError('bitcast argument did not produce a value', expression.loc) : emitted;
        const target = context.getType(expression);
        if (!target || target.kind === 'void')
            return context.reportRecoverableError('bitcast needs the type to see the bits as: bitcast<u64>(x)', expression.loc);
        // a number literal is a `number` (a double), whatever width its constant was given
        const value: LLVMIRValue = emitted.output.kind === 'const-float' || emitted.output.kind === 'const-int' && !(emitted.output as { nullLiteral?: boolean }).nullLiteral && typeof emitted.output.value === 'number'
            ? { kind: 'const-float', value: Number(emitted.output.value), type: { kind: 'double' } }
            : emitted.output;
        const sizeOf = (type: LLVMIRType): number | undefined =>
        {
            switch (type.kind)
            {
                case 'double': case 'i64': case 'u64': case 'ptr': case 'jsvalue': case 'cstring':
                    return 64;
                case 'float': case 'i32': case 'u32':
                    return 32;
                case 'i8': case 'u8':
                    return 8;
                default:
                    return undefined;
            }
        };
        const from = sizeOf(value.type), to = sizeOf(target);
        if (from === undefined || to === undefined || from !== to)
            return context.reportRecoverableError(`bitcast sees bits as a type of the same size: ${from ?? '?'} bits cannot become ${to ?? '?'} bits`, expression.loc);
        const isPointer = (type: LLVMIRType): boolean => type.kind === 'ptr' || type.kind === 'jsvalue' || type.kind === 'cstring';
        const isFloat = (type: LLVMIRType): boolean => type.kind === 'double' || type.kind === 'float';
        const step = (input: LLVMIRValue, op: 'bitcast' | 'ptrtoint' | 'inttoptr', toType: LLVMIRType): LLVMIRValue =>
        {
            const result = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'cast', op, result, value: input, toType });
            return { kind: 'ssa', name: result, type: toType };
        };
        const integer: LLVMIRType = to === 32 ? i32Type : { kind: 'i64' };
        // a pointer and a float meet through the integer of their size
        let bits = value;
        if (isPointer(value.type) && !isPointer(target))
            bits = step(value, 'ptrtoint', integer);
        else if (isFloat(value.type) && isPointer(target))
            bits = step(value, 'bitcast', integer);
        let result: LLVMIRValue;
        if (isPointer(target))
            result = isPointer(bits.type) ? step(bits, 'bitcast', target) : step(bits, 'inttoptr', target);
        else
            result = step(bits, 'bitcast', target);
        return context.pass(result);
    }

    /** `Object.<name>(...)` of `objectAttributeFunctions`: `ObjectRuntime.<name>`, which takes every argument as a box */
    private emitObjectAttributes(expression: Located & (CallExpression<any, any>), methodName: string, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        ensureJSObjectRuntime(context);
        const name = `ObjectRuntime.${methodName}`;
        const runtime = ensureFunctionDeclared(context, name);
        if (!runtime)
            return context.reportRecoverableError(`${name} is not available`, expression.loc);
        const args: LLVMIRValue[] = [];
        for (let i = 0; i < runtime.parameters.length; i++)
        {
            const argument = expression.arguments[i];
            if (!argument)
            {
                args.push(callValueFunction(context, 'fromNull', [], valuePointer));
                continue;
            }
            const emitted = walker.emit(argument as ASTNode as LocatedASTNode, context, walker);
            if (!emitted.success || !isValue(emitted.output))
                return emitted.success ? context.reportRecoverableError(`Object.${methodName} argument did not produce a value`, expression.loc) : emitted;
            const boxed = boxValue(context, emitted.output);
            if (!boxed)
                return context.reportRecoverableError(`Object.${methodName} cannot take this argument`, argument.loc ?? expression.loc);
            args.push(convertArgument(context, boxed, runtime.parameters[i]!.type));
        }
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'call', result,
            func: { kind: 'var', name, type: { kind: 'function', returnType: runtime.returnType, parameters: runtime.parameters } },
            args, type: runtime.returnType,
        });
        const value: LLVMIRValue = { kind: 'ssa', name: result, type: runtime.returnType };
        const expected = context.getType(expression);
        return context.pass(expected && expected.kind !== 'void' ? convertResult(context, value, expected) : value);
    }

    /** values / entries whose value type is concrete are unboxed; `any`, unions and unresolved types keep the boxes */
    private enumerationFunction(expression: Located & (CallExpression<any, any>), methodName: string, context: LLVMCodeGenContext): string
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        if (methodName === 'keys' || !typeContext)
            return methodName;
        const result = getSemanticType(typeContext, expression as ASTNode as LocatedASTNode) as { typeArgs?: any[] } | undefined;
        const element = result?.typeArgs?.[0];
        const value = methodName === 'values' ? element : element?.elements?.[1]?.type ?? element?.elements?.[1];
        const lowered = value ? lowerSemanticType(value, typeContext) : undefined;
        if (lowered?.kind !== 'native' || isValuePointer(lowered.native))
            return methodName;
        return methodName === 'values' ? 'typedValues' : 'typedEntries';
    }

    /** `Array.isArray(x)`: a boxed `any` carries an array tag; a typed pointer is an array when its struct is the array class */
    private emitArrayIsArray(expression: Located & (CallExpression<any, any>), context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const emitted = walker.emit(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
        if (!emitted.success || !isValue(emitted.output))
            return emitted.success ? context.reportRecoverableError('Array.isArray argument did not produce a value', expression.loc) : emitted;
        const value = emitted.output;
        if (boxingEnabled(context) && isValuePointer(value.type))
            return context.pass(callValueFunction(context, 'isArray', [value], { kind: 'i1' }));
        const isArray = value.type.kind === 'ptr' && value.type.to.kind === 'struct' && value.type.to.name.startsWith('class.ECMAScriptArray');
        if (!isArray)
            return context.pass({ kind: 'const-int', value: 0, type: { kind: 'i1' } } as LLVMIRValue);
        // (an absent one, `T[] | undefined`, is a null pointer)
        const present = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'icmp', result: present, type: value.type, cond: 'ne', left: value, right: { kind: 'const-null', type: value.type } });
        return context.pass({ kind: 'ssa', name: present, type: { kind: 'i1' } } as LLVMIRValue);
    }

    /** `Object.assign(target, ...sources)`: `JSObject.assign(target, source)` for each source; the value is `target` */
    private emitObjectAssign(expression: Located & (CallExpression<any, any>), context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        ensureJSObjectRuntime(context);
        const assign = ensureFunctionDeclared(context, 'JSObject.assign');
        if (!assign)
            return context.reportRecoverableError('JSObject.assign is not available', expression.loc);
        const values: LLVMIRValue[] = [];
        for (const argument of expression.arguments)
        {
            const emitted = walker.emit(argument as ASTNode as LocatedASTNode, context, walker);
            if (!emitted.success || !isValue(emitted.output))
                return emitted.success ? context.reportRecoverableError('Object.assign argument did not produce a value', expression.loc) : emitted;
            values.push(emitted.output);
        }
        const targetType = assign.parameters[0]!.type;
        const target = values[0]!;
        for (const source of values.slice(1))
            context.currentBlock!.instructions.push({
                kind: 'call',
                func: { kind: 'var', name: 'JSObject.assign', type: { kind: 'function', returnType: assign.returnType, parameters: assign.parameters } },
                args: [asPointer(context, target, targetType), asPointer(context, source, assign.parameters[1]!.type)],
                type: assign.returnType,
            });
        return context.pass(target);
    }

    /**
     * `o[key](args)` / `o[key]?.(args)`: the closure stored under a name computed at run time. Arguments go in as slots (by their static
     * type), the result comes back as a slot that the closure's own return kind boxes (`Value.fromDynamic`): the call is an `unknown` value.
     * A missing callee reads as `undefined`.
     */
    private emitDynamicCall(expression: Located & CallExpression<any, any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin, emittedObject?: LLVMIRValue): CompilerResult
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
        if (!(keyType.kind === 'ptr' && keyType.to.kind === 'struct' && (keyType.to.name === 'class.ECMAScriptString' || keyType.to.name === 'class.Value')) && !(taggedObject && (keyType.kind === 'i32' || keyType.kind === 'double')))
            return context.reportRecoverableError(`A call through a computed name needs a string key, got ${keyType.kind === 'ptr' && keyType.to.kind === 'struct' ? keyType.to.name : keyType.kind}`, expression.loc);
        const closure = taggedObject
            ? convertResult(context, callBoxRuntime(context, 'AnyMembers.readByKey', [object, convertArgument(context, keyResult.output, valuePointer)], valuePointer), closurePointer)
            : readPropertyByKey(context, object, emitDynamicKey(context, keyResult.output), closurePointer);

        const instructions = () => context.currentBlock!.instructions;
        const slot = context.nextSSA();
        instructions().push({ kind: 'alloca', result: slot, type: valuePointer });
        const slotValue: LLVMIRValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: valuePointer } };
        instructions().push({ kind: 'store', value: { kind: 'const-null', type: valuePointer }, ptr: slotValue });
        const present = emitTruthiness(closure, context);
        if (!present)
            return context.reportRecoverableError('Cannot test the callee of a dynamic call', expression.loc);
        const bodyLabel = context.nextLabel('dyncall_body'), endLabel = context.nextLabel('dyncall_end');
        instructions().push({ kind: 'condbr', condition: present, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: bodyLabel });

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
        const result = callClosure(context, closure, slotType, args.map((arg, i) => ({ name: slotName(i), type: slotType })), args, asPointer(context, object, jsObjectPointer))!;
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
        instructions().push({ kind: 'store', value: boxed, ptr: slotValue }, { kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
        const loaded = context.nextSSA();
        instructions().push({ kind: 'load', result: loaded, type: valuePointer, ptr: slotValue });
        const expected = (context.getType(expression) ?? valuePointer) as LLVMIRType;
        return context.pass(convertResult(context, { kind: 'ssa', name: loaded, type: valuePointer }, expected));
    }

    /** `a?.m(args)`: the call runs only when `a` is present, else the result is `undefined` */
    private emitOptionalCall(expression: Located & (CallExpression<any, any>), context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        // `f?.(args)` on a function value has no source: the callee itself is what must be present
        const calleeNode = (expression.source ?? Object.assign(new ParameterExpression((expression.method as { name: string }).name), { loc: expression.loc })) as ASTNode as LocatedASTNode;
        const sourceResult = walker.emit(calleeNode, context, walker);
        if (!sourceResult?.success || !sourceResult.output || !isValue(sourceResult.output))
            return sourceResult ?? context.reportRecoverableError('Failed to emit source expression');
        const source = sourceResult.output;
        const resultType = (context.getType(expression) ?? i32Type) as LLVMIRType;
        const instructions = () => context.currentBlock!.instructions;
        const present = emitPresence(source, context);
        const bodyLabel = context.nextLabel('optcall_body'), endLabel = context.nextLabel('optcall_end');
        const hasValue = resultType.kind !== 'void';
        let slotValue: LLVMIRValue | undefined;
        if (hasValue)
        {
            const slot = context.nextSSA();
            instructions().push({ kind: 'alloca', result: slot, type: resultType });
            slotValue = { kind: 'ssa', name: slot, type: { kind: 'ptr', to: resultType } };
            instructions().push({ kind: 'store', value: undefinedFor(resultType), ptr: slotValue });
        }
        // `a.m?.(x)` on a plain object: the method may be missing (a property read, not a call target known at compile time)
        const testsCallee = !!(expression as { optionalCallee?: boolean }).optionalCallee && !!expression.source && !!present
            && source.type.kind === 'ptr' && source.type.to.kind === 'struct' && source.type.to.name === 'class.JSObject'
            && typeof calleeName(expression) === 'string';
        if (testsCallee)
        {
            const calleeLabel = context.nextLabel('optcall_callee');
            instructions().push({ kind: 'condbr', condition: present!, thenLabel: calleeLabel, elseLabel: endLabel }, { kind: 'label', text: calleeLabel });
            const callee = readProperty(context, source, calleeName(expression)!, closurePointer);
            instructions().push({ kind: 'condbr', condition: emitTruthiness(callee, context)!, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: bodyLabel });
        }
        else if (present)
            instructions().push({ kind: 'condbr', condition: present, thenLabel: bodyLabel, elseLabel: endLabel }, { kind: 'label', text: bodyLabel });
        if (expression.source)
            context.precomputed.set(expression.source as object, source);
        const wasOptional = expression.optional;
        expression.optional = false;
        (expression as { chainGuarded?: boolean }).chainGuarded = true;
        let result: CompilerResult;
        try
        {
            result = this.emit(expression, context, walker);
        }
        finally
        {
            expression.optional = wasOptional;
            (expression as { chainGuarded?: boolean }).chainGuarded = false;
            if (expression.source)
                context.precomputed.delete(expression.source as object);
        }
        if (!result.success)
            return result;
        if (hasValue && result.output && isValue(result.output))
            instructions().push({ kind: 'store', value: coerceNumeric(result.output, resultType, context) ?? result.output, ptr: slotValue! });
        if (present)
            instructions().push({ kind: 'br', label: endLabel }, { kind: 'label', text: endLabel });
        if (!hasValue)
            return result;
        const loaded = context.nextSSA();
        instructions().push({ kind: 'load', result: loaded, type: resultType, ptr: slotValue! });
        return context.pass({ kind: 'ssa', name: loaded, type: resultType });
    }

    emit(expression: Located & (CallExpression<any, any>), context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        if ((expression as { pointerAdd?: boolean }).pointerAdd)
            return emitPointerAdd(expression, context, walker);
        const layoutIntrinsic = expression.source ? undefined : isLayoutIntrinsic(expression);
        if (layoutIntrinsic)
            return emitLayoutIntrinsic(expression, layoutIntrinsic, context);
        // `a?.b.m(args)`: the `?.` guards the rest of the chain
        if (expression.source && guardedByChain(expression))
            return this.emitOptionalCall(expression, context, walker);
        // `o[key](args)`: the callee is looked up by a name computed at run time (the runtime's dynamic call)
        if (expression.source && !['const'].includes((expression.method as { type?: string }).type ?? '') && (expression.method as { type?: string }).type !== 'function-declaration')
            return this.emitDynamicCall(expression, context, walker);
        if (expression.optional && (expression.source || (expression.method as { type?: string }).type === 'param'))
            return this.emitOptionalCall(expression, context, walker);
        if (!expression.source && (expression.method as { type?: string; name?: unknown }).type === 'param' && (expression.method as { name?: unknown }).name === 'bitcast'
            && expression.arguments.length === 1)
            return this.emitBitcast(expression, context, walker);
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const sourceNameValue = expression.source ? (expression.source as { name?: unknown }).name : undefined;
        const sourceName = typeof sourceNameValue === 'string' ? sourceNameValue : undefined;
        let sourceSemanticType = expression.source && typeContext
            ? getSemanticType(typeContext, expression.source)
            : undefined;
        if (!sourceSemanticType && sourceName && typeContext)
            sourceSemanticType = getActiveSemanticVariableType(typeContext, sourceName);
        // `xs: any[]` is a reference with its type argument: resolving it to the class drops the argument
        let receiverTypeArguments = sourceSemanticType?.kind === 'typeRef' ? sourceSemanticType.typeArgs : undefined;
        if (typeContext)
            sourceSemanticType = resolveLLVMTypeReference(typeContext, sourceSemanticType);
        // `x?.m()` on `T | undefined`: the method of `T` (the absence was tested before the call)
        if (sourceSemanticType?.kind === 'union')
        {
            const present = sourceSemanticType.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
            if (present.length === 1)
            {
                // (`string[] | undefined`: the type arguments are those of the member that is present)
                if (present[0]!.kind === 'typeRef')
                    receiverTypeArguments = present[0]!.typeArgs;
                sourceSemanticType = typeContext ? resolveLLVMTypeReference(typeContext, present[0]) : present[0];
            }
        }
        const calledMethod = expression.method as unknown as { type: unknown; value?: unknown; name?: string };
        let methodName: string | undefined = undefined;
        if (calledMethod.type === 'const')
            methodName = String(calledMethod.value);
        else if (calledMethod.type === 'param')
            methodName = calledMethod.name;
        // a lambda called where it is written, or the function a call or an element gives: the callee expression is the closure itself
        if (!methodName && !expression.source && isComputedCallee(expression.method))
            return this.emitClosureCall(expression, 'lambda', context, walker);
        if (!methodName)
            return context.reportRecoverableError(`Only constant method calls can be emitted directly`, expression.loc);

        const superTarget = (expression as { superTarget?: string }).superTarget;
        if (methodName === 'super' && superTarget && !expression.source)
            return this.emitSuperCall(expression, superTarget, context, walker);
        if (superTarget && (expression.source as { name?: unknown } | undefined)?.name === 'super')
            return this.emitSuperMethodCall(expression, methodName, superTarget, context, walker);

        if (sourceName === 'Array' && methodName === 'isArray' && expression.arguments.length === 1)
            return this.emitArrayIsArray(expression, context, walker);

        if (sourceName === 'Object' && methodName === 'assign' && expression.arguments.length >= 1)
            return this.emitObjectAssign(expression, context, walker);

        // `Object.create(proto)` / `Object.getPrototypeOf(o)`: the JSObject runtime's own operations
        if (sourceName === 'Object' && (methodName === 'create' || methodName === 'getPrototypeOf') && expression.arguments.length === 1)
        {
            const operand = walker.emit(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
            if (!operand.success || !isValue(operand.output))
                return operand.success ? context.reportRecoverableError(`Object.${methodName} argument did not produce a value`, expression.loc) : operand;
            const object = asPlainObject(context, operand.output);
            if (!object)
                return context.reportRecoverableError(`Object.${methodName} needs an object`, expression.loc);
            return context.pass(callRuntime(context, `JSObject.${methodName}`, [asPointer(context, object, jsObjectPointer)], jsObjectPointer)!);
        }

        // `Object.defineProperty`, `freeze` ... : what a property is (object-runtime.tsn), every argument as `any`
        if (sourceName === 'Object' && methodName && objectAttributeFunctions.has(methodName))
            return this.emitObjectAttributes(expression, methodName, context, walker);

        // `Object.hasOwn(o, key)`: an own property (not one found on the prototype chain)
        if (sourceName === 'Object' && methodName === 'hasOwn' && expression.arguments.length === 2)
        {
            const operand = walker.emit(expression.arguments[0] as ASTNode as LocatedASTNode, context, walker);
            if (!operand.success || !isValue(operand.output))
                return operand.success ? context.reportRecoverableError('Object.hasOwn argument did not produce a value', expression.loc) : operand;
            const object = asPlainObject(context, operand.output);
            if (!object)
                return context.reportRecoverableError('Object.hasOwn needs an object', expression.loc);
            const key = walker.emit(expression.arguments[1] as ASTNode as LocatedASTNode, context, walker);
            if (!key.success || !isValue(key.output))
                return key.success ? context.reportRecoverableError('Object.hasOwn key did not produce a value', expression.loc) : key;
            return context.pass(callRuntime(context, 'JSObject.hasOwn', [asPointer(context, object, jsObjectPointer), emitDynamicKey(context, key.output)], i1Type)!);
        }

        if (sourceName === 'Object' && (methodName === 'keys' || methodName === 'values' || methodName === 'entries') && expression.arguments.length === 1)
            return this.emitObjectEnumeration(expression, methodName, context, walker);
        // every own property of this runtime is enumerable: the own names are the keys
        if (sourceName === 'Object' && methodName === 'getOwnPropertyNames' && expression.arguments.length === 1)
            return this.emitObjectEnumeration(expression, 'keys', context, walker);

        let sourceValue: LLVMIRValue | undefined;
        // (a variable that holds a class calls what that class has under the name, found at run time)
        const heldClass = sourceSemanticType?.kind === 'class' && !!sourceSemanticType.classValue && !sourceSemanticType.classValue.native
            && !(expression.source as { classValue?: string } | undefined)?.classValue;
        const staticClassName = sourceSemanticType?.kind === 'class' && !heldClass
            && (sourceName === sourceSemanticType.name
                || sourceName === `#${sourceSemanticType.name}`
                || sourceSemanticType.staticType.kind === 'object'
                    && sourceSemanticType.staticType.properties.has(methodName)
                    && (sourceSemanticType.instanceType.kind !== 'object'
                        || !sourceSemanticType.instanceType.properties.has(methodName)))
            ? sourceSemanticType.name
            : undefined;

        if (expression.source && !staticClassName)
        {
            const sourceResult = walker.emit(expression.source as ASTNode as LocatedASTNode, context, walker);
            if (!sourceResult?.success || !sourceResult.output)
            {
                return sourceResult || { success: false, errors: [{ message: 'Failed to emit call source' }], warnings: [] };
            }
            if (!isValue(sourceResult.output))
                return context.reportRecoverableError('Call source did not produce a value', expression.loc);
            sourceValue = sourceResult.output;
            // a method of a struct value is called with its address (`this`): the variable that holds it, so a method that changes it changes the variable
            if (isStructValue(sourceValue.type))
                sourceValue = structAddress(context, expression.source, sourceValue);
        }

        if (!expression.source)
        {
            const closureVariable = context.lookupVariable(methodName) as ({ isGlobal?: boolean; isExternal?: boolean; ssa?: string; type: { kind: string; native?: LLVMIRType } } | undefined);
            // an imported function is a direct call of its symbol, not a closure value
            const isClosure = (!closureVariable?.isExternal || closureVariable?.isGlobal) && closureVariable?.type.kind === 'native' && closureVariable.type.native?.kind === 'ptr'
                && closureVariable.type.native.to.kind === 'struct' && closureVariable.type.native.to.name === closureStruct.name;
            // a variable holding a value of unknown type (`f: any`)
            const isAnyValue = boxingEnabled(context) && !closureVariable?.isExternal && closureVariable?.type.kind === 'native' && !!closureVariable.type.native && isValuePointer(closureVariable.type.native);
            if (isClosure || isAnyValue)
                return this.emitClosureCall(expression, methodName, context, walker);
        }

        const plainClass = sourceValue && !staticClassName ? plainClassOf(context, expression.source) : undefined;
        // (declared by the class itself or by one of its base classes: methods are found on the prototype chain at run time)
        let plainMember: { type: Type<any> } | undefined = undefined;
        let searchedClass: Type<any> | undefined = plainClass;
        for (let depth = 0; searchedClass && depth < 12 && !plainMember; depth++)
        {
            let searched = searchedClass;
            if (searched.kind === 'typeRef' && searched.base)
                searched = searched.base;
            if (searched.kind !== 'class')
                break;
            if (searched.instanceType.kind === 'object')
                plainMember = searched.instanceType.properties.get(methodName);
            searchedClass = searched.superClass as Type<any> | undefined;
        }
        // `x.m()` on a union of plain classes that all declare `m` (`TypedExpression<T>`): looked up on the object's prototype chain at run time
        const unionMethod = sourceValue && expression.source && !staticClassName && !plainClass && sourceValue.type.kind === 'ptr' && sourceValue.type.to.kind === 'struct' && sourceValue.type.to.name === 'class.JSObject'
            ? unionPlainMethod(context, expression.source, methodName) : undefined;
        // the static method of a class the variable holds: found on that class's properties, or its base classes'
        const heldStatic = heldClass && sourceSemanticType?.kind === 'class' && sourceSemanticType.staticType.kind === 'object'
            ? sourceSemanticType.staticType.properties.get(methodName) : undefined;
        if (heldStatic && sourceValue)
            return this.emitPlainMethodCall(expression, methodName, heldStatic.type, functionProps(context, sourceValue), context, walker);
        if (unionMethod && sourceValue)
            return this.emitPlainMethodCall(expression, methodName, unionMethod, sourceValue, context, walker);
        // `x.toString()` on a value nothing declares `toString` for. An object may still bring one: then it is called as any member below.
        if (sourceValue && expression.source && !staticClassName && methodName === 'toString' && !expression.arguments?.length && !plainMember
            && !declaresMember(context, expression.source, methodName))
        {
            const mayBringOne = dynamicMembersEnabled(context) && !(expression as { textOfValue?: boolean }).textOfValue && isObjectOrAny(context, expression.source);
            if (boxingEnabled(context) && isValuePointer(sourceValue.type) && !mayBringOne)
                return context.pass(callValueFunction(context, 'toString', [sourceValue], { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } }));
            if (sourceValue.type.kind === 'ptr' && sourceValue.type.to.kind === 'struct' && sourceValue.type.to.name === 'class.JSObject' && !mayBringOne)
                return context.pass(emitECMAScriptStringLiteral(new ConstantExpression('[object Object]'), context));
        }
        // `object.f(x)` where `f` is a function-valued property of a plain object (literal / interface); a boxed receiver holds such an object
        const boxedReceiver = sourceValue && expression.source && !staticClassName && !plainClass && !classOf(context, expression.source)
            && sourceValue.type.kind === 'ptr' && sourceValue.type.to.kind === 'struct' && sourceValue.type.to.name === 'class.Value'
            && (() =>
            {
                const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
                return calleeSignature(typeContext, getSemanticType(typeContext, expression.method), expression.arguments as ExpressionLite[]) ? asPlainObject(context, sourceValue!) : undefined;
            })();
        // what the box holds may be no plain object at all (an array, a string, a Map): asked at run time
        let box = boxedReceiver && dynamicMembersEnabled(context) ? sourceValue : undefined;
        if (boxedReceiver)
            sourceValue = boxedReceiver;
        // a member the type of a plain object does not declare: it may hold no function of that name, which the runtime answers for
        if (!box && sourceValue && !staticClassName && !plainClass && dynamicMembersEnabled(context) && boxingEnabled(context)
            && sourceValue.type.kind === 'ptr' && sourceValue.type.to.kind === 'struct' && sourceValue.type.to.name === 'class.JSObject'
            && (expression.method as unknown as { type: unknown }).type === 'const' && lacksMember(context, expression.source, methodName))
            box = boxValue(context, sourceValue);
        if (sourceValue && !staticClassName && !plainClass && !classOf(context, expression.source)
            && sourceValue.type.kind === 'ptr' && sourceValue.type.to.kind === 'struct' && sourceValue.type.to.name === 'class.JSObject')
        {
            const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
            // an optional member (`narrow?(..)`, `op.narrow!(..)`) or one of several plugin classes: the function it holds
            const callee = typeContext ? calleeSignature(typeContext, getSemanticType(typeContext, expression.method), expression.arguments as ExpressionLite[]) : undefined;
            if (callee?.kind === 'function' && typeContext)
                return this.emitObjectFunctionCall(expression, methodName, callee, sourceValue, context, walker, box);
            // a method of a plain object whose signature the inference could not name (an interface-typed `walker.llvmInferType(..)`): looked up by name at run time
            if (!callee && (expression.method as unknown as { type: unknown }).type === 'const' && !isRuntimeObjectMethod(methodName))
                return this.emitDynamicCall(expression, context, walker, sourceValue);
        }
        if (plainClass && sourceValue && plainMember?.type.kind === 'function')
            return this.emitPlainMethodCall(expression, methodName, plainMember.type, sourceValue, context, walker);
        // a plain class whose method comes from a base the inference cannot see (`extends extendWalker(..)`): found on the prototype chain at run time
        if (plainClass && sourceValue && !plainMember && !isRuntimeObjectMethod(methodName) && (expression.method as unknown as { type: unknown }).type === 'const'
            && sourceValue.type.kind === 'ptr' && sourceValue.type.to.kind === 'struct' && sourceValue.type.to.name === 'class.JSObject')
            return this.emitDynamicCall(expression, context, walker, sourceValue);


        // `import { f as g }`: the symbol keeps its exported name
        let emittedMethodName = expression.source ? methodName : context.resolveName(methodName);
        // a built-in global called by name (`isNaN(x)`), not shadowed by a variable: the runtime function its type names
        if (!expression.source && (expression.method as unknown as { type: unknown }).type === 'param' && !context.lookupVariable(methodName))
        {
            const builtInContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
            const builtIn = builtInContext ? getSemanticType(builtInContext, expression.method as ASTNode as LocatedASTNode) : undefined;
            const implementation = builtIn?.kind === 'function' ? (builtIn as { implementation?: string }).implementation : undefined;
            if (implementation && declareRuntimeFunction(context, implementation))
                emittedMethodName = implementation;
        }
        let virtualSlot = -1;
        const argValues: LLVMIRValue[] = [];
        if (staticClassName)
        {
            // a static method that shares its name with an instance method of the same class is emitted as `Class.name$static`
            const named = lookupRegisteredClass(staticClassName);
            const staticOwner = named && definingStaticClass(named, methodName);
            const clashes = staticOwner?.native === false && staticOwner.instanceType.kind === 'object' && staticOwner.instanceType.properties.has(methodName) && staticOwner.staticType.kind === 'object' && staticOwner.staticType.properties.has(methodName);
            emittedMethodName = `${staticOwner?.name ?? staticClassName}.${methodName}${clashes ? '$static' : ''}`;
        }
        if (sourceValue && expression.source)
        {
            // a string literal receiver (`"a/b".split("/")`) is an ECMAScriptString object like any string value
            const literalReceiver = sourceSemanticType?.kind === 'literal' && sourceSemanticType.parent.kind === 'primitive' && sourceSemanticType.parent.name === 'string';
            // (a struct value is called through its address, `sourceValue`)
            const inferredReceiver = context.getType(expression.source);
            const receiverType = literalReceiver
                ? { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } } as LLVMIRType
                : isStructValue(inferredReceiver) ? sourceValue.type : inferredReceiver;
            if (!staticClassName && receiverType?.kind === 'ptr' && receiverType.to.kind === 'struct')
            {
                let className = String(receiverType.to.name).replace(/^%?class\./, '');
                virtualSlot = semanticClass(context, className)?.virtualSlots?.indexOf(methodName) ?? -1;
                // (a receiver typed `Map<K, V>` in generic code is the built-in typing surface of `Map`, which has no bases: the registered
                // class says where the method is, `Map$shared` for a member that does not depend on `K` / `V`)
                const definer = this.definingClassName(context, sourceSemanticType?.kind === 'class' ? sourceSemanticType : lookupRegisteredClass(className), methodName)
                    ?? this.definingClassName(context, lookupRegisteredClass(className), methodName);
                if (definer)
                    className = definer;
                const owner = lookupRegisteredClass(className);
                const clashes = owner?.native === true && owner.instanceType.kind === 'object' && owner.instanceType.properties.has(methodName) && owner.staticType.kind === 'object' && owner.staticType.properties.has(methodName);
                emittedMethodName = `${className}.${methodName}${clashes ? '$instance' : ''}`;
                const declared = context.module.functions.find(func => func.name === emittedMethodName)?.parameters[0];
                argValues.push(declared?.name === 'this' ? this.upcastPointer(sourceValue, declared.type, context) : sourceValue);
            }
        }

        // a method that takes `...rest` receives an array: a typing surface may give that parameter its element type (`push(...items: T)`),
        // and a declaration made from it would have the call convert the array to an element
        const calledType = typeContext ? getSemanticType(typeContext, expression.method) : undefined;
        const methodTakesRest = emittedMethodName.includes('.') && calledType?.kind === 'function' && calledType.parameters.some(parameter => parameter.rest);
        // string methods are typed with `number` parameters but implemented with `u32`: use the compiled signature
        let methodFunction = context.module.functions.find(func => func.name === emittedMethodName)
            // (a virtual call names no function, but its arguments and result must be those of the method it dispatches to)
            ?? (emittedMethodName.startsWith('ECMAScriptString.') || virtualSlot >= 0 || methodTakesRest ? ensureFunctionDeclared(context, emittedMethodName) : undefined);
        let inferredFuncType = context.getType(expression.method);
        // function values lower to closures; a call by name of a known function still needs its plain signature
        if ((!inferredFuncType || inferredFuncType.kind === 'ptr' && inferredFuncType.to.kind === 'struct' && inferredFuncType.to.name === closureStruct.name) && typeContext)
        {
            let semantic = getSemanticType(typeContext, expression.method);
            if (semantic?.kind !== 'function' && !expression.source)
            {
                const byName = getActiveSemanticVariableType(typeContext, methodName);
                semantic = byName ? resolveLLVMTypeReference(typeContext, byName) : semantic;
            }
            const lowerPart = (type: Type<any>): LLVMIRType | undefined =>
            {
                const lowered = lowerSemanticType(type, typeContext);
                return lowered?.kind === 'native' ? lowered.native : undefined;
            };
            if (semantic?.kind === 'function')
            {
                const returnPart = lowerPart(semantic.returnType);
                const parameterParts = semantic.parameters.map(parameter => ({ name: String(parameter.name), type: lowerPart(parameter.type) }));
                inferredFuncType = returnPart && parameterParts.every(parameter => parameter.type)
                    ? { kind: 'function', returnType: returnPart, parameters: parameterParts as { name: string; type: LLVMIRType }[] }
                    : undefined;
            }
        }
        const hasReceiver = sourceValue !== undefined && emittedMethodName !== methodName && !staticClassName;
        const methodHasReceiver = hasReceiver && methodFunction?.parameters[0]?.name === 'this';
        const funcType = methodFunction && methodHasReceiver
            ? { kind: 'function' as const, returnType: methodFunction.returnType, parameters: methodFunction.parameters }
            : inferredFuncType?.kind === 'function'
                ? inferredFuncType
                : methodFunction
                    ? { kind: 'function' as const, returnType: methodFunction.returnType, parameters: methodFunction.parameters }
                    : undefined;
        if (funcType?.kind !== 'function')
        {
            const constructorType = context.getType(expression.method);
            if (!expression.source
                && constructorType?.kind === 'ptr'
                && constructorType.to.kind === 'struct')
            {
                const className = String(constructorType.to.name).replace(/^%?class\./, '');
                const constructorName = `${className}.constructor`;
                const constructor = context.module.functions.find(func => func.name === constructorName);
                const semanticContext = context.executedPhases.inferType as TypeInferenceContext<LLVMIRType> | undefined;
                const classInfo = semanticContext?.lookupVariable(className)?.type;
                const constructorInfo = classInfo?.kind === 'class' ? classInfo.constructors[0] : undefined;
                if (!constructor && !constructorInfo)
                    return context.reportRecoverableError(`No constructor signature found for '${className}'`, expression.loc);

                const instance = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'alloca',
                    result: instance,
                    type: constructorType.to,
                });
                const instanceValue: LLVMIRValue = { kind: 'ssa', name: instance, type: constructorType };
                const constructorArgs: LLVMIRValue[] = [instanceValue];
                for (let i = 0; i < expression.arguments.length; i++)
                {
                    const argResult = walker.emit(expression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
                    if (!argResult?.success || !argResult.output || !isValue(argResult.output))
                        return argResult || context.reportRecoverableError(`Failed to emit constructor argument ${i}`, expression.loc);

                    const semanticParameter = constructorInfo?.parameters[i]?.type;
                    const loweredParameter = semanticParameter
                        ? lowerSemanticType(semanticParameter, context.executedPhases.llvmInferType as LLVMTypeInferenceContext)
                        : undefined;
                    const parameterType = constructor?.parameters[i + 1]?.type
                        ?? (loweredParameter?.kind === 'native' ? loweredParameter.native : undefined);
                    if (!parameterType)
                        return context.reportRecoverableError(`Constructor '${className}' does not accept argument ${i}`, expression.loc);
                    const argValue = irKind(argResult.output.type) === irKind(parameterType)
                        ? argResult.output
                        : this.coerceIntegerArgument(argResult.output, parameterType, context);
                    if (!argValue)
                        return context.reportRecoverableError(`Cannot pass ${argResult.output.type.kind} to constructor parameter ${i} of type ${parameterType.kind}`, expression.loc);
                    constructorArgs.push(argValue);
                }

                const constructorParameters = constructor?.parameters ?? [
                    { name: 'this', type: constructorType },
                    ...constructorInfo!.parameters.map((parameter, i) =>
                    {
                        const lowered = lowerSemanticType(parameter.type, context.executedPhases.llvmInferType as LLVMTypeInferenceContext);
                        const parameterType = lowered?.kind === 'native' ? lowered.native : constructorArgs[i + 1]!.type;
                        return { name: String(parameter.name), type: parameterType };
                    }),
                ];
                const constructorReturnType = constructor?.returnType ?? { kind: 'void' as const };
                context.currentBlock!.instructions.push({
                    kind: 'call',
                    func: {
                        kind: 'var',
                        name: constructorName,
                        type: {
                            kind: 'function',
                            returnType: constructorReturnType,
                            parameters: constructorParameters,
                        },
                    },
                    args: constructorArgs,
                    type: constructorReturnType,
                });
                return context.pass(instanceValue);
            }

            if (emittedMethodName === 'String.concat')
            {
                return context.reportRecoverableError(
                    'String concatenation through the legacy String runtime is unsupported while string lowering is disabled; use ECMAScriptString explicitly',
                    expression.loc
                );
            }
            return context.reportUnrecoverableError(`Unable to determine function type for call to ${emittedMethodName}`, expression.loc);
        }
        if (!context.module.functions.some(func => func.name === emittedMethodName))
        {
            context.module.functions.unshift({
                kind: 'function',
                name: emittedMethodName,
                returnType: funcType.returnType,
                // (a method of a class from another module: its signature does not list the receiver the definition takes first)
                parameters: hasReceiver && !methodHasReceiver && funcType.parameters[0]?.name !== 'this'
                    ? [{ name: 'this', type: sourceValue!.type }, ...funcType.parameters]
                    : funcType.parameters,
                blocks: [],
                linkage: 'external',
            });
        }

        const firstExplicitParameter = methodHasReceiver ? 1 : 0;
        let semanticMethodType = typeContext ? getSemanticType(typeContext, expression.method) : undefined;
        // an imported function: its declared signature (rest parameters)
        if (semanticMethodType?.kind !== 'function' && typeContext && !expression.source)
            semanticMethodType = getActiveSemanticVariableType(typeContext, methodName) ?? semanticMethodType;
        // `any.imports.push(x)`: nothing types the method, but the call goes to a method of a runtime class, which says whether it
        // takes `...rest`: without that, one value would be passed where the array of them is expected
        const declaringClass = semanticMethodType?.kind !== 'function' && hasReceiver && emittedMethodName.includes('.')
            ? lookupRegisteredClass(emittedMethodName.slice(0, emittedMethodName.indexOf('.')))
            : undefined;
        const declaredMethod = declaringClass?.instanceType.kind === 'object' ? declaringClass.instanceType.properties.get(methodName)?.type : undefined;
        const callableSemanticType = semanticMethodType?.kind === 'function'
            ? semanticMethodType
            : declaredMethod?.kind === 'function' && declaredMethod.parameters.some(parameter => parameter.rest)
            ? declaredMethod
            : staticClassName && sourceSemanticType?.kind === 'class'
                && sourceSemanticType.staticType.kind === 'object'
                ? sourceSemanticType.staticType.properties.get(methodName)?.type
                : undefined;
        const restParameter = callableSemanticType?.kind === 'function'
            ? callableSemanticType.parameters.find(parameter => parameter.rest)
            : undefined;
        const restParameterIndex = restParameter
            ? callableSemanticType!.kind === 'function'
                ? callableSemanticType!.parameters.indexOf(restParameter)
                : -1
            : -1;
        const restValues: LLVMIRValue[] = [];
        const spreadValues = new Set<LLVMIRValue>();
        // `xs.push(v)` on an `any[]` / `unknown[]`: the elements are tagged boxes, so a rest value is boxed
        const receiverElement = receiverTypeArguments?.[0];
        // (the same holds for elements that may be absent numbers or booleans, `(number | undefined)[]`: they are boxes too)
        const loweredReceiverElement = receiverElement && typeContext ? lowerSemanticType(receiverElement, typeContext) : undefined;
        const boxRestValues = boxingEnabled(context) && emittedMethodName.startsWith('ECMAScriptArray.')
            && loweredReceiverElement?.kind === 'native' && isValuePointer(loweredReceiverElement.native);
        for (let i = 0; i < expression.arguments.length; i++)
        {
            const arg = expression.arguments[i];
            // a pointer parameter of C: a named function is passed as its address
            const declared = funcType.parameters[i + firstExplicitParameter]?.type;
            const foreign = declared && isPointer(declared) && foreignFunctions.has(emittedMethodName) ? declared : undefined;
            const symbol = foreign ? namedFunction(argumentNode(arg), context) : undefined;
            if (symbol)
            {
                argValues.push({ kind: 'var', name: symbol, type: foreign! } as LLVMIRValue);
                continue;
            }
            const argResult = walker.emit(argumentNode(arg), context, walker);
            if (!argResult || !argResult.success || !argResult.output)
            {
                return argResult || { success: false, errors: [{ message: 'Failed to emit call argument' }], warnings: [] };
            }
            let actualValue = argResult.output;
            if (!isValue(actualValue))
                return context.reportUnrecoverableError('Call argument did not produce a value');
            // a closure has no C form
            const written = actualValue.type.kind === 'ptr' ? actualValue.type.to : undefined;
            if (foreign && written?.kind === 'struct' && written.name === 'class.Closure')
                return context.reportUnrecoverableError(`'${emittedMethodName}' is a C function: pass it a named function, not a closure`, expression.loc);

            // C takes a buffer as the address of its bytes: a typed array (or `ArrayBuffer`) given to a C function is passed as that
            // (not when the code wrote its own cast, `free(this as ptr)`: that means the object itself)
            if ((foreignFunctions.has(emittedMethodName) || getStandardLibrary('std:libc')[emittedMethodName])
                && (typeContext ? getSemanticType(typeContext, arg as ASTNode as LocatedASTNode)?.kind : undefined) !== 'native')
                actualValue = bufferAddress(context, actualValue) ?? actualValue;

            if (restParameter && i >= restParameterIndex)
            {
                if (isSpreadArgument(arg))
                {
                    spreadValues.add(actualValue);
                    restValues.push(actualValue);
                    continue;
                }
                // `'a'.concat(1)` in plain JavaScript
                const restElement = restElementSemantic(restParameter.type);
                const restElementType = restElement && typeContext ? lowerSemanticType(restElement, typeContext) : undefined;
                actualValue = textArgument(context, actualValue, restElementType?.kind === 'native' ? restElementType.native : undefined) ?? actualValue;
                // `"x" + anyValue`: a box is turned into text by the value itself, not unboxed to a pointer
                if (emittedMethodName === 'ECMAScriptString.concat' && boxingEnabled(context) && isValuePointer(actualValue.type))
                    actualValue = callValueFunction(context, (expression as { addsOperands?: boolean }).addsOperands ? 'operandText' : 'toString', [actualValue], { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } });
                const restSlot = concreteForSlot(context, actualValue, typeContext ? getSemanticType(typeContext, arg as ASTNode as LocatedASTNode) : undefined);
                restValues.push(boxRestValues && !isValuePointer(restSlot.type) ? boxValue(context, restSlot) ?? restSlot : restSlot);
                continue;
            }

            const parameterType = funcType.parameters[i + firstExplicitParameter]?.type;
            actualValue = textArgument(context, actualValue, parameterType) ?? actualValue;
            // a C `...` parameter takes the remaining arguments as they are
            const variadic = funcType.parameters.length ? funcType.parameters[funcType.parameters.length - 1]!.type : undefined;
            if (variadic?.kind === 'vararg' && i + firstExplicitParameter >= funcType.parameters.length - 1)
            {
                argValues.push(actualValue);
                continue;
            }
            if (!parameterType)
                return context.reportUnrecoverableError(`Missing parameter type ${i} for call to ${emittedMethodName}`, expression.loc);

            // `m.set(k, null)` on a `Map<K, number | null>`: the slot parameter does not say that `null` has a word of its own,
            // the signature at this call does
            if ((actualValue as { nullLiteral?: boolean }).nullLiteral && isValuePointer(parameterType) && boxingEnabled(context))
                actualValue = boxValue(context, actualValue) ?? actualValue;
            else if ((actualValue as { nullLiteral?: boolean }).nullLiteral && isSlotType(parameterType) && boxingEnabled(context) && typeContext)
            {
                const declared = callableSemanticType?.kind === 'function' ? callableSemanticType.parameters[i]?.type : undefined;
                const lowered = declared ? lowerSemanticType(declared, typeContext) : undefined;
                if (lowered?.kind === 'native' && isValuePointer(lowered.native))
                    actualValue = boxValue(context, actualValue) ?? actualValue;
            }

            if (isSlotType(parameterType) && !isSlotType(actualValue.type) && typeContext)
            {
                const declared = callableSemanticType?.kind === 'function' ? callableSemanticType.parameters[i]?.type : undefined;
                const lowered = declared ? lowerSemanticType(declared, typeContext) : undefined;
                if (lowered?.kind === 'native')
                    actualValue = numberForSlot(context, actualValue, lowered.native);
            }

            if ((isSlotType(parameterType) && !isSlotType(actualValue.type)) || (isValuePointer(parameterType) && !isValuePointer(actualValue.type)))
                actualValue = convertArgument(context, concreteForSlot(context, actualValue, typeContext ? getSemanticType(typeContext, arg as ASTNode as LocatedASTNode) : undefined), parameterType);
            else if (isPointer(actualValue.type) && isPointer(parameterType))
                actualValue = this.upcastPointer(actualValue, parameterType, context);
            if (irKind(actualValue.type) !== irKind(parameterType))
            {
                const coerced = this.coerceIntegerArgument(actualValue, parameterType, context);
                if (!coerced)
                    return context.reportUnrecoverableError(`Expected argument ${i} to be ${JSON.stringify(funcType.parameters[i])} but got ${JSON.stringify(actualValue.type)}`);

                actualValue = coerced;
            }

            // const importMap = getStdlibImportMap(context);
            // const importInfo = importMap?.get(methodName);
            // const paramType = importInfo?.params?.[argValues.length];
            // const expectsCString = typeof paramType === 'string' && paramType.includes('i8*');
            // const isStringLiteral = arg instanceof ConstantExpression && typeof arg.value === 'string';
            // const isStringValue = isStringLiteral || (context.getType(arg)?.internalType?.includes('%class.ECMAScriptString') ?? false);
            // if (expectsCString && isStringValue)
            // {
            //     const conversionResult = context.nextSSA();
            //     context.emit(`${conversionResult} = call i8* @__ecmascript_string_to_cstring(%class.ECMAScriptString* ${argValue})`);
            //     actualValue = conversionResult;
            //     argType = 'i8*';
            // }

            argValues.push(actualValue);
        }

        // missing trailing arguments are `undefined` (default parameters test for it in the callee); those before a `...rest` too
        {
            // the receiver is in `argValues` even when the callee's type (taken from typing) does not list `this`
            const receiverNotListed = hasReceiver && !methodHasReceiver && funcType.parameters[0]?.name !== 'this' && argValues.length > 0 ? 1 : 0;
            const fixed = restParameter ? funcType.parameters.slice(0, -1) : funcType.parameters;
            const missing = fixed.slice(argValues.length - receiverNotListed).filter(parameter => parameter.type.kind !== 'vararg');
            for (const parameter of missing)
            {
                const t = parameter.type;
                argValues.push(t.kind === 'double' || t.kind === 'float' ? { kind: 'const-float', value: NaN, type: t }
                    : isPointer(t) || t.kind === 'cstring' ? { kind: 'const-null', type: t }
                        : { kind: 'const-int', value: -1, type: t });
            }
        }

        // `xs.push(v)`: one value, no spread: the twin of the method that takes the value itself, not an array of one (see `registerSingleArgumentAlias`)
        const aliasName = restParameter && restValues.length === 1 && spreadValues.size === 0 ? singleArgumentAliasOf(emittedMethodName) : undefined;
        const aliasFunction = aliasName ? (context.module.functions.find(func => func.name === aliasName) ?? ensureFunctionDeclared(context, aliasName)) : undefined;
        if (aliasName && aliasFunction)
        {
            emittedMethodName = aliasName;
            methodFunction = aliasFunction;
        }
        // `a + b`: two values of the twin's own types, no array for them
        const pairName = restParameter && restValues.length === 2 && spreadValues.size === 0 && argValues.length === 0 ? pairArgumentAliasOf(emittedMethodName) : undefined;
        const pairFunction = pairName ? (context.module.functions.find(func => func.name === pairName) ?? ensureFunctionDeclared(context, pairName)) : undefined;
        const pairFits = !!pairFunction && pairFunction.parameters.length === 2
            // (by the name of the class pointed to: the same struct may be spelled out in more or less detail from one module to another)
            && restValues.every((value, index) => value.type.kind === 'double' && pairFunction.parameters[index]!.type.kind === 'double'
                || pointedStructName(value.type) !== undefined && pointedStructName(value.type) === pointedStructName(pairFunction.parameters[index]!.type));
        if (pairName && pairFunction && pairFits)
        {
            emittedMethodName = pairName;
            methodFunction = pairFunction;
            argValues.push(restValues[0]!, restValues[1]!);
        }
        else if (restParameter && aliasFunction)
        {
            // (as an element of the rest array would be stored: converted to the element type, then a slot)
            const element = numericRestElement(restParameter.type, typeContext);
            const item = element ? convertElement(context, restValues[0]!, element) : restValues[0]!;
            argValues.push(toSlot(context, item) ?? item);
        }
        else if (restParameter)
        {
            argValues.push(emitRestArgument(context, restValues, spreadValues, restParameter.type, typeContext, numericRestElement(restParameter.type, typeContext) ?? restValues[0]?.type));
        }

        const expectedType = (context.getType(expression) ?? i32Type) as LLVMIRType;
        // a generic callee returns a slot (`T`); the caller sees the concrete type
        const calleeReturn = (methodFunction ?? funcType).returnType;
        // (a `JSValue` result seen as a `ptr` is converted too: the call keeps the callee's type)
        const slotReturn = (isSlotType(calleeReturn) && (!isSlotType(expectedType) || calleeReturn.kind !== expectedType.kind)) || (isValuePointer(calleeReturn) && !isValuePointer(expectedType) && !isSlotType(expectedType));
        // the callee's real numeric return type wins over the semantic one (`number` is a double, `indexOf` returns an i32)
        const numericKinds = ['i1', 'i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'float', 'double'];
        const calleeNumeric = methodFunction !== undefined && numericKinds.includes(methodFunction.returnType.kind)
            && numericKinds.includes(expectedType.kind) && methodFunction.returnType.kind !== expectedType.kind;
        // `indexOf` family: `-1` is a real result, so the u32 is read as signed
        const signedIndex = calleeNumeric && methodFunction!.returnType.kind === 'u32' && /\.(indexOf|lastIndexOf|search)$/.test(emittedMethodName);
        const returnType = signedIndex ? { kind: 'i32' as const } : slotReturn ? (methodFunction ?? funcType).returnType : calleeNumeric ? methodFunction!.returnType : expectedType;
        if (virtualSlot >= 0 && hasReceiver && methodHasReceiver)
        {
            const result = emitVirtualCall(context, argValues[0]!, virtualSlot, returnType, funcType.parameters.slice(1), argValues.slice(1));
            return context.pass(result ? convertResult(context, result, expectedType) : { kind: 'const-int', value: 0, type: i32Type });
        }
        const resultReg = returnType.kind === 'void' ? undefined : context.nextSSA();
        const callInstruction = {
            kind: 'call',
            ...(resultReg ? { result: resultReg } : {}),
            func: {
                kind: 'var',
                name: emittedMethodName,
                type: {
                    kind: 'function',
                    returnType,
                    parameters: hasReceiver && !methodHasReceiver
                        ? [{ name: 'this', type: sourceValue!.type }, ...funcType.parameters]
                        : funcType.parameters,
                },
            },
            args: argValues,
            type: returnType
        } as const;
        context.currentBlock!.instructions.push(callInstruction);
        return resultReg
            ? context.pass(convertResult(context, { kind: 'ssa', name: resultReg, type: returnType }, expectedType))
            : context.pass(callInstruction);
    }

    /**
     * `object.method(args)` on a plain class instance: the method is looked up on the object's prototype chain
     * at run time (`JSObject.get`) and called through the pointer found, `this` first.
     */
    private emitPlainMethodCall(expression: Located & CallExpression<any, any>, methodName: string, declaredType: Type<any>, receiver: LLVMIRValue, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        // the signature the method was compiled with (generic parameters are slots), not the specialized one at this call
        if (declaredType.kind !== 'function' || !typeContext)
            return context.reportRecoverableError(`Unable to determine the signature of method '${methodName}'`, expression.loc);
        const lowerPart = (type: Type<any>): LLVMIRType | undefined =>
        {
            const lowered = lowerSemanticType(type, typeContext);
            return lowered?.kind === 'native' ? lowered.native : undefined;
        };
        const lowerReturn = lowerPart(declaredType.returnType);
        const lowerParameters = declaredType.parameters.map(parameter => ({ name: String(parameter.name), type: lowerPart(parameter.type) }));
        if (!lowerReturn || lowerParameters.some(parameter => !parameter.type))
            return context.reportRecoverableError(`Unable to determine the signature of method '${methodName}'`, expression.loc);
        const signature = { returnType: lowerReturn, parameters: lowerParameters as { name: string; type: LLVMIRType }[] };

        const args: LLVMIRValue[] = [];
        // `m(...rest: T[])`: the trailing arguments are collected into one array
        const restIndex = declaredType.parameters.findIndex(parameter => parameter.rest);
        const restValues: LLVMIRValue[] = [];
        const spreadValues = new Set<LLVMIRValue>();
        for (let i = 0; i < expression.arguments.length; i++)
        {
            const argument = argumentNode(expression.arguments[i]);
            const emitted = walker.emit(argument, context, walker);
            if (!emitted?.success || !emitted.output || !isValue(emitted.output))
                return emitted ?? context.reportRecoverableError(`Failed to emit argument ${i} of '${methodName}'`, expression.loc);
            if (restIndex >= 0 && i >= restIndex)
            {
                if (isSpreadArgument(expression.arguments[i]))
                {
                    spreadValues.add(emitted.output);
                    restValues.push(emitted.output);
                    continue;
                }
                const elementSemantic = restElementSemantic(declaredType.parameters[restIndex]!.type);
                const loweredElement = elementSemantic ? lowerSemanticType(elementSemantic, typeContext) : undefined;
                let element = concreteForSlot(context, emitted.output, typeContext ? getSemanticType(typeContext, argument) : undefined);
                if (loweredElement?.kind === 'native' && isValuePointer(loweredElement.native) && !isValuePointer(element.type))
                    element = convertArgument(context, element, loweredElement.native);
                restValues.push(element);
                continue;
            }
            const parameterType = signature.parameters[i]?.type;
            if (!parameterType)
                return context.reportRecoverableError(`Too many arguments for method '${methodName}'`, expression.loc);
            let value = emitted.output;
            if ((isSlotType(parameterType) && !isSlotType(value.type)) || (isValuePointer(parameterType) && !isValuePointer(value.type)))
                value = convertArgument(context, concreteForSlot(context, value, typeContext ? getSemanticType(typeContext, argument) : undefined), parameterType);
            else if (irKind(value.type) !== irKind(parameterType))
                value = this.coerceIntegerArgument(value, parameterType, context) ?? value;
            args.push(value);
        }

        if (restIndex >= 0)
        {
            // parameters left out before the rest are passed as `undefined` (their default tests for it)
            while (args.length < restIndex)
                args.push(undefinedFor(signature.parameters[args.length]!.type));
            args.push(emitRestArgument(context, restValues, spreadValues, declaredType.parameters[restIndex]!.type, typeContext, restValues[0]?.type));
        }
        const result = callMethod(context, receiver, methodName, signature.returnType, signature.parameters, padArguments(args, signature.parameters));
        if (!result)
            return context.pass({ kind: 'const-int', value: 0, type: i32Type });
        return context.pass(convertResult(context, result, (context.getType(expression) ?? signature.returnType) as LLVMIRType));
    }

    /** `D*` passed where `B*` is expected (D extends B, B's fields are a prefix of D's): a bitcast. */
    private upcastPointer(value: LLVMIRValue, target: LLVMIRType, context: LLVMCodeGenContext): LLVMIRValue
    {
        // `any` / `unknown` boundary: box / unbox instead of a plain bitcast
        if (boxingEnabled(context) && isValuePointer(target) !== isValuePointer(value.type))
            return coerceNumeric(value, target, context) ?? value;
        if (value.type.kind !== 'ptr' || target.kind !== 'ptr')
            return value;
        const from = value.type.to, to = target.to;
        if (from.kind === 'struct' && to.kind === 'struct' && from.name === to.name)
            return value;
        if (from.kind !== 'struct' || to.kind !== 'struct')
            return value;
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result, value, toType: target });
        return { kind: 'ssa', name: result, type: target };
    }

    /** The class (receiver's class or one of its bases) that declares instance method `methodName`. */
    private definingClassName(context: LLVMCodeGenContext, receiver: Type<any> | undefined, methodName: string): string | undefined
    {
        return definingRegisteredClass(receiver?.kind === 'class' ? receiver : undefined, methodName)?.name;
    }

    /** `object.f(args)`: `f` is a closure stored in the object's property */
    private emitObjectFunctionCall(expression: Located & CallExpression<any, any>, name: string, callee: Type<any> & { kind: 'function' }, object: LLVMIRValue, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin, box?: LLVMIRValue): CompilerResult
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
        const lowerPart = (type: Type<any>): LLVMIRType | undefined =>
        {
            const lowered = lowerSemanticType(type, typeContext);
            return lowered?.kind === 'native' ? lowered.native : undefined;
        };
        const returnType = lowerPart(callee.returnType);
        // a parameter the signature types as nothing (`void` / `never`: an alias argument left unbound) is passed as an erased slot
        const parameters = callee.parameters.map(parameter => { const lowered = lowerPart(parameter.type); return { name: String(parameter.name), type: lowered?.kind === 'void' ? bytePointer : lowered }; });
        if (!returnType || parameters.some(parameter => !parameter.type))
            return context.reportRecoverableError(`Unable to lower the signature of '${name}'`, expression.loc);
        let closure = box ? undefined : readCallee(context, object, name);
        const args: LLVMIRValue[] = [], boxes: LLVMIRValue[] = [];
        // `m(...rest: T[])`: the trailing arguments are collected into one array
        const restIndex = callee.parameters.findIndex(parameter => parameter.rest);
        const foreign = !box && restIndex < 0 && mentionsUndescribed(context, returnType, parameters);
        const restValues: LLVMIRValue[] = [];
        const spreadValues = new Set<LLVMIRValue>();
        for (let i = 0; i < expression.arguments.length; i++)
        {
            const argument = argumentNode(expression.arguments[i]);
            const emitted = walker.emit(argument, context, walker);
            if (!emitted?.success || !emitted.output || !isValue(emitted.output))
                return emitted ?? context.reportRecoverableError(`Failed to emit argument ${i}`, expression.loc);
            let value = emitted.output;
            if (box || foreign)
                boxes.push(isValuePointer(value.type) ? value : convertArgument(context, concreteForSlot(context, value, getSemanticType(typeContext, argument)), valuePointer));
            if (restIndex >= 0 && i >= restIndex)
            {
                if (isSpreadArgument(expression.arguments[i]))
                    spreadValues.add(value);
                else
                    value = concreteForSlot(context, value, getSemanticType(typeContext, argument));
                restValues.push(value);
                continue;
            }
            const parameterType = parameters[i]?.type;
            if (!parameterType)
                return context.reportRecoverableError(`Too many arguments for '${name}'`, expression.loc);
            if ((isSlotType(parameterType) && !isSlotType(value.type)) || (isValuePointer(parameterType) && !isValuePointer(value.type)))
                value = convertArgument(context, concreteForSlot(context, value, getSemanticType(typeContext, argument)), parameterType);
            else if (irKind(value.type) !== irKind(parameterType))
                value = this.coerceIntegerArgument(value, parameterType, context) ?? value;
            args.push(value);
        }
        if (restIndex >= 0)
        {
            while (args.length < restIndex)
                args.push(undefinedFor(parameters[args.length]!.type!));
            args.push(emitRestArgument(context, restValues, spreadValues, callee.parameters[restIndex]!.type, typeContext, restValues[0]?.type));
        }
        const callHeld = () => callClosure(context, closure!, returnType, parameters as { name: string; type: LLVMIRType }[], padArguments(args, parameters as { type: LLVMIRType }[]), asPointer(context, object, jsObjectPointer));
        // (on an object seen as `any`, nothing says what the function takes: called as a value of unknown type)
        const result = box ? this.emitBoxedCall(context, box, name, boxes, returnType, () =>
        {
            closure = readProperty(context, object, name, closurePointer);
            return emitAnyFunctionCall(context, closure, valuePointer, boxes, asPointer(context, object, jsObjectPointer));
        }) : foreign ? this.emitBoxedCall(context, boxValue(context, object)!, name, boxes, returnType, callHeld) : callHeld();
        if (!result)
            return context.pass({ kind: 'const-int', value: 0, type: i32Type });
        return context.pass(convertResult(context, result, (context.getType(expression) ?? returnType) as LLVMIRType));
    }

    /** `box.name(..)`: a function held by a plain object is called as such, anything else is up to the runtime (`AnyMembers`) */
    private emitBoxedCall(context: LLVMCodeGenContext, box: LLVMIRValue, name: string, boxes: LLVMIRValue[], returnType: LLVMIRType, callHeld: () => LLVMIRValue | undefined): LLVMIRValue | undefined
    {
        const instructions = () => context.currentBlock!.instructions;
        const key = emitKey(context, name);
        let slot: LLVMIRValue | undefined;
        if (returnType.kind !== 'void')
        {
            const allocated = context.nextSSA();
            instructions().push({ kind: 'alloca', result: allocated, type: returnType });
            slot = { kind: 'ssa', name: allocated, type: { kind: 'ptr', to: returnType } };
        }
        const own = callBoxRuntime(context, 'AnyMembers.isOwnCall', [box, key], i1Type);
        const heldLabel = context.nextLabel('own_call'), builtinLabel = context.nextLabel('builtin_call'), doneLabel = context.nextLabel('member_called');
        instructions().push({ kind: 'condbr', condition: own, thenLabel: heldLabel, elseLabel: builtinLabel }, { kind: 'label', text: heldLabel });
        const held = callHeld();
        if (slot && held)
            instructions().push({ kind: 'store', value: convertResult(context, held, returnType), ptr: slot });
        instructions().push({ kind: 'br', label: doneLabel }, { kind: 'label', text: builtinLabel });
        const builtin = callBoxRuntime(context, 'AnyMembers.call', [box, key, emitArrayValues(context, boxes, valuePointer)], valuePointer);
        if (slot)
            instructions().push({ kind: 'store', value: convertResult(context, builtin, returnType), ptr: slot });
        instructions().push({ kind: 'br', label: doneLabel }, { kind: 'label', text: doneLabel });
        if (!slot)
            return undefined;
        const loaded = context.nextSSA();
        instructions().push({ kind: 'load', result: loaded, type: returnType, ptr: slot });
        return { kind: 'ssa', name: loaded, type: returnType };
    }

    /** `f(args)` where `f` is a local variable holding a closure */
    private emitClosureCall(expression: Located & CallExpression<any, any>, name: string, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const semantic = typeContext ? getSemanticType(typeContext, expression.method) ?? getActiveSemanticVariableType(typeContext, name) : undefined;
        let calleeSemantic = semantic && typeContext ? resolveLLVMTypeReference(typeContext, semantic) : undefined;
        // an optional callback (`hook?: (x) => y`): the function it holds
        if (calleeSemantic?.kind === 'union')
        {
            const present = calleeSemantic.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
            if (present.length === 1)
                calleeSemantic = typeContext ? resolveLLVMTypeReference(typeContext, present[0]!) : present[0];
        }
        // an alias of a function type (`type Loader = (name: string) => string`) declared in another module: the type registered under that name
        if (calleeSemantic?.kind === 'typeRef' && !calleeSemantic.base && calleeSemantic.name)
        {
            const alias = lookupRegisteredAlias(calleeSemantic.name);
            if (alias?.kind === 'function')
            {
                const env = new Map<string, Type<any>>();
                const aliasArguments = calleeSemantic.typeArgs ?? [];
                (lookupTypeAliasParams(calleeSemantic.name) ?? []).forEach((param, index) => { if (aliasArguments[index]) env.set(param, aliasArguments[index]!); });
                calleeSemantic = (env.size ? substituteTypeParams(alias, env) : alias) as typeof calleeSemantic;
            }
        }
        // `f(..)` where `f` is `any`: called as `(...args: any[]) => any`, once the value turns out to be a function
        const calleeIsValue = boxingEnabled(context) && calleeSemantic?.kind === 'primitive' && (calleeSemantic.name === 'any' || calleeSemantic.name === 'unknown');
        if (calleeIsValue)
            calleeSemantic = anyFunctionType as typeof calleeSemantic;
        if (calleeSemantic?.kind !== 'function' || !typeContext)
            return context.reportRecoverableError(`Unable to determine the signature of function value '${name}'`, expression.loc);
        const lowerPart = (type: Type<any>): LLVMIRType | undefined =>
        {
            const lowered = lowerSemanticType(type, typeContext);
            return lowered?.kind === 'native' ? lowered.native : undefined;
        };
        const returnType = lowerPart(calleeSemantic.returnType);
        const parameters = calleeSemantic.parameters.map(parameter => ({ name: String(parameter.name), type: lowerPart(parameter.type) }));
        if (!returnType || parameters.some(parameter => !parameter.type))
            return context.reportRecoverableError(`Unable to lower the signature of function value '${name}'`, expression.loc);

        const calleeNode = isComputedCallee(expression.method)
            ? expression.method as unknown as LocatedASTNode
            : Object.assign(new ParameterExpression(name), { loc: expression.loc }) as unknown as LocatedASTNode;
        const closure = walker.emit(calleeNode, context, walker);
        if (!closure.success || !closure.output || !isValue(closure.output))
            return closure.success ? context.reportRecoverableError(`Cannot read function value '${name}'`, expression.loc) : closure;
        if (calleeIsValue)
        {
            const held = callBoxRuntime(context, 'AnyMembers.callable', [closure.output, emitKey(context, name)], bytePointer);
            closure.output = asPointer(context, held, closurePointer);
        }

        const args: LLVMIRValue[] = [];
        // `(...args: any[]) => any` (a function value cast to the type of "any function"): the callee is only known at run time, so the
        // arguments go in one by one, boxed, as in a call through a computed name
        const anyFunction = boxingEnabled(context) && calleeSemantic.parameters.length === 1 && calleeSemantic.parameters[0]!.rest === true
            && parameters[0]!.type !== undefined && isRestOfAny(calleeSemantic.parameters[0]!.type, typeContext);
        if (anyFunction)
        {
            for (let i = 0; i < expression.arguments.length; i++)
            {
                const argument = expression.arguments[i] as ASTNode as LocatedASTNode;
                const emitted = walker.emit(argument, context, walker);
                if (!emitted?.success || !emitted.output || !isValue(emitted.output))
                    return emitted ?? context.reportRecoverableError(`Failed to emit argument ${i}`, expression.loc);
                const boxed = isValuePointer(emitted.output.type) ? emitted.output : convertArgument(context, concreteForSlot(context, emitted.output, getSemanticType(typeContext, argument)), valuePointer);
                args.push(boxed);
            }
            const dynamicResult = emitAnyFunctionCall(context, closure.output, returnType, args);
            if (!dynamicResult)
                return context.pass({ kind: 'const-int', value: 0, type: i32Type });
            return context.pass(convertResult(context, dynamicResult, (context.getType(expression) ?? returnType) as LLVMIRType));
        }
        // `...rest` parameter: the trailing arguments are collected into one array
        const restIndex = calleeSemantic.parameters.findIndex(parameter => parameter.rest);
        const restValues: LLVMIRValue[] = [];
        const spreadValues = new Set<LLVMIRValue>();
        for (let i = 0; i < expression.arguments.length; i++)
        {
            const argument = argumentNode(expression.arguments[i]);
            const emitted = walker.emit(argument, context, walker);
            if (!emitted?.success || !emitted.output || !isValue(emitted.output))
                return emitted ?? context.reportRecoverableError(`Failed to emit argument ${i}`, expression.loc);
            if (restIndex >= 0 && i >= restIndex)
            {
                if (isSpreadArgument(expression.arguments[i]))
                    spreadValues.add(emitted.output);
                restValues.push(emitted.output);
                continue;
            }
            const parameterType = parameters[i]?.type;
            if (!parameterType)
                return context.reportRecoverableError(`Too many arguments for function value '${name}'`, expression.loc);
            let value = emitted.output;
            if ((isSlotType(parameterType) && !isSlotType(value.type)) || (isValuePointer(parameterType) && !isValuePointer(value.type)))
                value = convertArgument(context, concreteForSlot(context, value, getSemanticType(typeContext, argument)), parameterType);
            else if (irKind(value.type) !== irKind(parameterType))
                value = this.coerceIntegerArgument(value, parameterType, context) ?? value;
            args.push(value);
        }
        if (restIndex >= 0)
        {
            while (args.length < restIndex)
                args.push(undefinedFor(parameters[args.length]!.type!));
            const restType = calleeSemantic.parameters[restIndex]!.type;
            args.push(emitRestArgument(context, restValues, spreadValues, restType, typeContext, restValues[0]?.type));
        }
        const result = callClosure(context, closure.output, returnType, parameters as { name: string; type: LLVMIRType }[], padArguments(args, parameters as { type: LLVMIRType }[]));
        if (!result)
            return context.pass({ kind: 'const-int', value: 0, type: i32Type });
        return context.pass(convertResult(context, result, (context.getType(expression) ?? returnType) as LLVMIRType));
    }

    /** `super.method(args)`: a direct call of the base class implementation with this object as receiver. */
    private emitSuperMethodCall(expression: Located & CallExpression<any, any>, methodName: string, baseName: string, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const thisResult = walker.emit(Object.assign(new ParameterExpression('this'), { loc: expression.loc }) as unknown as LocatedASTNode, context, walker);
        if (!thisResult?.success || !thisResult.output || !isValue(thisResult.output))
            return thisResult ?? context.reportRecoverableError("'super' used outside of a method", expression.loc);
        const definer = definingRegisteredClass(lookupRegisteredClass(baseName), methodName);
        // a base that captures is a value: the method is the one on its prototype
        if (lookupRegisteredClass(baseName)?.capturing)
        {
            const found = definer && (capturedSignature(context, definer.name, methodName) ?? symbolSignature(context, `${definer.name}.${methodName}`));
            const baseValue = readClassValue(context, walker, baseName, expression.loc);
            if (!found || !baseValue)
                return context.reportRecoverableError(`'super.${methodName}' is not defined on ${baseName}`, expression.loc);
            const prototype = readProperty(context, functionProps(context, baseValue), 'prototype', jsObjectPointer);
            const closure = readProperty(context, prototype, methodName, closurePointer);
            return this.emitSuperClosureCall(expression, closure, found, thisResult.output, context, walker);
        }
        const implementation = definer ? ensureFunctionDeclared(context, `${definer.name}.${methodName}`) : undefined;
        if (!implementation)
            return context.reportRecoverableError(`'super.${methodName}' is not defined on ${baseName}${definer ? ` (declared by ${definer.name} but no function was found)` : lookupRegisteredClass(baseName) ? ' (registered class has no such method)' : ' (class not registered)'}`, expression.loc);

        const args: LLVMIRValue[] = [this.upcastPointer(thisResult.output, implementation.parameters[0]!.type, context)];
        for (let i = 0; i < expression.arguments.length; i++)
        {
            const emitted = walker.emit(expression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
            if (!emitted?.success || !emitted.output || !isValue(emitted.output))
                return emitted ?? context.reportRecoverableError(`Failed to emit super argument ${i}`, expression.loc);
            const parameterType = implementation.parameters[i + 1]?.type;
            if (!parameterType)
                return context.reportRecoverableError(`'super.${methodName}' does not accept argument ${i}`, expression.loc);
            let value = emitted.output;
            if ((isSlotType(parameterType) && !isSlotType(value.type)) || (isValuePointer(parameterType) && !isValuePointer(value.type)))
                value = convertArgument(context, value, parameterType);
            else if (isPointer(value.type) && isPointer(parameterType))
                value = this.upcastPointer(value, parameterType, context);
            else if (irKind(value.type) !== irKind(parameterType))
                value = this.coerceIntegerArgument(value, parameterType, context) ?? value;
            args.push(value);
        }
        const returnType = implementation.returnType;
        const result = returnType.kind === 'void' ? undefined : context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'call', ...(result ? { result } : {}),
            func: { kind: 'var', name: implementation.name, type: { kind: 'function', returnType, parameters: implementation.parameters } },
            // an omitted optional parameter is passed as `undefined`, not left to whatever the register holds
            args: padArguments(args, implementation.parameters), type: returnType,
        });
        if (!result)
            return context.pass({ kind: 'const-int', value: 0, type: i32Type });
        return context.pass(convertResult(context, { kind: 'ssa', name: result, type: returnType }, (context.getType(expression) ?? returnType) as LLVMIRType));
    }

    /** `super(..)` / `super.m(..)` where the base captures: its closure, with this object as the receiver */
    private emitSuperClosureCall(expression: Located & CallExpression<any, any>, closure: LLVMIRValue, signature: Signature, receiver: LLVMIRValue, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const args: LLVMIRValue[] = [];
        for (let i = 0; i < expression.arguments.length; i++)
        {
            const emitted = walker.emit(expression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
            if (!emitted?.success || !emitted.output || !isValue(emitted.output))
                return emitted ?? context.reportRecoverableError(`Failed to emit super argument ${i}`, expression.loc);
            const parameterType = signature.parameters[i]?.type;
            if (!parameterType)
                return context.reportRecoverableError(`'super' does not accept argument ${i}`, expression.loc);
            let value = emitted.output;
            if (isValuePointer(parameterType) && !isValuePointer(value.type))
                value = convertArgument(context, value, parameterType);
            else if (!isPointer(value.type) && !isPointer(parameterType) && irKind(value.type) !== irKind(parameterType))
                value = this.coerceIntegerArgument(value, parameterType, context) ?? value;
            args.push(value);
        }
        const result = callClosure(context, closure, signature.returnType, signature.parameters, args, receiver);
        if (!result)
            return context.pass({ kind: 'const-int', value: 0, type: i32Type });
        return context.pass(convertResult(context, result, (context.getType(expression) ?? signature.returnType) as LLVMIRType));
    }

    /** `super(args)`: `Base.constructor(this as Base*, args)`. */
    private emitSuperCall(expression: Located & CallExpression<any, any>, baseName: string, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const thisResult = walker.emit(Object.assign(new ParameterExpression('this'), { loc: expression.loc }) as unknown as LocatedASTNode, context, walker);
        if (!thisResult?.success || !thisResult.output || !isValue(thisResult.output))
            return thisResult ?? context.reportRecoverableError("'super' used outside of a constructor", expression.loc);

        if (lookupRegisteredClass(baseName)?.capturing)
        {
            const signature = capturedSignature(context, baseName, 'constructor');
            const baseValue = readClassValue(context, walker, baseName, expression.loc);
            if (!signature || !baseValue)
                return context.reportRecoverableError(`Base class '${baseName}' is not available here`, expression.loc);
            const bytes = asPointer(context, baseValue, bytePointer);
            const entry = asPointer(context, callRuntime(context, 'JSObject.constructEntry', [bytes], bytePointer)!, closurePointer);
            // (the entry takes native integers boxed)
            const parameters = signature.parameters.map(parameter => /^i(8|16|32|64)$/.test(parameter.type.kind) ? { name: parameter.name, type: valuePointer } : parameter);
            return this.emitSuperClosureCall(expression, entry, { returnType: signature.returnType, parameters }, thisResult.output, context, walker);
        }

        const constructorName = `${baseName}.constructor`;
        const constructor = ensureFunctionDeclared(context, constructorName);
        if (!constructor)
        {
            // an abstract / field-only base (`abstract class Expression { loc?: ... }`) has no code to run
            if (lookupRegisteredClass(baseName))
                return context.pass({ kind: 'const-int', value: 0, type: i32Type });
            return context.reportRecoverableError(`Base class '${baseName}' has no constructor to call`, expression.loc);
        }

        const args: LLVMIRValue[] = [this.upcastPointer(thisResult.output, constructor.parameters[0]!.type, context)];
        for (let i = 0; i < expression.arguments.length; i++)
        {
            const argResult = walker.emit(expression.arguments[i] as ASTNode as LocatedASTNode, context, walker);
            if (!argResult?.success || !argResult.output || !isValue(argResult.output))
                return argResult ?? context.reportRecoverableError(`Failed to emit super argument ${i}`, expression.loc);
            const parameterType = constructor.parameters[i + 1]?.type;
            if (!parameterType)
                return context.reportRecoverableError(`'${baseName}' constructor does not accept argument ${i}`, expression.loc);
            let value = argResult.output;
            if (isPointer(value.type) && isPointer(parameterType))
                value = this.upcastPointer(value, parameterType, context);
            else if (irKind(value.type) !== irKind(parameterType))
                value = this.coerceIntegerArgument(value, parameterType, context) ?? value;
            args.push(value);
        }
        // missing trailing arguments are `undefined` (an optional parameter of the base constructor)
        const padded = padArguments(args, constructor.parameters);
        context.currentBlock!.instructions.push({
            kind: 'call',
            func: { kind: 'var', name: constructorName, type: { kind: 'function', returnType: constructor.returnType, parameters: constructor.parameters } },
            args: padded,
            type: constructor.returnType,
        });
        return context.pass({ kind: 'const-int', value: 0, type: i32Type });
    }

    private coerceIntegerArgument(value: LLVMIRValue, targetType: LLVMIRType, context: LLVMCodeGenContext): LLVMIRValue | undefined
    {
        const isInt = (t: LLVMIRType): boolean => t.kind === 'i1' || /^(?:i|u)(8|16|32|64|128)$/.test(t.kind);
        if (value.kind === 'const-int' && isInt(value.type) && isInt(targetType))
            return { ...value, type: targetType };
        return coerceNumeric(value, targetType, context);
    }
}


/**
 * The function type a call goes through: the callee's own, or for an optional / union-typed member (`plugin.can_parse` on one of several plugin classes,
 * some of them only known as `any`) the first function the members resolve to.
 */
function calleeSignature(context: LLVMTypeInferenceContext, callee: Type<any> | undefined, args: ExpressionLite[] = []): FunctionType<any> | undefined
{
    if (callee?.kind === 'function')
        return callee;
    const dynamic = (): FunctionType<any> => ({
        kind: 'function',
        parameters: args.map((argument, index) =>
        {
            const type = getSemanticType(context, argument);
            // `f(2)`: a number, as any function taking one declares it (not the integer the literal could be)
            return { name: `arg${index}`, optional: false, rest: false, type: (type?.kind === 'literal' ? type.parent : type) ?? anyType };
        }),
        returnType: anyType,
    } as FunctionType<any>);
    // an `any` member: a dynamic call, the arguments describe the signature and the result is `any`
    if (callee?.kind === 'primitive' && (callee.name === 'any' || callee.name === 'unknown'))
        return dynamic();
    if (callee?.kind !== 'union')
        return undefined;
    const functions: FunctionType<any>[] = [];
    for (const member of callee.members)
    {
        let resolved = member.kind === 'typeRef' ? resolveLLVMTypeReference(context, member) : member;
        // a generic alias of a function type (`SupportedWalk<A, B, ..>`): expanded with its arguments
        if (member.kind === 'typeRef' && resolved?.kind !== 'function')
        {
            const name = member.name || (member.base as { name?: string } | undefined)?.name;
            const semantic = context.executedPhases.inferType as TypeInferenceContext<Type<any>> | undefined;
            if (name && semantic)
                resolved = expandFunctionAlias(semantic, { name, typeArgs: member.typeArgs as Type<any>[] | undefined }) ?? resolved;
        }
        if (resolved?.kind === 'function')
            functions.push(resolved);
    }
    // the receivers agree on what they return: one of them describes the call
    const present = callee.members.filter(member => !(member.kind === 'primitive' && (member.name === 'undefined' || member.name === 'null')));
    if (functions.length && functions.length === present.length && functions.every(candidate => typesEqual(candidate.returnType, functions[0]!.returnType)))
        return functions[0];
    if (functions.length || present.some(member => member.kind === 'primitive' && (member.name === 'any' || member.name === 'unknown')))
        return dynamic();
    return undefined;
}

/** (the runtime itself, which does the checking, is left alone) */
function dynamicChecks(context: LLVMCodeGenContext): boolean
{
    return !context.options.source?.endsWith('/ecmascript-base/value.tsn');
}

/** what calling a value of unknown type is typed as */
const anyFunctionType: FunctionType<any> = {
    kind: 'function',
    parameters: [{ name: 'args', optional: false, rest: true, type: { kind: 'typeRef', name: 'Array', typeArgs: [anyType] } as Type<any> }],
    returnType: anyType,
} as FunctionType<any>;

/** the methods `JSObject` itself defines (`JSObject.get`, ...): a call of one of those is a direct call, any other name is looked up on the object */
/** the static type of `node`, references resolved */
function receiverType(context: LLVMCodeGenContext, node: unknown): Type<any> | undefined
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
    const semantic = typeContext && node ? getSemanticType(typeContext, node as never) : undefined;
    return semantic && typeContext ? resolveLLVMTypeReference(typeContext, semantic) : undefined;
}

/** `node` is typed as an object that has the member `name` */
function declaresMember(context: LLVMCodeGenContext, node: unknown, name: string): boolean
{
    const type = receiverType(context, node);
    return type?.kind === 'object' && type.properties.has(name);
}

/** `node` is typed as an object, which has no member `name` */
function lacksMember(context: LLVMCodeGenContext, node: unknown, name: string): boolean
{
    const type = receiverType(context, node);
    return type?.kind === 'object' && !type.properties.has(name);
}

/** what holds `node` may be an object with members of its own: its type does not say it is a primitive or a class of the runtime */
function isObjectOrAny(context: LLVMCodeGenContext, node: unknown): boolean
{
    const type = receiverType(context, node);
    return type?.kind === 'object' || type?.kind === 'primitive' && (type.name === 'any' || type.name === 'unknown');
}

function isRuntimeObjectMethod(methodName: string): boolean
{
    return methodName === 'get' || methodName === 'set' || methodName === 'has' || methodName === 'remove' || methodName === 'assign' || methodName === 'create' || methodName === 'keys' || methodName === 'values' || methodName === 'entries';
}

function pointedStructName(type: { kind: string, to?: { kind: string, name?: string } }): string | undefined
{
    return type.kind === 'ptr' && type.to?.kind === 'struct' ? type.to.name : undefined;
}
