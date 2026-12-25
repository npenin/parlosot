import { nextInModule } from '../pipeline/module-counters.js';
// LLVM IR AST definitions for extensible compiler
// This AST models LLVM IR constructs as TypeScript types/classes

import type { Type, PropertyDescriptor } from "../compiler/semantic/plugins/type-inference/_types.js";

export type LLVMIRStructType = { kind: 'struct', name: string, fields: Map<string, LLVMIRType> };
export type LLVMIRTypeType = { kind: 'type', fields: LLVMIRType[], packed?: boolean };
export type LLVMIRArrayType = { kind: 'array', elementType: LLVMIRType, count: number };
export type LLVMIRPointerType = { kind: 'ptr', to: LLVMIRType };
export type LLVMIRCStringType = { kind: 'cstring' };
/**
 * An ECMAScript value: one 64-bit word, encoded as `llvm/plugins/slots.ts` says (DYNAMIC_CALL_PLAN.md). The IR writes it
 * `i8*`, as it writes an address of bytes (`ptr`): only the compiler tells them apart.
 */
export type LLVMIRJSValueType = { kind: 'jsvalue' };
export const jsValueType: LLVMIRJSValueType = { kind: 'jsvalue' };
export type LLVMIRVariadicType = { kind: 'vararg' };
export type LLVMIRFunctionType = { kind: 'function', returnType: LLVMIRType, parameters: { name: string, type: LLVMIRType }[] };

export type LLVMIRI32Type = { kind: 'i32' };
export const i32Type: LLVMIRI32Type = { kind: 'i32' };
export type LLVMIRI1Type = { kind: 'i1' };
export const i1Type: LLVMIRI1Type = { kind: 'i1' };
export type LLVMIRVoidType = { kind: 'void' };
export const llvmVoidType: LLVMIRVoidType = { kind: 'void' };
export type LLVMIRF32Type = { kind: 'float' };
export const f32Type: LLVMIRF32Type = { kind: 'float' };
export type LLVMIRF64Type = { kind: 'double' };
export const f64Type: LLVMIRF64Type = { kind: 'double' };
export type LLVMIRI64Type = { kind: 'i64' };
export const i64Type: LLVMIRI64Type = { kind: 'i64' };
export type LLVMIRI8Type = { kind: 'i8' };
export const i8Type: LLVMIRI8Type = { kind: 'i8' };
export type LLVMIRI16Type = { kind: 'i16' };
export const i16Type: LLVMIRI16Type = { kind: 'i16' };
export type LLVMIRI128Type = { kind: 'i128' };
export const i128Type: LLVMIRI128Type = { kind: 'i128' };

export type LLVMIRU32Type = { kind: 'u32' };
export const u32Type: LLVMIRU32Type = { kind: 'u32' };
export type LLVMIRU64Type = { kind: 'u64' };
export const u64Type: LLVMIRU64Type = { kind: 'u64' };
export type LLVMIRU8Type = { kind: 'u8' };
export const u8Type: LLVMIRU8Type = { kind: 'u8' };
export type LLVMIRU16Type = { kind: 'u16' };
export const u16Type: LLVMIRU16Type = { kind: 'u16' };
export type LLVMIRU128Type = { kind: 'u128' };
export const u128Type: LLVMIRU128Type = { kind: 'u128' };

export type LLVMIRType =
    LLVMIRVoidType
    | LLVMIRI1Type
    | LLVMIRI8Type
    | LLVMIRI16Type
    | LLVMIRI32Type
    | LLVMIRI64Type
    | LLVMIRI128Type
    | LLVMIRF32Type
    | LLVMIRF64Type
    | LLVMIRU8Type
    | LLVMIRU16Type
    | LLVMIRU32Type
    | LLVMIRU64Type
    | LLVMIRU128Type
    | { kind: 'opaque' }
    | LLVMIRVariadicType
    | LLVMIRPointerType
    | LLVMIRJSValueType
    | LLVMIRArrayType
    | LLVMIRStructType
    | LLVMIRTypeType
    | LLVMIRFunctionType
    | LLVMIRCStringType;

// export type LLVMIRTypeKin = LLVMIRType['kind'];

