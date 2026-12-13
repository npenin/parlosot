/**
 * Function call plugin.
 * Handles function call syntax: identifier(...args)
 * This is a suffix plugin that matches `(` after an expression.
 */

import type { ExpressionLite, StrictExpressions, TypedExpression } from '../expressions/expression.js';
import { CallExpression } from '../expressions/call-expression.js';
import type { MemberExpression } from '../expressions/member-expression.js';
import type { Located, MaybeLocated } from '../../shared/extensions.js';
import { anyType, unknownType, type Operator } from '../../compiler/semantic/plugins/type-inference/_types.js';
import type { ParameterExpression } from '../expressions/index.js';
import type { ParseContext } from '../parser.js';
import type { PipelineContext } from '../../pipeline/index.js';

export const callOperator: Operator<any> = {
    operator: '(,)',
    tokenType: ['operator', 'operator'],
    associativity: 'left',
    type: 'delimited',
    kind: 'function',
    precedence: 100,
    parsingModes: ['expressions'],
    returnType: unknownType,
    parameters: [{
        name: 'source',
        type: anyType,
        optional: false,
    }, {
        name: 'args',
        type: anyType,
        optional: false,
        rest: true,
    }],
    appliesTo(previous: ExpressionLite)
    {
        return previous.type !== 'const';
    },
    parse(context, source, args)
    {
        const parseContext = context as ParseContext;
        const previous = source as unknown as ExpressionLite;

        if (previous.type == 'member')
        {
            if (previous.loc)
                parseContext.tokens.push({ start: previous.loc.start.offset, end: previous.loc.end.offset, type: 'method' });

            const argumentList = args as unknown as MaybeLocated[];
            const lastArgumentLoc = argumentList.length > 0 ? argumentList[argumentList.length - 1]!.loc : undefined;
            return Object.assign(new CallExpression<any, any>(
                (previous as MemberExpression<any, any, any>).source,
                (previous as MemberExpression<any, any, any>).member,
                args as unknown as StrictExpressions[],
                !!(previous as MemberExpression<any, any, any>).optional
            ), { loc: { start: ((previous as MemberExpression<any, any, any>).member as MaybeLocated).loc?.start, end: lastArgumentLoc?.end } }) as any;
        }

        if (previous.loc)
            parseContext.tokens.push({ start: previous.loc.start.offset, end: previous.loc.end.offset, type: 'function' });

        return Object.assign(new CallExpression<any, any>(
            null as any,
            previous as TypedExpression<any>,
            args as unknown as StrictExpressions[],
            false
        ), { loc: { start: (previous as Located & ParameterExpression<any>).loc?.start, end: (args as any)[(args as any).length - 1]?.loc?.end } }) as any;
    }
}

export const optionalCallOperator: Operator<any> = {
    operator: '?.(,)',
    tokenType: ['operator', 'operator'],
    associativity: 'left',
    type: 'delimited',
    kind: 'function',
    precedence: 101,
    parsingModes: ['expressions'],
    returnType: unknownType,
    parameters: [{
        name: 'source',
        type: anyType,
        optional: false,
    }, {
        name: 'args',
        type: anyType,
        optional: false,
        rest: true,
    }],
    parse(context: PipelineContext<'parse'>, source, args)
    {
        const parseContext = context as ParseContext;
        const previous = source as unknown as MaybeLocated & ExpressionLite;

        if (previous.type == 'member')
        {
            if (previous.loc)
                parseContext.tokens.push({ start: previous.loc.start.offset, end: previous.loc.end.offset, type: 'method' });
            return Object.assign(new CallExpression<any, any>(
                (previous as MemberExpression<any, any, any>).source,
                (previous as MemberExpression<any, any, any>).member,
                args as unknown as StrictExpressions[],
                true
            ), { optionalCallee: true, loc: { start: ((previous as MemberExpression<any, any, any>).member as MaybeLocated).loc?.start, end: (args as any)[(args as any).length - 1]?.loc?.end } }) as any;
        }

        if (previous.loc)
            parseContext.tokens.push({ start: previous.loc.start.offset, end: previous.loc.end.offset, type: 'function' });
        return Object.assign(new CallExpression<any, any>(
            null as any,
            previous as TypedExpression<any>,
            args as unknown as StrictExpressions[],
            true
        ), { loc: { start: (previous as Located & ParameterExpression<any>).loc?.start, end: (args as any)[(args as any).length - 1]?.loc?.end } }) as any;
    }
}

export const genericCallOperator: Operator<any> = {
    operator: '<,> (,)',
    tokenType: ['method', 'operator', 'operator', 'operator'],
    associativity: 'left',
    follow: /(?![<=])/,
    type: 'delimited',
    kind: 'function',
    precedence: 100,
    parsingModes: ['expressions'],
    returnType: unknownType,
    parameters: [{
        name: 'source',
        type: anyType,
        optional: false,
    }, {
        name: 'types',
        parsingMode: 'type',
        type: anyType,
        optional: false,
        rest: true
    }, {
        name: 'args',
        type: anyType,
        optional: false,
        rest: true,
    }],
    parse(context, source, types, args)
    {
        const previous = source as unknown as MaybeLocated & ExpressionLite;

        const typeArgs = Array.isArray(types) ? types : types === undefined ? [] : [types];
        if (previous.type == 'member')
            return Object.assign(new CallExpression<any, any>(
                (previous as MemberExpression<any, any, any>).source,
                (previous as MemberExpression<any, any, any>).member,
                args as unknown as StrictExpressions[],
                !!(previous as MemberExpression<any, any, any>).optional
            ), { typeArgs, loc: { start: ((previous as MemberExpression<any, any, any>).member as MaybeLocated).loc?.start, end: (args as any)[(args as any).length - 1]?.loc?.end } }) as any;
        return Object.assign(new CallExpression<any, any>(
            null as any,
            previous as TypedExpression<any>,
            args as unknown as StrictExpressions[],
            false
        ), { typeArgs, loc: { start: previous.loc?.start, end: (args as any)[(args as any).length - 1]?.loc?.end } }) as any;
    }
}

