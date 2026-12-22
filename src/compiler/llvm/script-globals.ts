import type { Program } from '../../parser/statements/index.js';
import type { LLVMIRType } from '../../llvm-adapter/llvm-ir-ast.js';
import type { Located } from '../../shared/extensions.js';
import { collectPendingDeclarations } from '../semantic/plugins/type-inference/_pending.js';
import type { LLVMCodeGenContext } from './codeGenContext.js';
import { variableLLVMType } from './plugins/statements/variable-declaration-emit.js';

/** a top-level variable of a script that lives in a global: the program's functions reach it, wherever they are written */
export interface ScriptGlobal
{
    /** the name of the global */
    symbol: string;
    type: LLVMIRType;
}

/**
 * The top-level statements of a script are the body of its generated `main`, so its variables are locals there. Those that functions,
 * closures or classes use are globals instead, registered before anything is emitted: a function can come before the variable it uses.
 * Their declaration still stores the initial value where it is written, as the statements run in order.
 */
export function registerScriptGlobals(program: Located & Program, context: LLVMCodeGenContext): void
{
    const used = namesUsedInFunctions(program.statements);
    for (const [name, declaration] of collectPendingDeclarations(program))
    {
        if (!used.has(name))
            continue;
        // a name of its own: `let malloc = 1` is not the C function, and a JavaScript name may hold characters LLVM does not take
        const symbol = declaration.exported ? name : `script.${context.scriptGlobals.size}.${name.replaceAll(/[^\w$]/g, '_')}`;
        // (a `var` or a `let` without a value has no type of its own: the one it was inferred to have)
        const inferred = context.lookupVariable(name)?.type;
        const type = variableLLVMType(declaration as never, context, inferred?.kind === 'native' ? inferred.native : undefined);
        context.scriptGlobals.set(declaration, { symbol, type });
        // (`declared`: a variable of the same name in an inner scope has storage of its own)
        context.registerVariable({ name, type: { kind: 'native', native: type }, mutable: !!declaration.mutable, exported: false, isGlobal: true, ssa: symbol, declared: true, scriptGlobal: true } as never);
    }
}

/**
 * Every name written inside a function, a closure or a class. One that a function declares itself is included too: a variable that is
 * a global without need still works.
 */
function namesUsedInFunctions(node: unknown): Set<string>
{
    const names = new Set<string>();
    // a node can be reached first from outside a function, then from inside one
    const seenOutside = new Set<object>();
    const seenInside = new Set<object>();
    const visit = (value: unknown, inside: boolean): void =>
    {
        if (typeof value !== 'object' || value === null || seenInside.has(value) || (!inside && seenOutside.has(value)))
            return;
        const candidate = value as { type?: unknown; kind?: unknown; statementKind?: unknown; name?: unknown; extends?: { name?: unknown } };
        const within = inside || candidate.type === 'function-declaration' || candidate.statementKind === 'class-declaration';
        (within ? seenInside : seenOutside).add(value);
        // (a name written where a type is expected can be a value's: `x instanceof c`)
        if (within && (candidate.type === 'param' || candidate.kind === 'typeRef') && typeof candidate.name === 'string')
            names.add(candidate.name);
        if (candidate.statementKind === 'class-declaration' && typeof candidate.extends?.name === 'string')
            names.add(candidate.extends.name);
        for (const child of Array.isArray(value) ? value : Object.values(value))
            visit(child, within);
    };
    visit(node, false);
    return names;
}
