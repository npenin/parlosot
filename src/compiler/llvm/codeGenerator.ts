import { impureInlineFunctions, isInlineFunction } from './inline-check.js';
import { findCompiledFunction } from './plugins/statements/vtable.js';
import { moduleInitBlock, variableLLVMType } from './plugins/statements/variable-declaration-emit.js';
import { isValuePointer, valueStruct } from './plugins/value-emit.js';
import { collectPendingDeclarations } from '../semantic/plugins/type-inference/_pending.js';
import { registerScriptGlobals } from './script-globals.js';
import { flagEarlyGlobals } from './plugins/statements/later-storage.js';
import { capturedByLambdas } from './plugins/statements/closure.js';
/**
 * LLVM IR Code Generator
 * Extracts LLVM IR generation logic into a dedicated code generator.
 */

import type { Located, LocatedASTNode } from '../../shared/extensions.js';
import type { CodeGenerator } from '../../shared/CodeGenerator.js';
import { CompilationTarget, type CompilationOptions } from '../types.js';
import { currentSSA, resetSSA, restoreSSA } from '../../llvm-adapter/ssa.js';
import { LLVMCodeGenContext } from './codeGenContext.js';
import type { Program } from '../../parser/statements/index.js';
import type { CompilerResult, LLVMOutput } from './emit-plugin.js';
import type { LLVMIRModule, LLVMIRType } from '../../llvm-adapter/llvm-ir-ast.js';
import type { ExpressionLite } from '../../parser/expressions/expression.js';
import { DefaultPipelineContextWithScope, PhaseHolder, type PipelineContext } from '../../pipeline/index.js';
import type { VariableInfo } from '../../parser/types.js';
import type { ExtensionLoader } from '../../core/extension-loader/extension-loader.js';
import { boxStorage } from './box-storage.js';
import { tagStrings } from './string-tags.js';
import { hoistAllocas } from './hoist-allocas.js';
import { keepSlotsAcrossJumps } from './jump-safe-slots.js';
import { describeArray } from './array-kinds.js';
import { heldStructurally } from './plugins/structural-emit.js';
import { isValue } from '../../llvm-adapter/llvm-ir-ast.js';
import type { LLVMTypeInferenceContext } from './emit-plugin.js';
import { installEventLoop, installProcessEntry } from './process-entry.js';
import { declareClosureTypeIfReferenced } from './plugins/statements/closure-types.js';
import { AsOperatorEmitPlugin } from './plugins/parser/as-operator-emit.js';
import { isRuntimeSource } from '../../shared/source-root.js';

export interface LLVMVariable extends VariableInfo<LLVMIRType>
{
    ssa: string;
    // internalType?: LLVMIRType;
}

/** the statements that do something when a module is loaded (declarations are handled by their own emitters) */
const runsAtModuleLevel = new Set(['expression', 'if', 'for', 'for-of', 'for-in', 'while', 'do-while', 'switch', 'try', 'block', 'throw']);

