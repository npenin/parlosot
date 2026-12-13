/**
 * Reads the functions a C header declares, through `clang -ast-dump=json`, as the types a `native function` takes.
 * A signature that has no faithful representation is reported with its reason, never approximated.
 */

import { execFileSync } from 'node:child_process';
import type { LLVMIRType } from '../llvm-adapter/llvm-ir-ast.js';

export interface CFunction
{
    parameters: { name: string; type: LLVMIRType }[];
    returnType: LLVMIRType;
}

export interface CHeader
{
    functions: Map<string, CFunction>;
    unsupported: Map<string, string>;
}

interface AstNode
{
    kind: string;
    name?: string;
    type?: { qualType: string };
    storageClass?: string;
    inline?: boolean;
    variadic?: boolean;
    inner?: AstNode[];
}

// LP64 (macOS, Linux): `long` is 64 bits (32 on an ILP32 target: wasm32). A C `bool` is passed as a byte.
const scalars: Record<string, string> = {
    'void': 'void', '_Bool': 'u8', 'bool': 'u8',
    'char': 'u8', 'signed char': 'u8', 'unsigned char': 'u8',
    'short': 'i16', 'unsigned short': 'u16',
    'int': 'i32', 'unsigned int': 'u32',
    'long': 'i64', 'unsigned long': 'u64',
    'long long': 'i64', 'unsigned long long': 'u64',
    'float': 'float', 'double': 'double',
};

/** what `long` is when a header is read for a 32 bit target (set around one `readCHeader`: it is synchronous) */
const ilp32Scalars: Record<string, string> = { 'long': 'i32', 'unsigned long': 'u32' };
let readingIlp32 = false;

export function readCHeader(header: string, compileFlags: string[] = [], ilp32 = false): CHeader
{
    readingIlp32 = ilp32;
    try
    {
        return readHeader(header, compileFlags);
    }
    finally
    {
        readingIlp32 = false;
    }
}

function readHeader(header: string, compileFlags: string[]): CHeader
{
    const dump = execFileSync('clang', ['-x', 'c', '-fsyntax-only', '-Xclang', '-ast-dump=json', ...compileFlags, '-'], {
        input: `#include <${header}>\n`,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    const declarations = (JSON.parse(dump) as AstNode).inner ?? [];

    const typedefs = new Map<string, string>();
    for (const node of declarations)
        if (node.kind === 'TypedefDecl' && node.name && node.type)
            typedefs.set(node.name, node.type.qualType);

    const result: CHeader = { functions: new Map(), unsupported: new Map() };
    for (const node of declarations)
    {
        if (node.kind !== 'FunctionDecl' || !node.name || !node.type)
            continue;
        try
        {
            result.functions.set(node.name, readFunction(node, typedefs));
            result.unsupported.delete(node.name);
        }
        catch (error)
        {
            if (!result.functions.has(node.name))
                result.unsupported.set(node.name, (error as Error).message);
        }
    }
    return result;
}

function readFunction(node: AstNode, typedefs: Map<string, string>): CFunction
{
    if (node.storageClass === 'static' || node.inline)
        throw new Error('it is `static` or `inline`: the library has no symbol for it');

    const signature = node.type!.qualType;
    const open = signature.indexOf('(');
    if (open < 0 || signature.startsWith('(*', open))
        throw new Error(`unsupported signature '${signature}'`);

    const parameters = (node.inner ?? [])
        .filter(child => child.kind === 'ParmVarDecl')
        .map((child, index) => ({ name: child.name ?? `arg${index}`, type: toType(child.type!.qualType, typedefs, true) }));
    if (node.variadic)
        parameters.push({ name: '...', type: { kind: 'vararg' } });

    return { parameters, returnType: toType(signature.slice(0, open), typedefs, false) };
}

function toType(written: string, typedefs: Map<string, string>, isParameter: boolean, seen = new Set<string>()): LLVMIRType
{
    const type = written.replace(/\b(const|volatile|restrict|__restrict|_Nonnull|_Nullable|_Null_unspecified)\b/g, '').replace(/\s+/g, ' ').trim();
    const opaque: LLVMIRType = { kind: 'ptr', to: { kind: 'i8' } };

    if (type.includes('(^'))
        throw new Error(`blocks are not supported ('${written}')`);
    // a function pointer or an array parameter is an address
    if (type.includes('(*') || type.endsWith(']'))
        return opaque;
    if (type.endsWith('*'))
    {
        // `const char *` is text; a `char *` the function may write to stays a raw address
        const isText = /^\s*const\s+char\s*\*\s*(const\s*)?$/.test(written) && isParameter
            || /^\s*const\s+(unsigned\s+)?char\s*\*\s*$/.test(written);
        return isText ? { kind: 'cstring' } : opaque;
    }
    if (type.startsWith('enum '))
        return { kind: 'i32' };

    const scalar = (readingIlp32 ? ilp32Scalars[type] : undefined) ?? scalars[type];
    if (scalar)
        return { kind: scalar } as LLVMIRType;

    const aliased = typedefs.get(type);
    if (aliased !== undefined && !seen.has(type))
    {
        seen.add(type);
        return toType(aliased, typedefs, isParameter, seen);
    }
    throw new Error(`the C type '${written.trim()}' is not supported`);
}
