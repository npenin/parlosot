import { parseBinary, type BinaryParseHook } from './parse-hooks.js';
import { stringType, type ParamDescriptor, type InfixOperator, type Operator, type Type, type TypeReference } from "../../compiler/semantic/plugins/type-inference/_types.js";
import { formatType } from "../../compiler/semantic/plugins/type-inference/_type-match.js";
import type { LLVMIRType } from "../../llvm-adapter/llvm-ir-ast.js";
import { augmentResults } from "../../pipeline/index.js";
import type { PipelineRunResult } from "../../pipeline/types.js";
import type { NoPhaseSupport, PipelineContext } from "../../pipeline/types.js";
import type { Located } from "../../shared/extensions.js";
import type { MatchingOperator, OperatorRegistry } from "../../shared/operator-registry.js";
import { CachedParserPlugin, type ParserPlugin, type PostfixPlugin } from "../../shared/parser-plugin.js";
import type { PluginType } from "../../shared/plugin.js";
import { BinaryExpression } from "../expressions/binary-expression.js";
import { ExpressionType } from "../expressions/expression-type.js";
import type { ExpressionLite } from "../expressions/expression.js";
import { ParameterExpression } from "../expressions/index.js";
import { Token } from "../helpers/token.js";
import { asExpression, ParseContext, type Parser, type StringCursor } from "../parser.js";
import type { Statement } from "../statements/index.js";
import type { SourceSpan } from "../types.js";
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
export class InfixPlugin<TExpression extends ExpressionLite = BinaryExpression, TNative = string>
    extends CachedParserPlugin<MatchingOperator<TNative, InfixOperator<TNative, ExpressionLite>>[], TExpression, TNative>
    implements PostfixPlugin<Located & TExpression, TNative>
{
    readonly isPostfix = true;

    private operators?: OperatorRegistry<TNative> | undefined;

    initializeParser(parser: Parser<TNative>): void
    {
        this.operators = parser.options.operators!;
    }

    can_walk(node: ExpressionLite | Statement): node is BinaryExpression<ExpressionLite>
    {
        return 'type' in node && node.type === ExpressionType.BinaryExpression;
    }

    walk(expression: BinaryExpression<ExpressionLite>, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult<any>
    {
        augmentResults(context, composer.walk(expression.left, context, composer));
        // the right operand of `as` / `instanceof` / `satisfies` is a type, not code
        const right = expression.right as unknown as { kind?: unknown; type?: unknown };
        if (typeof right.kind === 'string' && !('type' in right))
            return context;
        return augmentResults(context, composer.walk(expression.right, context, composer));
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous: ExpressionLite | undefined, minPrecedence?: number | undefined): boolean
    {
        if (!previous) return false; // Binary operator must have a left operand
        // if (context.currentMode !== 'expressions') return false;

        // a cached lookup was filtered with the precedence of ITS caller: a later one (the right operand of a tighter operator) may not reuse it
        // (`a === b || c` would otherwise hand `b || c` to `===`)

        const view = source.freeze();
        view.skipWhitespaceAndComments(context.tokens);

        const allMatches = this.operators?.can_parse<InfixOperator<TNative, ExpressionLite>>(view, context.currentMode);

        if (!allMatches?.length)
            return false;
        // Precedence gate, relocated here from findPostfixPlugin's old
        // external `plugin.leftBindingPower > minPrecedence` check. Same
        // comparison (`>`), preserving existing associativity behavior —
        // just evaluated per matched operator GROUP instead of against one
        // static value, since different symbols matched by this same
        // plugin instance can have entirely different precedence.
        // const eligible = allMatches.filter(group => group.operators.some(op => op.type === 'infix') && group.operators[0]!.precedence >= (minPrecedence ?? 0));

        // the longest symbol is the one that is written: when `||` binds too loosely to apply here, its first `|` is not an operator either
        // (a language may give `|` a higher precedence than the comparisons, and so than `||`)
        const written = allMatches.find(match => match.operators.some(op => op.type === 'infix'))?.token.value;
        const result = allMatches.filter(match => match.token.value === written)
            .map(match => ({ ...match, operators: match.operators.filter(op => op.type === 'infix' && op.precedence > (minPrecedence ?? 0)) }))
            .filter(match => match.operators.length);

        if (result.length)
        {
            this.addToCache(context.sourceFileName, source.offset, context.currentMode, result);

            return true;
        }
        return false;
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: (ExpressionLite) | undefined, minPrecedence: number = 0)
    {
        // if (this.cachedOperators.offset !== source.offset)
        //     return context.reportUnrecoverableError('Cannot proceed further. The cached offset is different from the current offset');
        const cachedOperators = this.getMatches(context.sourceFileName, source.offset, context.currentMode)
        if (!cachedOperators)
            return context.reportUnrecoverableError('Cannot proceed further without a proper cache for infix operator parsing');

        source.skipWhitespaceAndComments(context.tokens);
        const start = source.getPosition();
        let matchingOperator: MatchingOperator<TNative, InfixOperator<TNative, ExpressionLite>> | undefined;
        for (const operator of cachedOperators)
        {
            if (operator.token.parse(source, operator.follow))
            {
                matchingOperator = operator;
                break;
            }
        }
        if (start.offset == source.offset)
            return context.reportUnrecoverableError('Cannot proceed further. No operator could parse the symbol ' + source.char);

        const operatorEnd = source.offset;
        source.skipWhitespaceAndComments(context.tokens);


        let associativity = matchingOperator!.operators[0]!.associativity;
        if (matchingOperator!.operators.some(o => o.type === 'infix' && o.associativity !== associativity))
            return context.reportUnrecoverableError('Mixed operator associativity for same symbol');

        let precedence = matchingOperator!.operators[0]!.precedence;
        if (matchingOperator!.operators.some(o => o.type === 'infix' && o.precedence !== precedence))
            return context.reportUnrecoverableError('Mixed operator precedence for same symbol');

        let tokenType = matchingOperator!.operators[0]!.tokenType;
        if (matchingOperator!.operators.some(o => o.type === 'infix' && o.tokenType !== tokenType))
            return context.reportUnrecoverableError('Mixed operator tokenType for same symbol');

        context.tokens.push({ start: start.offset, end: source.offset, type: tokenType as keyof typeof TokenType })

        const rightParameterOf = (o: unknown): ParamDescriptor<any> => (o as { parameters: ParamDescriptor<any>[] }).parameters[1]!;
        let rightTokenType = rightParameterOf(matchingOperator!.operators[0]!).tokenType;
        if (matchingOperator!.operators.some(o => o.type === 'infix' && rightParameterOf(o).tokenType !== rightTokenType))
            return context.reportUnrecoverableError('Mixed operator tokenType for same symbol');

        // can_parse uses a strict precedence comparison: left-associative operators
        // exclude equal precedence on the RHS, while right-associative operators include it.
        const rightBindingPower = associativity === 'right'
            ? precedence - 1
            : precedence;

        // Call parseExpression for Pratt parsing with precedence
        // eslint-disable-next-line @typescript-eslint/no-explicit-any

        const rightMode = matchingOperator!.operators.reduce((previous, current, i) => { const mode = rightParameterOf(current).parsingMode; return i === 0 || previous === mode ? mode : undefined; }, undefined as string | undefined);

        let rightStart = source.offset;
        if (rightMode)
            context.enterMode(rightMode);

        // A type operand (`x as A & B<C>`) owns its own operators (`&`, `|`, ...), which bind looser than the
        // expression operator in front of it, so it must be parsed in full.
        const rightPower = rightMode === 'type' ? 0 : rightBindingPower;

        if (previous === undefined)
            return context.reportUnrecoverableError("Left expression is required for binary operator", source.getPosition());

        // `a?.delete(k)`: after `?.` a name is a name, even a keyword (as after a plain `.`); `a?.[i]` and `a?.(x)` are parsed as expressions
        const nameStart = source.getPosition();
        const optionalName = matchingOperator!.operators[0]!.operator === '?.' && /[A-Za-z_$]/.test(source.char ?? '') ? parser.readIdentifier(source) : undefined;
        const right = optionalName
            ? context.pass(Object.assign(new ParameterExpression(optionalName), { loc: { start: nameStart, end: source.getPosition() } }) as unknown as ExpressionLite)
            : parser.parseWithPostfix<ExpressionLite>(source, context, rightPower);
        augmentResults(context, right);
        if (rightTokenType)
            context.tokens.push({ start: rightStart, end: source.offset, type: rightTokenType as keyof typeof TokenType });

        if (rightMode)
            context.exitMode(rightMode);
        if (!right.success || !right.output)
            return context;


        const operator = matchingOperator?.operators.length === 1 ? matchingOperator.operators[0] : undefined;
        if (operator && (operator as unknown as { parameters: ParamDescriptor<any>[] }).parameters[0]?.parsingMode !== context.currentMode && (previous as unknown as Type<TNative>).kind === 'typeRef')
            previous = Object.assign(new ParameterExpression((previous as any as TypeReference<TNative>).name), { loc: previous.loc as SourceSpan });

        const operands = [previous, right.output];

        const restCount = operator?.parameters.filter(param => param.rest).length ?? 0;
        const delimiters = operator ? restDelimiters(operator.operator, restCount) : undefined;
        if (operator?.parse && delimiters)
        {
            while (!delimiters.ends[0]!.can_parse(source) && commaToken.parse(source))
            {
                source.skipWhitespaceAndComments(context.tokens);

                const rest = parser.parseWithPostfix<ExpressionLite>(source, context, rightBindingPower);
                augmentResults(context, rest);
                if (!rest.success || !rest.output)
                    return context.reportUnrecoverableError(`Expected expression after ','`, source.getPosition());

                operands.push(rest.output);
                source.skipWhitespaceAndComments(context.tokens);
            }
            return context.pass(operator.parse(context, ...operands as any));
        }

        // `a?.b` builds an optional member expression
        if (operator?.parse && operator.operator === '?.')
            return context.pass(Object.assign(parseBinary(operator as unknown as BinaryParseHook, context, operands[0], operands[1]) as object, { loc: { start, end: source.getPosition() } }) as unknown as TExpression);

        // Infix operators with a `parse` hook and plain operands: type operators (`A | B`, `A & B`) build a type
        const typeOperator = matchingOperator!.operators.find(candidate => candidate.type === 'infix' && candidate.parse
            && candidate.parsingModes.every(mode => mode.startsWith('type')));
        if (typeOperator?.parse && right.output && context.currentMode.startsWith('type'))
            try
            {
                return context.pass(Object.assign(parseBinary(typeOperator as unknown as BinaryParseHook, context, operands[0], operands[1]) as object, { loc: { start, end: source.getPosition() } }) as unknown as TExpression);
            }
            catch (error)
            {
                // a malformed type expression is a diagnostic at its position, not a crash
                return context.reportRecoverableError((error as Error).message, source.getPosition());
            }

        return context.pass(Object.assign(
            new BinaryExpression<ExpressionLite>(previous, matchingOperator!.token.value, right.output) as unknown as TExpression,
            { loc: { start, end: source.getPosition() }, overloads: matchingOperator?.operators }));
    }

    describeMatch(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: (ExpressionLite) | undefined, minPrecedence?: number): string
    {
        const cached = this.getMatches(context.sourceFileName, source.offset, context.currentMode);
        const view = source.freeze();
        view.skipWhitespaceAndComments(context.tokens);
        const live = this.operators?.can_parse<InfixOperator<TNative, ExpressionLite>>(view, context.currentMode) ?? [];
        const matches = cached ?? live;
        if (!matches.length)
            return `no infix operator matches '${source.char}' in mode '${context.currentMode}' at offset ${source.offset}`;

        const origin = cached
            ? `from cache for '${context.sourceFileName}' at offset ${source.offset} in mode '${context.currentMode}' (cached during an earlier lookup with a possibly different minPrecedence)`
            : `live operator lookup in mode '${context.currentMode}'`;
        const claims = matches.filter(match => match.operators.length).map(match =>
        {
            const first = match.operators[0]!;
            const details = first as { precedence?: unknown; associativity?: unknown; parsingModes: string[] };
            const minimum = minPrecedence !== undefined ? `, minPrecedence ${minPrecedence}` : '';
            return `'${match.token.value}' with ${match.operators.length} overload(s) e.g. ${formatType(first)} (precedence ${String(details.precedence)}, ${String(details.associativity)}-associative, modes [${details.parsingModes.join(', ')}]${minimum})`;
        }).join('; ') || '<cached groups are all empty>';
        return `${origin}: ${claims}`;
    }
}