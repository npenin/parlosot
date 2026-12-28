import { inlineAttribute } from '../../inline-check.js';

import { foreignFunctions } from '../../../../shared/foreign-functions.js';
import { isBufferType } from '../c-buffers.js';
import { arrayStructName } from '../../../runtime-classes.js';
import { enterParameterDrops, leaveParameterDrops } from '../ownership/drops.js';
import { boxValue, declareValueTypeIfUsed, isValuePointer, valuePointer } from '../value-emit.js';
import { jsObjectPointer } from './plain-class.js';
import { LLVMEmitPlugin, type CompilerResult, type LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { Expression } from '../../../../parser/expressions/expression.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { i32Type, isValue, type LLVMIRType, type LLVMIRValue, type LLVMIRFunction, type LLVMIRBasicBlock, llvmVoidType, type LLVMIRInstruction } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { BlockStatement, FunctionDeclaration, Statement } from '../../../../parser/statements/index.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { NativeType, Type } from '../../../semantic/plugins/type-inference/_types.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import { zeroValue } from '../erasure.js';
import { assignedNames, declareParameter } from './parameters.js';
import { isReadEarly, type LaterVariable } from './later-storage.js';
import { bytePointer, capturedByLambdas, captureSlot, collectNames, emitClosure, loadCapture, takeThis, ensureThisSlot } from './closure.js';
import { lowerSemanticType } from '../type-inference/inferred-type.js';

/** whether a value of this type means something to C: no ECMAScript value (headered, boxed) crosses a `native function` */
function isCType(type: LLVMIRType, declared: unknown): boolean
{
    if ((declared as { name?: string } | undefined)?.name === 'number')
        return false;
    const target = type.kind === 'ptr' ? type.to : undefined;
    const struct = target?.kind === 'struct' ? String(target.name) : undefined;
    return struct !== 'class.JSObject' && struct !== 'class.Value' && struct !== 'class.ECMAScriptString' && struct !== arrayStructName();
}

export class FunctionDeclarationEmitPlugin
    extends LLVMEmitPlugin<Located & FunctionDeclaration<LLVMIRType>>
{
    can_emit(expression: LocatedASTNode): expression is Located & FunctionDeclaration<LLVMIRType>
    {
        return 'type' in expression && expression.type === 'function-declaration'
            || 'statementKind' in expression && expression.statementKind === 'function-declaration';
    }

    emit(statement: Located & FunctionDeclaration<LLVMIRType>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        // variables of this function that closures capture live on the heap
        const outerHeapVariables = context.heapVariables;
        context.heapVariables = capturedByLambdas(statement.body);
        // a `return` in this function releases its own locals only
        const outerDropScopes = context.dropScopes;
        context.dropScopes = [];
        try
        {
            return this.emitFunction(statement, context, walker);
        }
        finally
        {
            context.heapVariables = outerHeapVariables;
            context.dropScopes = outerDropScopes;
        }
    }

    private emitFunction(statement: Located & FunctionDeclaration<LLVMIRType>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        // an anonymous function in expression position (arrow / function expression) is a closure value
        if (statement.name.startsWith('anonymous<'))
            return this.emitLambda(statement, context, walker);

        if (!statement.returnType)
            return context.reportRecoverableError('Function declaration must have a return type');

        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const parameterTypes = statement.parameters.map(param =>
        {
            const semanticType = param.declaredType as Type<LLVMIRType> | undefined;
            const loweredType = lowerSemanticType(semanticType, typeContext);
            return loweredType?.kind === 'native' ? loweredType.native : undefined;
        });
        const invalidParameterIndex = parameterTypes.findIndex(type => !type);
        if (invalidParameterIndex >= 0)
        {
            return context.reportRecoverableError(
                `Unable to lower parameter '${String(statement.parameters[invalidParameterIndex]!.name)}' to an LLVM type`,
                statement.parameters[invalidParameterIndex]!.loc
            );
        }

        const loweredReturn = lowerSemanticType(statement.returnType as Type<LLVMIRType>, typeContext);
        if (loweredReturn?.kind !== 'native')
            return context.reportRecoverableError(`Unable to lower return type of '${statement.name}' to an LLVM type`, statement.loc);
        const returnNative = loweredReturn.native;

        if (statement.isNative)
        {
            for (let i = 0; i < statement.parameters.length; i++)
                if (!isCType(parameterTypes[i]!, statement.parameters[i]!.declaredType))
                    return context.reportRecoverableError(`Parameter '${String(statement.parameters[i]!.name)}' of native function '${statement.name}' must have a native type`, statement.parameters[i]!.loc);
            if (!isCType(returnNative, statement.returnType))
                return context.reportRecoverableError(`Native function '${statement.name}' must return a native type`, statement.loc);
        }

        if (statement.isExternalDeclaration)
        {
            foreignFunctions.add(statement.name);
            // the closure ABI's own helper: this module defines it (the linker keeps one copy)
            if (statement.name === 'tsn_set_this')
            {
                ensureThisSlot(context);
                return context;
            }
            // (a parameter written as a typed array is C's buffer: a byte pointer)
            const parameters = statement.parameters.map((param, index) => ({ name: param.name as string, type: isBufferType(parameterTypes[index]!) ? { kind: 'ptr' as const, to: { kind: 'i8' as const } } : parameterTypes[index]! }));
            const known = context.module.functions.findIndex(existing => existing.name === statement.name && existing.blocks.length === 0);
            if (known >= 0)
                context.module.functions.splice(known, 1);
            context.module.functions.push({ kind: 'function', name: statement.name, returnType: returnNative, parameters, blocks: [], linkage: 'external' });
            return context;
        }

        // Build LLVMIRFunction node
        const func: LLVMIRFunction = {
            kind: 'function',
            name: statement.name,
            returnType: returnNative,
            parameters: statement.parameters.map((param, index) => ({ name: param.name as string, type: parameterTypes[index]! })),
            blocks: [],
            ...(statement.isInline ? { attributes: ['alwaysinline'] } : {}),
            // a module-private function must not clash with the same name in another module at link time
            ...(statement.exported || statement.isNative || statement.name === 'main' ? {} : { linkage: 'internal' as const }),
            // `inline function`: checked pure once the module is emitted, copied into the modules that call it (inline-check.ts)
            ...(statement.isInline ? { attributes: [inlineAttribute], loc: statement.loc } : {}),
        };
        // a call emitted before this definition (function declared later in the module) left a `declare`: replace it
        const stale = context.module.functions.findIndex(existing => existing.name === statement.name && existing.blocks.length === 0);
        if (stale >= 0)
            context.module.functions.splice(stale, 1);
        declareValueTypeIfUsed(context, func);
        context.module.functions.push(func);

        context.enterScope(statement.body);
        func.blocks.push(context.currentBlock!);


        const assigned = assignedNames(statement.body);
        enterParameterDrops(context, statement.parameters, assigned);
        for (let i = 0; i < statement.parameters.length; i++)
        {
            const param = statement.parameters[i]!;
            declareParameter(context, param.name as string, parameterTypes[i]!, assigned.has(param.name as string), { ...param, exported: statement.exported });
        }
        declareThis(context, statement, context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined);

        const outerReturnType = context.currentReturnType;
        const outerTries = context.tryStack;
        context.tryStack = [];
        context.currentReturnType = returnNative;
        const bodyResult = walker.emit(statement.body as Located & BlockStatement, context, walker);
        context.currentReturnType = outerReturnType;
        leaveParameterDrops(context, walker, statement.loc);
        context.tryStack = outerTries;

        // Ensure function ends with a return
        const lastInstr = context.currentBlock!.instructions.at(-1);
        const isVoid = returnNative === llvmVoidType;
        if (lastInstr?.kind !== 'ret')
        {
            if (isVoid)
            {
                context.currentBlock!.instructions.push({ kind: 'ret' });
            }
            else
            {
                context.currentBlock!.instructions.push({ kind: 'ret', value: zeroValue(returnNative) });
            }
        }

        if (!bodyResult.success)
        {
            context.exitScope(statement.body);
            // context.currentBlock = previousBlock;
            return bodyResult;
        }

        context.exitScope(statement.body);
        // context.currentBlock = previousBlock;
        return context;
    }

    /**
     * Lifts the lambda to `lambda.N(env, params...)` and returns the closure `{ fn, env }`. Variables of the
     * enclosing function that the body uses are captured by value into `env` and re-declared (as
     * parameters) at the top of the lifted function.
     */
    private emitLambda(statement: Located & FunctionDeclaration<LLVMIRType>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const parameterTypes: LLVMIRType[] = [];
        for (const param of statement.parameters)
        {
            const lowered = lowerSemanticType(param.declaredType as Type<LLVMIRType> | undefined, typeContext);
            if (lowered?.kind !== 'native')
                return context.reportRecoverableError(`Unable to lower parameter '${String(param.name)}' of a function expression`, param.loc);
            parameterTypes.push(lowered.native);
        }
        const loweredReturn = lowerSemanticType((statement.returnType ?? { kind: 'primitive', name: 'void' }) as Type<LLVMIRType>, typeContext);
        if (loweredReturn?.kind !== 'native')
            return context.reportRecoverableError('Unable to lower the return type of a function expression', statement.loc);
        const returnNative = loweredReturn.native;

        const emitted = emitCapturingFunction(context, walker, {
            body: statement.body as Located & BlockStatement,
            loc: statement.loc,
            parameters: statement.parameters.map((parameter, index) => ({ name: String(parameter.name), type: parameterTypes[index]!, node: parameter })),
            returnType: returnNative,
            declareThis: () => declareThis(context, statement, typeContext),
        });
        if ('failure' in emitted)
            return emitted.failure;
        return context.pass(emitClosure(context, emitted.lifted, emitted.slots, false, { arity: statement.parameters.length, rest: statement.parameters.some(parameter => parameter.rest === true), usesThis: !!(statement as { thisType?: unknown }).thisType, anyThis: isValuePointer(thisTypeOf(statement, typeContext)), explicitThis: statement.parameters[0]?.name === 'this' }));
    }
}

export interface CapturingFunction
{
    body: Located & BlockStatement;
    loc: FunctionDeclaration<LLVMIRType>['loc'];
    parameters: { name: string; type: LLVMIRType; node: object }[];
    returnType: LLVMIRType;
    /** registers `this` in the lifted function */
    declareThis?: () => void;
    /** the function has a `this` of its own: the enclosing function's is not captured */
    ownThis?: boolean;
    /** names used without being written in the body */
    references?: string[];
}

/**
 * Lifts `spec.body` to `lambda.N(env, params...)` in the module: the variables of the enclosing function it uses are
 * read here into `slots` (the closure's environment) and declared again at the top of the lifted function.
 */
export function emitCapturingFunction(context: LLVMCodeGenContext, walker: LLVMEmitPlugin, spec: CapturingFunction):
    { lifted: { name: string; returnType: LLVMIRType; parameters: { name: string; type: LLVMIRType }[] }; slots: LLVMIRValue[] } | { failure: CompilerResult }
{
        // what the body uses from the enclosing function
        const declared = new Set<string>(spec.parameters.map(param => param.name));
        if (spec.ownThis)
            declared.add('this');
        const referenced = new Set<string>();
        collectNames(spec.body, declared, referenced);
        for (const name of spec.references ?? [])
            referenced.add(name);
        const captures: { name: string; type: LLVMIRType; cell: string | undefined; early: boolean }[] = [];
        for (const name of referenced)
        {
            if (declared.has(name))
                continue;
            const variable = context.lookupVariable(name) as ({ isGlobal?: boolean; isCell?: boolean; ssa?: string; type: { kind: string; native?: LLVMIRType } } | undefined);
            if (!variable || variable.isGlobal || typeof variable.ssa !== 'string' || variable.type.kind !== 'native' || !variable.type.native)
                continue;
            captures.push({ name, type: variable.type.native, cell: variable.isCell ? variable.ssa : undefined, early: isReadEarly(variable as LaterVariable) });
        }

        // values to capture, read in the enclosing function
        const slots: LLVMIRValue[] = [];
        for (const capture of captures)
        {
            if (capture.cell)
            {
                // a variable on the heap is shared: the closure gets the pointer to its storage
                const asBytes = context.nextSSA();
                context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result: asBytes, value: { kind: 'ssa', name: capture.cell, type: { kind: 'ptr', to: capture.type } }, toType: bytePointer });
                slots.push({ kind: 'ssa', name: asBytes, type: bytePointer });
                continue;
            }
            const value = walker.emit(Object.assign(new ParameterExpression(capture.name), { loc: spec.loc }) as unknown as LocatedASTNode, context, walker);
            if (!value.success || !isValue(value.output))
                return { failure: value.success ? context.reportRecoverableError(`Cannot capture '${capture.name}'`, spec.loc) : value };
            slots.push(captureSlot(context, value.output));
        }

        const name = context.nextLabel('lambda');
        const parameters = spec.parameters.map(({ name, type }) => ({ name, type }));
        const lifted = { name, returnType: spec.returnType, parameters: [{ name: '__env', type: bytePointer }, ...parameters] };
        // `lambda.N` counts per module: it must not clash with another module's
        const func: LLVMIRFunction = { kind: 'function', ...lifted, blocks: [], linkage: 'internal' };
        declareValueTypeIfUsed(context, func);
        context.module.functions.push(func);

        const outerBlock = context.currentBlock;
        const outerReturnType = context.currentReturnType;
        const outerTries = context.tryStack;
        context.tryStack = [];
        // (a `return` in here releases nothing of the enclosing function)
        const outerDrops = context.dropScopes;
        context.dropScopes = [];
        const outerHeapVariables = context.heapVariables;
        context.heapVariables = capturedByLambdas(spec.body);
        let result: CompilerResult = context;
        context.enterScope(spec.body);
        try
        {
            func.blocks.push(context.currentBlock!);
            const assigned = assignedNames(spec.body);
            // the parameters given by value are this function's to destroy (an accumulator of `reduce`)
            enterParameterDrops(context, spec.parameters.map(parameter => parameter.node) as FunctionDeclaration<LLVMIRType>['parameters'], assigned);
            for (const parameter of spec.parameters)
                declareParameter(context, parameter.name, parameter.type, assigned.has(parameter.name), { ...parameter.node } as never);
            spec.declareThis?.();
            for (let i = 0; i < captures.length; i++)
            {
                const capture = captures[i]!;
                if (capture.cell)
                {
                    // shared storage: read the pointer, then use it like any local variable
                    const slot = loadCapture(context, { kind: 'ssa', name: '__env', type: bytePointer }, i, bytePointer);
                    const pointer = context.nextSSA();
                    context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result: pointer, value: slot, toType: { kind: 'ptr', to: capture.type }, variableStorage: true } as LLVMIRInstruction);
                    context.registerVariable({
                        name: capture.name, type: { kind: 'native', native: capture.type } as NativeType<LLVMIRType>,
                        mutable: true, ssa: pointer, exported: false, isCell: true, ...(capture.early ? { early: true } : {}),
                    } as never);
                    continue;
                }
                const value = loadCapture(context, { kind: 'ssa', name: '__env', type: bytePointer }, i, capture.type);
                context.registerVariable({
                    name: capture.name, type: { kind: 'native', native: capture.type } as NativeType<LLVMIRType>,
                    mutable: false, isParameter: true, ssa: (value as { name: string }).name, exported: false,
                });
            }

            context.currentReturnType = spec.returnType;
            result = walker.emit(spec.body, context, walker);
            leaveParameterDrops(context, walker, spec.loc);
            if (context.currentBlock!.instructions.at(-1)?.kind !== 'ret')
                context.currentBlock!.instructions.push(spec.returnType.kind === 'void'
                    ? { kind: 'ret' }
                    : { kind: 'ret', value: zeroValue(spec.returnType) });
        }
        finally
        {
            context.exitScope(spec.body);
            context.currentBlock = outerBlock;
            context.currentReturnType = outerReturnType;
            context.tryStack = outerTries;
            context.dropScopes = outerDrops;
            context.heapVariables = outerHeapVariables;
        }
        if (!result.success)
            return { failure: result };
        return { lifted, slots };
}

