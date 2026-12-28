import { nextInModule } from '../../../../pipeline/module-counters.js';
import { ConstantExpression } from '../../../../parser/expressions/index.js';
import type { ForOfStatement } from '../../../../parser/statements/index.js';
import type { AsExpression } from '../../../../parser/plugins/as-operator-plugin.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { f64Type, i1Type, i32Type, isValue, type LLVMIRInstruction, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { replacedMethods } from '../../../runtime-classes.js';
import { writtenIterationOf } from '../../../semantic/plugins/type-inference/_written-iteration.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { CompilerResult, LLVMEmitPlugin } from '../../emit-plugin.js';
import { concreteForSlot, convertArgument, convertResult } from '../erasure.js';
import { emitECMAScriptStringLiteral } from '../parser/string-emit.js';
import { emitChangedTest } from '../parser/changed-test.js';
import { boxIterated, loweredOf } from '../parser/iterated-value-emit.js';
import { fitsOf } from '../parser/fitting-kind.js';
import { callBoxRuntime, isValuePointer, valuePointer } from '../value-emit.js';

/** a length no index is below: the loop then goes to its end at once, where it asks for the elements of the other walk */
const noLength = -2147483648;

/**
 * A `for..of` over an array whose prototype may hold another iterator: asked once, before the loop. The walk by index costs nothing more; with another iterator it has no
 * element, and the end of the loop is where the next one is asked for.
 */
export class ReplacedLoop
{
    private constructor(private readonly context: LLVMCodeGenContext, private readonly source: object, private readonly walk: LLVMIRValue, private readonly replaced: string, private readonly id: number, private readonly iterable: LocatedASTNode, private readonly element: Type<any>) { }

    /** evaluates what `statement` iterates over, and goes on where the compiled walk of it begins; nothing for a loop that cannot be replaced */
    static begin(statement: Located & ForOfStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): ReplacedLoop | CompilerResult | undefined
    {
        const iteration = writtenIterationOf(statement.iterable);
        const functions = replacedMethods();
        if (!iteration || !functions)
            return undefined;
        const source = walker.emit(iteration.source as LocatedASTNode, context, walker);
        if (!source.success || !isValue(source.output))
            return source.success ? context.reportRecoverableError('What is iterated did not produce a value', statement.loc) : source;
        const push = (...added: LLVMIRInstruction[]) => context.currentBlock!.instructions.push(...added);
        const id = nextInModule('for-of-replaced');
        const walk = context.nextSSA();
        const slot: LLVMIRValue = { kind: 'ssa', name: walk, type: { kind: 'ptr', to: valuePointer } };
        const ask = `for.of.ask.${id}`, compiled = `for.of.compiled.${id}`, replaced = `for.of.replaced.${id}`;
        push({ kind: 'alloca', result: walk, type: valuePointer }, { kind: 'store', value: { kind: 'const-null', type: valuePointer }, ptr: slot },
            { kind: 'condbr', condition: emitChangedTest(context, functions), thenLabel: ask, elseLabel: compiled }, { kind: 'label', text: ask });
        const begun = callBoxRuntime(context, functions.begin, [boxIterated(context, source.output, iteration.source), emitECMAScriptStringLiteral(new ConstantExpression(''), context)], valuePointer);
        push({ kind: 'store', value: begun, ptr: slot });
        const loop = new ReplacedLoop(context, iteration.source, slot, replaced, id, (statement.iterable as unknown as AsExpression<unknown>).left as LocatedASTNode, iteration.elements[0]!);
        push({ kind: 'condbr', condition: loop.isThere(begun), thenLabel: replaced, elseLabel: compiled }, { kind: 'label', text: compiled });
        context.precomputed.set(iteration.source, source.output);
        return loop;
    }

    /** the compiled walk is over `data` and `length`; what the loop reads instead, on both ways to it */
    join(data: LLVMIRValue, length: LLVMIRValue): [LLVMIRValue, LLVMIRValue]
    {
        this.context.precomputed.delete(this.source);
        const ready = `for.of.ready.${this.id}`, begin = `for.of.begin.${this.id}`;
        const push = (...added: LLVMIRInstruction[]) => this.context.currentBlock!.instructions.push(...added);
        push({ kind: 'br', label: ready }, { kind: 'label', text: ready }, { kind: 'br', label: begin }, { kind: 'label', text: this.replaced }, { kind: 'br', label: begin }, { kind: 'label', text: begin });
        const either = (own: LLVMIRValue, other: LLVMIRValue): LLVMIRValue =>
        {
            const result = this.context.nextSSA();
            push({ kind: 'phi', result, type: own.type, incomings: [{ value: own, label: ready }, { value: other, label: this.replaced }] });
            return { kind: 'ssa', name: result, type: own.type };
        };
        return [either(data, { kind: 'const-null', type: data.type }), either(length, { kind: 'const-int', value: noLength, type: i32Type })];
    }

    /** what was compiled for the array */
    get compiled(): LocatedASTNode { return this.iterable; }

    /** what the array holds, which plain JavaScript reads as `any` */
    storedType(elementType: LLVMIRType): LLVMIRType { return isValuePointer(elementType) ? loweredOf(this.element, this.context) : elementType; }

    /** `element` of the array as the variable of the loop holds it */
    asElement(element: LLVMIRValue, elementType: LLVMIRType): LLVMIRValue
    {
        return isValuePointer(elementType) && !isValuePointer(element.type) ? convertArgument(this.context, concreteForSlot(this.context, element, this.element), valuePointer) : element;
    }

    /** where the loop goes when no element is left */
    get atEnd(): string { return `for.of.other.${this.id}`; }

    /** after the element of the compiled walk was stored in `variable`: the same for the other walk */
    emitOther(variable: LLVMIRValue, elementType: LLVMIRType, endLabel: string): void
    {
        const context = this.context, functions = replacedMethods()!;
        const push = (...added: LLVMIRInstruction[]) => context.currentBlock!.instructions.push(...added);
        const step = `for.of.step.${this.id}`, take = `for.of.take.${this.id}`, run = `for.of.run.${this.id}`;
        push({ kind: 'br', label: run }, { kind: 'label', text: this.atEnd });
        const loaded = context.nextSSA();
        push({ kind: 'load', result: loaded, type: valuePointer, ptr: this.walk });
        const walk: LLVMIRValue = { kind: 'ssa', name: loaded, type: valuePointer };
        push({ kind: 'condbr', condition: this.isThere(walk), thenLabel: step, elseLabel: endLabel }, { kind: 'label', text: step });
        push({ kind: 'condbr', condition: callBoxRuntime(context, functions.advance, [walk], i1Type), thenLabel: take, elseLabel: endLabel }, { kind: 'label', text: take });
        const element = callBoxRuntime(context, functions.fitting, [walk, { kind: 'const-float', value: fitsOf(elementType, isValuePointer(elementType) ? undefined : this.element), type: f64Type }], valuePointer);
        push({ kind: 'store', value: convertResult(context, element, elementType), ptr: variable }, { kind: 'br', label: run }, { kind: 'label', text: run });
    }

    private isThere(walk: LLVMIRValue): LLVMIRValue
    {
        const result = this.context.nextSSA();
        this.context.currentBlock!.instructions.push({ kind: 'icmp', cond: 'ne', type: valuePointer, result, left: walk, right: { kind: 'const-null', type: valuePointer } });
        return { kind: 'ssa', name: result, type: i1Type };
    }
}
