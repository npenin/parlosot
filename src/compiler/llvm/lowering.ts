import { ECMAScriptStringMarker } from '../plugins/ecmascript-base/string.operators.js';
import { ConstantExpression } from '../../parser/expressions/constant-expression.js';
import { ExpressionType } from '../../parser/expressions/expression-type.js';
import type { ExpressionLite } from '../../parser/expressions/expression.js';
import type { Program } from '../../parser/statements/index.js';
import type { LLVMIRType } from '../../llvm-adapter/llvm-ir-ast.js';
import type { Located, LocatedASTNode } from '../../shared/extensions.js';
import { addGeneratorClasses } from './generator-lowering.js';
import { DefaultPipelineContext } from '../../pipeline/context.js';
import { augmentResults } from '../../pipeline/runner.js';
import { extendWalker, PhaseHolder, type PhaseSupport, type PipelineContext, type PipelineRunResult } from '../../pipeline/types.js';
import type { ExtensionLoader } from '../../shared/extension-loader.js';
import type { CompilationOptions } from '../types.js';
import type { SourceSpan } from '../../parser/types.js';

export interface LLVMLoweringContext extends PipelineContext<'llvm-lower'>
{
    cStringFunctions: Set<string>;
}

type AstNode = LocatedASTNode & Record<string, unknown>;

type LoweringPlugin = PhaseSupport<
    'llvm-lower',
    LLVMLoweringContext,
    LocatedASTNode,
    LocatedASTNode,
    LocatedASTNode,
    LocatedASTNode,
    Located & ExpressionLite,
    LLVMLoweringAnalyzer
>;

function isAstNode(value: unknown): value is AstNode
{
    if (!value || typeof value !== 'object')
        return false;

    const node = value as Record<string, unknown>;
    return 'statementKind' in node || typeof node.type === 'string';
}

function transformChildren(
    node: AstNode,
    context: LLVMLoweringContext,
    root: LLVMLoweringAnalyzer,
    keysToSkip: ReadonlySet<string> = new Set()
): PipelineRunResult<LocatedASTNode>
{
    for (const [key, value] of Object.entries(node))
    {
        if (keysToSkip.has(key))
            continue;

        if (Array.isArray(value))
        {
            for (let index = 0; index < value.length; index++)
            {
                const child = value[index];
                if (!isAstNode(child))
                    continue;

                const result = root.walk(child, context, root);
                augmentResults(context, result);
                if (!result.success)
                    return result;
                if (result.output)
                    value[index] = result.output;
            }
        }
        else if (isAstNode(value))
        {
            const result = root.walk(value, context, root);
            augmentResults(context, result);
            if (!result.success)
                return result;
            if (result.output)
                node[key] = result.output;
        }
    }

    return context.pass(node);
}

function getCStandardLibraryFunctions(program: Program): Set<string>
{
    const functions = new Set<string>();
    for (const statement of program.statements)
    {
        if (statement.statementKind !== 'import-declaration')
            continue;

        const declaration = statement as typeof statement & {
            from?: string;
            imports?: { name: string; alias?: string }[];
        };
        if (declaration.from !== 'std:libc')
            continue;

        for (const imported of declaration.imports ?? [])
        {
            if (imported.name === 'puts')
                functions.add(imported.alias ?? imported.name);
        }
    }
    return functions;
}

export class LLVMLoweringAnalyzer
    extends PhaseHolder<LLVMIRType, 'llvm-lower', LLVMLoweringContext, LocatedASTNode, LocatedASTNode, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMLoweringAnalyzer>
{
    readonly phaseRoot = 'llvm-lower';

    constructor()
    {
        super('llvm-lower');
    }

    protected firstTimeInitialize(loader: ExtensionLoader<LLVMIRType>): void
    {
        super.firstTimeInitialize(loader);
        const phaseRegistry = loader.phasedRegistries['llvm-lower'];
        if (phaseRegistry)
        {
            const lowering: LoweringPlugin[] = [];
            const phasePlugins = phaseRegistry.pluginList();
            for (let pluginIndex = 0; pluginIndex < phasePlugins.length; pluginIndex++)
                if ('can_llvm-lower' in phasePlugins[pluginIndex]!)
                    lowering.push(phasePlugins[pluginIndex] as unknown as LoweringPlugin);
            this.pluginOverrideRegistry.registerPlugins(lowering);
        }
    }

    createContext(
        context: PipelineContext<any>,
        _loader: ExtensionLoader<LLVMIRType>,
        _options: CompilationOptions<LLVMIRType>
    ): LLVMLoweringContext
    {
        return Object.assign(new DefaultPipelineContext('llvm-lower', context.executedPhases), {
            cStringFunctions: new Set<string>()
        });
    }

    ['can_llvm-lower'](node: LocatedASTNode): node is LocatedASTNode & Program
    {
        return 'statementKind' in node && node.statementKind === 'program';
    }

    ['llvm-lower'](node: LocatedASTNode, context: LLVMLoweringContext, root: LLVMLoweringAnalyzer): PipelineRunResult<LocatedASTNode>
    {
        if (!('statementKind' in node) || node.statementKind !== 'program')
            return context.reportUnrecoverableError('LLVM lowering expects a program node');

        context.cStringFunctions = getCStandardLibraryFunctions(node as LocatedASTNode & Program);
        addGeneratorClasses(node as unknown as Record<string, any>);
        return this.walk(node, context, root);
    }
}

