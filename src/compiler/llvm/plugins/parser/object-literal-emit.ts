import { LLVMEmitPlugin, type CompilerResult, type ILLVMEmitPlugin, type LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { NewExpression } from '../../../../parser/expressions/new-expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { ASTNode, Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { i32Type, isValue, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { boxValue } from '../value-emit.js';
import { getSemanticType } from '../type-inference/inferred-type.js';
import { asPlainObject, asPointer, call, emitDynamicKey, emitKey, slotValueOf, ensureJSObjectRuntime, jsObjectPointer, writeProperty, writePropertyByKey } from '../statements/plain-class.js';
import { ensureFunctionDeclared } from '../statements/vtable.js';

// `attrDefault` in js-object.tsn: what an object literal creates is enumerable, writable and configurable
const dataAttributes: LLVMIRValue = { kind: 'const-int', value: 7, type: i32Type };

/** `{ x: 1, y: 2 }`: a plain object (JSObject with no prototype) whose properties are set one by one */
export class ObjectLiteralEmitPlugin extends LLVMEmitPlugin<Located & NewExpression<any>>
{
    can_emit(node: LocatedASTNode): node is Located & NewExpression<any>
    {
        return 'type' in node && node.type === ExpressionType.NewExpression && 'newType' in node && node.newType === '{';
    }

    emit(expression: Located & NewExpression<any>, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        ensureJSObjectRuntime(context);
        const create = ensureFunctionDeclared(context, 'JSObject.create');
        if (!create)
            return context.reportRecoverableError('The JSObject runtime is not available for this object literal', expression.loc);
        const result = context.nextSSA();
        context.currentBlock!.instructions.push({
            kind: 'call', result,
            func: { kind: 'var', name: 'JSObject.create', type: { kind: 'function', returnType: create.returnType, parameters: create.parameters } },
            args: [{ kind: 'const-null', type: jsObjectPointer }],
            type: create.returnType,
        });
        const object = { kind: 'ssa' as const, name: result, type: jsObjectPointer };

        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined;
        // after an accessor, a property is defined rather than assigned: an assignment would go through the setter
        let hasAccessor = false;
        for (const entry of expression.init)
        {
            const spread = entry.source as unknown as { type?: string; source?: unknown };
            if (spread.type === 'spread')
            {
                const copied = walker.emit(spread.source as ASTNode as LocatedASTNode, context, walker);
                if (!copied.success || !isValue(copied.output))
                    return copied.success ? context.reportRecoverableError('Spread value did not produce an object', expression.loc) : copied;
                const assign = ensureFunctionDeclared(context, 'JSObject.assign');
                if (!assign)
                    return context.reportRecoverableError('JSObject.assign is not available', expression.loc);
                context.currentBlock!.instructions.push({
                    kind: 'call',
                    func: { kind: 'var', name: 'JSObject.assign', type: { kind: 'function', returnType: assign.returnType, parameters: assign.parameters } },
                    // a spread of an `any` / `unknown` value: the box holds the object
                    args: [object, asPointer(context, asPlainObject(context, copied.output) ?? copied.output, jsObjectPointer)],
                    type: assign.returnType,
                });
                continue;
            }
            const member = entry.member as unknown as { name?: unknown; value?: unknown };
            const key = (entry as { computed?: boolean }).computed ? undefined
                : typeof member.name === 'string' ? member.name : typeof member.value === 'string' ? member.value : undefined;
            const accessor = (entry as { accessor?: 'get' | 'set' }).accessor;
            if (accessor)
            {
                const failure = this.emitAccessor(expression, entry, key, accessor, object, context, walker);
                if (failure)
                    return failure;
                hasAccessor = true;
                continue;
            }
            if (key === undefined)
            {
                // `{ [expr]: value }`: the key is computed at runtime
                if (!member || typeof member !== 'object' || !('type' in member))
                    return context.reportRecoverableError('Object literal keys must be names or strings', expression.loc);
                const keyResult = walker.emit(entry.member as unknown as ASTNode as LocatedASTNode, context, walker);
                if (!keyResult.success || !isValue(keyResult.output))
                    return keyResult.success ? context.reportRecoverableError('Computed object key did not produce a value', expression.loc) : keyResult;
                const dynamicKey = emitDynamicKey(context, keyResult.output);
                const computedValue = walker.emit(entry.source as unknown as ASTNode as LocatedASTNode, context, walker);
                if (!computedValue.success || !isValue(computedValue.output))
                    return computedValue.success ? context.reportRecoverableError('Computed property did not produce a value', expression.loc) : computedValue;
                const computedSemantic = typeContext ? getSemanticType(typeContext, entry.source as unknown as LocatedASTNode) : undefined;
                if (hasAccessor)
                    call(context, 'JSObject.defineOwn', [object, dynamicKey, slotValueOf(context, computedValue.output, computedSemantic), dataAttributes]);
                else
                    writePropertyByKey(context, object, dynamicKey, computedValue.output, computedSemantic);
                continue;
            }
            const valueResult = walker.emit(entry.source as unknown as ASTNode as LocatedASTNode, context, walker);
            if (!valueResult.success || !isValue(valueResult.output))
                return valueResult.success ? context.reportRecoverableError(`Property '${key}' did not produce a value`, expression.loc) : valueResult;
            const semantic = typeContext ? getSemanticType(typeContext, entry.source as unknown as LocatedASTNode) : undefined;
            if (hasAccessor)
                call(context, 'JSObject.defineOwn', [object, emitKey(context, key), slotValueOf(context, valueResult.output, semantic), dataAttributes]);
            else
                writeProperty(context, object, key, valueResult.output, semantic);
        }
        return context.pass(object);
    }

    /** `get name() {}` / `set name(v) {}`: one half of the accessor property `name`; returns the failure, if any */
    private emitAccessor(expression: Located & NewExpression<any>, entry: { source: unknown; member: unknown }, name: string | undefined, accessor: 'get' | 'set', object: LLVMIRValue, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult | undefined
    {
        let key: LLVMIRValue;
        if (name !== undefined)
            key = emitKey(context, name);
        else
        {
            const keyResult = walker.emit(entry.member as ASTNode as LocatedASTNode, context, walker);
            if (!keyResult.success || !isValue(keyResult.output))
                return keyResult.success ? context.reportRecoverableError('Computed object key did not produce a value', expression.loc) : keyResult;
            key = emitDynamicKey(context, keyResult.output);
        }
        const emitted = walker.emit(entry.source as ASTNode as LocatedASTNode, context, walker);
        const boxed = emitted.success && isValue(emitted.output) ? boxValue(context, emitted.output) : undefined;
        if (!boxed)
            return emitted.success ? context.reportRecoverableError(`The '${accessor}' accessor did not produce a function`, expression.loc) : emitted;
        const define = ensureFunctionDeclared(context, `ObjectRuntime.${accessor === 'get' ? 'defineGetter' : 'defineSetter'}`);
        if (!define)
            return context.reportRecoverableError('The ObjectRuntime runtime is not available for this accessor', expression.loc);
        context.currentBlock!.instructions.push({
            kind: 'call',
            func: { kind: 'var', name: `ObjectRuntime.${accessor === 'get' ? 'defineGetter' : 'defineSetter'}`, type: { kind: 'function', returnType: define.returnType, parameters: define.parameters } },
            args: [asPointer(context, object, define.parameters[0]!.type), asPointer(context, key, define.parameters[1]!.type), boxed],
            type: define.returnType,
        });
        return undefined;
    }
}