/** the kind the IR sees: a JSValue is written, compared and cast as a pointer */
// (typed `string`: the natively compiled dialect does not resolve `Exclude<LLVMIRType['kind'], ..>` as a return type)
export const irKind = (type: LLVMIRType): string => type.kind === 'jsvalue' ? 'ptr' : type.kind;

/** a pointer in the IR: an address, or a JSValue */
export const isPointer = (type: LLVMIRType): type is LLVMIRPointerType | LLVMIRJSValueType => type.kind === 'ptr' || type.kind === 'jsvalue';

/** an `i8*` in the IR: a JSValue, or an address of bytes */
export const isBytePointer = (type: LLVMIRType): boolean => type.kind === 'jsvalue' || type.kind === 'ptr' && type.to.kind === 'i8';

/** what an `i8*` read as an address points at: indexing a JSValue reads the bytes at the word (the conversion is explicit here) */
export const pointeeOf = (type: LLVMIRPointerType | LLVMIRJSValueType): LLVMIRType => type.kind === 'jsvalue' ? i8Type : type.to;

export function isLLVMType(type: unknown): type is LLVMIRType
{
    return typeof type === 'object' && type !== null && 'kind' in type && typeof type.kind === 'string';
}

export interface LLVMIRModule
{
    kind: 'module';
    name?: string;
    globals: LLVMIRGlobal[];
    functions: LLVMIRFunction[];
    /** functions run before `main` (`@llvm.global_ctors`), lowest priority first: module-level initializers */
    constructors?: { priority: number; name: string }[];
    /** what the module is compiled for; unset: the tool that reads the IR decides */
    target?: { dataLayout: string; triple: string };
    /** `!llvm.module.flags`, e.g. the PIC level */
    flags?: { behavior: number; name: string; value: number }[];
}

export function createBlock(f: LLVMIRFunction, label: string = 'entry'): LLVMIRBasicBlock
{
    const block: LLVMIRBasicBlock = {
        kind: 'block',
        label,
        instructions: []
    };
    f.blocks.push(block);
    return block;
}

export interface LLVMIRGlobal
{
    kind: 'global';
    name: string;
    type: LLVMIRType;
    value?: LLVMIRConstant;
    isConst?: boolean;
    private?: boolean;
    internal?: boolean;
    /** declared here, defined by another module */
    external?: boolean;
    /** `internal`: not visible to the linker (per-module constants such as property-name strings); `linkonce_odr`: defined by every module that needs it, the linker keeps one */
    linkage?: 'internal' | 'private' | 'linkonce_odr';
    /** the address is not significant: equal constants may be merged */
    unnamedAddr?: boolean;
    align?: number;
}

export interface LLVMIRFunction
{
    kind: 'function';
    name: string;
    returnType: LLVMIRType;
    parameters: LLVMIRParameter[];
    blocks: LLVMIRBasicBlock[];
    linkage?: 'external' | 'internal' | 'private' | 'linkonce_odr';
    visibility?: 'hidden';
    unnamedAddr?: boolean;
    returnAttributes?: string[];
    /** the function that unwinds through this one (needed by a `landingpad`) */
    personality?: string;
    /** function attributes, e.g. `returns_twice` for setjmp, `alwaysinline` for an `inline function` (inline-check.ts) */
    attributes?: string[];
    /** the copy, in this module, of an inline function another module defines (vtable.ts `ensureFunctionDeclared`) */
    inlineCopy?: boolean;
    /** where the function is declared, for the errors about it (an inline function that is not pure) */
    loc?: unknown;
}

export interface LLVMIRParameter
{
    name: string;
    type: LLVMIRType;
    attributes?: string[];
}

export interface LLVMIRBasicBlock
{
    kind: 'block';
    label: string;
    instructions: LLVMIRInstruction[];
}

export interface LLVMIRLabel
{
    kind: 'label';
    text: string;
}

export function nextLabel(prefix: string): string
{
    return `${prefix}_${nextInModule("label")}`;
}

