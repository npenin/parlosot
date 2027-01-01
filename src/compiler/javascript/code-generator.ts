import type { ExpressionLite } from '../../parser/expressions/expression.js';
import type { Program, Statement } from '../../parser/statements/index.js';
import { PhaseHolder, type PipelineContext, type PipelineRunResult } from '../../pipeline/types.js';
import type { CodeGenerator } from '../../shared/CodeGenerator.js';
import type { ExtensionLoader } from '../../core/extension-loader/extension-loader.js';
import type { Located, LocatedASTNode } from '../../shared/extensions.js';
import { CompilationTarget, type CompilationOptions } from '../types.js';
import { JavaScriptContext, type JavaScriptOutputKind, type JavaScriptPosition } from './context.js';
import type { JavaScriptDeclarationPlugin, JavaScriptStatementPlugin } from './emit-plugin.js';
import { emitProgram } from './program.js';
import type { JavaScriptOutput, SourceCommentToken } from './source-map.js';
import { printedTypeName } from './type-printer.js';

/** Root of the emit phase for JavaScript: writes the program, and hands every other node to the plugin that prints it. */
export class JavaScriptCodeGenerator extends PhaseHolder<
    unknown,
    'emit',
    JavaScriptContext,
    LocatedASTNode,
    LocatedASTNode,
    any,
    any,
    ExpressionLite,
    JavaScriptCodeGenerator
> implements CodeGenerator<unknown, JavaScriptContext, any, JavaScriptCodeGenerator>
{
    constructor()
    {
        super('emit');
    }

    readonly phaseRoot = 'emit';
    readonly supportedTargets = [CompilationTarget.JavaScript];

    /** only the emit plugins: the registry of the loader also hands out the AST walkers, which have nothing to print */
    protected override firstTimeInitialize(loader: ExtensionLoader<unknown>): void
    {
        this.pluginRegistry.registerPlugins(loader.phasedRegistries.emit?.pluginList() as any);
    }

    createContext(previous: PipelineContext<any>, _loader: ExtensionLoader<unknown>, options: CompilationOptions<unknown>): JavaScriptContext
    {
        return new JavaScriptContext(options, previous.executedPhases);
    }

    can_emit(node: LocatedASTNode): node is Located & Program
    {
        return 'statementKind' in node && node.statementKind === 'program';
    }

    emit(node: LocatedASTNode, context: JavaScriptContext, _root: JavaScriptCodeGenerator, _previous?: ExpressionLite): PipelineRunResult<JavaScriptOutput>
    {
        if (!this.can_emit(node))
            return context.reportUnrecoverableError('JavaScript emission requires a program node', node.loc);
        const parseContext = context.executedPhases.parse as { sourceText?: string; tokens?: SourceCommentToken[] } | undefined;
        context.sourceText = parseContext?.sourceText;
        context.tokens = parseContext?.tokens ?? [];
        try
        {
            return context.pass(emitProgram(node, this, context));
        }
        catch (error)
        {
            if (error instanceof Error && error.message.startsWith('JavaScript emission does not support'))
                return context.reportUnrecoverableError(error.message, node.loc);
            throw error;
        }
    }

    /** the code of an expression; `bare`: it stands alone and needs no parentheses */
    expression(node: unknown, context: JavaScriptContext, bare = false): string
    {
        const printed = this.print(node as LocatedASTNode, context, 'code', 'expression', 0, bare);
        if (printed !== undefined)
            return printed;
        // a type written where a value is expected
        if (node && typeof node === 'object' && 'kind' in node && 'name' in node && typeof node.name === 'string')
            return printedTypeName(node);
        const kind = node && typeof node === 'object' && 'type' in node ? String(node.type) : typeof node;
        const details = node && typeof node === 'object'
            ? ` (${node.constructor?.name ?? 'Object'}: ${Object.keys(node).join(', ')})`
            : '';
        throw new Error(`JavaScript emission does not support expression ${kind}${details}`);
    }

    /** the code of a statement, indented `depth` levels */
    statement(node: Statement, context: JavaScriptContext, depth = 0): string
    {
        const printed = this.print(node, context, 'code', 'statement', depth, false);
        if (printed !== undefined)
            return printed;
        throw new Error(`JavaScript emission does not support statement '${node.statementKind ?? ('type' in node ? node.type : 'unknown')}'`);
    }

    /** the `.d.ts` declaration of a statement, empty when it declares nothing */
    declaration(node: Statement, context: JavaScriptContext): string
    {
        return this.print(node, context, 'declaration', 'statement', 0, false) ?? '';
    }

    statementPlugin(node: Statement, context: JavaScriptContext): JavaScriptStatementPlugin<any> | undefined
    {
        return this.within(context, 'code', 'statement', () => this.pluginFor(node, context)) as JavaScriptStatementPlugin<any> | undefined;
    }

    declarationPlugin(node: Statement, context: JavaScriptContext): JavaScriptDeclarationPlugin<any> | undefined
    {
        return this.within(context, 'declaration', 'statement', () => this.pluginFor(node, context)) as JavaScriptDeclarationPlugin<any> | undefined;
    }

    private pluginFor(node: LocatedASTNode, context: JavaScriptContext): unknown
    {
        if (!this.can_walk(node, context, this))
            return undefined;
        return this.pluginRegistry.walker(node, context, this).output;
    }

    /** `undefined` when no plugin prints this node */
    private print(node: LocatedASTNode, context: JavaScriptContext, outputKind: JavaScriptOutputKind, position: JavaScriptPosition, depth: number, bare: boolean): string | undefined
    {
        const outerDepth = context.depth;
        const outerBare = context.bare;
        context.depth = depth;
        context.bare = bare;
        try
        {
            return this.within(context, outputKind, position, () =>
            {
                if (!this.can_walk(node, context, this))
                    return undefined;
                const result = this.walk(node, context, this) as unknown as PipelineRunResult<string>;
                if (!result.success)
                    throw new Error(`JavaScript emission does not support this node: ${result.diagnostics.map(diagnostic => diagnostic.message).join(', ')}`);
                return result.output;
            });
        }
        finally
        {
            context.depth = outerDepth;
            context.bare = outerBare;
        }
    }

    private within<T>(context: JavaScriptContext, outputKind: JavaScriptOutputKind, position: JavaScriptPosition, action: () => T): T
    {
        const outerKind = context.outputKind;
        const outerPosition = context.position;
        context.outputKind = outputKind;
        context.position = position;
        try
        {
            return action();
        }
        finally
        {
            context.outputKind = outerKind;
            context.position = outerPosition;
        }
    }
}
