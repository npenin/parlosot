import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { CallExpression } from '../../../../parser/expressions/index.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { i1Type, isValue, f64Type, type LLVMIRInstruction, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { replacedMethods, type ReplacedMethods } from '../../../runtime-classes.js';
import { nullType, undefinedType, type Type } from '../../../semantic/plugins/type-inference/_types.js';
import { writtenCallOf, writtenParts, type WrittenCall } from '../../../semantic/plugins/type-inference/_written-call.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { CompilerResult, ILLVMEmitPlugin, LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { concreteForSlot, convertArgument, convertResult, undefinedFor } from '../erasure.js';
import { asPointer, emitKey } from '../statements/plain-class.js';
import { bytePointer, returnKindOf } from '../statements/closure-types.js';
import { getSemanticType } from '../type-inference/inferred-type.js';
import { slotType } from '../slots.js';
import { boxingEnabled, callBoxRuntime, isValuePointer, valuePointer } from '../value-emit.js';
import { CallEmitPlugin } from './call-emit.js';
import { guardedByChain } from './optional-chain.js';
import { argumentNode, emitRestArray, isSpreadArgument } from './rest-arguments.js';

type Call = Located & CallExpression<any, any>;

/** added to the kind of a result that may be absent */
const mayBeAbsent = 16;

/**
 * A call of a method of a built-in value: the method compiled for it, unless the program replaced the one its prototype holds. What the call is made of is evaluated once,
 * before the test (`context.precomputed`), and both sides read it.
 */
export class ReplaceableCallEmitPlugin extends CallEmitPlugin
{
    override emit(expression: Call, context: LLVMCodeGenContext, walker: ILLVMEmitPlugin): CompilerResult
    {
        const written = writtenCallOf(expression);
        const functions = replacedMethods();
        // (`a?.m()`: once `a` is known to be there)
        if (!written || !functions || written.throughTable && written.unread || !boxingEnabled(context) || expression.source && (expression.optional || guardedByChain(expression)))
            return super.emit(expression, context, walker);

        const nodes: LocatedASTNode[] = [];
        const values: LLVMIRValue[] = [];
        const spread = new Set<LLVMIRValue>();
        const held: object[] = [];
        try
        {
            for (const part of writtenParts(expression, written))
            {
                const node = argumentNode(part);
                const known = context.precomputed.get(node);
                const emitted = known ? undefined : walker.emit(node, context, walker);
                if (emitted && (!emitted.success || !emitted.output || !isValue(emitted.output)))
                    return emitted.success ? context.reportRecoverableError(`Failed to emit what '${written.method}' is called with`, expression.loc) : emitted;
                const value = known ?? emitted!.output as LLVMIRValue;
                // (a constant is written again: what it is converted to depends on where it goes)
                if (!known && (node as { type?: unknown }).type !== ExpressionType.ConstantExpression)
                {
                    context.precomputed.set(node, value);
                    held.push(node);
                }
                nodes.push(node);
                values.push(value);
                if (isSpreadArgument(part))
                    spread.add(value);
            }
            return this.emitEither(expression, written, nodes, values, spread, functions, context, () => super.emit(expression, context, walker));
        }
        finally
        {
            for (const node of held)
                context.precomputed.delete(node);
        }
    }

    private emitEither(expression: Call, written: WrittenCall, nodes: LocatedASTNode[], values: LLVMIRValue[], spread: Set<LLVMIRValue>, functions: ReplacedMethods, context: LLVMCodeGenContext,
        emitCompiled: () => CompilerResult): CompilerResult
    {
        const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
        const push = (...added: LLVMIRInstruction[]) => context.currentBlock!.instructions.push(...added);
        const box = (index: number): LLVMIRValue =>
            convertArgument(context, concreteForSlot(context, values[index]!, getSemanticType(typeContext, nodes[index] as never)), valuePointer);
        // (what gives nothing gives `undefined`, the null pointer)
        const boxed = (value: LLVMIRValue | undefined): LLVMIRValue => value
            ? convertArgument(context, concreteForSlot(context, value, getSemanticType(typeContext, expression as never)), valuePointer) : { kind: 'const-null', type: valuePointer };
        const asked = context.nextLabel('method_asked'), replaced = context.nextLabel('method_replaced'), compiled = context.nextLabel('method_compiled'), end = context.nextLabel('method_end');

        if (!context.module.globals.some(global => global.name === functions.changed))
            context.module.globals.push({ kind: 'global', name: functions.changed, type: i1Type, external: true });
        const changed = context.nextSSA();
        push({ kind: 'load', result: changed, type: i1Type, ptr: { kind: 'var', name: functions.changed, type: { kind: 'ptr', to: i1Type } } });
        push({ kind: 'condbr', condition: { kind: 'ssa', name: changed, type: i1Type }, thenLabel: asked, elseLabel: compiled }, { kind: 'label', text: compiled });
        const direct = emitCompiled();
        if (!direct.success)
            return direct;
        const given = direct.output && isValue(direct.output) && direct.output.type.kind !== 'void' ? direct.output : undefined;
        const result = written.unread ? undefined : written.anyResult ? boxed(given) : given;
        let slot: LLVMIRValue | undefined;
        if (result)
        {
            const name = context.nextSSA();
            push({ kind: 'alloca', result: name, type: result.type });
            slot = { kind: 'ssa', name, type: { kind: 'ptr', to: result.type } };
            push({ kind: 'store', value: result, ptr: slot });
        }
        push({ kind: 'br', label: end }, { kind: 'label', text: asked });

        const receiver = asPointer(context, box(0), bytePointer);
        const name = emitKey(context, written.method);
        const isReplaced = callBoxRuntime(context, functions.isReplaced, [receiver, name], i1Type);
        push({ kind: 'condbr', condition: isReplaced, thenLabel: replaced, elseLabel: compiled }, { kind: 'label', text: replaced });
        const list = emitRestArray(context, values.slice(1).map((value, index) => spread.has(value) ? value : box(index + 1)), spread, valuePointer);
        const returned = callBoxRuntime(context, functions.call, [receiver, name, asPointer(context, list, bytePointer),
            { kind: 'const-float', value: result && !written.anyResult ? fitsOf(result.type, getSemanticType(typeContext, expression as never)) : 0, type: f64Type }], slotType);
        if (result && slot)
            push({ kind: 'store', value: isValuePointer(result.type) ? asPointer(context, returned, valuePointer) : convertResult(context, asPointer(context, returned, valuePointer), result.type), ptr: slot });
        push({ kind: 'br', label: end }, { kind: 'label', text: end });
        // (nothing reads it, but `a?.m()` still stores it: what the compiled side gives is not there on the other one)
        if (!result || !slot)
            return given ? context.pass(undefinedFor(given.type)) : direct;
        const loaded = context.nextSSA();
        push({ kind: 'load', result: loaded, type: result.type, ptr: slot });
        return context.pass({ kind: 'ssa', name: loaded, type: result.type });
    }
}

/** the kind of value the code can take as the result of the call */
function fitsOf(type: LLVMIRType, semantic: Type<any> | undefined): number
{
    return returnKindOf(type) + (!semantic || allowsAbsent(semantic) ? mayBeAbsent : 0);
}

function allowsAbsent(type: Type<any>): boolean
{
    return type.kind === 'union' ? type.members.some(member => allowsAbsent(member as Type<any>)) : type.kind === 'primitive' && (type.name === undefinedType.name || type.name === nullType.name);
}
