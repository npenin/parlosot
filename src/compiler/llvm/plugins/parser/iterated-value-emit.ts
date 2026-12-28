import type { AsExpression } from '../../../../parser/plugins/as-operator-plugin.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import type { PipelineContext } from '../../../../pipeline/types.js';
import { f64Type, isValue, type LLVMIRInstruction, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { replacedMethods, type ReplacedMethods } from '../../../runtime-classes.js';
import { isIterationNote, isOnceChanged, walkedElementOf, writtenIterationOf, type WrittenIteration } from '../../../semantic/plugins/type-inference/_written-iteration.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { LLVMEmitPlugin, type CompilerResult, type LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { concreteForSlot, convertArgument, convertResult } from '../erasure.js';
import { asPointer } from '../statements/plain-class.js';
import { bytePointer } from '../statements/closure-types.js';
import { getSemanticType, lowerSemanticType } from '../type-inference/inferred-type.js';
import { callBoxRuntime, valuePointer } from '../value-emit.js';
import { fitsOf } from './fitting-kind.js';
import { emitChangedTest } from './changed-test.js';

type Iterated = Located & AsExpression<unknown>;

/** what is iterated, as an `any` */
export function boxIterated(context: LLVMCodeGenContext, value: LLVMIRValue, source: ExpressionLite): LLVMIRValue
{
    const typeContext = context.executedPhases.llvmInferType as LLVMTypeInferenceContext;
    return convertArgument(context, concreteForSlot(context, value, getSemanticType(typeContext, source as never)), valuePointer);
}

/** what a value of this type is held as */
export function loweredOf(type: Type<any>, context: LLVMCodeGenContext): LLVMIRType
{
    const lowered = lowerSemanticType(type, context.executedPhases.llvmInferType as LLVMTypeInferenceContext);
    return lowered?.kind === 'native' ? lowered.native as LLVMIRType : valuePointer;
}

/** the kinds of the elements as `ReplacedIteration.list` takes them */
export function kindsOf(iteration: WrittenIteration, context: LLVMCodeGenContext): number
{
    const kinds = iteration.elements.map(element => fitsOf(loweredOf(element, context), element));
    if (kinds.length === 1)
        return kinds[0]!;
    let all = 0;
    for (let i = kinds.length - 1; i >= 0; i--)
        all = all * 32 + kinds[i]!;
    return -all;
}

/**
 * The array a value is iterated as (`...xs`, `const [a] = xs`): what was compiled for it, unless the program changed the prototypes. The value is evaluated once,
 * before the test (`context.precomputed`). Also the element a walk is at,
 * and what is only worked out once they changed.
 */
export class IteratedValueEmitPlugin extends LLVMEmitPlugin<Iterated>
{
    /** before the plugins of the other binary expressions */
    readonly precedence = 10;

    can_emit(node: LocatedASTNode, context: PipelineContext<any>): node is Iterated
    {
        return context.currentPhase === 'emit' && !!replacedMethods() && isIterationNote(node);
    }

    emit(expression: Iterated, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const functions = replacedMethods()!;
        const iteration = writtenIterationOf(expression);
        if (isOnceChanged(expression))
            return this.emitOnceChanged(expression, functions, context, walker);
        if (!iteration)
            return this.emitWalked(expression, functions.fitting, context, walker);
        const push = (...added: LLVMIRInstruction[]) => context.currentBlock!.instructions.push(...added);
        const source = iteration.source as LocatedASTNode;
        const known = context.precomputed.get(source);
        const evaluated = known ? undefined : walker.emit(source, context, walker);
        if (evaluated && (!evaluated.success || !isValue(evaluated.output)))
            return evaluated.success ? context.reportRecoverableError('What is iterated did not produce a value', expression.loc) : evaluated;
        const value = known ?? evaluated!.output as LLVMIRValue;
        if (!known)
            context.precomputed.set(source, value);
        try
        {
            const replaced = context.nextLabel('iteration_replaced'), compiled = context.nextLabel('iteration_compiled'), end = context.nextLabel('iteration_end');
            push({ kind: 'condbr', condition: emitChangedTest(context, functions), thenLabel: replaced, elseLabel: compiled }, { kind: 'label', text: compiled });
            const direct = walker.emit(expression.left as unknown as LocatedASTNode, context, walker);
            if (!direct.success || !isValue(direct.output))
                return direct.success ? context.reportRecoverableError('What is iterated did not produce an array', expression.loc) : direct;
            const type = direct.output.type;
            const name = context.nextSSA();
            const slot: LLVMIRValue = { kind: 'ssa', name, type: { kind: 'ptr', to: type } };
            push({ kind: 'alloca', result: name, type }, { kind: 'store', value: direct.output, ptr: slot }, { kind: 'br', label: end }, { kind: 'label', text: replaced });
            const number = (given: number): LLVMIRValue => ({ kind: 'const-float', value: given, type: f64Type });
            const list = callBoxRuntime(context, functions.list, [asPointer(context, boxIterated(context, value, iteration.source), bytePointer), number(iteration.count), number(kindsOf(iteration, context))], bytePointer);
            push({ kind: 'store', value: asPointer(context, list, type), ptr: slot }, { kind: 'br', label: end }, { kind: 'label', text: end });
            const loaded = context.nextSSA();
            push({ kind: 'load', result: loaded, type, ptr: slot });
            return context.pass({ kind: 'ssa', name: loaded, type });
        }
        finally
        {
            if (!known)
                context.precomputed.delete(source);
        }
    }

    private emitOnceChanged(expression: Iterated, functions: ReplacedMethods, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const push = (...added: LLVMIRInstruction[]) => context.currentBlock!.instructions.push(...added);
        const changed = context.nextLabel('prototypes_changed'), end = context.nextLabel('prototypes_asked');
        const name = context.nextSSA();
        const slot: LLVMIRValue = { kind: 'ssa', name, type: { kind: 'ptr', to: valuePointer } };
        push({ kind: 'alloca', result: name, type: valuePointer }, { kind: 'store', value: { kind: 'const-null', type: valuePointer }, ptr: slot },
            { kind: 'condbr', condition: emitChangedTest(context, functions), thenLabel: changed, elseLabel: end }, { kind: 'label', text: changed });
        const given = walker.emit(expression.left as unknown as LocatedASTNode, context, walker);
        if (!given.success || !isValue(given.output))
            return given.success ? context.reportRecoverableError('The walk did not produce a value', expression.loc) : given;
        push({ kind: 'store', value: given.output, ptr: slot }, { kind: 'br', label: end }, { kind: 'label', text: end });
        const loaded = context.nextSSA();
        push({ kind: 'load', result: loaded, type: valuePointer, ptr: slot });
        return context.pass({ kind: 'ssa', name: loaded, type: valuePointer });
    }

    private emitWalked(expression: Iterated, fitting: string, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const walk = walker.emit(walkedElementOf(expression) as LocatedASTNode, context, walker);
        if (!walk.success || !isValue(walk.output))
            return walk.success ? context.reportRecoverableError('The walk did not produce a value', expression.loc) : walk;
        const semantic = expression.right as Type<any>;
        const type = loweredOf(semantic, context);
        return context.pass(convertResult(context, callBoxRuntime(context, fitting, [walk.output, { kind: 'const-float', value: fitsOf(type, semantic), type: f64Type }], valuePointer), type));
    }
}
