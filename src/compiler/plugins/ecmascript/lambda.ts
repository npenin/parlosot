/**
 * Function Declaration Plugin
 * Parses: fn name(params) -> Type { ... }
 */


import { asExpression, asFailure, asStatement, ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';
import type { PipelineRunResult } from '../../../pipeline/types.js';
import { Token } from '../../../parser/helpers/token.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { BlockStatement, ExpressionStatement, FunctionDeclaration, FunctionSignature, IfStatement, ParameterDeclaration } from '../../../parser/statements/index.js';
import type { Located } from '../../../shared/extensions.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import { ExpressionType, ParameterExpression } from '../../../parser/expressions/index.js';
import { BuiltInTypes, type Type } from '../../semantic/plugins/type-inference/_types.js';
import type { AssignmentExpression } from '../../../parser/expressions/assignment-expression.js';
import { FunctionDeclarationPlugin, prependParameterDestructuring } from '../statements/function-declaration.js';
import { augmentResults } from '../../../pipeline/index.js';
import { CachedParserPlugin } from '../../../shared/parser-plugin.js';

export const lambdaToken = new Token('=>');

export class LambdaPlugin<TNative> extends CachedParserPlugin<Located & { isAsync: boolean, returnType: Type<TNative> | undefined, parameters: PipelineRunResult<ParameterDeclaration<TNative>[]> }, FunctionDeclaration<TNative>, TNative>
{

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite): boolean
    {
        if (context.currentMode !== 'expressions')
            return false;

        const cache = this.getMatches(source.source, source.offset, context.currentMode);

        if (cache)
            return true;

        // `x => x + 1` and `async x => x + 1`: a single parameter without parentheses
        // (`async => 1` is a parameter named `async`)
        const bare = source.freeze();
        let bareName = parser.readIdentifier(bare);
        let bareAsync = false;
        if (bareName === 'async')
        {
            const afterAsync = bare.freeze();
            afterAsync.skipWhitespaceAndComments(context.tokens);
            if (!lambdaToken.can_parse(afterAsync))
            {
                const asyncParameter = parser.readIdentifier(afterAsync);
                if (asyncParameter)
                {
                    bareName = asyncParameter;
                    bareAsync = true;
                    bare.offset = afterAsync.offset;
                }
            }
        }
        if (bareName)
        {
            bare.skipWhitespaceAndComments(context.tokens);
            if (lambdaToken.can_parse(bare))
            {
                const bareLoc = { start: source.getPosition(), end: bare.getPosition() };
                const parameter = { name: bareName, type: 'parameter-declaration', declaredType: undefined, mutable: true, optional: false, exported: false, rest: false, initializer: undefined, loc: bareLoc } as unknown as ParameterDeclaration<TNative>;
                this.addToCache(context.sourceFileName, source.offset, context.currentMode, { loc: bareLoc, parameters: context.clone().pass([parameter]), isAsync: bareAsync, returnType: undefined });
                return true;
            }
        }

        const view = source.freeze();
        const clonedContext = context.clone();
        // const singleParam = parser.readIdentifier(view);
        // if (singleParam)
        // {
        //     this.cachedParams = { loc: { start: source.getPosition(), end: view.getPosition() }, result: context.pass([{ name: singleParam } as ParameterDeclaration<Type<TType>>]) };
        // }
        // else
        // {

        const isAsync = view.read('async');

        view.skipWhitespaceAndComments(context.tokens);

        const params = FunctionDeclarationPlugin.parseParams(view, clonedContext, parser, true);
        if (!params.success)
            return false;


        view.skipWhitespaceAndComments(context.tokens);

        // Optional return type
        let returnType: Type<TNative> | undefined;
        if (view.read(':'))
        {
            view.skipWhitespaceAndComments(context.tokens);

            const returnTypeResult = parser.parseType(view, context.clone());
            if (!returnTypeResult.success || !returnTypeResult.output)
                return false;
            returnType = returnTypeResult.output;
            source.skipWhitespaceAndComments(context.tokens);
        }

        if (lambdaToken.can_parse(view))
        {
            this.addToCache(context.sourceFileName, source.offset, context.currentMode, { loc: { start: source.getPosition(), end: view.getPosition() }, parameters: params, isAsync, returnType });
            return true;
        }

        return false;
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>)
    {
        const start = source.getPosition();

        const match = this.getMatches(context.sourceFileName, start.offset, context.currentMode);
        let parametersResult: PipelineRunResult<ParameterDeclaration<TNative>[]>;
        let isAsync: boolean;
        let returnType: Type<TNative> | undefined;
        if (match)
        {
            parametersResult = match.parameters;
            isAsync = match.isAsync;
            returnType = match.returnType;
            source.offset = match.loc.end.offset;

        }
        else
        {
            console.warn('not using cached parsed parameters');
            isAsync = source.read('async');
            source.skipWhitespaceAndComments(context.tokens);
            parametersResult = FunctionDeclarationPlugin.parseParams(source, context, parser, true);

        }

        if (!parametersResult.success)
        {
            augmentResults(context, parametersResult);
            return asFailure(context);
        }
        const parameters: ParameterDeclaration<TNative>[] = parametersResult.output!;

        source.skipWhitespaceAndComments(context.tokens);
        let body: Located & BlockStatement | undefined;

        if (context.currentMode === 'expressions')
        {
            // // Optional return type
            // if (source.read(':'))
            // {
            //     source.skipWhitespaceAndComments(context.tokens);

            //     const returnTypeResult = parser.parseType(source, context);
            //     if (!returnTypeResult.success || !returnTypeResult.output)
            //         return asFailure<FunctionDeclaration<TNative>>(returnTypeResult);
            //     returnType = returnTypeResult.output;
            //     source.skipWhitespaceAndComments(context.tokens);
            // }

            if (!lambdaToken.parse(source))
                return context.reportUnrecoverableError(`${lambdaToken.value} was expected but found ${source.char}`);

            source.skipWhitespaceAndComments(context.tokens);

            // Body

            // a concise body (`x => x + 1`) is an expression, not a statement: a comma after it ends it (`{ f: x => x, g: 1 }`)
            if (source.char !== '{')
            {
                const valueResult = asExpression(parser.parseExpression(source, context, 1), context);
                if (!valueResult.success || !valueResult.output)
                    return asFailure<FunctionDeclaration<TNative>>(valueResult);
                body = { statementKind: 'expression', expression: valueResult.output, loc: valueResult.output.loc } as unknown as Located & BlockStatement;
            }
            else
            {
                const bodyResult = asStatement(parser.parseStatement(source, context, 1), context);
                if (!bodyResult.success || !bodyResult.output)
                    return asFailure<FunctionDeclaration<TNative>>(bodyResult);

                body = bodyResult.output as Located & BlockStatement;
            }

            if (body.statementKind !== 'block')
            {
                // `x => x + 1`: an expression body is the returned value
                const single = body as unknown as { statementKind: string; expression?: ExpressionLite; loc: any };
                const bodyStatement = single.statementKind === 'expression' && single.expression
                    ? { statementKind: 'return', value: single.expression, loc: single.loc }
                    : body;
                body = {
                    statementKind: 'block',
                    statements: [bodyStatement],
                    loc: { start: body.loc.start, end: body.loc.end }
                } as unknown as Located & BlockStatement;
            }

            prependParameterDestructuring(parameters, body);
            const defaultParamInit = parameters.filter(p => p.initializer);
            for (const param of defaultParamInit)
            {
                body.statements.unshift({
                    statementKind: 'if',
                    condition: {
                        type: 'binary', operator: '===',
                        left: new ParameterExpression(param.name as string),
                        right: new ParameterExpression(BuiltInTypes.undefined.name),
                        loc: (param.initializer)!.loc,
                    } as Located & BinaryExpression<ExpressionLite>,
                    thenBranch: {
                        statementKind: 'expression', expression: {
                            type: ExpressionType.AssignmentExpression,
                            left: new ParameterExpression(param.name as string),
                            right: param.initializer,
                            loc: (param.initializer)!.loc
                        } as Located & AssignmentExpression,
                        loc: (param.initializer)!.loc
                    } as Located & ExpressionStatement,
                    loc: (param.initializer)!.loc
                } as Located & IfStatement)
            }
        }
        else
        {

            if (!lambdaToken.parse(source))
                return context.reportUnrecoverableError(`${lambdaToken.value} was expected but found ${source.char}`);

            source.skipWhitespaceAndComments(context.tokens);

            const returnTypeResult = parser.parseType(source, context);
            if (!returnTypeResult.success || !returnTypeResult.output)
                return asFailure<FunctionDeclaration<TNative>>(returnTypeResult);
            returnType = returnTypeResult.output;
            source.skipWhitespaceAndComments(context.tokens);

        }
        const statement: Located & (FunctionDeclaration<TNative> | FunctionSignature<TNative>) = {
            type: 'function-declaration',
            name: 'anonymous<' + crypto.randomUUID() + '>',
            isArrow: true,
            parameters,
            isAsync,
            returnType: returnType,
            body: body as Located & BlockStatement,
            exported: false,
            generic: undefined,
            loc: { start, end: source.getPosition() }
        };

        return context.pass(statement);
    }
}
