import { PhaseHolder, type PipelineContext, type PipelineRunResult } from '../../pipeline/types.js';
import { llvmStringBody } from '../../shared/utf8.js';
import type {
    LLVMIRType,
    LLVMIRValue
} from '../llvm-ir-ast.js';
import type { LLVMAstNode } from './types.js';
import { isPointer } from '../llvm-ir-ast.js';

export interface RenderContext
    extends PipelineContext<'llvm-serialize'>
{

}

export class LLVMNodeRenderEngine extends PhaseHolder<LLVMIRType, 'llvm-serialize'>
//  implements LLVMNodeRenderer
{
    readonly phaseRoot = 'llvm-serialize';

    constructor()
    {
        super('llvm-serialize');
    }

    renderType(type: LLVMIRType): string
    {
        if (type.kind === 'cstring' || type.kind === 'jsvalue')
            return 'i8*';
        if (type.kind === 'ptr')
            return this.renderType(type.to) + '*';
        if (type.kind === 'array')
            return `[${type.count} x ${this.renderType(type.elementType)}]`;
        if (type.kind === 'struct')
            return type.name
                ? (type.name.startsWith('%') ? type.name : `%${type.name}`)
                : `{ ${(type.fields ? [...type.fields.values()] : []).map(field => this.renderType(field)).join(', ') || ''} }`;
        if (type.kind === 'type')
        {
            const fields = `{ ${type.fields?.map(field => this.renderType(field)).join(', ') || ''} }`;
            return type.packed ? `<${fields}>` : fields;
        }
        if (type.kind === 'function')
            return `${this.renderType(type.returnType)} (${type.parameters.map(param => this.renderType(param.type)).join(', ')})`;
        if (type.kind === 'u8')
            return 'i8';
        if (type.kind === 'u16')
            return 'i16';
        if (type.kind === 'u32')
            return 'i32';
        if (type.kind === 'u64')
            return 'i64';
        if (type.kind === 'u128')
            return 'i128';
        return type.kind;
    }

    renderValue(value: LLVMIRValue): string
    {
        switch (value.kind)
        {
            case 'const-string':
                return `c"${llvmStringBody(value.value)}"`;
            case 'const-int':
                // a number or boolean kept in a global slot, encoded as `slots.ts` does at run time
                const slotOf = (value as { slotOf?: LLVMIRValue }).slotOf;
                if (slotOf)
                    return slotOf.kind === 'const-int'
                        ? `inttoptr (i64 ${6 + Number(slotOf.value)} to i8*)`
                        : `inttoptr (i64 add (i64 bitcast (double ${this.renderValue(slotOf)} to i64), i64 562949953421312) to i8*)`;
                return isPointer(value.type) || value.type.kind === 'cstring'
                    ? 'null'
                    // (past 2 ** 53 `String` writes the shortest decimal that reads back as the same double, not the integer itself)
                    : typeof value.value === 'number' && Number.isInteger(value.value) && !Number.isSafeInteger(value.value) ? exactIntegerText(value.value) : String(value.value);
            case 'const-float':
                if (Number.isNaN(value.value))
                    return '0x7FF8000000000000';
                if (!Number.isFinite(value.value))
                    return value.value > 0 ? '0x7FF0000000000000' : '0xFFF0000000000000';
                // LLVM does not read `1e+21`: write the bits
                if (String(value.value).includes('e'))
                    return doubleBits(value.value);
                // (`String(-0)` is "0")
                if (value.value === 0 && 1 / value.value < 0)
                    return '-0.0';
                return Number.isInteger(value.value) ? String(value.value) + '.0' : String(value.value);
            case 'const-bool':
                return value.value ? 'true' : 'false';
            case 'const-null':
                // an array or struct has no `null`: all zero bytes (also the empty value of a struct held by value)
                return value.type.kind === 'array' || value.type.kind === 'struct' ? 'zeroinitializer' : 'null';
            case 'const-digits':
                return value.digits;
            case 'const-bytes':
                return `c"${value.bytes.map(byte => '\\' + (byte < 16 ? '0' : '') + byte.toString(16).toUpperCase()).join('')}"`;
            case 'const-struct':
            {
                const fields = `{ ${value.fields.map(field => `${this.renderType(field.type)} ${this.renderValue(field)}`).join(', ')} }`;
                return value.type.kind === 'type' && value.type.packed ? `<${fields}>` : fields;
            }
            case 'const-poison':
                return 'poison';
            case 'const-undef':
                return 'undef';
            case 'const-offset':
                return `getelementptr inbounds (i8, ${this.renderType(value.of.type)} ${this.renderValue(value.of)}, i64 ${value.offset})`;
            case 'const-address':
                return `ptrtoint (${this.renderType(value.of.type)} ${this.renderValue(value.of)} to ${this.renderType(value.type)})`;
            case 'var':
                return value.name.startsWith('@') ? value.name : `@${value.name}`;
            case 'ssa':
                return `%${value.name}`;
        }
    }

    public ['llvm-serialize'](node: LLVMAstNode, context: RenderContext): PipelineRunResult<string>
    {
        // switch (node.kind)
        // {
        //     case 'module':
        //         {
        //             let result = '';
        //             for (const global of node.globals ?? [])
        //             {
        //                 const inst = this['llvm-serialize'](global, context);
        //                 if (!inst.success)
        //                     return inst;
        //                 result += `${inst.output}\n`;
        //             }
        //             for (const func of node.functions ?? [])
        //             {
        //                 const inst = this['llvm-serialize'](func, context);
        //                 if (!inst.success)
        //                     return inst;
        //                 result += inst.output;
        //             }
        //             return context.pass(result);
        //         }
        //     case 'function':
        //         {
        //             const params = node.parameters.map(p => `${this.renderType(p.type)} %${p.name}`).join(', ');
        //             if (node.blocks.length === 0)
        //                 return context.pass(`declare ${this.renderType(node.returnType)} @${node.name}(${params});\n`);

        //             let result = `define ${this.renderType(node.returnType)} @${node.name}(${params}) {\n`;
        //             for (const block of node.blocks)
        //             {
        //                 const inst = this['llvm-serialize'](block, context);
        //                 if (!inst.success)
        //                     return inst;
        //                 result += inst.output;
        //             }
        //             result += '}\n';
        //             return context.pass(result);
        //         }
        //     case 'block':
        //         {
        //             let result = `${node.label}:\n`;
        //             for (const instruction of node.instructions)
        //             {
        //                 const inst = this['llvm-serialize'](instruction, context);
        //                 if (!inst.success)
        //                     return inst;
        //                 result += `  ${inst.output}\n`;
        //             }
        //             return context.pass(result);
        //         }
        //     case 'global':
        //         return context.pass(`@${node.name} = ${node.isConst ? 'constant' : 'global'} ${this.renderType(node.type)} ${node.value ? this.renderValue(node.value) : '0'}`);
        //     case 'call':
        //         {
        //             const args = node.args.map(arg => `${this.renderType(arg.type)} ${this.renderValue(arg)}`).join(', ');
        //             const result = `${this.renderValue(node.func)}(${args})`;
        //             if (node.result)
        //                 return context.pass(`%${node.result} = call ${this.renderType(node.type)} ${result}`);
        //             else
        //                 return context.pass(`call ${this.renderType(node.type)} ${result}`);
        //         }
        //     case 'ret':
        //         if (node.value)
        //             return context.pass(`ret ${this.renderType(node.value.type || { kind: 'i32' })} ${this.renderValue(node.value)}`);
        //         else
        //             return context.pass('${node.kind} void');
        //     case 'alloca':
        //         return context.pass(`%${node.result} = alloca ${this.renderType(node.type)}`);
        //     case 'store':
        //         return context.pass(`store ${this.renderType(node.value.type || { kind: 'i32' })} ${this.renderValue(node.value)}, ${this.renderType(node.ptr.type || { kind: 'ptr', to: { kind: 'i32' } })} ${this.renderValue(node.ptr)}`);
        //     case 'load':
        //         return context.pass(`%${node.result} = load ${this.renderType(node.type)}, ${this.renderType(node.ptr.type || { kind: 'ptr', to: node.type })} ${this.renderValue(node.ptr)}`);
        //     case 'binop':
        //         {
        //             let flags = '';
        //             if (node.nsw)
        //                 flags += ' nsw';
        //             if (node.nuw)
        //                 flags += ' nuw';
        //             return context.pass(`%${node.result} = ${node.op} ${this.renderType(node.type)} ${this.renderValue(node.left)}, ${this.renderValue(node.right)}${flags}`);
        //         }
        //     case 'icmp':
        //         return context.pass(`%${node.result} = icmp ${node.cond} ${this.renderType(node.type)} ${this.renderValue(node.left)}, ${this.renderValue(node.right)}`);
        //     case 'fcmp':
        //         return context.pass(`%${node.result} = fcmp ${node.cond} ${this.renderType(node.type)} ${this.renderValue(node.left)}, ${this.renderValue(node.right)}`);
        //     case 'br':
        //         return context.pass(`br label %${node.label}`);
        //     case 'condbr':
        //         return context.pass(`br i1 ${this.renderValue(node.condition)}, label %${node.thenLabel}, label %${node.elseLabel}`);
        //     case 'phi':
        //         {
        //             const incomings = node.incomings.map(inc => `[ ${this.renderValue(inc.value)}, %${inc.label} ]`).join(', ');
        //             return context.pass(`%${node.result} = phi ${this.renderType(node.type)} ${incomings}`);
        //         }
        //     case 'cast':
        //         return context.pass(`%${node.result} = ${node.op} ${this.renderValue(node.value)} to ${this.renderType(node.toType)}`);
        //     case 'gep':
        //         {
        //             const indices = node.indices.map(idx => `${this.renderType(idx.type)} ${this.renderValue(idx)}`).join(', ');
        //             return context.pass(`%${node.result} = getelementptr ${this.renderType(node.type)}, ${this.renderType(node.ptr.type || { kind: 'ptr', to: node.type })} ${this.renderValue(node.ptr)}, ${indices}`);
        //         }
        //     case 'select':
        //         return context.pass(`%${node.result} = select i1 ${this.renderValue(node.condition)}, ${this.renderType(node.type)} ${this.renderValue(node.trueValue)}, ${this.renderType(node.type)} ${this.renderValue(node.falseValue)}`);
        //     case 'unreachable':
        //         return context.pass('unreachable');
        //     case 'switch':
        //         {
        //             let result = `switch ${this.renderType(node.type)} ${this.renderValue(node.value)}, label %${node.defaultLabel} [\n`;
        //             for (const caseItem of node.cases)
        //             {
        //                 result += `    ${this.renderType(node.type)} ${this.renderValue(caseItem.value)}, label %${caseItem.label}\n`;
        //             }
        //             result += '  ]';
        //             return context.pass(result);
        //         }
        //     case 'memcpy':
        //         return context.pass(`call void @llvm.memcpy.p0.p0.i64(${this.renderValue(node.dest)}, ${this.renderValue(node.src)}, ${this.renderValue(node.len)}, i1 false)`);
        //     case 'memset':
        //         return context.pass(`call void @llvm.memset.p0.i64(${this.renderValue(node.dest)}, ${this.renderValue(node.val)}, ${this.renderValue(node.len)}, i1 false)`);
        //     case 'atomicrmw':
        //         {
        //             const ptrType = node.ptr.type || { kind: 'ptr', to: { kind: 'i32' } };
        //             return context.pass(`atomicrmw ${node.op} ${this.renderType(ptrType)} ${this.renderValue(node.ptr)}, ${this.renderValue(node.value)} ${node.ordering}`);
        //         }
        //     case 'cmpxchg':
        //         {
        //             const weak = node.isWeak ? ' weak' : '';
        //             const ptrType = node.ptr.type || { kind: 'ptr', to: { kind: 'i32' } };
        //             return context.pass(`cmpxchg${weak} ${this.renderType(ptrType)} ${this.renderValue(node.ptr)}, ${this.renderValue(node.cmp)}, ${this.renderValue(node.newVal)} ${node.successOrdering} ${node.failureOrdering}`);
        //         }
        //     case 'inlineasm':
        //         {
        //             let result = `call`;
        //             if (node.type)
        //                 result += ` ${this.renderType(node.type)}`;
        //             result += ` asm "${node.asm.replaceAll(/"/g, '\\"')}", "${node.constraints}"`;
        //             if (node.args && node.args.length > 0)
        //             {
        //                 const args = node.args.map(arg => this.renderValue(arg)).join(', ');
        //                 result += `(${args})`;
        //             }
        //             if (node.result)
        //                 result = `%${node.result} = ${result}`;
        //             return context.pass(result);
        //         }
        //     case 'landingpad':
        //         {
        //             let result = `%${node.result} = landingpad ${this.renderType(node.type)}`;
        //             if (node.cleanup)
        //                 result += ' cleanup';
        //             for (const clause of node.clauses)
        //             {
        //                 result += `\n    ${clause.type} ${this.renderValue(clause.value)}`;
        //             }
        //             return context.pass(result);
        //         }
        //     case 'resume':
        //         return context.pass(`resume ${this.renderType(node.value.type || { kind: 'i32' })} ${this.renderValue(node.value)}`);
        //     case 'catch':
        //         return context.pass(`%${node.result} = extractvalue { ${this.renderType(node.type)}, i32 } ${this.renderValue(node.exception)}, 0`);
        //     case 'insertelement':
        //         return context.pass(`%${node.result} = insertelement ${this.renderType(node.type)} ${this.renderValue(node.vector)}, ${this.renderType({ kind: 'i32' })} ${this.renderValue(node.element)}, ${this.renderValue(node.index)}`);
        //     case 'extractelement':
        //         return context.pass(`%${node.result} = extractelement ${this.renderType(node.type)} ${this.renderValue(node.vector)}, ${this.renderValue(node.index)}`);
        //     case 'shufflevector':
        //         return context.pass(`%${node.result} = shufflevector ${this.renderType(node.type)} ${this.renderValue(node.vector1)}, ${this.renderType(node.type)} ${this.renderValue(node.vector2)}, ${this.renderType(node.type)} ${this.renderValue(node.mask)}`);
        //     case 'fence':
        //         return context.pass(`fence ${node.ordering}`);
        //     case 'comment':
        //         return context.pass(`; ${node.text}`);
        //     case 'label':
        //         return context.pass(`${node.text}:`);

        //     default:
        //         {
        return super.walk(node, context, this) as unknown as PipelineRunResult<string>;
        // const nodeKind = typeof node === 'object' && node && 'kind' in node ? String(node.kind) : typeof node;
        // return context.reportRecoverableError(`No LLVM render plugin found for node kind: ${nodeKind}`);
        // }
        // }
    }
}

