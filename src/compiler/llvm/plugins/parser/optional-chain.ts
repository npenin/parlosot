import { i1Type, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { boxingEnabled, callValueFunction, isValuePointer } from '../value-emit.js';
import { isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

/**
 * What `?.` tests: only `null` and `undefined` are absent, `false`, `0` and `""` are values (this is not truthiness).
 * `undefined` when the value is not a pointer, which is then always present.
 */
export function emitPresence(value: LLVMIRValue, context: LLVMCodeGenContext): LLVMIRValue | undefined
{
    const type = value.type;
    if (!isPointer(type))
        return undefined;
    // an `any` box says what it holds
    const boxed = boxingEnabled(context) && isValuePointer(type);
    const nullish = boxed ? callValueFunction(context, 'isNullish', [value], i1Type) : undefined;
    const result = context.nextSSA();
    context.currentBlock!.instructions.push(nullish
        ? { kind: 'icmp', result, type: i1Type, cond: 'eq', left: nullish, right: { kind: 'const-int', value: 0, type: i1Type } }
        : { kind: 'icmp', result, type, cond: 'ne', left: value, right: { kind: 'const-null', type } });
    return { kind: 'ssa', name: result, type: i1Type };
}

/**
 * `a?.b.c()`: the `?.` short-circuits the whole chain, not just the member it is written on. A member or call whose receiver chain
 * contains an optional access is guarded like an optional access itself: it only runs when the receiver value is present.
 */
export function chainHasOptional(node: unknown): boolean
{
    let current = node as { type?: string; optional?: boolean; source?: unknown; readsResult?: boolean; left?: unknown } | undefined;
    for (let depth = 0; current && typeof current === 'object' && depth < 16; depth++)
    {
        // (the result of a call read as `any`)
        if (current.readsResult)
            current = current.left as NonNullable<typeof current>;
        if (current.type !== 'member' && current.type !== 'call')
            return false;
        if (current.optional)
            return true;
        current = current.source as typeof current;
    }
    return false;
}

/** is this (non-optional) member / call guarded because an access earlier in its chain is optional? */
export function guardedByChain(expression: { optional?: boolean; source?: unknown }): boolean
{
    return !expression.optional && !(expression as { chainGuarded?: boolean }).chainGuarded && chainHasOptional(expression.source);
}