export type LLVMIRInstruction =
    | LLVMIRBinaryOp
    | LLVMIRICmp
    | LLVMIRFCmp
    | LLVMIRAlloca
    | LLVMIRLoad
    | LLVMIRStore
    | LLVMIRCall
    | LLVMIRInvoke
    | LLVMIRInsertValue
    | LLVMIRExtractValue
    | LLVMIRFNeg
    | LLVMIRRet
    | LLVMIRBranch
    | LLVMIRCondBranch
    | LLVMIRPhi
    | LLVMIRCast
    | LLVMIRGetElementPtr
    | LLVMIRSelect
    | LLVMIRUnreachable
    | LLVMIRSwitch
    | LLVMIRMemCpy
    | LLVMIRMemSet
    | LLVMIRAtomicRMW
    | LLVMIRCmpXchg
    | LLVMIRInlineAsm
    | LLVMIRLandingPad
    | LLVMIRResume
    | LLVMIRCatch
    | LLVMIRInsertElement
    | LLVMIRExtractElement
    | LLVMIRShuffleVector
    | LLVMIRFence
    | LLVMIRComment
    | LLVMIRLabel

// FCmp instruction for floating-point comparison
export interface LLVMIRFCmp
{
    kind: 'fcmp';
    result: string;
    type: LLVMIRType;
    cond: 'false' | 'oeq' | 'ogt' | 'oge' | 'olt' | 'ole' | 'one' | 'ord' | 'ueq' | 'ugt' | 'uge' | 'ult' | 'ule' | 'une' | 'uno' | 'true';
    left: LLVMIRValue;
    right: LLVMIRValue;
}

// Unreachable instruction
export interface LLVMIRUnreachable
{
    kind: 'unreachable';
}

// Switch instruction
export interface LLVMIRSwitch
{
    kind: 'switch';
    value: LLVMIRValue;
    type: LLVMIRType;
    defaultLabel: string;
    cases: { value: LLVMIRValue; label: string }[];
}

// MemCpy instruction (intrinsic)
export interface LLVMIRMemCpy
{
    kind: 'memcpy';
    dest: LLVMIRValue;
    src: LLVMIRValue;
    len: LLVMIRValue;
    align: number;
}

// MemSet instruction (intrinsic)
export interface LLVMIRMemSet
{
    kind: 'memset';
    dest: LLVMIRValue;
    val: LLVMIRValue;
    len: LLVMIRValue;
    align: number;
}

// AtomicRMW instruction
export interface LLVMIRAtomicRMW
{
    kind: 'atomicrmw';
    op: 'xchg' | 'add' | 'sub' | 'and' | 'nand' | 'or' | 'xor' | 'max' | 'min' | 'umax' | 'umin';
    ptr: LLVMIRValue;
    value: LLVMIRValue;
    ordering: 'unordered' | 'monotonic' | 'acquire' | 'release' | 'acq_rel' | 'seq_cst';
}

// CmpXchg instruction
export interface LLVMIRCmpXchg
{
    kind: 'cmpxchg';
    ptr: LLVMIRValue;
    cmp: LLVMIRValue;
    newVal: LLVMIRValue;
    successOrdering: 'unordered' | 'monotonic' | 'acquire' | 'release' | 'acq_rel' | 'seq_cst';
    failureOrdering: 'unordered' | 'monotonic' | 'acquire' | 'release' | 'acq_rel' | 'seq_cst';
    isWeak: boolean;
}

// Inline assembly (call to asm)
export interface LLVMIRInlineAsm
{
    kind: 'inlineasm';
    asm: string;
    constraints: string;
    result?: string;
    type?: LLVMIRType;
    args?: LLVMIRValue[];
    sideEffect?: boolean;
}

// Exception handling: landingpad, resume, catch
export interface LLVMIRLandingPad
{
    kind: 'landingpad';
    result: string;
    type: LLVMIRType;
    clauses: { type: 'catch' | 'filter'; value: LLVMIRValue }[];
    cleanup?: boolean;
}

export interface LLVMIRResume
{
    kind: 'resume';
    value: LLVMIRValue;
}

export interface LLVMIRCatch
{
    kind: 'catch';
    result: string;
    type: LLVMIRType;
    exception: LLVMIRValue;
}

// Vector operations
export interface LLVMIRInsertElement
{
    kind: 'insertelement';
    result: string;
    type: LLVMIRType;
    vector: LLVMIRValue;
    element: LLVMIRValue;
    index: LLVMIRValue;
}

export interface LLVMIRExtractElement
{
    kind: 'extractelement';
    result: string;
    type: LLVMIRType;
    vector: LLVMIRValue;
    index: LLVMIRValue;
}

