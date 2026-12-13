/**
 * Variable Declaration Plugin
 * Parses: let name = value; or let mut name = value; or const name = value;
 */


import { asExpression, asFailure, ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';
import type { NoPhaseSupport, PipelineContext } from '../../../pipeline/types.js';
import { Token } from '../../../parser/helpers/token.js';
import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';
import type { BlockStatement, ExpressionStatement, Statement, VariableDeclaration, VariableDeclarationTarget } from '../../../parser/statements/index.js';
import type { TypeExpression } from '../../../parser/types.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import { expandDestructuring } from '../../../parser/helpers/destructuring.js';
import { NewExpression } from '../../../parser/expressions/new-expression.js';
import type { Located } from '../../../shared/extensions.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import { augmentResults, type PipelineRunResult } from '../../../pipeline/index.js';
import type { BinaryExpression } from '../../../parser/expressions/binary-expression.js';
import type { Modifiers } from './class-member-utils.js';
import { parseBorrowPrefix } from '../../../shared/borrow-syntax.js';

const letToken = new Token('let');
export const varToken = new Token('var');
export const constToken = new Token('const');
const assignToken = new Token('=');
const exportToken = new Token('export');
const inlineToken = new Token('inline');

export function toTokenModifiers<T extends string>(modifiers: Modifiers<T>): string[]
{
    const names: string[] = [];
    // (a `for in` over the record: the natively compiled dialect has no `Object.entries`)
    const flags = modifiers as unknown as Record<string, boolean | undefined>;
    for (const key in flags)
        if (key.startsWith('is') && flags[key])
            names.push(key.charAt(2).toLowerCase() + key.substring(3));
    return names;
}

export class VariableDeclarationPlugin<TNative> implements ParserWalkerPlugin<Located & Statement, TNative, VariableDeclaration<TNative>>
{

    can_walk(node: ExpressionLite | Statement): node is VariableDeclaration<TNative>
    {
        return 'statementKind' in node && node.statementKind === 'variable-declaration';
    }

    walk(statement: VariableDeclaration<TNative>, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult
    {
        // if (statement.declaredType)
        //     augmentResults(context, composer.walk(statement.declaredType as any, context, composer));
        if (statement.initializer)
            augmentResults(context, composer.walk(statement.initializer, context, composer));
        return context;
    }

    initializeParser(parser: Parser<TNative>): void
    {
        exportToken.registerKeyword(parser);
        letToken.registerKeyword(parser);
        varToken.registerKeyword(parser);
        inlineToken.registerKeyword(parser);
        constToken.registerKeyword(parser);
        assignToken.registerKeyword(parser);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite): boolean
    {
        if (context.currentMode !== 'statements' && context.currentMode !== 'exports') return false;
        if (inlineToken.can_parse(source, /\s/))
        {
            // `inline let` / `inline const`: the variable is the storage (an array), not a pointer to it
            const ahead = source.freeze();
            inlineToken.parse(ahead);
            ahead.skipWhitespaceAndComments(context.tokens);
            return letToken.can_parse(ahead, /\s/) || constToken.can_parse(ahead, /\s/);
        }
        return letToken.can_parse(source, /\s/) || constToken.can_parse(source, /\s/) || varToken.can_parse(source, /[\s[{]/);

        // const frozen = source.freeze();
        // if (!exportToken.parse(frozen))
        //     return false;

        // frozen.skipWhitespace();

        // return letToken.can_parse(frozen, /\s/) || constToken.can_parse(frozen, /\s/);
    }

    public static parse<TNative>(source: StringCursor, context: ParseContext, parser: Parser<TNative>, modifiers?: Modifiers<'Readonly' | 'Optional'>): PipelineRunResult<{ optional: boolean, name: VariableDeclarationTarget<TNative>, declaredType: Type<TNative> | undefined, initializer: ExpressionLite | undefined, borrow?: 'shared' | 'exclusive' | undefined }>
    {

        // Parse name
        const start = source.offset;
        let name: VariableDeclarationTarget<TNative> = parser.readIdentifier(source) ?? '';
        let initializer;
        let optional: boolean = false;

        if (!name)
        {
            // a parameter pattern with defaults inside (`([a = 1, { b = 2 }])`) is read like the pattern of a `let`: as an expression
            // literal (one without keeps the parameter reading, whose shape typing from the callee relies on)
            let asExpression = false;
            if (context.currentMode === 'parameter' && (source.char === '[' || source.char === '{'))
            {
                const view = source.freeze();
                const close = source.char === '[' ? ']' : '}';
                view.read(source.char);
                if (parser.fastForwardToClosingPair(view, close))
                    asExpression = /=(?![=>])/.test(source.string.slice(source.offset + 1, view.offset).replace(/==+|=>|[!<>]=/g, ''));
            }
            if (asExpression)
                context.enterMode('expressions');
            const patternResult = parser.parseWithPostfix(source, context, 1);
            if (asExpression && !context.exitMode('expressions').success)
                return context;
            augmentResults(context, patternResult);

            if (!patternResult.success)
                return context;

            if (!patternResult.output)
                return context.reportUnrecoverableError('expected an parsed expression');
            if ('statementKind' in patternResult.output && patternResult.output.statementKind === 'expression')
                patternResult.output = (patternResult.output as ExpressionStatement).expression;

            if ((patternResult.output as ExpressionLite).type === 'binary')
            {
                const binExp = patternResult.output as unknown as { operator: string; left: ExpressionLite; right: ExpressionLite };
                if (binExp.operator == '=')
                {
                    const patternLeft: ExpressionLite = binExp.left;
                    if (patternLeft.type === 'new')
                        name = patternLeft as unknown as NewExpression<any>;
                    else
                        return context.reportRecoverableError(`Expected variable name or destructuring pattern`, source.getPosition());
                    initializer = binExp.right;
                }
            }
            else if ((patternResult.output as ExpressionLite).type === 'new')
                name = patternResult.output as unknown as NewExpression<any>;
            else
                return context.reportRecoverableError(`Expected variable name or destructuring pattern`, source.getPosition());
            // name = patternResult.output;
        }
        else
        {
            const end = source.offset;
            source.skipWhitespaceAndComments(context.tokens);
            optional = source.read('?');
            modifiers ??= {};
            modifiers.isOptional = optional;
            context.tokens.push({ start, end, type: 'variable', modifiers: ['declaration', ...toTokenModifiers(modifiers)] })
            // context.tokens.push({ start, end, type: 'variable', modifiers: optional ? ['declaration', 'optional'] : ['declaration'] })
        }
        source.skipWhitespaceAndComments(context.tokens);

        // Optional type annotation
        let declaredType: Type<TNative> | undefined;
        let borrow: 'shared' | 'exclusive' | undefined;
        if (source.read(':'))
        {
            context.tokens.push({ start: source.offset - 1, end: source.offset, type: 'operator' })
            source.skipWhitespaceAndComments(context.tokens);
            const borrowed = parseBorrowPrefix(source, context, parser);
            if (borrowed)
                borrow = borrowed.exclusive ? 'exclusive' : 'shared';
            const declaredTypeResult = parser.parseType(source, context);
            if (!declaredTypeResult.success || !declaredTypeResult.output)
                return asFailure(declaredTypeResult);
            declaredType = declaredTypeResult.output;
            source.skipWhitespaceAndComments(context.tokens);
        }

        // Optional initializer
        if (assignToken.parse(source))
        {
            context.tokens.push({ start: source.offset - assignToken.value.length, end: source.offset, type: 'operator' })

            source.skipWhitespaceAndComments(context.tokens);
            const initializerResult = asExpression(parser.parseExpression(source, context), context);
            if (!initializerResult.success || !initializerResult.output)
                return asFailure(initializerResult);
            initializer = initializerResult.output;
        }

        return context.pass({ name, declaredType, initializer, optional, borrow });
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite | Statement)
    {
        source.skipWhitespaceAndComments(context.tokens);


        const start = source.getPosition();

        const isExported = context.currentMode === 'exports';

        const isInline = inlineToken.parse(source);
        if (isInline)
        {
            context.tokens.push({ start: source.offset - inlineToken.value.length, end: source.offset, type: 'keyword' });
            source.skipWhitespaceAndComments(context.tokens);
        }
        const isConst = constToken.parse(source);
        const isVar = !isConst && varToken.parse(source);
        if (context.currentMode !== 'parameter' && !isConst && !isVar && !letToken.parse(source))
        {
            return context.reportRecoverableError(`Expected 'let', 'const' or 'var'`, source.getPosition());
        }
        if (isConst)
            context.tokens.push({ start: source.offset - constToken.value.length, end: source.offset, type: 'keyword' })
        else if (isVar)
            context.tokens.push({ start: source.offset - varToken.value.length, end: source.offset, type: 'keyword' })
        else if (context.currentMode !== 'parameter')
            context.tokens.push({ start: source.offset - letToken.value.length, end: source.offset, type: 'keyword' })

        source.skipWhitespaceAndComments(context.tokens);

        // Parse name
        // let name: VariableDeclarationTarget<TNative> = parser.readIdentifier(source) ?? '';
        // let initializer;

        // if (!name)
        // {
        //     const patternResult = parser.parseExpression(source, context);
        //     augmentResults(context, patternResult);

        //     if (!patternResult.success)
        //         return context;

        //     if (!patternResult.output)
        //         return context.reportUnrecoverableError('expected an parsed expression');

        //     if (patternResult.output.type === 'binary')
        //     {
        //         const binExp = patternResult.output as unknown as BinaryExpression<ExpressionLite>;
        //         if (binExp.operator == '=')
        //         {
        //             if (binExp.left.type === 'new')
        //                 name = binExp.left as NewExpression<any>;
        //             else
        //                 return context.reportRecoverableError(`Expected variable name or destructuring pattern`, source.getPosition());
        //             initializer = binExp.right;
        //         }
        //     }
        //     else if (patternResult.output.type === 'new')
        //         name = patternResult.output as unknown as NewExpression<any>;
        //     else
        //         return context.reportRecoverableError(`Expected variable name or destructuring pattern`, source.getPosition());
        //     // name = patternResult.output;
        // }

        // source.skipWhitespaceAndComments(context.tokens);

        // // Optional type annotation
        // let declaredType: Type<TNative> | undefined;
        // if (source.read(':'))
        // {
        //     source.skipWhitespaceAndComments(context.tokens);
        //     const declaredTypeResult = parser.parseType(source, context);
        //     if (!declaredTypeResult.success || !declaredTypeResult.output)
        //         return declaredTypeResult;
        //     declaredType = declaredTypeResult.output;
        //     source.skipWhitespaceAndComments(context.tokens);
        // }

        // // Optional initializer
        // if (assignToken.parse(source))
        // {
        //     source.skipWhitespaceAndComments(context.tokens);
        //     const initializerResult = asExpression(parser.parseExpression(source, context), context);
        //     if (!initializerResult.success || !initializerResult.output)
        //         return initializerResult;
        //     initializer = initializerResult.output;
        // }

        const declarations: (Located & VariableDeclaration<TNative>)[] = [];
        let nextStart = start;
        while (true)
        {
            context.enterMode('expressions')
            const decl = VariableDeclarationPlugin.parse(source, context, parser, { isReadonly: !!isConst });
            context.exitMode('expressions')
            if (!decl.success)
                return decl;
            if (!decl.output)
                return context.reportUnrecoverableError('No variable declaration could be parsed');

            const declarationEnd = source.getPosition();
            const expanded = expandDestructuring({
                statementKind: 'variable-declaration',
                name: decl.output.name,
                mutable: !isConst,
                optional: decl.output.optional,
                exported: !!isExported,
                inline: isInline,
                declaredType: decl.output.declaredType,
                initializer: decl.output.initializer,
                ...(isVar ? { isVar: true } : {}),
                loc: { start: nextStart, end: declarationEnd }
            } as Located & VariableDeclaration<TNative>);
            // (a loop: the natively compiled dialect has no call spread)
            for (let expandedIndex = 0; expandedIndex < expanded.length; expandedIndex++)
                declarations.push(expanded[expandedIndex]!);

            source.skipWhitespaceAndComments(context.tokens);
            if (!source.read(','))
                break;
            source.skipWhitespaceAndComments(context.tokens);
            nextStart = source.getPosition();
        }

        parser.tryReadEndOfStatement(source);
        const declarationGroup = {
            statementKind: 'block',
            statements: declarations,
            variableDeclarationGroup: true,
            loc: { start, end: source.getPosition() }
        } satisfies BlockStatement<Statement>;
        const statement: Statement = declarations.length === 1 ? declarations[0]! : declarationGroup;

        // // Register the variable in the current scope immediately during parsing
        // // This allows identifier expressions to look up the variable
        // const currentScope = (parser.compiler as any).scopeStack[(parser.compiler as any).scopeStack.length - 1];
        // if (currentScope)
        // {
        //     const varType = declaredType ?? (initializer?.llvmType ? { llvmType: initializer.llvmType, kind: 0, equals: () => false } as any : { llvmType: 'i32', kind: 0, equals: () => false } as any);
        //     const varInfo = {
        //         name,
        //         type: varType,
        //         mutable: mutable ?? false,
        //         lifetime: { name: 'anon', scope: currentScope },
        //         ownership: 'owned' as any,
        //         borrowCount: 0,
        //         mutableBorrowed: false
        //     };
        //     currentScope.variables.set(name, varInfo);
        // }

        return context.pass(statement);
    }
}