/**
 * The IEEE 754 bits of a finite, non zero double as LLVM writes them (`0x` and 16 hex digits), found by arithmetic: typed array
 * views and `bigint` are not available to the self-compiled compiler.
 */
export function doubleBits(value: number): string
{
    let magnitude: number = value < 0 ? -value : value;
    // magnitude = fraction * 2^exponent with 1 <= fraction < 2; the smallest exponent also holds the subnormal numbers
    let exponent: number = 0;
    while (magnitude >= 2)
    {
        magnitude = magnitude / 2;
        exponent++;
    }
    while (magnitude < 1 && exponent > -1022)
    {
        magnitude = magnitude * 2;
        exponent--;
    }
    const normal = magnitude >= 1;
    const biased: number = normal ? exponent + 1023 : 0;
    let mantissa: number = (normal ? magnitude - 1 : magnitude) * 4503599627370496;
    const digits = '0123456789ABCDEF';
    let low = '';
    // the 52 bits of the mantissa are the last 13 digits
    for (let i = 0; i < 13; i++)
    {
        const digit: number = mantissa % 16;
        low = digits.charAt(digit) + low;
        mantissa = (mantissa - digit) / 16;
    }
    let high: number = (value < 0 ? 2048 : 0) + biased;
    for (let i = 0; i < 3; i++)
    {
        const digit: number = high % 16;
        low = digits.charAt(digit) + low;
        high = (high - digit) / 16;
    }
    return '0x' + low;
}