export interface LLVMIRShuffleVector
{
    kind: 'shufflevector';
    result: string;
    type: LLVMIRType;
    vector1: LLVMIRValue;
    vector2: LLVMIRValue;
    mask: LLVMIRValue;
}

// Fence (memory barrier)
export interface LLVMIRFence
{
    kind: 'fence';
    ordering: 'acquire' | 'release' | 'acq_rel' | 'seq_cst';
}
// ICmp instruction for integer comparison
export interface LLVMIRICmp
{
    kind: 'icmp';
    result: string;
    type: LLVMIRType;
    cond: 'eq' | 'ne' | 'ugt' | 'uge' | 'ult' | 'ule' | 'sgt' | 'sge' | 'slt' | 'sle';
    left: LLVMIRValue;
    right: LLVMIRValue;
}

export interface LLVMIRSelect
{
    kind: 'select';
    result: string;
    condition: LLVMIRValue;
    trueValue: LLVMIRValue;
    falseValue: LLVMIRValue;
    type: LLVMIRType;
}

export type LLVMStatement = LLVMIRInstruction | LLVMIRFunction | LLVMIRGlobal | LLVMIRSSA;

export interface LLVMIRBinaryOp
{
    kind: 'binop';
    op: 'add' | 'sub' | 'mul' | 'udiv' | 'sdiv' | 'urem' | 'srem' | 'frem' | 'shl' | 'ashr' | 'lshr' | 'and' | 'or' | 'xor' | 'fadd' | 'fsub' | 'fmul' | 'fdiv';
    result: string;
    type: LLVMIRType;
    left: LLVMIRValue;
    right: LLVMIRValue;
    nsw?: boolean;
    nuw?: boolean;
}

export interface LLVMIRAlloca
{
    kind: 'alloca';
    result: string;
    type: LLVMIRType;
    align?: number;
}

export interface LLVMIRLoad
{
    kind: 'load';
    result: string;
    type: LLVMIRType;
    ptr: LLVMIRValue;
    align?: number;
}

export interface LLVMIRStore
{
    kind: 'store';
    value: LLVMIRValue;
    ptr: LLVMIRValue;
    align?: number;
}

export interface LLVMIRCall
{
    kind: 'call';
    result?: string;
    /** a global function (`@name`) or, for virtual calls, an SSA function pointer */
    func: LLVMIRVariable | LLVMIRSSA;
    args: LLVMIRValue[];
    type: LLVMIRType;
    optional?: boolean;
    tail?: boolean;
    /** of the call site: its own attributes, those of its result and of each argument */
    attributes?: string[];
    returnAttributes?: string[];
    argAttributes?: (string[] | undefined)[];
    /** the call makes an exception handler active (a throw goes on at the label `enters`), or ends the innermost one */
    handler?: { enters: string } | 'leaves';
}

/** a call that goes to `unwindLabel` (a block that starts with a `landingpad`) when the callee unwinds */
export interface LLVMIRInvoke
{
    kind: 'invoke';
    result?: string;
    func: LLVMIRVariable | LLVMIRSSA;
    args: LLVMIRValue[];
    type: LLVMIRType;
    argAttributes?: (string[] | undefined)[];
    normalLabel: string;
    unwindLabel: string;
}

export interface LLVMIRInsertValue
{
    kind: 'insertvalue';
    result: string;
    aggregate: LLVMIRValue;
    value: LLVMIRValue;
    index: number;
}

export interface LLVMIRExtractValue
{
    kind: 'extractvalue';
    result: string;
    aggregate: LLVMIRValue;
    index: number;
}

export interface LLVMIRFNeg
{
    kind: 'fneg';
    result: string;
    value: LLVMIRValue;
}

export interface LLVMIRRet
{
    kind: 'ret';
    value?: LLVMIRValue;
}

export interface LLVMIRBranch
{
    kind: 'br';
    label: string;
}

export interface LLVMIRCondBranch
{
    kind: 'condbr';
    condition: LLVMIRValue;
    thenLabel: string;
    elseLabel: string;
}

export interface LLVMIRPhi
{
    kind: 'phi';
    result: string;
    type: LLVMIRType;
    incomings: { value: LLVMIRValue; label: string }[];
}

