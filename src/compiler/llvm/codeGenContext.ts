/**
 * LLVM code generation context implementation.
 * Manages state during LLVM IR code generation.
 */

import type { ScriptGlobal } from './script-globals.js';
import type { DropEntry } from './plugins/ownership/drops.js';
import { type LLVMIRModule, type LLVMIRFunction, type LLVMIRBasicBlock, type LLVMIRInstruction, type LLVMIRType, type LLVMIRParameter, type LLVMIRStructType, type LLVMIRValue } from '../../llvm-adapter/llvm-ir-ast.js';
import { CompilationTarget, type CompilationOptions } from '../types.js';
import { nextSSA } from '../../llvm-adapter/ssa.js';
import { CodeGenContextImpl } from '../CodeGenContextImpl.js';
import type { ExpressionLite } from '../../parser/expressions/expression.js';
import { type TypeExpression, type Scope, type VariableInfo } from '../../parser/types.js';
import type { PhaseName, PipelineContext, PipelineRunResult } from '../../pipeline/types.js';
import type { LLVMOutput, LLVMTypeInferenceContext } from './emit-plugin.js';
import type { ScopeInit } from '../../pipeline/context.js';
import type { LocatedASTNode } from '../../shared/extensions.js';
import type { ParseContext } from '../../parser/parser.js';

/**
 * Implementation of the LLVM code generation context.
 */
