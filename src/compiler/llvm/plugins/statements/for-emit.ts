import { nextInModule } from '../../../../pipeline/module-counters.js';
import { declarationsOf, hiddenByLoop } from '../../../../parser/helpers/declaration-group.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import { emitTruthiness } from '../../truthiness.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';

import type { ForStatement, TraditionalForStatement, ForInStatement, ForOfStatement } from '../../../../parser/statements/index.js';
import { i1Type, i32Type, i8Type, isValue, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { emitArrayFieldPointer, isLLVMArrayType, isTypedArrayStruct, loadElement, typedArrayData } from '../parser/array-emit.js';
import { isValuePointer } from '../value-emit.js';
import { ReplacedLoop } from './for-of-replaced.js';
import { emitForOfAny } from './for-of-any.js';
import { callMethod, jsObjectPointer, plainClassOf, readProperty } from './plain-class.js';

const i8PointerType: LLVMIRType = { kind: 'ptr', to: i8Type };
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';

export class ForStatementEmitPlugin extends LLVMEmitPlugin<Located & ForStatement>
{
    can_emit(expression: LocatedASTNode): expression is Located & ForStatement
    {
        return 'statementKind' in expression && expression.statementKind === 'for';
    }

    emit(statement: Located & ForStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        if ('loopType' in statement)
        {
            const loopType = statement.loopType;
            switch (loopType)
            {
                case 'traditional':
                    return this.handleTraditionalFor(statement, context, walker);
                case 'for-in':
                    return this.handleForIn(statement, context, walker);
                case 'for-of':
                    return this.handleForOf(statement, context, walker);
                default:
                    return context.reportRecoverableError(`Unknown for loop type: ${loopType}`);
            }
        }
        else
        {
            // Fallback for old-style ForStatement (backward compatibility)
            return this.handleTraditionalFor(statement, context, walker);
        }
    }

    private handleTraditionalFor(statement: Located & TraditionalForStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const block = context.currentBlock!;

        const labelId = nextInModule('for');

        const condLabel = `for.cond.${labelId}`;
        const bodyLabel = `for.body.${labelId}`;
        const incLabel = `for.inc.${labelId}`;
        const endLabel = `for.end.${labelId}`;

        const hidden = hiddenByLoop(statement.initializer, context.currentScope.variables);
        for (const declaration of statement.initializer ? declarationsOf(statement.initializer) : [])
        {
            const result = walker.emit(declaration, context, walker);
            if (!result.success)
                return result;
        }

        block.instructions.push({ kind: 'br', label: condLabel });
        block.instructions.push({ kind: 'label', text: condLabel });
        if (statement.condition)
        {
            const condValue = walker.emit(statement.condition, context, walker);
            if (!condValue?.success || !condValue.output || !isValue(condValue.output))
            {
                return augmentResults(context.reportRecoverableError('Failed to emit for condition expression'), condValue);
            }
            // any value is a condition (`for (let c = cls; c; c = c.parent)`)
            const truth = emitTruthiness(condValue.output, context);
            if (!truth)
                return context.reportRecoverableError('For condition cannot be used as a condition');
            block.instructions.push({ kind: 'condbr', condition: truth, thenLabel: bodyLabel, elseLabel: endLabel });
        }
        else
        {
            block.instructions.push({ kind: 'br', label: bodyLabel });
        }

        block.instructions.push({ kind: 'label', text: bodyLabel });
        context.pushLoopLabels(endLabel, incLabel, (statement as { label?: string }).label);
        const bodyResult = walker.emit(statement.body, context, walker);
        context.popLoopLabels();
        if (!bodyResult.success)
            return bodyResult;
        const bodyScopeBlock = context.getScopeBlock(statement.body);
        if (bodyScopeBlock && bodyScopeBlock !== block)
            block.instructions.push(...bodyScopeBlock.instructions);
        // a body that ends with `return` / `break` / `continue` already left the block: a branch after it would open an unnamed block
        const bodyEnd = block.instructions.at(-1)?.kind;
        if (bodyEnd !== 'ret' && bodyEnd !== 'br' && bodyEnd !== 'condbr')
            block.instructions.push({ kind: 'br', label: incLabel });

        block.instructions.push({ kind: 'label', text: incLabel });
        if (statement.increment)
        {
            const incResult = walker.emit(statement.increment, context, walker);
            if (!incResult?.success)
                return augmentResults(context.reportRecoverableError('Failed to emit for increment expression'), incResult);
        }
        block.instructions.push({ kind: 'br', label: condLabel });

        block.instructions.push({ kind: 'label', text: endLabel });
        hidden.restore();

        return context;
    }

    private handleForIn(statement: Located & ForInStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        context.enterScope(statement);
        try
        {
            const block = context.currentBlock!;

            // For for-in loops, we iterate over object keys
            // For now, we'll implement basic support assuming an array-like structure
            // This is a placeholder implementation that would need array/object type support

            const labelId = nextInModule('for');

            const forLabel = `for.in.${labelId}`;
            const bodyLabel = `for.in.body.${labelId}`;
            const endLabel = `for.in.end.${labelId}`;

            // Emit the object expression
            const objectResult = walker.emit(statement.object, context, walker);
            if (!objectResult?.success || !objectResult.output)
            {
                return augmentResults(context.reportRecoverableError('Failed to emit for-in object expression'), objectResult);
            }
            if (!isValue(objectResult.output))
                return augmentResults(context.reportRecoverableError('for-in object did not produce a value'), objectResult);
            const objectValue = objectResult.output;

            // Initialize counter to 0
            const counterReg = context.nextSSA();
            const counterPtrType: LLVMIRType = { kind: 'ptr', to: i32Type };
            block.instructions.push({ kind: 'alloca', result: counterReg, type: i32Type });
            block.instructions.push({ kind: 'store', value: { kind: 'const-int', value: 0, type: i32Type }, ptr: { kind: 'ssa', name: counterReg, type: counterPtrType } });

            // Get object length (placeholder - would depend on object type)
            const lengthReg = context.nextSSA();
            block.instructions.push({ kind: 'comment', text: 'Length extraction for object (requires type information)' });
            block.instructions.push({
                kind: 'call',
                result: lengthReg,
                func: { kind: 'var', name: 'get_object_length', type: { kind: 'function', returnType: i32Type, parameters: [{ name: 'obj', type: { kind: 'ptr', to: i8Type } }] } },
                args: [objectValue],
                type: i32Type
            });

            // Branch to loop condition
            block.instructions.push({ kind: 'br', label: forLabel });

            // Loop condition
            block.instructions.push({ kind: 'label', text: forLabel });
            const counterVal = context.nextSSA();
            block.instructions.push({ kind: 'load', result: counterVal, type: i32Type, ptr: { kind: 'ssa', name: counterReg, type: counterPtrType } });
            const cond = context.nextSSA();
            block.instructions.push({
                kind: 'icmp',
                cond: 'slt',
                type: i32Type,
                result: cond,
                left: { kind: 'ssa', name: counterVal, type: i32Type },
                right: { kind: 'ssa', name: lengthReg, type: i32Type }
            });
            block.instructions.push({ kind: 'condbr', condition: { kind: 'ssa', name: cond, type: i1Type }, thenLabel: bodyLabel, elseLabel: endLabel });

            // Loop body
            block.instructions.push({ kind: 'label', text: bodyLabel });

            // Get key at current index and bind to variable
            const keyReg = context.nextSSA();
            block.instructions.push({
                kind: 'call',
                result: keyReg,
                func: { kind: 'var', name: 'get_object_key_at_index', type: { kind: 'function', returnType: { kind: 'ptr', to: i8Type }, parameters: [{ name: 'obj', type: { kind: 'ptr', to: i8Type } }, { name: 'index', type: i32Type }] } },
                args: [objectValue, { kind: 'ssa', name: counterVal, type: i32Type }],
                type: { kind: 'ptr', to: i8Type }
            });

            // Store the key in the loop variable
            context.setVariableSSA(statement.variable as string, keyReg);

            // Emit body statement
            context.pushLoopLabels(endLabel, forLabel, (statement as { label?: string }).label);
            const bodyResult = walker.emit(statement.body, context, walker);
            context.popLoopLabels();
            if (!bodyResult.success)
                return bodyResult;
            const bodyScopeBlock = context.getScopeBlock(statement.body);
            if (bodyScopeBlock && bodyScopeBlock !== block)
                block.instructions.push(...bodyScopeBlock.instructions);

            // Increment counter
            const newCounterVal = context.nextSSA();
            block.instructions.push({
                kind: 'binop',
                op: 'add',
                result: newCounterVal,
                type: i32Type,
                left: { kind: 'ssa', name: counterVal, type: i32Type },
                right: { kind: 'const-int', value: 1, type: i32Type }
            });
            block.instructions.push({ kind: 'store', value: { kind: 'ssa', name: newCounterVal, type: i32Type }, ptr: { kind: 'ssa', name: counterReg, type: counterPtrType } });
            block.instructions.push({ kind: 'br', label: forLabel });

            // End label
            block.instructions.push({ kind: 'label', text: endLabel });
            return context;
        }
        catch (e)
        {
            console.error('Error emitting for-in statement:', e);
            throw e;
        }
        finally
        {
            context.exitScope(statement);
        }
    }

    /**
     * `for (x of obj)` where `obj` defines `__iterator()`: `it = obj.__iterator()`, then `r = it.next()` until `r.done`, `x = r.value`.
     * (`continue` re-enters the loop at the `next()` call; the iterator and result objects are plain objects.)
     */
    private handleProtocolIteration(statement: Located & ForOfStatement, iterable: LLVMIRValue, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        const parentBlock = context.currentBlock!;
        context.enterScope(statement);
        try
        {
            const block = context.currentBlock!;
            const id = nextInModule('for');
            const condLabel = `for.of.cond.${id}`;
            const bodyLabel = `for.of.body.${id}`;
            const endLabel = `for.of.end.${id}`;

            const variable = context.lookupVariable(statement.variable as string);
            const elementType: LLVMIRType | undefined = variable?.type.kind === 'native' ? variable.type.native : undefined;
            if (!elementType)
                return context.reportRecoverableError(`Could not determine the element type of '${statement.variable as string}'`, statement.loc);
            context.registerVariable({ name: statement.variable as string, type: { kind: 'native', native: elementType }, mutable: true, exported: false });
            const variableSlot: LLVMIRValue = { kind: 'ssa', name: context.getVariableSSA(statement.variable as string)!, type: { kind: 'ptr', to: elementType } };

            const iterator = callMethod(context, iterable, '__iterator', jsObjectPointer, [], []);
            if (!iterator)
                return context.reportRecoverableError('__iterator() did not return an iterator', statement.loc);
            block.instructions.push({ kind: 'br', label: condLabel }, { kind: 'label', text: condLabel });
            const result = callMethod(context, iterator, 'next', jsObjectPointer, [], []);
            if (!result)
                return context.reportRecoverableError('next() did not return a result', statement.loc);
            const done = readProperty(context, result, 'done', i1Type);
            block.instructions.push({ kind: 'condbr', condition: done, thenLabel: endLabel, elseLabel: bodyLabel }, { kind: 'label', text: bodyLabel });
            block.instructions.push({ kind: 'store', value: readProperty(context, result, 'value', elementType), ptr: variableSlot });

            context.pushLoopLabels(endLabel, condLabel, (statement as { label?: string }).label);
            const bodyResult = walker.emit(statement.body, context, walker);
            context.popLoopLabels();
            if (!bodyResult.success)
                return bodyResult;
            const bodyScopeBlock = context.getScopeBlock(statement.body);
            if (bodyScopeBlock && bodyScopeBlock !== block)
                block.instructions.push(...bodyScopeBlock.instructions);
            const bodyTerminator = block.instructions.at(-1);
            if (bodyTerminator?.kind !== 'ret' && bodyTerminator?.kind !== 'br' && bodyTerminator?.kind !== 'condbr')
                block.instructions.push({ kind: 'br', label: condLabel });
            block.instructions.push({ kind: 'label', text: endLabel });
            return context;
        }
        finally
        {
            const loopBlock = context.getScopeBlock(statement);
            context.exitScope(statement);
            if (loopBlock && loopBlock !== parentBlock)
            {
                parentBlock.instructions.push(...loopBlock.instructions);
                loopBlock.instructions.length = 0;
            }
        }
    }

    private handleForOf(statement: Located & ForOfStatement, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        if (typeof statement.variable !== 'string')
            return context.reportRecoverableError('Destructuring in for-of loops is not supported by the LLVM generator', statement.loc);

        const parentBlock = context.currentBlock!;
        const replaced = ReplacedLoop.begin(statement, context, walker);
        if (replaced && !(replaced instanceof ReplacedLoop))
            return replaced;
        const iterableResult = walker.emit(replaced ? replaced.compiled : statement.iterable, context, walker);
        if (!iterableResult?.success || !iterableResult.output)
            return augmentResults(context.reportRecoverableError('Failed to emit for-of iterable expression', statement.loc), iterableResult);
        if (!isValue(iterableResult.output))
            return augmentResults(context.reportRecoverableError('for-of iterable did not produce a value', statement.loc), iterableResult);
        const iterable = iterableResult.output;
        // an object with `__iterator()` (the `Symbol.iterator` of the dialect): the iteration protocol
        const iterableClass = plainClassOf(context, statement.iterable);
        // (an array is walked by index: its `[Symbol.iterator]()` is itself)
        if (iterableClass && iterableClass.name !== 'Array' && iterableClass.instanceType.kind === 'object' && iterableClass.instanceType.properties.has('__iterator'))
            return this.handleProtocolIteration(statement, iterable, context, walker);
        if (isValuePointer(iterable.type))
            return emitForOfAny(statement, iterable, context, walker);
        // an `i32[]`: walked by index as well, over its raw elements
        const typedStruct = iterable.type.kind === 'ptr' && isTypedArrayStruct(iterable.type.to) ? iterable.type.to : undefined;
        if (!typedStruct && !isLLVMArrayType(iterable.type))
            return context.reportRecoverableError(`for-of over this value is not supported; only arrays and objects with __iterator() can be iterated`, statement.loc);

        // The loop variable (with its element type) was registered in this scope by llvmInferType.
        context.enterScope(statement);
        try
        {
            const block = context.currentBlock!;
            const id = nextInModule('for');
            const condLabel = `for.of.cond.${id}`;
            const bodyLabel = `for.of.body.${id}`;
            const incLabel = `for.of.inc.${id}`;
            const endLabel = `for.of.end.${id}`;

            const variable = context.lookupVariable(statement.variable);
            const elementType: LLVMIRType | undefined = variable?.type.kind === 'native' ? variable.type.native : undefined;
            if (!elementType)
                return context.reportRecoverableError(`Could not determine the element type of '${statement.variable}'`, statement.loc);
            // data pointer (typed) and length
            let data: LLVMIRValue;
            let lengthField: LLVMIRValue;
            if (typedStruct)
            {
                data = typedArrayData(context, iterable, typedStruct, replaced?.storedType(elementType) ?? elementType);
                const field = context.nextSSA();
                block.instructions.push({
                    kind: 'gep', result: field, type: typedStruct, ptr: iterable,
                    indices: [{ kind: 'const-int', value: 0, type: i32Type }, { kind: 'const-int', value: context.getFieldIndex(typedStruct as never, 'length'), type: i32Type }],
                });
                lengthField = { kind: 'ssa', name: field, type: { kind: 'ptr', to: i32Type } };
            }
            else
            {
                const dataField = emitArrayFieldPointer(context, iterable, 0, i8PointerType);
                const rawData = context.nextSSA();
                block.instructions.push({ kind: 'load', result: rawData, type: i8PointerType, ptr: dataField });
                data = { kind: 'ssa', name: rawData, type: i8PointerType };
                lengthField = emitArrayFieldPointer(context, iterable, 1, i32Type);
            }
            const loadedLength = context.nextSSA();
            block.instructions.push({ kind: 'load', result: loadedLength, type: i32Type, ptr: lengthField });
            let length: LLVMIRValue = { kind: 'ssa', name: loadedLength, type: i32Type };
            if (replaced)
                [data, length] = replaced.join(data, length);

            // Allocates the loop variable's slot, where both walks come by.
            context.registerVariable({ name: statement.variable, type: { kind: 'native', native: elementType }, mutable: true, exported: false });
            const variableSlot: LLVMIRValue = { kind: 'ssa', name: context.getVariableSSA(statement.variable)!, type: { kind: 'ptr', to: elementType } };

            const counter = context.nextSSA();
            const counterSlot: LLVMIRValue = { kind: 'ssa', name: counter, type: { kind: 'ptr', to: i32Type } };
            block.instructions.push(
                { kind: 'alloca', result: counter, type: i32Type },
                { kind: 'store', value: { kind: 'const-int', value: 0, type: i32Type }, ptr: counterSlot },
                { kind: 'br', label: condLabel },
                { kind: 'label', text: condLabel },
            );

            const index = context.nextSSA();
            const keepGoing = context.nextSSA();
            block.instructions.push(
                { kind: 'load', result: index, type: i32Type, ptr: counterSlot },
                { kind: 'icmp', cond: 'slt', type: i32Type, result: keepGoing, left: { kind: 'ssa', name: index, type: i32Type }, right: length },
                { kind: 'condbr', condition: { kind: 'ssa', name: keepGoing, type: i1Type }, thenLabel: bodyLabel, elseLabel: replaced?.atEnd ?? endLabel },
                { kind: 'label', text: bodyLabel },
            );

            // (a typed array holds its elements raw, at their own width: not in slots)
            const at: LLVMIRValue = { kind: 'ssa', name: index, type: i32Type };
            let element: LLVMIRValue;
            const storedType = replaced?.storedType(elementType) ?? elementType;
            if (typedStruct)
            {
                const address = context.nextSSA();
                const loaded = context.nextSSA();
                block.instructions.push(
                    { kind: 'gep', result: address, type: storedType, ptr: data, indices: [at] },
                    { kind: 'load', result: loaded, type: storedType, ptr: { kind: 'ssa', name: address, type: { kind: 'ptr', to: storedType } } },
                );
                element = { kind: 'ssa', name: loaded, type: storedType };
            }
            else
                element = loadElement(context, data, at, storedType);
            if (replaced)
                element = replaced.asElement(element, elementType);
            block.instructions.push({ kind: 'store', value: element, ptr: variableSlot });
            replaced?.emitOther(variableSlot, elementType, endLabel);

            context.pushLoopLabels(endLabel, incLabel, (statement as { label?: string }).label);
            const bodyResult = walker.emit(statement.body, context, walker);
            context.popLoopLabels();
            if (!bodyResult.success)
                return bodyResult;
            const bodyScopeBlock = context.getScopeBlock(statement.body);
            if (bodyScopeBlock && bodyScopeBlock !== block)
                block.instructions.push(...bodyScopeBlock.instructions);
            const bodyTerminator = block.instructions.at(-1);
            if (bodyTerminator?.kind !== 'ret' && bodyTerminator?.kind !== 'br' && bodyTerminator?.kind !== 'condbr')
                block.instructions.push({ kind: 'br', label: incLabel });

            const current = context.nextSSA();
            const next = context.nextSSA();
            block.instructions.push(
                { kind: 'label', text: incLabel },
                { kind: 'load', result: current, type: i32Type, ptr: counterSlot },
                { kind: 'binop', op: 'add', result: next, type: i32Type, left: { kind: 'ssa', name: current, type: i32Type }, right: { kind: 'const-int', value: 1, type: i32Type } },
                { kind: 'store', value: { kind: 'ssa', name: next, type: i32Type }, ptr: counterSlot },
                { kind: 'br', label: condLabel },
                { kind: 'label', text: endLabel },
            );
            return context;
        }
        finally
        {
            const loopBlock = context.getScopeBlock(statement);
            context.exitScope(statement);
            // The loop lives in its own scope block: splice it back where the statement appears.
            if (loopBlock && loopBlock !== parentBlock)
            {
                parentBlock.instructions.push(...loopBlock.instructions);
                // spliced once: an unbraced `if (x) for (...)` has this very scope block as its branch body and would merge it again
                loopBlock.instructions.length = 0;
            }
        }
    }
}
