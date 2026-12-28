import { nextInModule } from '../../../../pipeline/module-counters.js';
import { declaredStore, flagGlobal, markDeclared, type LaterVariable } from './later-storage.js';
import { undefinedFor } from '../erasure.js';
import { LLVMEmitPlugin, type CompilerResult } from '../../emit-plugin.js';
import type { LLVMCodeGenContext } from '../../codeGenContext.js';
import type { VariableDeclaration } from '../../../../parser/statements/index.js';
import { i32Type, isValue, llvmVoidType, type LLVMIRBasicBlock, type LLVMIRType, type LLVMIRValue } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { coerceNumeric } from '../../numeric-coerce.js';
import { lowerSemanticType } from '../type-inference/inferred-type.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { NativeType } from '../../../semantic/plugins/type-inference/_types.js';
import { constantStringOf } from '../parser/member-emit.js';
import { emitCStringLiteral } from '../operators/ecmascript-string-cstring.js';
import { isPointer } from '../../../../llvm-adapter/llvm-ir-ast.js';

/** constructor priorities grow in emission (= dependency) order, so imported modules initialise first */

export class VariableDeclarationEmitPlugin
    extends LLVMEmitPlugin<Located & VariableDeclaration<LLVMIRType>>
{
    can_emit(expression: LocatedASTNode): expression is Located & VariableDeclaration<LLVMIRType>
    {
        return 'statementKind' in expression && expression.statementKind === 'variable-declaration';
    }

    emit(decl: VariableDeclaration<LLVMIRType>, context: LLVMCodeGenContext, walker: LLVMEmitPlugin): CompilerResult
    {
        if (typeof decl.name !== 'string')
            return context.reportRecoverableError('Destructuring variable declarations are not supported by the LLVM generator');

        // `const Uint8Array = TypedArray<u8>`: a name for a native class, which has no value at run time (`new Uint8Array(n)` makes the class's instance)
        const aliased = decl.initializer as { type?: unknown, name?: unknown } | undefined;
        if (!decl.mutable && aliased?.type === ExpressionType.ParameterExpression && typeof aliased.name === 'string')
        {
            const semantic = context.executedPhases.inferType as { getType?(node: unknown): { kind?: string, name?: unknown, native?: unknown } | undefined } | undefined;
            const aliasedType = semantic?.getType?.(decl.initializer);
            if (aliasedType?.kind === 'class' && aliasedType.native && aliasedType.name === aliased.name)
                return context.pass(undefined as never);
        }

        const existingVariable = context.lookupVariable(decl.name);
        // a parameter of the function is in the scope of its body: `const text` beside a parameter `text` would be a second value of that name
        const ownVariable = context.currentScope.variables.get(decl.name) as { isParameter?: boolean } | undefined;
        if (ownVariable?.isParameter && !context.isModuleLevel)
            return context.reportRecoverableError(`Cannot redeclare block-scoped variable '${decl.name}': it is a parameter of the function`, decl.loc);
        // a variable of a script that functions use: its global is registered already, and is given its value here, in the order of the statements
        const scriptGlobal = context.scriptGlobals.get(decl);
        // (the type of a script's global says nothing about a variable that hides it)
        const known = existingVariable?.type.kind === 'native' && !(existingVariable as { scriptGlobal?: boolean }).scriptGlobal ? existingVariable.type.native : undefined;
        const type = scriptGlobal?.type ?? variableLLVMType(decl, context, known);
        const block = context.currentBlock!;
        const isGlobal = context.isModuleLevel;

        // already declared by its block, for a closure that captures it (block-emit.ts)
        const forward = existingVariable as LaterVariable | undefined;
        const declaredFlag = isGlobal || scriptGlobal ? forward?.declaredFlag : undefined;
        const asked = !!forward?.asked && !forward.declared && forward === context.currentScope.variables.get(decl.name);
        if (!scriptGlobal && (!forward?.forward || forward.declared))
            context.registerVariable({
                name: decl.name,
                type: { kind: 'native', native: type } as NativeType<LLVMIRType>,
                mutable: !!decl.mutable,
                exported: false,
                ...(isGlobal ? { isGlobal: true, ssa: decl.name } : {}),
                // the pre-registered slot is reused by the FIRST declaration only: a second `let i` in the same scope
                // (two sequential `for (let i ...)` loops) needs a fresh number, or numbering goes backwards
                ...(!isGlobal && existingVariable && !(existingVariable as { declared?: boolean }).declared && 'ssa' in existingVariable && typeof existingVariable.ssa === 'string'
                    ? { ssa: existingVariable.ssa }
                    : {}),
            });
        if (!isGlobal)
        {
            const registered = context.lookupVariable(decl.name) as { declared?: boolean } | undefined;
            if (registered)
                registered.declared = true;
        }

        let initial: LLVMIRValue | undefined;
        // a module-level initializer is emitted into a scratch block: constants become the global's value,
        // anything else runs in the module's initialisation function (before `main`)
        const scratch: LLVMIRBasicBlock | undefined = isGlobal ? { kind: 'block', label: context.nextLabel('init'), instructions: [] } : undefined;
        if (scriptGlobal)
            context.module.globals.push({ kind: 'global', name: scriptGlobal.symbol, type, value: zeroOf(type), internal: !decl.exported, ...(decl.exported ? {} : { linkage: 'internal' as const }) } as never);
        // `const s: cstring = "text"`: a constant of the program, not a string object copied at run time
        const text = !isGlobal && type.kind === 'cstring' ? constantStringOf(decl.initializer, context) : undefined;
        if (text !== undefined)
        {
            block.instructions.push({ kind: 'store', value: emitCStringLiteral(context, text), ptr: context.variablePointer(decl.name, type) });
            if (asked)
                markDeclared(context, context.getVariableSSA(decl.name)!, type);
            return context;
        }
        if (decl.initializer)
        {
            const outer = context.currentBlock;
            if (scratch)
                context.currentBlock = scratch;
            let value: ReturnType<typeof walker.emit>;
            try
            {
                value = walker.emit(decl.initializer, context, walker);
            }
            finally
            {
                if (scratch)
                    context.currentBlock = outer;
            }
            if (!value?.success || !value.output)
                return augmentResults(context.reportRecoverableError(`Failed to emit the initializer of variable '${String((decl as { name?: unknown }).name)}'`, decl.loc), value);
            if (!isValue(value.output))
                return augmentResults(context.reportRecoverableError(`Variable initializer of '${String((decl as { name?: unknown }).name)}' did not produce a value`, decl.loc), value);
            // (conversion instructions go to the scratch block too when there is one)
            const outerBlock = context.currentBlock;
            if (scratch)
                context.currentBlock = scratch;
            try
            {
                initial = coerceNumeric(value.output, type, context) ?? value.output;
            }
            finally
            {
                if (scratch)
                    context.currentBlock = outerBlock;
            }
        }

        if (isGlobal)
        {
            const isConstant = initial === undefined || initial.kind === 'const-int' || initial.kind === 'const-float' || initial.kind === 'const-bool' || initial.kind === 'const-null';
            const zero = zeroOf(type);
            const needsInitialiser = !isConstant || (scratch?.instructions.length ?? 0) > 0;
            context.module.globals.push({
                kind: 'global',
                name: decl.name,
                type,
                value: needsInitialiser ? zero : initial ?? zero,
                internal: !decl.exported,
                // a module-private variable must not clash with the same name in another module at link time
                ...(decl.exported ? {} : { linkage: 'internal' as const }),
            } as any);
            // (a constant is there from the start, but its flag is set in the order of the statements)
            if (!needsInitialiser && declaredFlag)
                moduleInitBlock(context).instructions.push(declaredStore(flagGlobal(declaredFlag)));
            if (needsInitialiser && initial)
            {
                // run it (and store the result) in this module's initialisation function
                const init = moduleInitBlock(context);
                if (scratch)
                    for (const scratchInstruction of scratch.instructions)
                        init.instructions.push(scratchInstruction);
                init.instructions.push({ kind: 'store', value: initial, ptr: { kind: 'var', name: decl.name, type: { kind: 'ptr', to: type } } });
                if (declaredFlag)
                    init.instructions.push(declaredStore(flagGlobal(declaredFlag)));
            }
            return context;
        }

        // `let x: T | undefined;` reads as `undefined` until assigned (not the garbage of a fresh stack slot)
        if ((decl as { inline?: boolean }).inline && type.kind !== 'array')
            return context.reportRecoverableError(`Inline variable '${decl.name}' needs a length, as in \`inline let ${decl.name}: u8[16]\``, decl.loc);
        const stored = initial ?? (!decl.initializer && type.kind !== 'void' && type.kind !== 'opaque' ? type.kind === 'array' ? { kind: 'const-null' as const, type } : undefinedFor(type) : undefined);
        if (stored)
            block.instructions.push({
                kind: 'store',
                value: stored,
                ptr: context.variablePointer(decl.name, type),
            });
        if (scriptGlobal && declaredFlag)
            context.currentBlock!.instructions.push(declaredStore(flagGlobal(declaredFlag)));
        if (asked)
            markDeclared(context, context.getVariableSSA(decl.name)!, type);
        return context;
    }
}


