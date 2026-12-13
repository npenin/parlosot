/**
 * Array type plugin for handling array type annotations.
 * Parses array syntax including:
 * - Fixed-size arrays: T[N]
 * - Dynamic arrays: T[]
 * 
 * This plugin works in type mode as a postfix operator.
 */

import { formatType } from "../../../compiler/semantic/plugins/type-inference/_type-match.js";
import { ArrayClassType, isNativeElementType, type Type } from "../../../compiler/semantic/plugins/type-inference/_types.js";

import type { Located, MaybeLocated } from "../../../shared/extensions.js";
import type { PostfixPlugin } from "../../../shared/parser-plugin.js";
import type { ExpressionLite } from "../../expressions/expression.js";
import { Token } from "../../helpers/token.js";
import type { ParseContext, Parser, StringCursor } from "../../parser.js";
import { type TypeExpression } from "../../types.js";

const openBracketToken = new Token('[');
const closeBracketToken = new Token(']');

export class ArrayTypePlugin<NativeKind> implements PostfixPlugin<Type<NativeKind>, Type<NativeKind>>
{
    readonly precedence = 100; // High precedence for postfix

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<Type<NativeKind>>, previous?: Type<NativeKind> | undefined): boolean
    {
        // Only parse in type mode and if we have a previous type
        if (context.currentMode !== 'type') return false;
        if (!previous) return false;

        if (!openBracketToken.can_parse(source))
            return false;

        const view = source.freeze();
        view.offset++;
        // `[]`, or `[33]`: a length, which only an `inline` property accepts
        view.exec(/\d+/y);
        return closeBracketToken.can_parse(view);

    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<Type<NativeKind>>, previous?: Located & (Type<NativeKind>) | undefined)
    {
        if (!previous)
            context.reportUnrecoverableError(`Array type requires a base type`);

        const baseType = previous as unknown as MaybeLocated & (Type<NativeKind>);
        const start = source.getPosition();

        source.skipWhitespaceAndComments(context.tokens);

        if (!openBracketToken.parse(source))
        {
            context.reportUnrecoverableError(`Expected '[' for array type`, source.getPosition());
        }

        source.skipWhitespaceAndComments(context.tokens);
        const length = source.exec(/\d+/y);
        source.skipWhitespaceAndComments(context.tokens);
        if (!closeBracketToken.parse(source))
        {
            context.reportUnrecoverableError(`Expected ']' to close array type`);
        }

        const loc = { start: baseType.loc?.start ?? start, end: source.getPosition() };
        // `u32[]`: a `TypedArray<u32>`, written as that is: a reference to the class with the element as its type argument
        // (its module is always imported); any other element makes an `Array<T>`
        // (`u8[33]`, with a length, is an inline array, stored in its struct: not a `TypedArray`)
        if (!length && isNativeElementType(baseType as never))
            return context.pass({
                kind: 'typeRef',
                base: { kind: 'typeRef', name: 'TypedArray', typeArgs: [] } as Type<NativeKind>,
                typeParams: [{ kind: 'typeRef', base: baseType }],
                typeArgs: [baseType],
                loc
            } as unknown as Located & Type<NativeKind>);
        return context.pass({
            ...(length ? { fixedLength: Number(length[0]) } : {}),
            kind: 'typeRef',
            base: ArrayClassType,
            name: (baseType as { name?: string }).name !== undefined ? (baseType as { name?: string }).name + '[]' : formatType(baseType) + '[]',
            typeArgs: [baseType],
            loc
        } satisfies Located & Type<NativeKind>);
    }

    describeMatch(source: StringCursor, context: ParseContext, parser: Parser<Type<NativeKind>>, previous?: Located & Type<NativeKind>): string
    {
        const previousName = previous ? (previous as { name?: string }).name : undefined;
        const base = previous ? (typeof previousName === 'string' ? `'${previousName}'` : formatType(previous)) : '<no previous type>';
        return `matched '${openBracketToken.value}' after type ${base}: parses array type suffix (${openBracketToken.value}${closeBracketToken.value}) in mode '${context.currentMode}'`;
    }

    readonly isPostfix = true;
}
