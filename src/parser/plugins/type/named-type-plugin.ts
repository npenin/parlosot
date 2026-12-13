/**
 * Type parsing plugin for handling single type annotations.
 * Parses type syntax including:
 * - Built-in types (i32, i64, f32, f64, etc.)
 * - Pointer types (ptr, ptr<T>, T*)
 * - Struct/class types
 * 
 * Union types are handled separately by TypeUnionPlugin.
 */

import { VoidToken } from "../../../compiler/plugins/ecmascript/void-operator.js";
import { constToken } from "../../../compiler/plugins/statements/variable-declaration.js";
import { BuiltInTypes, builtInType, TypedArrayClassType, type Type } from "../../../compiler/semantic/plugins/type-inference/_types.js";

import type { Located } from "../../../shared/extensions.js";
import type { ParserPlugin } from "../../../shared/parser-plugin.js";
import type { ExpressionLite } from "../../expressions/expression.js";
import type { ParseContext, Parser, StringCursor } from "../../parser.js";
import { type TypeExpression } from "../../types.js";

export class TypeNamePlugin<TNative extends string> implements ParserPlugin<Located & Type<TNative>, TNative>
{

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: Type<TNative>): boolean
    {
        const view = source.freeze();
        // `(type): type is X` - a contextual keyword used as the parameter name of a type predicate
        const predicateView = source.freeze();
        const predicateId = context.currentMode === 'type' ? parser.readIdentifier(predicateView) : undefined;
        const isPredicateSubject = !!predicateId && !parser.reservedKeywords.has(predicateId) && /^\s+is\b/.test(predicateView.string.slice(predicateView.offset));
        return context.currentMode === 'type' && (isPredicateSubject || parser.canParseNonKeyword(source, context.tokens, { allowTrailingWhiteSpace: true, onlyReserved: false }) || VoidToken.can_parse(source) || constToken.can_parse(source) || previous?.kind === 'function' && previous.parameters.some(p => view.read(p.name as string)));
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite)
    {
        const typeId = parser.readIdentifier(source) || VoidToken.parse(source) || constToken.parse(source);
        if (!typeId)
            return context.reportUnrecoverableError(`Expected type identifier`, source.getPosition());

        if (typeId in BuiltInTypes)
        {
            if (typeId === VoidToken.value || typeId === constToken.value)
                context.tokens.push({ start: source.offset - typeId.length, end: source.offset, type: 'keyword' });
            else
                context.tokens.push({ start: source.offset - typeId.length, end: source.offset, type: 'constant', modifiers: ['readonly'] });
            // (a string-keyed view of the table: a key typed `keyof typeof BuiltInTypes` does not survive native compilation)
            return context.pass(builtInType(typeId, parser.options.pointerBytes) as Type<TNative>);
        }
        if (typeId === VoidToken.value || typeId === constToken.value)
            context.tokens.push({ start: source.offset - typeId.length, end: source.offset, type: 'keyword' });
        else
            context.tokens.push({ start: source.offset - typeId.length, end: source.offset, type: 'type' });

        // Handle user-defined struct types
        source.skipWhitespaceAndComments(context.tokens);

        return context.pass({ kind: 'typeRef', name: typeId, typeArgs: [] });
    }
}