export interface LLVMIRCast
{
    kind: 'cast';
    op: 'zext' | 'sext' | 'trunc' | 'bitcast' | 'ptrtoint' | 'inttoptr' | 'sitofp' | 'fptosi' | 'uitofp' | 'fptoui' | 'fpext' | 'fptrunc';
    result: string;
    // type: LLVMIRType;
    value: LLVMIRValue;
    toType: LLVMIRType;
    nuw?: boolean;
}

export interface LLVMIRGetElementPtr
{
    kind: 'gep';
    result: string;
    type: LLVMIRType;
    ptr: LLVMIRValue;
    indices: LLVMIRValue[];
    /** the result is in the same object */
    inbounds?: boolean;
}

export interface LLVMIRComment
{
    kind: 'comment';
    text: string;
}

export type LLVMIRValue = LLVMIRConstant | LLVMIRVariable | LLVMIRSSA;

export function isValue(value: LLVMIRInstruction | LLVMIRValue | LLVMIRModule | LLVMIRBasicBlock | undefined): value is LLVMIRValue
{
    switch (value?.kind)
    {
        case 'const-int':
        case 'const-float':
        case 'const-bool':
        case 'const-null':
        case 'const-digits':
        case 'const-bytes':
        case 'const-struct':
        case 'const-poison':
        case 'const-address':
        case 'const-undef':
        case 'const-offset':
        case 'var':
        case 'ssa':
            return true;
        default:
            return false;
    }
}

export interface LLVMIRVariable
{
    kind: 'var';
    name: string;
    type: LLVMIRType;
}

export interface LLVMIRSSA
{
    kind: 'ssa';
    name: string;
    type: LLVMIRType;
    literal?: LLVMIRConstant;
}

export type LLVMIRConstant =
    | { kind: 'const-int'; value: number; type: LLVMIRType, ssa?: LLVMIRSSA }
    | { kind: 'const-float'; value: number; type: LLVMIRType, ssa?: LLVMIRSSA }
    | { kind: 'const-bool'; value: boolean; type: LLVMIRType, ssa?: LLVMIRSSA }
    | { kind: 'const-string'; value: string; type: LLVMIRType, ssa?: LLVMIRSSA }
    | { kind: 'const-null'; type: LLVMIRType, ssa?: LLVMIRSSA }
    /** an integer in decimal digits: what a `number` cannot hold (`u64`, `i128`) */
    | { kind: 'const-digits'; digits: string; type: LLVMIRType, ssa?: LLVMIRSSA }
    /** raw bytes, for an array of `i8` (`const-string` encodes a text as UTF-8) */
    | { kind: 'const-bytes'; bytes: number[]; type: LLVMIRType, ssa?: LLVMIRSSA }
    | { kind: 'const-struct'; fields: LLVMIRValue[]; type: LLVMIRType, ssa?: LLVMIRSSA }
    | { kind: 'const-poison'; type: LLVMIRType, ssa?: LLVMIRSSA }
    /** any bytes: nothing reads them */
    | { kind: 'const-undef'; type: LLVMIRType, ssa?: LLVMIRSSA }
    /** the address of a global, as an integer */
    | { kind: 'const-address'; of: LLVMIRValue; type: LLVMIRType, ssa?: LLVMIRSSA }
    /** the address `offset` bytes into a global */
    | { kind: 'const-offset'; of: LLVMIRValue; offset: number; type: LLVMIRType, ssa?: LLVMIRSSA };