/**
 * The decimal digits of an integer double, all of them: past `2 ** 53`, `String` writes the shortest decimal that reads back
 * as the same double (`2 ** 63` -> `9223372036854776000`), where LLVM needs the integer itself (`9223372036854775808`).
 * (No BigInt: the natively compiled compiler has none.) The integer is a safe integer times a power of two: the safe integer
 * is split into base 10 ** 7 limbs, which are then doubled that many times.
 */
export function exactIntegerText(integer: number): string
{
    const negative = integer < 0;
    let rest = negative ? -integer : integer;
    // an integer past 2 ** 53 is even: halving it is exact, and keeps it an integer
    let doublings = 0;
    while (rest > 9007199254740991)
    {
        rest = rest / 2;
        doublings++;
    }
    const base = 10000000;
    // little endian; `(rest - low) / base` is an exact division, where `Math.floor(rest / base)` may round up
    const limbs: number[] = [];
    while (rest > 0)
    {
        const low = rest % base;
        limbs.push(low);
        rest = (rest - low) / base;
    }
    for (let i = 0; i < doublings; i++)
    {
        let carry = 0;
        for (let j = 0; j < limbs.length; j++)
        {
            const doubled = limbs[j]! * 2 + carry;
            carry = doubled >= base ? 1 : 0;
            limbs[j] = doubled - carry * base;
        }
        if (carry > 0)
            limbs.push(carry);
    }
    if (limbs.length === 0)
        return '0';
    let text = String(limbs[limbs.length - 1]);
    for (let j = limbs.length - 2; j >= 0; j--)
    {
        let digits = String(limbs[j]);
        while (digits.length < 7)
            digits = '0' + digits;
        text = text + digits;
    }
    return negative ? '-' + text : text;
}
