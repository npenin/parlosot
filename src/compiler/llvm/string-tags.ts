/**
 * A string in a slot (`JSValue`, or a `Value*`: an `any`) is tagged, a typed `string` is the bare pointer
 * (JSVALUE_REFACTOR_PLAN.md). All are `ptr` to LLVM, so a value may reach a place of the other side without passing
 * through `toSlot` / `fromSlot` (`x as string` leaves no instruction: `llvm-lower` removes it; one branch of a ternary
 * may yield a box where the other yields a string): this pass converts it there.
 *
 * A string seen as an object (`JSObject*`) is tagged too: a parameter typed `X & any` is declared as an object and may be given
 * a string (see ROADMAP.md). Any other object pointer that becomes a string has its tag cleared, which changes nothing for a
 * real object.
 */
import type { LLVMIRInstruction, LLVMIRModule, LLVMIRType, LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMCodeGenContext } from './codeGenContext.js';
import { isStringPointer, toSlot, untagSlot } from './plugins/slots.js';
import { isValuePointer } from './plugins/value-emit.js';

const bare = (name: string): string => name.replace(/^[@%]/, '');

const isObjectPointer = (type: LLVMIRType | undefined): boolean => type?.kind === 'ptr' && type.to.kind === 'struct' && type.to.name === 'class.JSObject';

const isObject = (type: LLVMIRType | undefined): boolean => type?.kind === 'ptr' && type.to.kind === 'struct' && type.to.name !== 'class.ECMAScriptString';

const isSlot = (type: LLVMIRType | undefined): boolean => type?.kind === 'jsvalue' || isValuePointer(type) || isObjectPointer(type);

const isString = (type: LLVMIRType | undefined): boolean => type !== undefined && isStringPointer(type);

/** does a value of type `from` have to be converted where a `to` is expected? */
function crosses(from: LLVMIRType | undefined, to: LLVMIRType | undefined): boolean
{
    return isString(to) ? isSlot(from) || isObject(from) : isString(from) && isSlot(to);
}

export function tagStrings(module: LLVMIRModule): void
{
    let counter = 0;
    const next = (): string => `str.${counter++}`;
    const declarations = new Map(module.functions.map(func => [bare(func.name), func]));
    for (const func of module.functions)
        for (const block of func.blocks)
        {
            const out: LLVMIRInstruction[] = [];
            const builder = { currentBlock: { instructions: out }, nextSSA: next } as unknown as LLVMCodeGenContext;
            const into = (value: LLVMIRValue, to: LLVMIRType): LLVMIRValue =>
            {
                // (a constant `null` is both)
                if (!crosses(value.type, to) || value.kind === 'const-null')
                    return value;
                return isSlot(to) ? { ...toSlot(builder, value)!, type: to } : untagSlot(builder, value, to);
            };
            /** `instruction` yields a `from` where the rest of the function reads a `to` under its name */
            const converted = (instruction: LLVMIRInstruction & { result?: string }, from: LLVMIRType, to: LLVMIRType): void =>
            {
                const result = instruction.result!;
                const raw = next();
                out.push({ ...instruction, result: raw, type: from } as LLVMIRInstruction);
                into({ kind: 'ssa', name: raw, type: from }, to);
                // the last conversion defines the name the rest of the function reads
                (out.at(-1) as { result: string }).result = result;
            };
            for (const instruction of block.instructions)
                switch (instruction.kind)
                {
                    case 'store':
                        out.push(instruction.ptr.type.kind === 'ptr' ? { ...instruction, value: into(instruction.value, instruction.ptr.type.to) } : instruction);
                        break;
                    case 'load':
                        if (instruction.ptr.type.kind === 'ptr' && crosses(instruction.ptr.type.to, instruction.type))
                            converted(instruction, instruction.ptr.type.to, instruction.type);
                        else
                            out.push(instruction);
                        break;
                    case 'ret':
                        out.push(instruction.value ? { ...instruction, value: into(instruction.value, func.returnType) } : instruction);
                        break;
                    case 'select':
                    {
                        const trueValue = into(instruction.trueValue, instruction.type);
                        out.push({ ...instruction, trueValue, falseValue: into(instruction.falseValue, instruction.type) });
                        break;
                    }
                    case 'icmp':
                    {
                        // addresses compared: both without the tag
                        const left = isString(instruction.right.type) ? into(instruction.left, instruction.right.type) : instruction.left;
                        const right = isString(instruction.left.type) ? into(instruction.right, instruction.left.type) : instruction.right;
                        out.push({ ...instruction, left, right });
                        break;
                    }
                    case 'gep':
                        // a field of a slot read `as string`
                        if (isSlot(instruction.ptr.type) && instruction.type.kind === 'struct' && instruction.type.name === 'class.ECMAScriptString')
                            out.push({ ...instruction, ptr: untagSlot(builder, instruction.ptr, { kind: 'ptr', to: instruction.type }) });
                        else
                            out.push(instruction);
                        break;
                    case 'cast':
                        if (instruction.op === 'bitcast' && crosses(instruction.value.type, instruction.toType))
                        {
                            into(instruction.value, instruction.toType);
                            (out.at(-1) as { result: string }).result = instruction.result;
                        }
                        else
                            out.push(instruction);
                        break;
                    case 'call':
                    {
                        const declaration = instruction.func.kind === 'var' ? declarations.get(bare(instruction.func.name)) : undefined;
                        const signature = instruction.func.type as { parameters?: { type: LLVMIRType }[]; returnType?: LLVMIRType; to?: unknown };
                        const called = (signature.to ?? signature) as { parameters?: { type: LLVMIRType }[]; returnType?: LLVMIRType };
                        // (a method is declared without its `this`: the signature of the call then says what each argument is)
                        const declared = declaration?.parameters;
                        const parameters = declared && declared.length === instruction.args.length ? declared : called.parameters ?? declared ?? [];
                        const returnType = declaration?.returnType ?? called.returnType;
                        const args = instruction.args.map((arg, index) =>
                        {
                            const parameter = parameters[index]?.type;
                            return parameter ? into(arg, parameter) : arg;
                        });
                        const call = { ...instruction, args };
                        if (instruction.result !== undefined && crosses(returnType, instruction.type))
                            converted(call, returnType!, instruction.type);
                        else
                            out.push(call);
                        break;
                    }
                    default:
                        out.push(instruction);
                }
            block.instructions = out;
        }
}