/** the block of this module's initialisation function (run before `main`), created on first use */
export function moduleInitBlock(context: LLVMCodeGenContext): LLVMIRBasicBlock
{
    if (!context.moduleInitBlock)
    {
        const name = `__module_init.${context.module.functions.length}.${context.module.globals.length}`;
        const block: LLVMIRBasicBlock = { kind: 'block', label: `${name}_entry`, instructions: [] };
        context.module.functions.push({ kind: 'function', name, returnType: llvmVoidType, parameters: [], blocks: [block], linkage: 'internal' });
        context.moduleInitBlock = block;
        (context.module.constructors ??= []).push({ priority: 1000 + nextInModule("constructor-priority"), name });
    }
    return context.moduleInitBlock;
}

/** what the storage of a global holds before the program runs */
function zeroOf(type: LLVMIRType): LLVMIRValue
{
    if (isPointer(type) || type.kind === 'array')
        return { kind: 'const-null', type };
    return type.kind === 'double' || type.kind === 'float' ? { kind: 'const-float', value: 0, type } : { kind: 'const-int', value: 0, type };
}

/** The LLVM type a variable declaration gets: its annotation, else what its initializer has (after lowering). */
export function variableLLVMType(decl: VariableDeclaration<LLVMIRType>, context: LLVMCodeGenContext, existing?: LLVMIRType): LLVMIRType
{
    const type = declaredLLVMType(decl, context, existing);
    // `let x: never = value` (an exhaustiveness check): a variable cannot be `void`, it has the storage of the variable it copies
    return type.kind === 'void' ? variableOfInitializer(decl, context) ?? type : type;
}

function declaredLLVMType(decl: VariableDeclaration<LLVMIRType>, context: LLVMCodeGenContext, existing?: LLVMIRType): LLVMIRType
{
    const semanticType = decl.declaredType ?? (decl.initializer ? context.executedPhases.inferType && (context.executedPhases.inferType as any).getType?.(decl.initializer) : undefined);
    const lowered = semanticType ? lowerSemanticType(semanticType, context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined) : undefined;
    return decl.declaredType?.kind === 'native' ? decl.declaredType.native
        : lowered?.kind === 'native' ? lowered.native
            : existing ?? (decl.initializer ? context.getType(decl.initializer) ?? i32Type : i32Type);
}

function variableOfInitializer(decl: VariableDeclaration<LLVMIRType>, context: LLVMCodeGenContext): LLVMIRType | undefined
{
    const initializer = decl.initializer as { type?: unknown, name?: unknown } | undefined;
    if (initializer?.type !== ExpressionType.ParameterExpression || typeof initializer.name !== 'string')
        return undefined;
    const source = context.lookupVariable(initializer.name);
    return source?.type.kind === 'native' ? source.type.native : undefined;
}
