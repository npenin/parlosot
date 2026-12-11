import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import { i1Type, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { boxingEnabled, callValueFunction, isValuePointer } from '../value-emit.js';
import { closureStruct } from '../statements/closure-types.js';
import { emitECMAScriptStringLiteral } from './string-emit.js';
import { typeofNameOf } from '../../../runtime-classes.js';

/**
 * `typeof x`: values are statically typed (no run-time tags), so the answer comes from the LLVM type of the
 * operand (a missing string or function reads as `undefined`): numbers, booleans, strings, functions (closures) and objects (everything else that is a pointer).
 */
export function emitTypeofName(context: LLVMCodeGenContext, value: LLVMIRValue, _operand: unknown): LLVMIRValue
{
    const type = value.type;
    // an `any` / `unknown` box knows its own type at run time
    if (boxingEnabled(context) && isValuePointer(type))
        return callValueFunction(context, 'typeOf', [value], { kind: 'ptr', to: { kind: 'struct', name: 'class.ECMAScriptString', fields: new Map() } });
    const literal = value as { undefinedLiteral?: boolean; nullLiteral?: boolean };
    if (literal.undefinedLiteral)
        return emitECMAScriptStringLiteral(new ConstantExpression(literal.nullLiteral ? 'object' : 'undefined'), context);
    let name = 'object';
    if (type.kind === 'i1')
        name = 'boolean';
    else if (type.kind === 'double' || type.kind === 'float' || /^(?:i|u)(8|16|32|64)$/.test(type.kind))
        name = 'number';
    else if (type.kind === 'ptr' && type.to.kind === 'struct')
        name = type.to.name === 'class.ECMAScriptString' ? 'string' : type.to.name === closureStruct.name ? 'function' : typeofNameOf(String(type.to.name)) ?? 'object';
    else if (type.kind === 'void')
        name = 'undefined';
    const text = emitECMAScriptStringLiteral(new ConstantExpression(name), context);
    // a `string | undefined` / optional function is a pointer that may be missing: only that is decided at run time
    if (type.kind !== 'ptr' || name !== 'string' && name !== 'function')
        return text;
    const absent = emitECMAScriptStringLiteral(new ConstantExpression('undefined'), context);
    const missing = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'icmp', result: missing, type, cond: 'eq', left: value, right: { kind: 'const-null', type } });
    const chosen = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'select', result: chosen, condition: { kind: 'ssa', name: missing, type: i1Type }, trueValue: absent, falseValue: text, type: text.type });
    return { kind: 'ssa', name: chosen, type: text.type };
}