export class LLVMCodeGenContext extends CodeGenContextImpl<LLVMIRBasicBlock, LLVMIRType>
    implements PipelineRunResult<LLVMOutput>
{
    public getType(exp: ExpressionLite): LLVMIRType | undefined
    {
        const type = (this.executedPhases.llvmInferType as LLVMTypeInferenceContext)?.getType(exp);
        if (type?.kind === 'native')
            return type.native;
    }

    getTypeDeclaration(initializer: ExpressionLite): TypeExpression<LLVMIRType> | undefined
    {
        const typeDecl = this.getType(initializer);

        if (typeDecl)
        {
            switch (typeDecl.kind)
            {
                case 'struct':
                    return {
                        type: 'type-expression',
                        name: typeDecl.name,
                        internalType: typeDecl,
                    };
                case 'ptr':
                case 'jsvalue':
                case 'function':
                case 'array':
                case 'void':
                case 'i1':
                case 'i8':
                case 'i16':
                case 'i32':
                case 'i64':
                case 'i128':
                case 'u8':
                case 'u16':
                case 'u32':
                case 'u64':
                case 'u128':
                case 'float':
                case 'double':
                    return {
                        type: 'type-expression',
                        internalType: typeDecl,
                        name: typeDecl.toString(),
                    };
                case 'opaque':
                    return {
                        type: 'type-expression',
                        internalType: typeDecl,
                        name: 'opaque',
                    };
                case 'type':
                    return {
                        type: 'type-expression',
                        internalType: typeDecl,
                        name: '',
                    };
                default:
                    return undefined;
            }
        }
    }

    createFunction(entryPoint: string, arg1: LLVMIRType, ...parameters: LLVMIRParameter[]): LLVMIRFunction
    {
        const func: LLVMIRFunction = {
            kind: 'function',
            name: entryPoint,
            returnType: arg1,
            parameters: parameters,
            blocks: [{
                kind: 'block',
                label: `${entryPoint}_entry`,
                instructions: []
            }]
        };
        // a call emitted before this definition (same-module function declared later) left a `declare`: replace it
        const stale = this.module.functions.findIndex(existing => existing.name === entryPoint && existing.blocks.length === 0);
        if (stale >= 0)
            this.module.functions.splice(stale, 1);
        this.module.functions.push(func);
        return func;
    }
    /** names of the variables of the function being emitted that closures capture (they get heap storage) */
    heapVariables: Set<string> | undefined;
    /** the function running this module's non-constant initializers before `main` (created on first use) */
    moduleInitBlock: LLVMIRBasicBlock | undefined;
    /** the `try` blocks being emitted (innermost last): `hasHandler` ones must pop their handler on `return` */
    tryStack: { hasHandler: boolean; finallyBody?: unknown; loopDepth: number }[] = [];
    /** Return type of the function whose body is being emitted (return statements convert to it). */
    currentReturnType: LLVMIRType | undefined;
    pluginTypes = ['codegen', 'emit'] as any;
    private labelCounter = 0;
    private readonly importMappings: Map<string, string> = new Map();  // local name -> mangled name
    private readonly classFieldMap: Map<string, Map<string, number>> = new Map();  // className -> fieldName -> fieldIndex
    private readonly scopeBlocks: Map<Scope<LLVMIRType>, LLVMIRBasicBlock> = new Map();  // Track the IR block associated with each scope
    private readonly loopLabels: Array<{ breakLabel: string; continueLabel: string; breakDepth: number; continueDepth: number; label: string | undefined }> = [];
    /** per block of the function being emitted (innermost last): the owned locals to release when leaving it */
    dropScopes: DropEntry[][] = [];
    // public currentModule: string = '';  // Track current module for name mangling

    constructor(public currentBlock: LLVMIRBasicBlock | null, options: CompilationOptions<LLVMIRType>, public readonly module: LLVMIRModule, scopes: ScopeInit<LLVMIRType>, executedPhases: { [key in PhaseName]?: PipelineContext<key> })
    {
        super(options || {
            debug: true,
            target: CompilationTarget.LLVM_IR,
        }, scopes, executedPhases);
        this.sourceFileName = (executedPhases.parse! as ParseContext).sourceFileName!;
    }

    /**
     * While positive, entering a scope that was already emitted opens a new block instead of the old one (a `finally` block is emitted
     * once per way out of its `try`: the instructions of the earlier emissions must not pile up in the blocks inside it).
     */
    freshScopeBlocks = 0;

    enterScope(statement: LocatedASTNode): Scope<LLVMIRType>
    {
        const scope = super.enterScope(statement);
        if (this.scopeBlocks.has(scope) && this.freshScopeBlocks === 0)
            this.currentBlock = this.scopeBlocks.get(scope)!;
        else
        {
            const newBlock: LLVMIRBasicBlock = {
                kind: 'block',
                label: this.nextLabel('block'),
                instructions: []
            };
            this.scopeBlocks.set(scope, newBlock);
            this.currentBlock = newBlock;
        }
        return scope;
    }

    exitScope(statement: LocatedASTNode): Scope<LLVMIRType>
    {
        const exitedScope = super.exitScope(statement);
        if (this.currentBlock)
            this.currentBlock.instructions = this.currentBlock.instructions.filter(instr => !('optional' in instr) || instr.optional !== true);
        this.currentBlock = this.scopeBlocks.get(this.currentScope) || null;
        return exitedScope;
    }

    getScopeBlock(statement: LocatedASTNode): LLVMIRBasicBlock | undefined
    {
        const scope = this.scopeMap.get(statement);
        return scope ? this.scopeBlocks.get(scope) : undefined;
    }

    pushLoopLabels(breakLabel: string, continueLabel: string, label?: string): void
    {
        // a `switch` reuses the enclosing loop's continue label: `continue` leaves everything down to that loop
        const outer = this.currentLoopLabels;
        const breakDepth = this.dropScopes.length;
        this.loopLabels.push({ breakLabel, continueLabel, label, breakDepth, continueDepth: outer?.continueLabel === continueLabel ? outer.continueDepth : breakDepth });
    }

    /** how many loops (and switches) are being emitted: a `try` records it to know which ones `break` / `continue` leave */
    get loopDepth(): number
    {
        return this.loopLabels.length;
    }

    popLoopLabels(): void
    {
        this.loopLabels.pop();
    }

    /** the loop a `break` / `continue` leaves: the innermost one, or the one carrying `label`. `depth` counts the loops down to it. */
    findLoop(label?: string): { breakLabel: string; continueLabel: string; breakDepth: number; continueDepth: number; depth: number } | undefined
    {
        let index = this.loopLabels.length - 1;
        // (a loop: the dialect's arrays have no `findLastIndex`)
        while (label !== undefined && index >= 0 && this.loopLabels[index]!.label !== label)
            index--;
        return index < 0 ? undefined : { ...this.loopLabels[index]!, depth: index + 1 };
    }

    get currentLoopLabels(): { breakLabel: string; continueLabel: string; breakDepth: number; continueDepth: number } | undefined
    {
        return this.loopLabels.at(-1);
    }

    target: CompilationTarget = CompilationTarget.LLVM_IR;

    registerVariable(variable: Omit<VariableInfo<LLVMIRType> & { ssa?: string; }, 'lifetime' | 'ownership' | 'borrowCount' | 'mutableBorrowed'>): void
    {
        const ssa = variable.isExternal ? variable.ssa : variable.ssa ?? this.nextSSA();
        super.registerVariable(ssa ? { ...variable, ssa } : variable);

        if (variable.isExternal || variable.isGlobal)
        {
            return;
        }

        if ((variable as { isCell?: boolean }).isCell)
            return; // `ssa` already names a pointer to heap storage shared with a closure

        if (!variable.isParameter)
        {
            const type: LLVMIRType = variable.type.kind === 'native' ? variable.type.native : { kind: 'opaque' };
            if (this.heapVariables?.has(String(variable.name)))
            {
                // captured by a closure: the storage must outlive the frame, so it lives on the heap
                // named (not numbered) so it can be defined after the already reserved `ssa` number
                const raw = `cell_${ssa}`;
                if (!this.module.functions.some(func => func.name === 'calloc'))
                    this.module.functions.push({ kind: 'function', name: 'calloc', returnType: { kind: 'ptr', to: { kind: 'i8' } }, parameters: [{ name: 'arg0', type: { kind: 'i32' } }, { name: 'arg1', type: { kind: 'i32' } }], blocks: [], linkage: 'external' });
                this.currentBlock!.instructions.push({
                    kind: 'call', result: raw,
                    func: { kind: 'var', name: 'calloc', type: { kind: 'function', returnType: { kind: 'ptr', to: { kind: 'i8' } }, parameters: [{ name: 'arg0', type: { kind: 'i32' } }, { name: 'arg1', type: { kind: 'i32' } }] } },
                    args: [{ kind: 'const-int', value: 1, type: { kind: 'i32' } }, { kind: 'const-int', value: 16, type: { kind: 'i32' } }],
                    type: { kind: 'ptr', to: { kind: 'i8' } },
                });
                this.currentBlock!.instructions.push({
                    kind: 'cast', op: 'bitcast', result: ssa!,
                    value: { kind: 'ssa', name: raw, type: { kind: 'ptr', to: { kind: 'i8' } } },
                    toType: { kind: 'ptr', to: type },
                    variableStorage: true,
                } as LLVMIRInstruction);
                (this.currentScope.variables.get(variable.name) as { isCell?: boolean } | undefined)!.isCell = true;
                return;
            }
            this.currentBlock!.instructions.push({ kind: 'alloca', result: ssa!, type });
        }
    }

    getTargetType(type: TypeExpression<LLVMIRType>)
    {
        return type.internalType;
    }

    /** top-level variables are globals (a module, or a file that defines its own entry point) rather than locals of a generated `main` */
    moduleMode = false;
    /** expression nodes whose value is already computed (optional chaining evaluates its source once) */
    precomputed = new Map<object, import('../../llvm-adapter/llvm-ir-ast.js').LLVMIRValue>();
    /** the top-level variables of a script that functions use, by declaration: globals, where the others are locals of the generated `main` (script-globals.ts) */
    readonly scriptGlobals = new Map<object, ScriptGlobal>();
    /** Scope of the program being emitted; variables declared directly in it are globals in module (non-script) mode. */
    programScope?: Scope<LLVMIRType>;

    get isModuleLevel(): boolean
    {
        return this.moduleMode && this.programScope !== undefined && this.currentScope === this.programScope;
    }

    /** Pointer value to a variable's storage (`@name` for globals, `%ssa` for stack slots). */
    variablePointer(name: string, type: LLVMIRType): LLVMIRValue
    {
        const variable = this.lookupVariable(name) as (VariableInfo<LLVMIRType> & { ssa?: string }) | undefined;
        const ptrType: LLVMIRType = { kind: 'ptr', to: type };
        if (variable?.isGlobal)
            return { kind: 'var', name: variable.ssa ?? name, type: ptrType };
        return { kind: 'ssa', name: variable?.ssa ?? name, type: ptrType };
    }

    getVariableSSA(name: string): string | undefined
    {
        return (this.lookupVariable(name) as VariableInfo<LLVMIRType> & { ssa?: string } | undefined)?.ssa;
    }

    setVariableSSA(name: string, ssa: string): void
    {
        const variable: VariableInfo<LLVMIRType> & { ssa?: string } | undefined = this.lookupVariable(name);
        if (!variable)
            throw new Error(`Variable '${name}' is not declared`);

        variable.ssa = ssa;
    }

    nextSSA(): string
    {
        // Use the global SSA counter from the adapter
        return nextSSA();
    }

    nextLabel(prefix: string): string
    {
        return `${prefix}.${this.labelCounter++}`;
    }

    emit(instruction: LLVMIRInstruction): void
    {
        this.currentBlock!.instructions.push(instruction);
    }

    private readonly sourceFileName: string;
    /**
     * Mangle a function name based on its module to avoid collisions.
     * Example: 'add' from 'math.ts' becomes 'math_ts_add'
     */
    mangleName(name: string, source?: string): string
    {
        const safeName = (source ?? this.sourceFileName)
            .replaceAll(/[^\w]/g, '_');  // other special chars
        return `${safeName}_${name}`;
    }

    /**
     * Register an import mapping (local name -> mangled name)
     */
    registerImportMapping(localName: string, mangledName: string): void
    {
        this.importMappings.set(localName, mangledName);
    }

    /**
     * Resolve a name - returns the mangled name if it's imported, otherwise the original name
     */
    resolveName(name: string): string
    {
        return this.importMappings.get(name) || name;
    }

    // /**
    //  * Declare an external symbol (from imports).
    //  */
    // declareExternalSymbol(exportedName: string, sourceModule: string, localName?: string): void
    // {
    //     const bindingName = localName ?? exportedName;
    //     // Mangle the external symbol name to avoid collisions
    //     const mangledName = this.mangleName(exportedName, sourceModule);

    //     // For now, assume all imported symbols are i32 functions with no params
    //     // In a real implementation, you'd need type metadata from the imported module
    //     this.module.declareExternal(mangledName, 'i32', [], sourceModule);

    //     // Register the mapping so local references use the mangled name
    //     this.registerImportMapping(bindingName, mangledName);

    //     // Also register in the variable scope so it can be referenced
    //     // Mark as external so semantic analysis knows it's pre-defined
    //     // Store the mangled name for code generation
    //     this.registerVariable({
    //         name: bindingName,
    //         type: { type: 'type-expression', kind: undefined as any, name: 'external_function', internalType: 'i32', equals: () => false, toString: () => 'external' },
    //         mutable: false,
    //         isExternal: true,
    //         ssa: mangledName  // Store the mangled name for code generation
    //     });
    // }

    /**
     * Save the current variable state.
     */
    saveVariableState(): Map<string, string>
    {
        return new Map(this.currentScope.variables.entries().map(([name, info]) => [String(name), (info as VariableInfo<LLVMIRType> & { ssa?: string }).ssa!]));
    }

    /**
     * Restore a previously saved variable state.
     */
    restoreVariableState(state: Map<string, string>): void
    {
        for (const [name, ssa] of state.entries())
        {
            this.setVariableSSA(name, ssa);
        }
    }

    /**
     * Register class field information for member access lookups
     */
    registerClassFields(className: string, fields: Array<{ name: string; type: LLVMIRType }>): void
    {
        const fieldMap = new Map<string, number>();
        fields.forEach((field, index) =>
        {
            fieldMap.set(field.name, index);
        });
        this.classFieldMap.set(className, fieldMap);
    }

    /**
     * Get the field index for a class member
     */
    getFieldIndex(className: LLVMIRStructType, fieldName: string): number
    {
        const normalizedName = String(className.name).replace(/^%?class\./, '').replace(/^%?/, '');
        const fieldMap = this.classFieldMap.get(normalizedName) ?? this.classFieldMap.get(className.name) ?? this.classFieldMap.get(`%class.${normalizedName}`);

        if (fieldMap?.has(fieldName))
        {
            return fieldMap.get(fieldName)!;
        }

        let index = 0;
        for (const [name] of className.fields)
        {
            if (name === fieldName)
                return index;
            index++;
        }

        return -1;
    }
}