export function llvmToType(type: LLVMIRType): Type<LLVMIRType>
{
    switch (type.kind)
    {
        case "function":
            return {
                kind: 'function', parameters: type.parameters.map((t, i) => ({
                    name: 'name' in t && typeof t.name == 'string' && t.name || 'arg' + i,
                    type: llvmToType(t.type),
                    optional: false,
                    rest: false
                })),
                returnType: llvmToType(type.returnType),
            }
        case "void":
            return { kind: 'primitive', name: 'void' }
        case "i1":
            return { kind: 'primitive', name: 'boolean' }
        case "i8":
        case "i16":
        case "i32":
        case "u8":
        case "u16":
        case "u32":
        case "float":
        case "double":
            return { kind: 'primitive', name: 'number' }
        case "i64":
        case "i128":
        case "u64":
        case "u128":
            return { kind: 'primitive', name: 'bigint' }
        case "opaque":
            return { kind: 'primitive', name: 'any' }
        case "vararg":
        case "ptr":
        case "jsvalue":
            return { kind: 'primitive', name: 'unknown' }
        case "array":
            return {
                kind: 'generic',
                name: 'Array',
                base: {
                    kind: 'class',
                    constructors: [],
                    instanceType: {
                        kind: 'object',
                        properties: new Map<string, PropertyDescriptor<LLVMIRType>>(
                            [
                                ['length', {
                                    optional: false,
                                    readonly: false,
                                    type: {
                                        kind: 'primitive',
                                        name: 'number'
                                    }
                                }]
                            ]
                        ),
                        callSignatures: [],
                        indexSignature: {
                            keyType: { kind: 'primitive', name: 'number' },
                            valueType: { kind: 'typeRef', typeArgs: [], name: 'T' }
                        }
                    },
                    interfaces: [],
                    name: 'Array',
                    staticType: {
                        kind: 'object',
                        callSignatures: [],
                        indexSignature: undefined,
                        properties: new Map()
                    },
                    typeParams: [],
                    superClass: undefined,
                },
                typeParams: [{
                    kind: 'typeParam',
                    name: 'T'
                }]
            }
        case "struct":
            return {
                kind: 'class',
                name: type.name,
                instanceType: {
                    kind: 'object',
                    callSignatures: [],
                    indexSignature: undefined,
                    properties: new Map(type.fields.entries().map(([name, type]) => [name, {
                        optional: false,
                        readonly: false,
                        type: llvmToType(type)
                    }]))
                },
                constructors: [],
                interfaces: [],
                staticType: {
                    callSignatures: [],
                    indexSignature: undefined,
                    kind: 'object',
                    properties: new Map()
                },
                superClass: undefined,
                typeParams: []
            };
        case "type":
            return {
                kind: 'object',
                callSignatures: [],
                indexSignature: undefined,
                properties: new Map(type.fields.map((f, i) => ['field' + i, {
                    optional: false,
                    readonly: false,
                    type: llvmToType(f)
                }]))
            }
        case "cstring":
            return { kind: 'primitive', name: 'string' };
    }
}

export function typeToLLVM(type: Type<LLVMIRType>): LLVMIRType
{
    switch (type.kind)
    {
        case 'native':
            return type.native;
        case "predicate":
            return { kind: 'i1' }
        case "infer":
            throw new Error('Not supported. Inferred type should be resolved statically');
        case "narrow":
            throw new Error('Not supported. Narrowed type should be resolved statically');
        case "primitive":
            switch (type.name)
            {
                case "string":
                    return i64Type;
                case "number":
                    return f64Type;
                case "bigint":
                    return i64Type;
                case "boolean":
                    return i1Type;
                case "void":
                    return llvmVoidType;
                case "undefined":
                    return llvmVoidType;
                case "null":
                    return { kind: 'opaque' };
                case "never":
                    return llvmVoidType;
                case "unknown":
                case 'regex':
                case "any":
                    return { kind: 'opaque' };
                default: {
                    let x: never = type;
                    return x;
                }
            }

        case "object":
            return i64Type;
        case "class":
            return i64Type;
        case "function":
            return {
                kind: 'function',
                parameters: type.parameters.map(p => ({ name: p.name as string, type: typeToLLVM(p.type) })),
                returnType: typeToLLVM(type.returnType)
            }
        case "literal":
            if (type.parent.kind === 'primitive')
                switch (type.parent.name)
                {
                    case "string":
                        return { kind: 'cstring' };
                    case "number":
                        if (Math.round(type.value as number) === type.value)
                            return i32Type;
                        return f64Type;
                    case "bigint":
                        return i64Type;
                    case "boolean":
                    case "undefined":
                    case "void":
                    case "null":
                    case "never":
                        return i1Type;
                    case "regex":
                        // a regular expression literal is an object (the RegExp runtime is not implemented yet)
                        return { kind: 'ptr', to: { kind: 'struct', name: 'class.JSObject', fields: new Map() } };
                    case "unknown":
                    case "any":
                    default:
                        throw new Error('Unexpected literal type');
                }
            else
                return type.parent.native;
        case "typeParam":
        case "generic":
        case "union":
        case "intersection":
        case "tuple":
        case "typeRef":
        case 'conditional':
            throw new Error('Not implemented');
        case "enum":
            return { kind: 'opaque' };
    }
}
