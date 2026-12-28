import { BuiltInTypes, declaredLength } from '../../../semantic/plugins/type-inference/_types.js';
import type { CompilerResult, ILLVMEmitPlugin, LLVMEmitPlugin, LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { Expression, ExpressionLite } from '../../../../parser/expressions/expression.js';

import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { type LLVMVariable } from '../../codeGenerator.js';
import { boxingEnabled, isValuePointer, unboxValue } from '../value-emit.js';
import { releaseHeld } from '../structural-emit.js';
import { isValue, i1Type, i32Type, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode, MaybeLocated, PhaseSupport, PipelineContext } from '../../../../index.js';
import type { TypeInference, TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import { resolvePendingDeclaration } from '../../../semantic/plugins/type-inference/_pending.js';
import { emitFunctionValue, restShape } from '../statements/closure.js';
import { emitEarlyCheck, emitEarlyGlobalCheck, type LaterVariable } from '../statements/later-storage.js';
import { closurePointer } from '../statements/closure-types.js';
import { emitSingletonAccessor, isPlainClass } from '../statements/plain-class.js';
import { builtinNameTypeOf, emitBuiltinValue } from '../builtin-values.js';
import { builtinValueType } from '../../../semantic/plugins/type-inference/_types.js';
import { registeredErrorClasses } from '../../../runtime-classes.js';
import { declareRuntimeFunction } from '../runtime-declare.js';
import { emitOwnershipUse } from '../ownership/drops.js';
import { getActiveSemanticVariableType, getSemanticType, lowerSemanticType, resolveLLVMTypeReference } from '../type-inference/inferred-type.js';
import type { NativeType, Type } from '../../../semantic/plugins/type-inference/_types.js';
import { lookupRegisteredClass } from '../../../semantic/plugins/type-inference/_inheritance.js';

/** the class an identifier stands for, where it names the class itself and that class has a value at run time */
function classValueName(expression: ParameterExpression<any>): string | undefined
{
    const name = (expression as { classValue?: string }).classValue;
    // a built-in typing surface (`String`, `Map`) has no class of its own behind it
    return name && (registeredErrorClasses().has(name) || isPlainClass(lookupRegisteredClass(name))) ? name : undefined;
}

/** `name` stands for a built-in function the calls of which are rewritten: it has no `implementation` to take as a value */
function isCallOnlyBuiltIn(name: string, typeContext: LLVMTypeInferenceContext): boolean
{
    const builtIn = Object.hasOwn(BuiltInTypes, name) ? (BuiltInTypes as unknown as Record<string, Type<any>>)[name] : undefined;
    return builtIn?.kind === 'function' && !(builtIn as { implementation?: string }).implementation
        && getActiveSemanticVariableType(typeContext, name) === builtIn;
}

export class IdentifierEmitPlugin implements ILLVMEmitPlugin<Located & ParameterExpression<any>>,
    TypeInference<Located & ParameterExpression<any>, LLVMIRType, 'llvmInferType'>
{
    can_walk(expression: LocatedASTNode): expression is Located & (ParameterExpression<any>)
    {
        return 'type' in expression && expression.type === 'param';
    }
    can_emit(expression: LocatedASTNode): expression is Located & (ParameterExpression<any>)
    {
        return this.can_walk(expression);
    }
    can_llvmInferType(expression: LocatedASTNode): expression is Located & (ParameterExpression<any>)
    {
        return this.can_walk(expression);
    }

    walk(exp: Located & (ParameterExpression<any>), context: PipelineContext<any>)
    {
        return context.pass(exp);
    }

    llvmInferType<T>(expression: ParameterExpression<T>, context: LLVMTypeInferenceContext, walker?: { llvmInferType(node: LocatedASTNode, context: LLVMTypeInferenceContext, root: unknown): unknown }): CompilerResult<LLVMIRType>
    {
        if ((expression as { type: unknown }).type !== 'param')
        {
            return context.reportRecoverableError('Expression is not a parameter expression');
        }

        if (expression.name === 'true' || expression.name === 'false')
            return context.pass(i1Type);

        const boxed = builtinNameTypeOf(context, expression);
        if (boxed)
        {
            context.setType(expression, { kind: 'native', native: boxed } as never);
            return context.pass(boxed);
        }
        // a module-level variable declared further down: infer it now
        if (!context.lookupVariable(expression.name) && walker)
            resolvePendingDeclaration(context as never, expression.name, declaration => walker.llvmInferType(declaration as LocatedASTNode, context, walker));
        const variable = context.lookupVariable<LLVMVariable>(expression.name);
        if (variable)
        {
            if (variable.type.kind !== 'native')
                context.reportUnrecoverableError(`Variable ${String(variable.name)} is not native`, (variable.type as MaybeLocated).loc);
            context.setType(expression, variable.type);
            return context.pass((variable.type as NativeType<LLVMIRType>).native);
        }
        // the name of a plain class is the function value of the class
        if (classValueName(expression))
            return context.pass(closurePointer);
        return context.pass(i32Type);
    }
    emit<T>(expression: ParameterExpression<T>, context: LLVMCodeGenContext): CompilerResult
    {
        const result = this.emitIdentifier(expression, context);
        // set by the ownership analysis on a move, copy or drop of a local
        const use = (expression as { ownershipUse?: 'move' | 'copy' | 'drop' }).ownershipUse;
        if (use && result.success && isValue(result.output))
            return context.pass(emitOwnershipUse(context, use, expression.name.toString(), result.output, (expression as { ownershipGlue?: string }).ownershipGlue));
        const value = result.success ? result.output : undefined;
        if (!value || !isValue(value) || !boxingEnabled(context))
            return result;
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const narrowed = typeContext ? lowerSemanticType(getSemanticType(typeContext, expression), typeContext) : undefined;
        if (!isValuePointer(value.type))
        {
            // a plain object that narrowing showed to be a collection (`isMap(x)`)
            const collection = narrowed?.kind === 'native' ? releaseHeld(context, value, narrowed.native) : undefined;
            return collection ? context.pass(collection) : result;
        }
        // a variable declared `any` / `unknown` that narrowing gave a concrete type (`typeof x === 'string'`) is read unboxed
        if (narrowed?.kind !== 'native' || isValuePointer(narrowed.native) || narrowed.native.kind === 'opaque' || narrowed.native.kind === 'void')
            return result;
        const unboxed = unboxValue(context, value, narrowed.native);
        return unboxed ? context.pass(unboxed) : result;
    }

    private builtInFunction<T>(expression: ParameterExpression<T>, context: LLVMCodeGenContext): LLVMIRValue | undefined
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        if (!typeContext || context.lookupVariable(expression.name))
            return undefined;
        const type = getSemanticType(typeContext, expression);
        const implementation = type?.kind === 'function' ? (type as { implementation?: string }).implementation : undefined;
        const declared = implementation ? declareRuntimeFunction(context, implementation) : undefined;
        return declared ? emitFunctionValue(context, implementation!, declared.returnType, declared.parameters, restShape((type as { parameters: { rest?: boolean }[] }).parameters)) : undefined;
    }

    private emitIdentifier<T>(expression: ParameterExpression<T>, context: LLVMCodeGenContext): CompilerResult
    {
        if ((expression as { type: unknown }).type !== 'param')
        {
            return context.reportRecoverableError('Expression is not a parameter expression');
        }

        if (expression.name === 'true' || expression.name === 'false')
        {
            return context.pass({ kind: 'const-bool', value: expression.name === 'true', type: i1Type });
        }

        const builtInName = (expression as { builtinValue?: string }).builtinValue;
        const typed = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        if (builtInName && typed)
        {
            // nothing expected `any` of a built-in that is only a value
            if (getSemanticType(typed, expression) === builtinValueType)
                return context.reportRecoverableError(`'${String(expression.name)}' cannot be used as a value`, (expression as unknown as Located).loc);
            if (builtinNameTypeOf(typed, expression))
                return context.pass(emitBuiltinValue(context, builtInName, expression));
        }
        // a built-in used as a function (`xs.filter(Boolean)`): the runtime function its type names
        const builtIn = this.builtInFunction(expression, context);
        if (builtIn)
            return context.pass(builtIn);
        if (expression.name === 'undefined')
            // `undefinedLiteral` lets the `any` boxing tell this sentinel from a real -1
            return context.pass({ kind: 'const-int', value: -1, type: i32Type, undefinedLiteral: true, nullLiteral: !!(expression as { isNull?: boolean }).isNull } as LLVMIRValue);

        const variable = context.lookupVariable<LLVMVariable>(expression.name);
        // an imported function (no value of its own) used as a value is a closure around the function, like a local one
        if (variable && !(variable.isExternal && !variable.ssa && !variable.isGlobal))
        {
            const type = variable.type.kind === 'native' ? variable.type.native : { kind: 'opaque' as const };
            // an inline array (`inline let b: u8[16]`) is the storage itself: its value is its address
            if (type.kind === 'array' && !variable.isParameter)
                return context.pass(variable.isGlobal
                    ? { kind: 'var', name: String((variable as { ssa?: string }).ssa ?? expression.name), type: { kind: 'ptr', to: type } }
                    : { kind: 'ssa', name: variable.ssa, type: { kind: 'ptr', to: type } });
            if (variable.isGlobal)
            {
                const flag = (variable as LaterVariable).declaredFlag;
                if (flag)
                    emitEarlyGlobalCheck(context, expression.name.toString(), flag);
                // a global of another module: declared here, defined there
                const globalName = String((variable as { ssa?: string }).ssa ?? expression.name);
                if (variable.isExternal && !context.module.globals.some(global => global.name === globalName))
                    context.module.globals.push({ kind: 'global', name: globalName, type, external: true });
                const result = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'load', result, type,
                    ptr: context.variablePointer(expression.name.toString(), type) as any,
                });
                return context.pass({ kind: 'ssa', name: result, type });
            }
            if (!variable.isParameter && !variable.isExternal)
            {
                if ((variable as LaterVariable).early)
                    emitEarlyCheck(context, expression.name.toString(), variable.ssa, type);
                const result = context.nextSSA();
                context.currentBlock!.instructions.push({
                    kind: 'load',
                    result,
                    type,
                    ptr: { kind: 'ssa', name: variable.ssa, type: { kind: 'ptr', to: type } },
                });
                return context.pass({ kind: 'ssa', name: result, type });
            }

            return context.pass({ kind: 'ssa', name: variable.ssa, type });
        }
        // the name of a plain class: the function value of the class
        const className = classValueName(expression);
        if (className)
            return context.pass(emitSingletonAccessor(context, className, '__value'));
        // a function name used as a value: a closure around the function
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        const semantic = typeContext ? getSemanticType(typeContext, expression) ?? getActiveSemanticVariableType(typeContext, expression.name.toString()) : undefined;
        let resolved = semantic && typeContext ? resolveLLVMTypeReference(typeContext, semantic) : undefined;
        // where an `any` is expected the expression is typed `any`: the function is what its name declares
        if (resolved?.kind !== 'function' && typeContext)
        {
            const declared = getActiveSemanticVariableType(typeContext, expression.name.toString());
            const candidate = declared ? resolveLLVMTypeReference(typeContext, declared) : undefined;
            if (candidate?.kind === 'function')
                resolved = candidate;
        }
        // a global the compiler only knows how to call (`parseInt`): no function stands behind its name
        if (resolved?.kind === 'function' && typeContext && isCallOnlyBuiltIn(expression.name.toString(), typeContext))
            return context.reportRecoverableError(`'${String(expression.name)}' cannot be used as a value yet: only a call of it is compiled`, (expression as unknown as Located).loc);
        if (resolved?.kind === 'function' && typeContext)
        {
            const lowerPart = (type: Type<any>): LLVMIRType | undefined =>
            {
                const lowered = lowerSemanticType(type, typeContext);
                return lowered?.kind === 'native' ? lowered.native : undefined;
            };
            const returnType = lowerPart(resolved.returnType);
            const parameters = resolved.parameters.map(parameter => ({ name: String(parameter.name), type: lowerPart(parameter.type) }));
            if (returnType && parameters.every(parameter => parameter.type))
                return context.pass(emitFunctionValue(context, expression.name.toString(), returnType, parameters as { name: string; type: LLVMIRType }[], { arity: resolved.parameters.length, length: declaredLength(resolved.parameters), rest: resolved.parameters.some(parameter => parameter.rest === true), usesThis: (resolved as { usesThis?: boolean }).usesThis === true, anyThis: (resolved as { anyThis?: boolean }).anyThis === true }));
        }
        // nothing here has a value: the name of a declaration that only exists at compile time
        const name = expression.name.toString();
        const cls = lookupRegisteredClass(name);
        return context.reportRecoverableError(cls?.native
            ? `'${name}' is a native class: it exists only at compile time and cannot be used as a value`
            : `'${name}' cannot be used as a value`, (expression as unknown as Located).loc);
    }
}
