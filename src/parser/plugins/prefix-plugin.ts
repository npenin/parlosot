import { parseUnary, type UnaryParseHook } from './parse-hooks.js';
import type { InfixOperator, Operator, ParamDescriptor, PrefixOperator, Type } from "../../compiler/semantic/plugins/type-inference/_types.js";
import type { LLVMIRType } from "../../llvm-adapter/llvm-ir-ast.js";
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from "../../pipeline/types.js";
import type { Located } from "../../shared/extensions.js";
import type { MatchingOperator, OperatorRegistry } from "../../shared/operator-registry.js";
import type { ParserPlugin, PostfixPlugin } from "../../shared/parser-plugin.js";
import type { PluginType } from "../../shared/plugin.js";
import type { ExpressionLite } from "../expressions/expression.js";
import { UnaryExpression } from "../expressions/index.js";
import { ExpressionType } from "../expressions/expression-type.js";
import { Token } from "../helpers/token.js";
import { asExpression, ParseContext, type Parser, type StringCursor } from "../parser.js";
import type { Statement } from "../statements/index.js";
import { commaToken } from '../helpers/punctuation.js';
import { restDelimiters } from './rest-parameters.js';
import type { TokenType } from "../../shared/token-type.js";

/**
 * Abstract class for infix (binary) operators with Pratt parsing support.
 * ONE instance handles every infix symbol via the registry — precedence is
 * looked up per matched operator, not fixed on the plugin. That's why this
 * now implements PostfixPlugin (isPostfixPlugin marker + a can_parse that
 * takes minPrecedence) instead of a plain ParserPlugin with no precedence
 * awareness at all: findPostfixPlugin needs SOME way to recognize this as
 * Pratt-precedence-participating and to gate it correctly, and since there's
 * no single fixed precedence to expose statically, the gating has to happen
 * inside can_parse, once the actual matched operator(s) are known.
 */
