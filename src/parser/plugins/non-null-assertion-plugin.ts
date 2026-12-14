/**
 * Non-null assertion plugin.
 * Handles non-null assertion syntax: expression!
 * This is a suffix plugin that matches `!` after an expression.
 */

import type { ParseContext, Parser, StringCursor } from '../parser.js';
import type { ExpressionLite } from '../expressions/expression.js';
import { UnaryExpression } from '../expressions/unary-expression.js';
import { Token } from '../helpers/token.js';
import type { PostfixPlugin } from '../../shared/parser-plugin.js';
import { describeParsedNode } from '../../shared/parser-plugin.js';
import type { PipelineRunResult } from '../../pipeline/types.js';
import type { Located } from '../../shared/extensions.js';
// import { MandatoryType } from '../../compiler/plugins/ecmascript/mandatory-chaining.js';
import type { AsExpression } from './as-operator-plugin.js';
import { MandatoryType, type Type } from '../../compiler/semantic/plugins/type-inference/_types.js';

const exclamation = new Token('!');

/**
 * Plugin for parsing non-null assertion expressions.
 * Syntax: expression!
 * 
 * Creates a UnaryExpression with the `!` operator applied to the previous expression.
 */
export class NonNullAssertionPlugin<NativeKind> implements PostfixPlugin<AsExpression<Type<NativeKind>>, Type<NativeKind>>
{
    /** High precedence - non-null assertion binds tightly */
    readonly precedence = 50;
    readonly isPostfix = true

    initializeParser(parser: Parser<Type<NativeKind>>): void
    {
        exclamation.registerKeyword(parser);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<Type<NativeKind>>, previous?: ExpressionLite): boolean
    {
        // Only match in expression mode when we see `!` and there is a previous expression
        if (context.currentMode !== 'expressions') return false;
        if (!previous) return false;
        return exclamation.can_parse(source, /[^=]/);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<Type<NativeKind>>, previous?: ExpressionLite): PipelineRunResult<Located & AsExpression<Type<NativeKind>>>
    {
        if (!previous)
        {
            return context.reportUnrecoverableError(`Non-null assertion requires a left operand`, source.getPosition());
        }

        const start = source.getPosition();
        // Consume the `!`
        if (!exclamation.parse(source))
        {
            return context.reportUnrecoverableError(`Expected '!'`, source.getPosition());
        }

        // `a?.b!(x)`: the call is a method call on `a`, guarded as `a?.b(x)` is; wrapping the member would turn it into a call of a
        // value read without the guard
        if ((previous as { type?: string }).type === 'member' && source.char === '(')
            return context.pass(previous as unknown as Located & AsExpression<Type<NativeKind>>);

        // Return a unary expression with `!` operator and the previous expression as operand
        return context.pass({
            type: 'binary',
            operator: 'as',
            left: previous,
            right: MandatoryType,
            overloads: parser.options.operators?.getAllForSymbol('as').filter(op => op.parameters[1]?.type === MandatoryType),
            loc: { start, end: source.getPosition() }
        } as Located & AsExpression<Type<NativeKind>>);
    }

    describeMatch(source: StringCursor, context: ParseContext, parser: Parser<Type<NativeKind>>, previous?: ExpressionLite): string
    {
        return `matched '${exclamation.value}' after ${describeParsedNode(previous)}: parses non-null assertion in mode '${context.currentMode}'`;
    }
}