function bitcastTo(context: LLVMCodeGenContext, value: LLVMIRValue, toType: LLVMIRType): LLVMIRValue
{
    const result = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'cast', op: 'bitcast', result, value, toType });
    return { kind: 'ssa', name: result, type: toType };
}

/** what `this` is held as in a function that reads it, `undefined` in any other */
function thisTypeOf(statement: FunctionDeclaration<LLVMIRType>, typeContext: LLVMTypeInferenceContext | undefined): LLVMIRType | undefined
{
    const thisType = (statement as { thisType?: Type<LLVMIRType> }).thisType;
    if (!thisType)
        return undefined;
    const lowered = lowerSemanticType(thisType, typeContext);
    return lowered?.kind === 'native' ? lowered.native : valuePointer;
}

/** `this` of a function that reads it: what the call left in `thisSlot` (an object, or nothing when the function was called plainly) */
function declareThis(context: LLVMCodeGenContext, statement: FunctionDeclaration<LLVMIRType>, typeContext: LLVMTypeInferenceContext | undefined): void
{
    const target = thisTypeOf(statement, typeContext);
    if (!target)
        return;
    const raw = takeThis(context);
    let receiver: LLVMIRValue;
    if (isValuePointer(target))
    {
        // `any`: a box around the object, or `undefined` for a call without receiver
        const object = bitcastTo(context, raw, jsObjectPointer);
        const boxed = boxValue(context, object)!;
        const absent = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'icmp', result: absent, type: bytePointer, cond: 'eq', left: raw, right: { kind: 'const-null', type: bytePointer } });
        const chosen = context.nextSSA();
        context.currentBlock!.instructions.push({ kind: 'select', result: chosen, condition: { kind: 'ssa', name: absent, type: { kind: 'i1' } }, trueValue: { kind: 'const-null', type: valuePointer }, falseValue: boxed, type: valuePointer });
        receiver = { kind: 'ssa', name: chosen, type: valuePointer };
    }
    else
        receiver = bitcastTo(context, raw, target);
    context.registerVariable({ name: 'this', type: { kind: 'native', native: receiver.type } as NativeType<LLVMIRType>, mutable: false, isParameter: true, ssa: (receiver as { name: string }).name, exported: false });
}