export class LLVMCodeGenerator extends PhaseHolder<LLVMIRType, 'emit', LLVMCodeGenContext, LocatedASTNode, LocatedASTNode, LLVMOutput, LLVMOutput, Located & ExpressionLite, LLVMCodeGenerator>
    implements CodeGenerator<LLVMIRType, LLVMCodeGenContext, LLVMOutput, LLVMCodeGenerator>
{
    constructor()
    {
        super('emit')
    }

    readonly phaseRoot = 'emit';

    protected firstTimeInitialize(loader: ExtensionLoader<LLVMIRType>): void
    {
        super.firstTimeInitialize(loader);
        this.pluginOverrideRegistry.registerPlugin(new AsOperatorEmitPlugin());
    }

    createContext(context: PipelineContext<any>, loader: ExtensionLoader<LLVMIRType>, options: CompilationOptions<LLVMIRType>): LLVMCodeGenContext
    {
        // this.pluginRegistry.registerPlugins(loader.phasedRegistries.emit!.plugins as any);
        const result = new LLVMCodeGenContext(null, options, {
            kind: 'module',
            name: '',
            functions: [],
            globals: [],
        }, context.executedPhases.llvmInferType as DefaultPipelineContextWithScope<'llvmInferType', LLVMIRType>,
            context.executedPhases);
        return result;
    }

    readonly supportedTargets = [CompilationTarget.LLVM_IR];

    /** the top-level statements still to be emitted into their module's initialisation function */
    private readonly moduleStatements = new Set<LocatedASTNode>();

    can_emit(node: LocatedASTNode): node is Located & Program
    {
        return 'statementKind' in node && node.statementKind === 'program';
    }

    /** a statement a module runs itself (`register(x);`) has no function around it: it goes to the module's initialisation */
    walk(node: LocatedASTNode, context: PipelineContext<any>, composer: any, previous?: any): any
    {
        if (!this.moduleStatements.has(node))
            return super.walk(node, context, composer, previous);
        this.moduleStatements.delete(node);
        const generation = context as LLVMCodeGenContext;
        const outer = generation.currentBlock;
        generation.currentBlock = moduleInitBlock(generation);
        try
        {
            return super.walk(node, context, composer, previous);
        }
        finally
        {
            generation.currentBlock = outer;
        }
    }

    // emit(program: Program, context: LLVMCodeGenContext): CompilerResult<LLVMIRModule>
    // emit(program: ExpressionLite | Statement, context: LLVMCodeGenContext, composer: LLVMEmitPlugin, previous: LLVMIRValue): CompilerResult<LLVMOutput>
    emit(node: LocatedASTNode, context: LLVMCodeGenContext, composer: LLVMCodeGenerator, previous?: Located & ExpressionLite | undefined): CompilerResult<LLVMOutput>
    {
        const known = context.precomputed.get(node);
        if (known)
            return context.pass(known) as unknown as CompilerResult<LLVMOutput>;
        if (!('statementKind' in node) || node.statementKind !== 'program')
        {
            const emitted = super.walk(node, context, composer as any, previous) as unknown as CompilerResult<LLVMOutput>;
            if (emitted.success && isValue(emitted.output))
            {
                const described = describeArray(emitted.output, node, context, context.executedPhases.llvmInferType as LLVMTypeInferenceContext | undefined);
                const held = heldStructurally(context, described, node);
                if ('refused' in held)
                    return context.reportRecoverableError(held.refused, node.loc) as unknown as CompilerResult<LLVMOutput>;
                emitted.output = held;
            }
            return emitted;
        }

        // every module numbers its temporaries from 1. A module whose lowering brings another in goes on where it was:
        // whether the other is lowered then or comes from the module cache must not show in its text
        const outerSSA = currentSSA();
        resetSSA();
        try
        {
            return this.emitModule(node as Located & Program, context);
        }
        finally
        {
            restoreSSA(outerSSA);
        }
    }

    private emitModule(program: Located & Program, context: LLVMCodeGenContext): CompilerResult<LLVMOutput>
    {

        const module = context.module;

        const isScript = context.options.isScript ?? true;  // Default to true for script mode
        const entryPoint = context.options.entryPoint ?? 'main';
        const hasEntryPoint = program.statements.some(statement =>
        {
            const declaration = 'declaration' in statement ? statement.declaration : statement;
            return !!declaration
                && typeof declaration === 'object'
                && 'type' in declaration
                && declaration.type === 'function-declaration'
                && 'name' in declaration
                && declaration.name === entryPoint;
        });
        const shouldCreateScriptMain = isScript && !hasEntryPoint;
        context.enterScope(program);
        context.programScope = context.currentScope;
        // module-level variables of a module (not script) are visible to functions declared before them
        context.moduleMode = context.options.isScript === false || hasEntryPoint;
        if (context.moduleMode)
            for (const [name, declaration] of collectPendingDeclarations(program))
            {
                const type = variableLLVMType(declaration as never, context);
                context.registerVariable({ name, type: { kind: 'native', native: type }, mutable: !!declaration.mutable, exported: false, isGlobal: true, ssa: name } as never);
            }
        else
            registerScriptGlobals(program, context);
        // (the runtime's own modules are native code)
        if (!(context.options.source && isRuntimeSource(context.options.source)))
            flagEarlyGlobals(program.statements, collectPendingDeclarations(program), context);
        // top-level (script) variables that closures capture live on the heap; functions compute their own set
        context.heapVariables = capturedByLambdas(program.statements.filter(statement => (statement as { statementKind?: string }).statementKind !== 'import-declaration'));

        if (shouldCreateScriptMain)
        {
            // Create main function for executable mode
            const mainFn = context.createFunction(entryPoint, { kind: 'i32' });
            // its body is the block of the program's scope: leaving a nested scope (a block, a function, a method) comes back to that one
            const body = context.currentBlock!;
            body.label = mainFn.blocks[0]!.label;
            mainFn.blocks = [body];
        }

        else
            for (const statement of program.statements)
                if (runsAtModuleLevel.has((statement as { statementKind: string }).statementKind))
                    this.moduleStatements.add(statement as unknown as LocatedASTNode);

        const result = super.walk(program, context, this) as unknown as CompilerResult<LLVMIRModule>;
        context.moduleInitBlock?.instructions.push({ kind: 'ret' });

        if (shouldCreateScriptMain)
        {
            const lastInstr = context.currentBlock!.instructions.at(-1);
            if (lastInstr?.kind !== 'ret')
            {
                context.currentBlock!.instructions.push({
                    kind: 'ret',
                    value: { kind: 'const-int', value: 0, type: { kind: 'i32' } }
                });
            }
        }

        const compiled = context.options.compiledModules;
        // (compiled, not only read for a type: the loop has to be part of the program)
        if (compiled && [...compiled].some(([path, record]) => path.endsWith('/ecmascript-base/async.tsn') && 'inferType' in record.executedPhases))
            installEventLoop(module, entryPoint);
        installProcessEntry(module, entryPoint);
        // (the runtime's own modules are native code)
        if (!(context.options.source && isRuntimeSource(context.options.source)))
            boxStorage(module);
        tagStrings(module);
        hoistAllocas(module);
        keepSlotsAcrossJumps(module);
        // an `inline` function must be pure: what it is made of says so (inline-check.ts)
        for (const impure of impureInlineFunctions(module, name => isInlineFunction(module.functions.find(func => func.name === name)) || isInlineFunction(findCompiledFunction(context, name))))
            context.reportRecoverableError(`inline function '${impure.name}' is not pure: ${impure.reason}`, (impure.loc ?? program.loc) as typeof program.loc);
        declareClosureTypeIfReferenced(module);
        // a signature that mentions `Value*` (a plain generic's `T`) needs the type declared
        if (!module.globals.some(global => global.name === valueStruct.name)
            && module.functions.some(func => isValuePointer(func.returnType) || func.parameters.some(parameter => isValuePointer(parameter.type))))
            module.globals.push({ kind: 'global', name: valueStruct.name, type: valueStruct });
        context.exitScope(program);

        return { ...result, output: module };
    }
}
