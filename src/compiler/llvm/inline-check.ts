import type { LLVMIRFunction, LLVMIRModule } from '../../llvm-adapter/llvm-ir-ast.js';

// `inline function` / `static inline method`: a pure function (ROADMAP.md, section 10: only pure functions are inlined), whose body the LLVM
// backend copies into every module that calls it (`alwaysinline`, vtable.ts `ensureFunctionDeclared`), where LLVM puts it in place of the call.
//
// Pure, checked on the function's IR (what the source says, and what its lowering added, such as a runtime call): it uses its parameters, its
// locals, constants, operators, casts and control flow, and calls only other inline functions. So: no module-level variable or string literal
// (a global), no `new` (an allocator call), no call of a function that is not inline (libc, the runtime, a function value), and it reads and
// writes only its own locals (no field of a parameter, no `this`). Such a body names nothing of its module but other inline functions: it can
// be copied into any module as it is.

/** the attribute that marks an inline function, on its definition and on every copy of it */
export const inlineAttribute = 'alwaysinline';

export function isInlineFunction(fn: LLVMIRFunction | undefined): boolean
{
    return !!fn?.attributes?.includes(inlineAttribute) && fn.blocks.length > 0;
}

/**
 * Why `fn`, which is `inline`, is not pure (undefined when it is). `isInline` tells whether the function of that name, which `fn` calls, is
 * inline itself (in this module or another one).
 */
export function impurityOf(fn: LLVMIRFunction, isInline: (name: string) => boolean): string | undefined
{
    const instructions = fn.blocks.flatMap(block => block.instructions as unknown as { kind: string; result?: string; ptr?: { kind: string; name?: string }; value?: { kind: string; name?: string }; func?: { kind: string; name: string } }[]);
    // what points into the function's own locals: an `alloca`, and what is computed from one (a field, an element, a cast)
    const owned = new Set<string>();
    for (const instruction of instructions)
        if (instruction.kind === 'alloca' && instruction.result)
            owned.add(instruction.result);
    for (let grew = true; grew;)
    {
        grew = false;
        for (const instruction of instructions)
        {
            const from = instruction.kind === 'gep' ? instruction.ptr : instruction.kind === 'cast' ? instruction.value : undefined;
            if (instruction.result && from?.kind === 'ssa' && owned.has(from.name!) && !owned.has(instruction.result))
            {
                owned.add(instruction.result);
                grew = true;
            }
        }
    }
    const local = (pointer: { kind: string; name?: string } | undefined): boolean => pointer?.kind === 'ssa' && owned.has(pointer.name!);
    // (the globals the lowering makes: a string literal, the name and the cache of a property read)
    const shown = (name: string): string =>
    {
        const bare = name.replace(/^@/, '');
        // (`strlit_N` an ECMAScript string's, `cstring.N` a C one: what a literal given to a C function makes)
        if (/^(strlit_|cstring\.)\d+$/.test(bare))
            return 'a string literal';
        if (/^js(key|cache)_\d+$/.test(bare))
            return 'a property of an object';
        return `'${bare}'`;
    };

    for (const instruction of instructions)
    {
        if (instruction.kind === 'call')
        {
            const callee = instruction.func!;
            if (callee.kind !== 'var')
                return 'it calls a function value';
            const name = callee.name.replace(/^@/, '');
            if (name === fn.name)
                return 'it calls itself';
            if (!name.startsWith('llvm.') && !isInline(name))
                return `it calls ${shown(name)}, which is not inline`;
        }
        if ((instruction.kind === 'load' || instruction.kind === 'store') && instruction.ptr?.kind === 'var')
            return `it uses ${shown(instruction.ptr.name!)}, which belongs to its module`;
        if (instruction.kind === 'load' && !local(instruction.ptr))
            return 'it reads memory that is not one of its locals (a field, an element, a global)';
        if (instruction.kind === 'store' && !local(instruction.ptr))
            return 'it writes memory that is not one of its locals (a field, an element, a global)';
        // any other global it names (a module variable, a string literal, a function used as a value)
        const global = namedGlobal(instruction.kind === 'call' ? { ...instruction, func: undefined } : instruction);
        if (global)
            return `it uses ${shown(global)}, which belongs to its module`;
    }
    return undefined;
}

/** the first global (`{ kind: 'var' }`) named anywhere in `value` */
function namedGlobal(value: unknown, seen = new Set<object>()): string | undefined
{
    if (typeof value !== 'object' || value === null || seen.has(value))
        return undefined;
    seen.add(value);
    const candidate = value as { kind?: unknown; name?: unknown };
    if (candidate.kind === 'var' && typeof candidate.name === 'string')
        return candidate.name;
    for (const child of Array.isArray(value) ? value : Object.values(value))
    {
        const found = namedGlobal(child, seen);
        if (found)
            return found;
    }
    return undefined;
}

/** the inline functions this module defines (not the copies of other modules' ones) that are not pure, with the reason */
export function impureInlineFunctions(module: LLVMIRModule, isInline: (name: string) => boolean): { name: string; reason: string; loc: unknown }[]
{
    const found: { name: string; reason: string; loc: unknown }[] = [];
    for (const fn of module.functions)
        if (isInlineFunction(fn) && !(fn as { inlineCopy?: boolean }).inlineCopy)
        {
            const reason = impurityOf(fn, isInline);
            if (reason)
                found.push({ name: fn.name, reason, loc: fn.loc });
        }
    return found;
}
