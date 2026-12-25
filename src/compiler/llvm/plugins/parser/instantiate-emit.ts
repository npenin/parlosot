import { arrayElementOf } from '../../../semantic/plugins/type-inference/_types.js';
import { hiddenConstructorArgumentsOf } from '../../../runtime-classes.js';
import { classStructName } from '../../../semantic/plugins/type-inference/_inheritance.js';
import type { CompilerResult, ILLVMEmitPlugin, ILLVMTypeInference, LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';

import type { InstantiateExpression } from '../../../../parser/expressions/instantiate-expression.js';
import type { TypeExpression } from '../../../../parser/types.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { f64Type, i32Type, i8Type, isValue, type LLVMIRType, type LLVMIRValue, llvmVoidType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { castArrayValue, emitCall, ensureArrayType } from './array-emit.js';
import type { ASTNode } from '../../../../shared/extensions.js';
import { asPointer, call as callRuntime, emitKey, emitNewObject, ensureJSObjectRuntime, isPlainClass, jsObjectPointer, toPropertySlot } from '../statements/plain-class.js';
import { bytePointer, closurePointer } from '../statements/closure-types.js';
import { emitAnyFunctionCall } from './call-emit.js';
import { argumentNode, isSpreadArgument, RestCollector } from './rest-arguments.js';
import { slotCodeOf } from '../../array-kinds.js';
import { concreteForSlot, convertArgument, convertResult, isSlotType, padArguments } from '../erasure.js';
import { callBoxRuntime, isValuePointer, valuePointer, textArgument } from '../value-emit.js';
import { ensureFunctionDeclared, semanticClass } from '../statements/vtable.js';
import { getSemanticType, lowerSemanticType } from '../type-inference/inferred-type.js';
import type { ASTNoPhaseSupport, Located, LocatedASTNode, PipelineContext } from '../../../../index.js';
import type { TypeInference, TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import { irKind } from '../../../../llvm-adapter/llvm-ir-ast.js';

export class InstantiateEmitPlugin implements ILLVMEmitPlugin<Located & InstantiateExpression>,
    ILLVMTypeInference<Located & InstantiateExpression>
{

    can_walk(expression: LocatedASTNode): expression is Located & (InstantiateExpression)
    {
        return 'type' in expression && expression.type === ExpressionType.Instantiate;
    }

    can_emit(expression: LocatedASTNode): expression is Located & (InstantiateExpression)
    {
        return this.can_walk(expression);
    }

    can_llvmInferType(expression: LocatedASTNode): expression is Located & (InstantiateExpression)
    {
        return 'type' in expression && expression.type === ExpressionType.Instantiate;
    }

    walk(expression: Located & (InstantiateExpression), context: PipelineContext<any>, walker: ASTNoPhaseSupport): CompilerResult<LocatedASTNode>
    {
        const callExpr = expression.callExpression;
        if (callExpr.source)
        {
            return context.reportRecoverableError('Only simple class instantiation is supported: new ClassName(...)');
        }

        if (callExpr.method.type !== ExpressionType.ConstantExpression
            && callExpr.method.type !== ExpressionType.ParameterExpression)
        {
            return context.reportRecoverableError(`Constructor name must be an identifier, got ${callExpr.method.type}`)
        }

        for (const arg of callExpr.arguments)
        {
            const argValue = walker.walk(arg as ASTNode as LocatedASTNode, context, walker);
            if (argValue === undefined)
            {
                return context.reportRecoverableError('Constructor arguments must produce a value');
            }
        }


        return context.pass(expression);
    }

    llvmInferType(expression: Located & InstantiateExpression, context: LLVMTypeInferenceContext, walker: TypeInference<LocatedASTNode, LLVMIRType, 'llvmInferType'>): CompilerResult<LLVMIRType>
    {
        const callExpr = expression.callExpression;
        if (callExpr.source)
        {
            return context.reportRecoverableError('Only simple class instantiation is supported: new ClassName(...)')
        }

        const constructorMethod = callExpr.method as unknown as { type: unknown; value?: unknown; name?: unknown };
        let className: string | undefined = undefined;
        if (constructorMethod.type === ExpressionType.ConstantExpression)
            className = String(constructorMethod.value);
        else if (constructorMethod.type === ExpressionType.ParameterExpression)
            className = String(constructorMethod.name);
        if (!className)
        {
            return context.reportRecoverableError(`Only constant constructor calls can be emitted directly, got ${callExpr.method.type}`)
        }

        const structType = { kind: 'struct', name: classStructName(className), fields: new Map<string, LLVMIRType>() } as const;
        const structPtrType = { kind: 'ptr', to: structType } as const;

        const classType = {
            kind: 'native',
            native: structPtrType,
            name: className,
            toString()
            {
                return className;
            }
        } as Type<LLVMIRType>;
        context.setType(expression, classType);

        for (const arg of callExpr.arguments)
        {
            const argValue = walker.llvmInferType(arg as ASTNode as LocatedASTNode, context, walker);
            if (argValue === undefined)
            {
                return context.reportRecoverableError('Constructor arguments must produce a value');
            }
        }

        return context.pass(structPtrType);
    }


    /**
     * `new v(args)` where `v` is a value: an object whose prototype is `v.prototype` is handed to `v` (a class value: to its
     * constructor) as `this`; an object it returns replaces it.
     */
    private emitDynamicNew(expression: InstantiateExpression, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        ensureJSObjectRuntime(context);
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
        const callExpr = expression.callExpression;
        const emitted = walker.emit(callExpr.method as ASTNode as LocatedASTNode, context, walker);
        if (!emitted?.success || !emitted.output || !isValue(emitted.output))
            return emitted ?? context.reportRecoverableError('Failed to emit the constructor', (expression as unknown as Located).loc);
        let closure = emitted.output;
        if (isValuePointer(closure.type))
        {
            const name = String((callExpr.method as { name?: unknown }).name);
            closure = callBoxRuntime(context, 'AnyMembers.callable', [closure, emitKey(context, name)], bytePointer);
        }
        closure = asPointer(context, closure, closurePointer);

        const args: LLVMIRValue[] = [];
        const spread = new Set<LLVMIRValue>();
        for (const written of callExpr.arguments as ASTNode[])
        {
            const argument = argumentNode(written);
            const value = walker.emit(argument, context, walker);
            if (!value?.success || !value.output || !isValue(value.output))
                return value ?? context.reportRecoverableError('Constructor arguments must produce a value', (expression as unknown as Located).loc);
            if (isSpreadArgument(written))
                spread.add(value.output);
            args.push(isValuePointer(value.output.type) || spread.has(value.output) ? value.output
                : convertArgument(context, concreteForSlot(context, value.output, getSemanticType(typeContext, argument)), valuePointer));
        }

        const bytes = asPointer(context, closure, bytePointer);
        const object = callRuntime(context, 'JSObject.createFrom',
            [bytes, toPropertySlot(context, closure), emitKey(context, 'prototype'), emitKey(context, 'constructor')], jsObjectPointer)!;
        const entry = asPointer(context, callRuntime(context, 'JSObject.constructEntry', [bytes], bytePointer)!, closurePointer);
        const result = emitAnyFunctionCall(context, entry, valuePointer, args, object, spread);
        const boxedObject = convertArgument(context, object, valuePointer);
        const made = result ? callBoxRuntime(context, 'JSObject.constructed', [result, boxedObject], valuePointer) : boxedObject;
        const semantic = getSemanticType(typeContext, expression as unknown as LocatedASTNode);
        const lowered = lowerSemanticType(semantic, typeContext);
        const expected = lowered?.kind === 'native' ? lowered.native : valuePointer;
        return context.pass(isValuePointer(expected) ? made : convertResult(context, made, expected));
    }

    emit(expression: InstantiateExpression, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const callExpr = expression.callExpression;
        if ((expression as { dynamicNew?: boolean }).dynamicNew)
            return this.emitDynamicNew(expression, context, walker);
        if (callExpr.source)
        {
            return context.reportRecoverableError('Only simple class instantiation is supported: new ClassName(...)')
        }

        if (callExpr.method.type !== ExpressionType.ConstantExpression
            && callExpr.method.type !== ExpressionType.ParameterExpression)
        {
            return context.reportRecoverableError(`Only constant constructor calls can be emitted directly, got ${callExpr.method.type}`)
        }

        const calledClass = callExpr.method as unknown as { type: unknown; value?: unknown; name?: unknown };
        const className = calledClass.type === ExpressionType.ConstantExpression
            ? String(calledClass.value)
            : String(calledClass.name);
        const structType = { kind: 'struct', name: classStructName(className), fields: new Map<string, LLVMIRType>() } as const;
        const structPtrType = { kind: 'ptr', to: structType } as const;

        // const classType = {
        //     type: 'type-expression',
        //     kind: TypeKind.Struct,
        //     internalType: structPtrType,
        //     name: className,
        //     toString()
        //     {
        //         return this.name;
        //     }
        // } as TypeExpression<LLVMIRType>;
        // context.setType(expression, classType.internalType!);

        const plainClass = isPlainClass(semanticClass(context, className));
        let instanceValue: LLVMIRValue;
        // a struct is built in a slot of its own and handed over by value (no allocation)
        const isValueType = !!(semanticClass(context, className) as { valueType?: boolean } | undefined)?.valueType;
        if (isValueType)
        {
            const slot = context.nextSSA();
            context.currentBlock!.instructions.push({ kind: 'alloca', result: slot, type: structType });
            instanceValue = { kind: 'ssa', name: slot, type: structPtrType };
            context.currentBlock!.instructions.push({ kind: 'store', value: { kind: 'const-null', type: structType }, ptr: instanceValue });
        }
        else if (plainClass)
        {
            // a plain class instance is a JSObject whose prototype is `Class.prototype`
            instanceValue = emitNewObject(context, className);
        }
        else
        {
            // Instances live on the heap (they can outlive the creating function, e.g. when stored in an array):
            // size = ptrtoint(gep T* null, 1)
            const sizePointer = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'gep',
                result: sizePointer,
                type: structType,
                ptr: { kind: 'const-null', type: structPtrType },
                indices: [{ kind: 'const-int', value: 1, type: i32Type }],
            });
            const sizeValue = context.nextSSA();
            context.currentBlock!.instructions.push({
                kind: 'cast',
                op: 'ptrtoint',
                result: sizeValue,
                value: { kind: 'ssa', name: sizePointer, type: structPtrType },
                toType: i32Type,
            });
            const rawInstance = emitCall(context, 'calloc', { kind: 'ptr', to: i8Type }, [
                { kind: 'const-int', value: 1, type: i32Type },
                { kind: 'ssa', name: sizeValue, type: i32Type },
            ]);
            instanceValue = castArrayValue(context, rawInstance, structPtrType);
    

        }

        if (!plainClass && semanticClass(context, className)?.virtualSlots)
        {
            const initName = `${className}.__initvt`;
            if (!ensureFunctionDeclared(context, initName))
                context.module.functions.unshift({ kind: 'function', name: initName, returnType: llvmVoidType, parameters: [{ name: 'this', type: structPtrType }], blocks: [], linkage: 'external' });
            context.currentBlock!.instructions.push({
                kind: 'call',
                func: { kind: 'var', name: initName, type: { kind: 'function', returnType: llvmVoidType, parameters: [{ name: 'this', type: structPtrType }] } },
                args: [instanceValue],
                type: llvmVoidType,
            });
        }

        const declaredConstructor = ensureFunctionDeclared(context, `${className}.constructor`) ?? context.module.functions.find(func => func.name === `${className}.constructor`);
        const argValues: LLVMIRValue[] = [instanceValue];

        // `constructor(p, ...rest)`: the trailing arguments are collected into one array
        const rest = RestCollector.ofConstructor(expression);
        for (const [index, arg] of callExpr.arguments.entries())
        {
            const argValue = walker.emit(argumentNode(arg), context, walker);
            if (argValue === undefined)
            {
                return context.reportRecoverableError('Constructor arguments must produce a value');
            }
            if (!argValue.output || !isValue(argValue.output))
                return context.reportRecoverableError('Constructor arguments must produce a value');
            if (rest?.takes(index, arg, argValue.output))
                continue;

            // convert to the constructor's declared parameter type (e.g. an `i32` literal to a `number`)
            const declaredParameter = declaredConstructor?.parameters[argValues.length]?.type;
            const text = textArgument(context, argValue.output, declaredParameter);
            argValues.push(text ? text : declaredParameter && (irKind(declaredParameter) !== irKind(argValue.output.type) || isSlotType(declaredParameter) || isValuePointer(declaredParameter) !== isValuePointer(argValue.output.type))
                ? convertArgument(context, isSlotType(declaredParameter)
                    ? concreteForSlot(context, argValue.output, getSemanticType(context.executedPhases.llvmInferType as LLVMTypeInferenceContext, arg as ASTNode as LocatedASTNode))
                    : argValue.output, declaredParameter)
                : argValue.output);
        }

        if (rest && declaredConstructor)
            argValues.push(...rest.remaining(context, declaredConstructor.parameters, argValues.length, 1));

        const constructorName = `${className}.constructor`;
        const hiddenArguments = hiddenConstructorArgumentsOf(className);
        // omitted optional / defaulted parameters are passed as `undefined` (the constructor body fills in the defaults)
        if (!hiddenArguments && declaredConstructor && declaredConstructor.parameters.length > argValues.length)
            argValues.push(...padArguments([], declaredConstructor.parameters.slice(argValues.length)));
        if (hiddenArguments)
        {
            ensureArrayType(context);
            const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
            const semantic = typeContext ? getSemanticType(typeContext, expression as unknown as LocatedASTNode) : undefined;
            let semanticTypeArguments: Type<any>[] = [];
            if (semantic && semantic.kind === 'typeRef' && semantic.typeArgs)
                semanticTypeArguments = semantic.typeArgs as Type<any>[];
            // a clone of a generic class (`Set$string`) remembers the arguments it was made with
            if (!semanticTypeArguments.length && semantic)
            {
                const cloned = semantic.kind === 'class' ? semantic : semantic.kind === 'typeRef' && semantic.base?.kind === 'class' ? semantic.base : undefined;
                if (cloned?.cloneTypeArgs?.length)
                    semanticTypeArguments = cloned.cloneTypeArgs as Type<any>[];
            }
            // `new C()` stored into a declared `C<..>`: what the inference noted on the node
            const contextual = (expression as unknown as { contextualTypeArgs?: Type<any>[] }).contextualTypeArgs;
            if (!semanticTypeArguments.length && contextual)
                semanticTypeArguments = contextual;
            // `new C(items)` without type arguments: what the elements of the data handed over are
            const data = expression.callExpression.arguments[0] as unknown as LocatedASTNode | undefined;
            const dataType = data && typeContext ? getSemanticType(typeContext, data) : undefined;
            const dataElement = dataType ? arrayElementOf(dataType as Type<any>) : undefined;
            const hidden = hiddenArguments(semanticTypeArguments, type => (type && typeContext ? slotCodeOf(type as Type<any>, typeContext) : undefined) ?? -1, dataElement, (expression.callExpression.method as { writtenName?: string }).writtenName);
            // the hidden arguments come after the ones written (`new Map(entries)` passes `entries`, the compiler adds `kind`): pad the omitted ones
            if (declaredConstructor)
                argValues.push(...padArguments([], declaredConstructor.parameters.slice(argValues.length, declaredConstructor.parameters.length - hidden.length)));
            const writtenParameters = argValues.slice(1).map((value, i) => ({ name: `arg${i}`, type: value.type }));
            for (const hiddenValue of hidden)
                argValues.push({ kind: 'const-float' as const, value: hiddenValue, type: f64Type });
            const existing = context.module.functions.find(func => func.name === constructorName);
            let parameters = [{ name: 'this', type: structPtrType as LLVMIRType }, ...writtenParameters, ...hidden.map((_, i) => ({ name: `hidden${i}`, type: f64Type as LLVMIRType }))];
            // inside the class's own module the constructor is already defined (its `kind` parameter keeps its name)
            if (existing && existing.blocks.length)
                parameters = existing.parameters as typeof parameters;
            else if (existing)
                existing.parameters = parameters;
            else
                context.module.functions.unshift({ kind: 'function', name: constructorName, returnType: llvmVoidType, parameters, blocks: [], linkage: 'external' });
            context.currentBlock!.instructions.push({
                kind: 'call',
                func: { kind: 'var', name: constructorName, type: { kind: 'function', returnType: llvmVoidType, parameters } },
                args: argValues,
                type: llvmVoidType,
            });
            return context.pass(isValueType ? loadStruct(context, instanceValue, structType) : instanceValue);
        }
        // A class defined in another module: declare its constructor so this module links against it.
        if (!context.module.functions.some(func => func.name === constructorName))
        {
            context.module.functions.unshift({
                kind: 'function',
                name: constructorName,
                returnType: llvmVoidType,
                parameters: argValues.map((arg, i) => ({ name: i === 0 ? 'this' : `arg${i}`, type: arg.type })),
                blocks: [],
                linkage: 'external',
            });
        }
        context.currentBlock!.instructions.push({
            kind: 'call',
            func: { kind: 'var', name: constructorName, type: { kind: 'function', returnType: llvmVoidType, parameters: argValues.map((arg, i) => ({ name: `arg${i}`, type: arg.type })) } },
            args: argValues,
            type: llvmVoidType
        });

        return context.pass(isValueType ? loadStruct(context, instanceValue, structType) : instanceValue);
    }

}

/** the struct value stored at `address` */
function loadStruct(context: LLVMCodeGenContext, address: LLVMIRValue, structType: LLVMIRType): LLVMIRValue
{
    const value = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: value, type: structType, ptr: address });
    return { kind: 'ssa', name: value, type: structType };
}