export class PrefixPlugin<TExpression extends Located & ExpressionLite = Located & UnaryExpression, TType = string>
    implements PostfixPlugin<Located & TExpression, TType>
{
    readonly isPostfix = false;

    private operators?: OperatorRegistry<TType> | undefined;

    initializeParser(parser: Parser<TType>): void
    {
        this.operators = parser.options.operators!;
    }

    can_walk(node: ExpressionLite | Statement): node is UnaryExpression
    {
        return 'type' in node && node.type === ExpressionType.UnaryExpression;
    }

    walk(expression: UnaryExpression, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult<any>
    {
        return composer.walk(expression.operand, context, composer);
    }

    /** The mode whose prefix operators apply here, or `undefined` when none do. A subclass can have its own set. */
    protected operatorMode(context: ParseContext, _parser: Parser<TType>): string | undefined
    {
        return context.currentMode;
    }

    clearCache(): void
    {
        this.cachedOperators = undefined;
    }

    private cachedOperators: { offset: number, result: MatchingOperator<TType, PrefixOperator<TType, ExpressionLite>>[] | undefined } | undefined;

    getMatches()
    {
        return this.cachedOperators!.result!;
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TType>, previous: Located & ExpressionLite | undefined, minPrecedence: number | undefined): boolean
    {
        if (previous) return false; // prefix operator must not have a left operand

        const mode = this.operatorMode(context, parser);
        if (mode === undefined)
            return false;
        const allMatches = this.operators?.can_parse<PrefixOperator<TType, ExpressionLite>>(source, mode);
        if (allMatches?.length == 0)
            return false;

        if (this.cachedOperators?.offset === source.offset)
            return (this.cachedOperators.result?.length ?? 0) > 0;
        // Precedence gate, relocated here from findPostfixPlugin's old
        // external `plugin.leftBindingPower > minPrecedence` check. Same
        // comparison (`>`), preserving existing associativity behavior —
        // just evaluated per matched operator GROUP instead of against one
        // static value, since different symbols matched by this same
        // plugin instance can have entirely different precedence.
        const eligible = allMatches?.filter(group => group.operators.some(op => op.type == 'prefix' && op.precedence > (minPrecedence ?? 0)));

        this.cachedOperators = { offset: source.offset, result: eligible?.map(match => ({ ...match, operators: match.operators.filter(op => op.type === 'prefix') })) };

        return (this.cachedOperators.result?.length ?? 0) > 0;
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TType>, previous?: Located & (ExpressionLite) | undefined, minPrecedence: number | undefined = 0)
    {
        if (!this.cachedOperators)
            return context.reportUnrecoverableError('Cannot proceed further without a proper cache for infix operator parsing');
        if (this.cachedOperators.offset !== source.offset)
            return context.reportUnrecoverableError('Cannot proceed further. The cached offset is different from the current offset');

        source.skipWhitespaceAndComments(context.tokens);
        const start = source.getPosition();
        let matchingOperator: MatchingOperator<TType, PrefixOperator<TType, ExpressionLite>>;
        for (const operator of this.cachedOperators.result!)
        {
            if (operator.token.parse(source, operator.follow))
            {
                context.tokens.push({ start: start.offset, end: source.offset, type: operator.operators[0]!.tokenType as keyof typeof TokenType })
                matchingOperator = operator;
                break;
            }
        }
        if (start.offset == source.offset)
            return context.reportUnrecoverableError('Cannot proceed further. No operator could parse the symbol ' + source.char);

        source.skipWhitespaceAndComments(context.tokens);


        let associativity = matchingOperator!.operators.find(op => op.type === 'prefix')!.associativity;
        if (matchingOperator!.operators.some(o => o.type === 'prefix' && o.associativity !== associativity))
            return context.reportUnrecoverableError('Mixed operator associativity for same symbol');

        let precedence = matchingOperator!.operators.find(op => op.type === 'prefix')!.precedence;
        if (matchingOperator!.operators.some(o => o.type === 'prefix' && o.precedence !== precedence))
            return context.reportUnrecoverableError('Mixed operator precedence for same symbol');

        // can_parse uses a strict precedence comparison, so right-associative prefix
        // operators need to allow an operator at the same precedence in their operand.
        const rightBindingPower = associativity === 'right'
            ? precedence - 1
            : precedence;

        const rightMode = matchingOperator!.operators.reduce((previous, current, i) => { const mode = (current as unknown as { parameters: ParamDescriptor<any>[] }).parameters[0]!.parsingMode; return i === 0 || previous === mode ? mode : undefined; }, undefined as string | undefined);

        if (rightMode)
            context.enterMode(rightMode);
        // Call parseExpression for Pratt parsing with precedence
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const operand = parser.parseWithPostfix<ExpressionLite>(source, context, rightBindingPower);

        if (rightMode)
            context.exitMode(rightMode);

        if (!operand.success || !operand.output)
            return context.reportUnrecoverableError(`Expected expression after ${matchingOperator!.token.value}`, source.getPosition());

        const operator = matchingOperator!.operators.length === 1 ? matchingOperator!.operators[0] : undefined;
        const operands = [operand.output];

        // const restCount = operator?.parameters.filter(param => param.rest).length ?? 0;
        // const delimiters = operator ? restDelimiters(operator.operator, restCount) : undefined;
        if (operator?.parse)
        {
            // while (!delimiters.ends[0]!.can_parse(source) && commaToken.parse(source))
            // {
            //     source.skipWhitespaceAndComments(context.tokens);

            //     const rest = parser.parseWithPostfix<ExpressionLite>(source, context, rightBindingPower);
            //     if (!rest.success || !rest.output)
            //         return context.reportUnrecoverableError(`Expected expression after ','`, source.getPosition());

            //     operands.push(rest.output);
            //     source.skipWhitespaceAndComments(context.tokens);
            // }

            return context.pass(parseUnary(operator as unknown as UnaryParseHook, context, operands[0]) as any);
        }

        const result = Object.assign(
            new UnaryExpression(operand.output, matchingOperator!.token.value) as unknown as TExpression,
            { loc: { start, end: source.getPosition() }, overloads: matchingOperator!.operators });

        if (context.currentMode === 'statements')
        {
            parser.tryReadEndOfStatement(source);
            return context.pass({
                statementKind: 'expression',
                expression: result,
                loc: result.loc
            });
        }

        return context.pass(result);
    }
}