/**
 * An instantiation expression, `TypedArray<u8>`: a generic class (or function) applied to type arguments, without a call. It applies only when
 * nothing that could continue an expression follows the `>` (as in TypeScript), so `a < b && c > d` stays two comparisons.
 * The node is the name itself, carrying its `typeArgs`.
 */
export const instantiationOperator: Operator<any> = {
    operator: '<,>',
    tokenType: ['operator', 'operator'],
    associativity: 'left',
    follow: /(?![<=])/,
    after: /[ \t]*(?:[;,)\]}\r\n]|$)/,
    type: 'delimited',
    kind: 'function',
    precedence: 100,
    parsingModes: ['expressions'],
    returnType: unknownType,
    parameters: [{
        name: 'source',
        type: anyType,
        optional: false,
    }, {
        name: 'types',
        parsingMode: 'type',
        type: anyType,
        optional: false,
        rest: true
    }],
    appliesTo(previous: ExpressionLite)
    {
        return previous.type === 'param';
    },
    parse(context, source, types)
    {
        const typeArgs = Array.isArray(types) ? types : types === undefined ? [] : [types];
        return Object.assign(source as object, { typeArgs }) as any;
    }
} as Operator<any>;

// export class CallPlugin<TType> implements PostfixPlugin<CallExpression<any, any>, TType>
// {
//     readonly precedence = 100;

//     readonly isPostfix = true

//     initializeParser(parser: Parser<TType>): void
//     {
//         openParen.registerKeyword(parser);
//         closeParen.registerKeyword(parser);
//         comma.registerKeyword(parser);
//     }

//     can_parse(source: StringCursor, context: ParseContext, parser: Parser<TType>, previous?: ExpressionLite): boolean
//     {
//         // Only match in expression mode when we see `(`
//         if (context.currentMode !== 'expressions')
//             return false;

//         if (!(previous?.type == 'param' || previous?.type == 'type-expression' || previous?.type == 'member'))
//             return false;

//         if (openParen.can_parse(source))
//             return true;

//         const view = source.freeze();

//         if (!genericTypeStart.parse(view))
//             return false;

//         genericTypeEnd.parseUntil(view);

//         view.skipWhitespaceAndComments(context.tokens);

//         return openParen.can_parse(view);
//     }

//     parse(source: StringCursor, context: ParseContext, parser: Parser<TType>, previous?: ExpressionLite)
//     {
//         if (!previous)
//             return context.reportUnrecoverableError(`Function call requires a left operand`, source.getPosition());

//         const start = source.getPosition();

//         // Consume the opening `(`
//         if (!openParen.parse(source))
//             return context.reportUnrecoverableError(`Expected '('`, source.getPosition());

//         source.skipWhitespaceAndComments(context.tokens);

//         // Parse arguments
//         const args: StrictExpressions[] = [];

//         // Handle empty argument list
//         if (closeParen.can_parse(source))
//         {
//             closeParen.parse(source);
//             const end = source.getPosition();
//             if (previous.type == 'member')
//                 return context.pass(Object.assign(new CallExpression<any, any>(
//                     (previous as MemberExpression<any, any, any>).source,
//                     (previous as MemberExpression<any, any, any>).member,
//                     args,
//                     false
//                 ), { loc: { start, end } }));
//             return context.pass(Object.assign(new CallExpression<any, any>(
//                 null as any,
//                 previous as TypedExpression<any>,
//                 args,
//                 false
//             ), { loc: { start, end } }));
//         }

//         // Parse first argument
//         const firstArg = parser.parseExpression(source, context);
//         if (firstArg.success && firstArg.output)
//         {
//             args.push(firstArg.output as Located & (StrictExpressions));
//         }

//         source.skipWhitespaceAndComments(context.tokens);

//         // Parse remaining arguments
//         while (comma.can_parse(source))
//         {
//             comma.parse(source);
//             source.skipWhitespaceAndComments(context.tokens);

//             const arg = parser.parseExpression(source, context);
//             if (!arg.success || !arg.output)
//                 context.reportUnrecoverableError(`Expected argument after ','`, source.getPosition());

//             args.push(arg.output as Located & (StrictExpressions));
//             source.skipWhitespaceAndComments(context.tokens);
//         }

//         // Expect closing `)`
//         if (!closeParen.parse(source))
//             return context.reportUnrecoverableError(`Expected ')'`, source.getPosition());

//         const end = source.getPosition();

//         if (previous.type == 'member')
//             return context.pass(Object.assign(new CallExpression<any, any>(
//                 (previous as MemberExpression<any, any, any>).source,
//                 (previous as MemberExpression<any, any, any>).member,
//                 args,
//                 false
//             ), { loc: { start, end } }));

//         if (previous.type == 'param')
//             return context.pass(Object.assign(new CallExpression<any, any>(
//                 null as any,
//                 new ConstantExpression((previous as ParameterExpression<any>).name),
//                 args,
//                 false
//             ), { loc: { start, end } }));
//         return context.pass(Object.assign(new CallExpression<any, any>(
//             null as any,
//             previous as TypedExpression<any>,
//             args,
//             false
//         ), { loc: { start, end } }));
//     }

// }