export class LLVMGenericLoweringWalker
    extends extendWalker<'llvm-lower', LLVMLoweringContext, LocatedASTNode, AstNode, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMLoweringAnalyzer>(
        'llvm-lower',
        (node): node is AstNode => isAstNode(node),
        (node, context, root) => transformChildren(node, context, root),
        { precedence: 0 }
    )
{
}

export class LLVMAsExpressionLoweringPlugin
    extends extendWalker<'llvm-lower', LLVMLoweringContext, LocatedASTNode, AstNode & { type: ExpressionType.BinaryExpression; operator: string; left: AstNode }, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMLoweringAnalyzer>(
        'llvm-lower',
        (node): node is AstNode & { type: ExpressionType.BinaryExpression; operator: string; left: AstNode } =>
        {
            if (!isAstNode(node))
                return false;
            return node.type === ExpressionType.BinaryExpression && node.operator === 'as' && isAstNode(node.left);
        },
        (node, context, root) => root.walk((node as AstNode & { left: AstNode }).left, context, root),
        { precedence: 2 }
    )
{
}

export class LLVMStdlibCStringLoweringPlugin
    extends extendWalker<'llvm-lower', LLVMLoweringContext, LocatedASTNode, AstNode & { type: ExpressionType.CallExpression }, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMLoweringAnalyzer>(
        'llvm-lower',
        (node): node is AstNode & { type: ExpressionType.CallExpression } =>
            isAstNode(node) && node.type === ExpressionType.CallExpression,
        (node, context, root) =>
        {
            const result = transformChildren(node, context, root, new Set(['method']));
            if (!result.success)
                return result;

            const call = node as AstNode & {
                source?: unknown;
                method?: { type?: unknown; value?: unknown; name?: unknown };
                arguments?: unknown[];
            };
            const methodName = call.method?.type === ExpressionType.ConstantExpression && typeof call.method.value === 'string'
                ? call.method.value
                : typeof call.method?.name === 'string' ? call.method.name : undefined;
            const firstArgument = call.arguments?.[0];
            if (!call.source
                && methodName
                && context.cStringFunctions.has(methodName)
                && firstArgument instanceof ConstantExpression
                && typeof firstArgument.value === 'string')
            {
                call.method = new ConstantExpression(methodName);
                const lowered = new ConstantExpression(firstArgument.value) as ConstantExpression<string> & { llvmCString: true };
                if (firstArgument.loc)
                    lowered.loc = firstArgument.loc;
                lowered.llvmCString = true;
                call.arguments![0] = lowered;
            }
            return context.pass(node);
        },
        { precedence: 1 }
    )
{
}

/**
 * The text of `node` when it is a string constant, or a `concat` of the string class (found by its marker) whose arguments all are such
 * (`"a" + "b" + "c"` is `concat(concat("a", "b"), "c")`), else `undefined`.
 */
function constantText(node: unknown): string | undefined
{
    if (!isAstNode(node))
        return undefined;
    if (node.type === ExpressionType.ConstantExpression)
        return typeof node.value === 'string' ? node.value : undefined;
    if (node.type !== ExpressionType.CallExpression)
        return undefined;
    const call = node as AstNode & {
        source?: { type?: unknown; value?: unknown };
        method?: { type?: unknown; value?: unknown };
        arguments?: unknown[];
    };
    if (call.source?.type !== ExpressionType.ConstantExpression || call.source.value !== ECMAScriptStringMarker
        || call.method?.type !== ExpressionType.ConstantExpression || call.method.value !== 'concat' || !call.arguments?.length)
        return undefined;
    let text = '';
    for (const argument of call.arguments)
    {
        const part = constantText(argument);
        if (part === undefined)
            return undefined;
        text += part;
    }
    return text;
}

export class LLVMStringConcatLoweringPlugin
    extends extendWalker<'llvm-lower', LLVMLoweringContext, LocatedASTNode, AstNode & { type: ExpressionType.CallExpression }, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMLoweringAnalyzer>(
        'llvm-lower',
        (node): node is AstNode & { type: ExpressionType.CallExpression } =>
        {
            return isAstNode(node) && node.type === ExpressionType.CallExpression && constantText(node) !== undefined;
        },
        (node, context, root) =>
        {
            const lowered = new ConstantExpression(constantText(node)!);
            const loc = node.loc as SourceSpan | undefined;
            if (loc)
                lowered.loc = loc;
            return context.pass(lowered);
        },
        { precedence: 3 }
    )
{
}
