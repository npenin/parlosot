/**
 * Class property member plugin.
 * Parses property declarations in class bodies (only active in 'class-members' mode).
 */

import { asExpression, asFailure, ParseContext, type Parser, type StringCursor } from '../../../parser/parser.js';
import type { NoPhaseSupport, PipelineContext, PipelineRunResult } from '../../../pipeline/types.js';
import type { ParserWalkerPlugin } from '../../../shared/parser-plugin.js';
import type { ExpressionLite } from '../../../parser/expressions/expression.js';
import type { Statement } from '../../../parser/statements/index.js';
import type { ClassProperty } from '../../../parser/statements/class-member-types.js';
import { parseModifiers, readMemberName } from './class-member-utils.js';
import type { Located } from '../../../shared/extensions.js';
import type { Type } from '../../semantic/plugins/type-inference/_types.js';
import { augmentResults } from '../../../pipeline/runner.js';
import { Token } from '../../../parser/helpers/token.js';
import { toTokenModifiers } from './variable-declaration.js';
import { parseBorrowPrefix } from '../../../shared/borrow-syntax.js';

export class ClassPropertyPlugin<TNative = string> implements ParserWalkerPlugin<Located & ClassProperty<Type<TNative>>, TNative>
{
    can_walk(node: ExpressionLite | Statement): node is Located & ClassProperty<Type<TNative>>
    {
        return 'statementKind' in node && node.statementKind === 'class-property';
    }

    walk(property: ClassProperty<Type<TNative>>, context: PipelineContext<any>, composer: NoPhaseSupport<ExpressionLite | Statement>): PipelineRunResult
    {
        if (property.initializer)
            augmentResults(context, composer.walk(property.initializer, context, composer));
        return context;
    }

    initializeParser(parser: Parser<TNative>): void
    {
        parser.registerScopedModifier({ token: new Token('readonly'), modifier: 'Readonly' }, 'class-property');
        // `inline id: u8[33]`: the value is stored inside the struct, not behind a pointer
        parser.registerScopedModifier({ token: new Token('inline'), modifier: 'Inline' }, 'class-property');
        parser.nonReservedKeywords.add('inline');
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite): boolean
    {
        // Only parse in class-members mode
        if (context.currentMode !== 'class-members')
        {
            return false;
        }

        // Check if we're at the start of a property by looking for identifier followed by ':'
        const view = source.freeze();

        view.skipWhitespaceAndComments(context.tokens);

        parseModifiers(view, context, { visibility: true, customModifiers: parser.modifiersByScope.get('class-property') });

        view.skipWhitespaceAndComments(context.tokens);

        // Try to read an identifier
        const identifier = readMemberName(parser, view, context.clone());
        if (!identifier)
        {
            return false;
        }

        const beforeGap = view.offset;
        view.skipWhitespaceAndComments(context.tokens);
        // `x` alone on its line (`x\n y = 1`): a field without type nor initializer, as automatic semicolon insertion reads it
        const lineBreak = /[\n\r\u2028\u2029]/.test(view.string.slice(beforeGap, view.offset));

        view.read('?');
        view.skipWhitespaceAndComments(context.tokens);

        // A property must be followed by ':' (not '(' which would be a method)
        return view.char === ':' || view.char === '=' || view.char === ';' || view.char === '}' || lineBreak && view.char !== '(' && view.char !== '<';
    }

    parse(
        source: StringCursor,
        context: ParseContext,
        parser: Parser<TNative>,
        previous?: Located & ExpressionLite
    )
    {
        source.skipWhitespaceAndComments(context.tokens);

        const start = source.getPosition();
        // Parse visibility, static, and readonly modifiers
        const modifiers = parseModifiers(source, context, { visibility: true, customModifiers: parser.modifiersByScope.get('class-property') });

        const name = readMemberName(parser, source, context);
        if (!name)
        {
            return context.reportRecoverableError(`Expected property name`, source.getPosition());
        }
        if (modifiers.isReadonly)
        {
            const tokenModifiers: string[] = ['declaration'];
            for (const tokenModifier of toTokenModifiers(modifiers))
                tokenModifiers.push(tokenModifier);
            context.tokens.push({ start: source.offset - name.length, end: source.offset, type: 'variable', modifiers: tokenModifiers });
        }

        const optional = source.read('?');

        const property: Located & Partial<ClassProperty<Type<TNative>>> & { borrow?: 'shared' | 'exclusive' } = {
            statementKind: 'class-property',
            name,
            optional,
            visibility: modifiers.visibility ?? 'public',
            static: modifiers.isStatic ?? false,
            readonly: modifiers.isReadonly ?? false,
            ...(modifiers.isInline ? { inline: true } : {}),
            loc: { start, end: source.getPosition() },
        };

        source.skipWhitespaceAndComments(context.tokens);

        if (source.read(':'))
        {
            source.skipWhitespaceAndComments(context.tokens);
            // a field holding a borrow: only in `owned` classes
            const borrowed = parseBorrowPrefix(source, context, parser);
            if (borrowed)
                property.borrow = borrowed.exclusive ? 'exclusive' : 'shared';
            const typeResult = parser.parseType(source, context);
            if (!typeResult.success || !typeResult.output)
                return typeResult;
            property.type = typeResult.output;
        }

        source.skipWhitespaceAndComments(context.tokens);

        if (source.read('='))
        {
            source.skipWhitespaceAndComments(context.tokens);
            const initializerResult = asExpression(parser.parseExpression(source, context), context);
            if (!initializerResult.success || !initializerResult.output)
                return asFailure<ClassProperty<TNative>>(initializerResult);
            property.initializer = initializerResult.output;
        }
        // Try to read end of statement (semicolon or newline), but don't require it
        parser.tryReadEndOfStatement(source);

        source.skipWhitespaceAndComments(context.tokens);

        return context.pass(property);
    }
}
