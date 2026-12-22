import { sequenceOf } from './sequence.js';
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from "../../pipeline/types.js";
import { augmentResults } from "../../pipeline/runner.js";
import type { Located, MaybeLocated } from "../../shared/extensions.js";
import { CachedParserPlugin, type ParserPlugin, type ParserWalkerPlugin } from "../../shared/parser-plugin.js";
import { BinaryExpression } from "../expressions/binary-expression.js";
import { ConstantExpression } from "../expressions/constant-expression.js";
import type { ExpressionLite } from "../expressions/index.js";
import { asStatement, ParseContext, type Parser, type StringCursor } from "../parser.js";
import type { BlockStatement, Statement } from "../statements/index.js";
import type { SourceSpan } from "../types.js";
import { decodeStringEscapes, escapeRegex } from "./_uncategorized.js";
import type { Token } from "./token.js";

export abstract class BlockStatementPlugin<TType> implements ParserWalkerPlugin<Located & BlockStatement, TType>
{
    constructor(private readonly startToken: Token, private readonly endToken: Token) 
    {
    }

    initializeParser(parser: Parser<TType>): void
    {
        this.startToken.registerKeyword(parser);
        this.endToken.registerKeyword(parser);
        parser.registerDelimiterPair(this.startToken.value, this.endToken.value, 'delimiter', false);
    }

    can_parse(source: StringCursor, context: ParseContext): boolean
    {
        return context.currentMode === 'statements' && this.startToken.can_parse(source);
    }

    can_walk(node: ExpressionLite | Statement): node is Located & BlockStatement
    {
        return 'statementKind' in node && node.statementKind === 'block';
    }

    walk(statement: BlockStatement, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult
    {
        for (const child of statement.statements)
            augmentResults(context, composer.walk(child, context, composer));
        return context;
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TType>)
    {
        if (!this.startToken.parse(source))
            return context.reportUnrecoverableError(`Expected '${this.startToken.value}'`, source.getPosition());

        const start = source.getPosition();
        source.skipWhitespaceAndComments(context.tokens);

        const block: (Statement)[] = [];
        while (!source.eof && !this.endToken.parse(source))
        {
            source.skipWhitespaceAndComments(context.tokens);
            const statementResult = parser.parseStatement(source, context, 1);
            if (!statementResult.success || !statementResult.output)
                return statementResult;
            if (statementResult.output.statementKind === 'block' && 'variableDeclarationGroup' in statementResult.output && statementResult.output.variableDeclarationGroup)
                block.push(...(statementResult.output as BlockStatement).statements);
            else
                block.push(statementResult.output);
            parser.tryReadEndOfStatement(source);
            source.skipWhitespaceAndComments(context.tokens);
        }

        const statement: Located & (BlockStatement) = { statements: block, statementKind: 'block', loc: { start: start, end: source.getPosition() } };
        return context.pass(statement);
    }
}

export abstract class BlockExpressionPlugin<T extends object = Located & ExpressionLite, TNative = string, TPrevious extends MaybeLocated = MaybeLocated> extends CachedParserPlugin<{ loc: SourceSpan, node: PipelineRunResult<T> }, T, TNative> implements ParserPlugin<Located & T, TNative>
{
    private readonly escapeChar?: string | undefined;
    private readonly rawEscapeChar?: string | undefined;

    constructor(protected readonly startToken: Token, protected readonly endToken: Token, protected readonly mode: { contextMode: string, readMode: 'string' | 'templated-string' | 'expressions' }, escapeChar?: string) 
    {
        super();
        if (escapeChar !== undefined)
        {
            this.escapeChar = escapeRegex(escapeChar);
            this.rawEscapeChar = escapeChar;
        }
    }

    /** Decodes escape sequences in a string literal's raw text (no-op without an escape character). */
    protected decode(raw: string): string
    {
        return this.rawEscapeChar ? decodeStringEscapes(raw, this.rawEscapeChar) : raw;
    }

