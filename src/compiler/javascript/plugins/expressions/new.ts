import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import { NewExpression } from '../../../../parser/expressions/new-expression.js';
import { ParameterExpression } from '../../../../parser/expressions/parameter-expression.js';
import { SpreadExpression } from '../../../../parser/expressions/spread-expression.js';
import { JavaScriptExpressionPlugin } from '../../emit-plugin.js';
import { block, hasExpressionType, isIdentifierName, parameters, sourceStringLiteral } from '../../syntax.js';
import type { FunctionDeclaration } from '../../../../parser/statements/index.js';
import type { LocatedASTNode } from '../../../../shared/extensions.js';
import type { PipelineRunResult } from '../../../../pipeline/types.js';
import type { JavaScriptContext } from '../../context.js';
import type { JavaScriptCodeGenerator } from '../../code-generator.js';

/** array and object literals */
export class LiteralExpressionPlugin extends JavaScriptExpressionPlugin<NewExpression<unknown>>
{
    matches(node: LocatedASTNode): node is NewExpression<unknown>
    {
        return node instanceof NewExpression || hasExpressionType(node, ExpressionType.NewExpression);
    }

    emit(node: NewExpression<unknown>, context: JavaScriptContext, root: JavaScriptCodeGenerator): PipelineRunResult<string>
    {
        const { sourceText, tokens: commentTokens } = context;
        const literal = node;
        if (literal.newType === '[')
            return context.pass(`[${literal.init.map(item => root.expression(item.source, context)).join(', ')}]`);
        return context.pass(`{${literal.init.map(item =>
        {
            if (item.source instanceof SpreadExpression || hasExpressionType(item.source, 'spread'))
                return root.expression(item.source, context);
            const computed = (item as { computed?: boolean }).computed;
            const parameterName = !computed && (item.member instanceof ParameterExpression || hasExpressionType(item.member, ExpressionType.ParameterExpression))
                ? (item.member as ParameterExpression<unknown>).name
                : undefined;
            const key = parameterName !== undefined
                ? isIdentifierName(parameterName) ? parameterName : JSON.stringify(parameterName)
                : !computed && item.member && typeof item.member === 'object' && 'value' in item.member && typeof item.member.value === 'string'
                    ? sourceStringLiteral(item.member.value, item.member, sourceText, commentTokens)
                    : `[${root.expression(item.member, context)}]`;
            const accessor = (item as { accessor?: 'get' | 'set' }).accessor;
            if (accessor)
            {
                const fn = item.source as unknown as FunctionDeclaration<unknown>;
                // (without the `this` parameter the parser added)
                return `${accessor} ${key}(${parameters(fn.parameters.slice(1), root, context)}) ${block(fn.body!, root, context)}`;
            }
            return `${key}: ${root.expression(item.source, context)}`;
        }).join(', ')}}`);
    }
}
