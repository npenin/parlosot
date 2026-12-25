import { i1Type, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { arrayStructName } from '../../../runtime-classes.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { LocatedASTNode } from '../../../../shared/extensions.js';
import { isRuntimeSource } from '../../../../shared/source-root.js';
import { declareRuntimeFunction } from '../runtime-declare.js';
import { emitArrayFieldPointer } from './array-emit.js';

/**
 * Whether an element of this type can read as `undefined`, which an empty slot does for whatever is an address there. A number reads as NaN. A boolean, a
 * native integer and a struct (held by value) have nothing to read as: a write may leave no gap before it.
 */
const canBeAbsent = (elementType: LLVMIRType): boolean => ['ptr', 'cstring', 'jsvalue', 'opaque', 'double', 'float'].includes(elementType.kind);

/**
 * Whether the write `node` may make its array longer: every write of a program. The runtime writes the room of an array before it sets its length, so what
 * its own sources write is stored as it is, also in the copies of its classes (`Map<number, string>`) that a module of the program holds.
 */
export function growsArray(context: LLVMCodeGenContext, node: LocatedASTNode): boolean
{
    const source = node.loc?.start.source ?? context.options.source;
    return !(source && isRuntimeSource(source));
}

/**
 * Before `array[index] = value`: an index past the end makes the array longer, the elements in between being `undefined`. The elements may move, so the
 * caller reads `data` after this. A negative or a huge index throws, and so does a gap in an array whose elements cannot be `undefined`.
 */
export function growToIndex(context: LLVMCodeGenContext, array: LLVMIRValue, index: LLVMIRValue, elementType: LLVMIRType): void
{
    const instructions = () => context.currentBlock!.instructions;
    const wide: LLVMIRType = { kind: 'i64' };
    // (a constant is written as 64 bits: 4000000000 is no `i32`)
    let wideIndex: LLVMIRValue = index.kind === 'const-int' ? { ...index, type: wide } : index;
    if (wideIndex.type.kind !== 'i64')
    {
        const name = context.nextSSA();
        instructions().push({ kind: 'cast', op: index.type.kind.startsWith('u') ? 'zext' : 'sext', result: name, value: index, toType: wide } as never);
        wideIndex = { kind: 'ssa', name, type: wide };
    }
    const lengthField = emitArrayFieldPointer(context, array, 1, { kind: 'u32' });
    const length = context.nextSSA();
    instructions().push({ kind: 'load', result: length, type: { kind: 'u32' }, ptr: lengthField });
    const wideLength = context.nextSSA();
    instructions().push({ kind: 'cast', op: 'zext', result: wideLength, value: { kind: 'ssa', name: length, type: { kind: 'u32' } }, toType: wide } as never);
    // (unsigned: a negative index is past the end too)
    const inRange = context.nextSSA();
    instructions().push({ kind: 'icmp', result: inRange, type: wide, cond: 'ult', left: wideIndex, right: { kind: 'ssa', name: wideLength, type: wide } });
    const grow = context.nextLabel('array_grow'), pass = context.nextLabel('array_index');
    instructions().push({ kind: 'condbr', condition: { kind: 'ssa', name: inRange, type: i1Type }, thenLabel: pass, elseLabel: grow }, { kind: 'label', text: grow });
    const name = arrayStructName().replace(/^class\./, '') + '.growTo';
    const declaration = declareRuntimeFunction(context, name);
    if (!declaration)
        throw new Error(`Runtime function ${name} is not available`);
    const parameters = (declaration as unknown as { parameters: { type: LLVMIRType }[] }).parameters;
    const receiver = context.nextSSA();
    instructions().push({ kind: 'cast', op: 'bitcast', result: receiver, value: array, toType: parameters[0]!.type } as never);
    const args: LLVMIRValue[] = [{ kind: 'ssa', name: receiver, type: parameters[0]!.type }, wideIndex, { kind: 'const-bool', value: canBeAbsent(elementType), type: i1Type }];
    instructions().push({
        kind: 'call',
        func: { kind: 'var', name: `@${name}`, type: { kind: 'function', returnType: { kind: 'void' }, parameters: args.map((arg, i) => ({ name: `arg${i}`, type: arg.type })) } },
        args,
        type: { kind: 'void' },
    } as never);
    instructions().push({ kind: 'br', label: pass } as never, { kind: 'label', text: pass });
}

/** the elements of `array` as they are now, an `i8*` */
export function arrayData(context: LLVMCodeGenContext, array: LLVMIRValue): LLVMIRValue
{
    const type: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };
    const field = emitArrayFieldPointer(context, array, 0, type);
    const data = context.nextSSA();
    context.currentBlock!.instructions.push({ kind: 'load', result: data, type, ptr: field });
    return { kind: 'ssa', name: data, type };
}