    initializeParser(parser: Parser<TNative>): void
    {
        this.startToken.registerKeyword(parser);
        this.endToken.registerKeyword(parser);
        parser.registerDelimiterPair(this.startToken.value, this.endToken.value, this.mode.readMode === 'string' || this.mode.readMode === 'templated-string' ? 'string' : 'delimiter', this.mode.readMode === 'string' || this.mode.readMode === 'templated-string');
        // if (this.mode.readMode === 'string')
        // {
        //     const escape = this.rawEscapeChar ? `${escapeRegex(this.rawEscapeChar)}[\\s\\S]` : '';
        //     const content = escape ? `(?:${escape}|(?!${escapeRegex(this.endToken.value)})[\\s\\S])*` : `(?:(?!${escapeRegex(this.endToken.value)})[\\s\\S])*`;
        //     parser.registerLexicalMode(new RegExp(`${escapeRegex(this.startToken.value)}${content}${escapeRegex(this.endToken.value)}`));
        // }
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: TPrevious | undefined): boolean
    {
        return context.currentMode === this.mode.contextMode && this.startToken.can_parse(source);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: TPrevious | undefined): ReturnType<ParserPlugin<Located & T, TNative>['parse']>
    {
        if (!this.startToken.parse(source))
            return context.reportUnrecoverableError(`Expected '${this.startToken.value}'`, source.getPosition());


        let result: Located & (T);
        switch (this.mode.readMode)
        {
            case 'string':
                {
                    const start = source.getPosition();
                    const contents = source.exec(new RegExp(`((?:[^${this.escapeChar ?? ''}${escapeRegex(this.endToken.value)}]|(?:${this.escapeChar ?? ''}[\\s\\S]))*)${escapeRegex(this.endToken.value)}`, 'gm'));
                    if (contents === null)
                        return context.reportUnrecoverableError(`Expected '${this.endToken.value}'`, source.getPosition());

                    result = Object.assign(new ConstantExpression(this.decode(contents[1]!)) as unknown as T, { loc: { start, end: source.getPosition() } });
                    context.tokens.push({ start: start.offset - this.startToken.value.length, end: source.offset, type: 'string' })
                    break;
                }
            case 'templated-string':
                {
                    const start = source.getPosition();
                    const expressions: ExpressionLite[] = [];
                    let literal = '';
                    let literalStart = start;
                    while (!source.eof && !this.endToken.can_parse(source))
                    {
                        if (this.rawEscapeChar && source.read(this.rawEscapeChar))
                        {
                            if (source.eof)
                                return context.reportUnrecoverableError(`Expected '${this.endToken.value}'`, source.getPosition());
                            literal += this.rawEscapeChar + source.char;
                            source.offset++;
                            continue;
                        }

                        if (source.read('${'))
                        {
                            // a template starting with `${x}` is a string whatever `x` is (`${a}${b}` must not add two numbers)
                            if (!literal && expressions.length === 0)
                                expressions.push(Object.assign(new ConstantExpression(''), { loc: { start: literalStart, end: literalStart } }));
                            if (literal)
                            {
                                expressions.push(Object.assign(new ConstantExpression(this.decode(literal)), { loc: { start: literalStart, end: source.getPosition() } }));
                                literal = '';
                            }

                            const parsed = parser.parseExpression(source, context);
                            if (!parsed.success || !parsed.output)
                                return parsed as unknown as ReturnType<ParserPlugin<Located & T, TNative>['parse']>;

                            expressions.push(parsed.output);
                            if (!source.read('}'))
                                return context.reportUnrecoverableError("Expected '}'", source.getPosition());
                            literalStart = source.getPosition();
                            continue;
                        }

                        literal += source.char;
                        source.offset++;
                    }

                    if (!this.endToken.parse(source))
                        return context.reportUnrecoverableError(`Expected '${this.endToken.value}'`, source.getPosition());
                    if (literal || expressions.length === 0)
                        expressions.push(Object.assign(new ConstantExpression(this.decode(literal)), { loc: { start: literalStart, end: source.getPosition() } }));

                    let expression = expressions[0]!;
                    // (`isTemplate`: a part is turned into text, which `+` does not ask of an operand)
                    for (const part of expressions.slice(1))
                        expression = Object.assign(new BinaryExpression(expression, '+', part), { isTemplate: true, loc: { start: expression.loc?.start ?? start, end: part.loc?.end ?? source.getPosition() } });

                    result = Object.assign(expression as unknown as T, { loc: { start, end: source.getPosition() } });
                    context.tokens.push({ start: start.offset, end: source.offset, type: 'string' })

                    break;
                }
            case 'expressions':
                {
                    source.skipWhitespaceAndComments(context.tokens);
                    const parsed = parser.parseWithPostfix(source, context, 1);
                    if (!parsed.success || !parsed.output)
                        return parsed as unknown as ReturnType<ParserPlugin<Located & T, TNative>['parse']>;

                    result = parsed.output as Located & (T);
                    // `(a, b)`: the comma operator
                    if (this.startToken.value === '(' && this.mode.contextMode === 'expressions')
                    {
                        const sequence: (Located & ExpressionLite)[] = [parsed.output as Located & ExpressionLite];
                        while (true)
                        {
                            source.skipWhitespaceAndComments(context.tokens);
                            if (!source.read(','))
                                break;
                            source.skipWhitespaceAndComments(context.tokens);
                            const next = parser.parseWithPostfix(source, context, 1);
                            if (!next.success || !next.output)
                                return next as unknown as ReturnType<ParserPlugin<Located & T, TNative>['parse']>;
                            sequence.push(next.output as Located & ExpressionLite);
                        }
                        if (sequence.length > 1)
                            result = sequenceOf(sequence) as unknown as Located & T;
                    }
                    source.skipWhitespaceAndComments(context.tokens);

                    if (!this.endToken.parse(source))
                        return context.reportUnrecoverableError(`Expected '${this.endToken.value}'`, source.getPosition());
                    break;
                }
        }

        return context.pass(result);
    }
}

