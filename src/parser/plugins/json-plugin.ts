/**
 * Instantiate expression plugin.
 * Handles constructor instantiation: new ClassName(args)
 * 
 * This plugin leverages CallPlugin-like logic to parse the constructor call,
 * then wraps the result in an InstantiateExpression.
 */

import { asExpression, asFailure, asStatement, ParseContext, type Parser, type StringCursor } from '../parser.js';
import type { ExpressionLite } from '../expressions/expression.js';
import { ConstantExpression } from '../expressions/constant-expression.js';
import { Token } from '../helpers/token.js';
import type { ParserPlugin } from '../../shared/parser-plugin.js';
import { NewExpression } from '../expressions/new-expression.js';
import { MemberExpression } from '../expressions/member-expression.js';
import { ExpressionType } from '../expressions/expression-type.js';
import type { PipelineRunResult } from '../../pipeline/types.js';
import type { Located, MaybeLocated } from '../../shared/extensions.js';
import { FunctionDeclarationPlugin } from '../../compiler/plugins/statements/function-declaration.js';
import { augmentResults } from '../../pipeline/runner.js';
import type { BlockStatement, ClassMethod, FunctionDeclaration, FunctionSignature } from '../statements/index.js';
import type { ParameterExpression } from '../expressions/parameter-expression.js';
import { ArrayClassType, stringType, type GenericDeclarationType, type ObjectType, type Type } from '../../compiler/semantic/plugins/type-inference/_types.js';
import { narrowKeyOf } from '../../compiler/plugins/serialize/index.js';
import type { TypeExpression } from '../types.js';
import { skipTupleLabel } from './type/tuple-label.js';
import { SpreadExpression } from '../expressions/index.js';
import { ReadonlyToken, constantKeyOf, readLiteralMemberName } from '../../compiler/plugins/statements/class-member-utils.js';

/** what starts a generator method (`*g`, `async *g`) or an accessor (`get x`, `set [k]`) in an object literal */
const objectMethodPrefix = /^(?:(?:async(?![\w$])\s*)?\*|(?:get|set)(?![\w$])\s*(?=[\p{ID_Start}$_\\'"\[\d.#]))/u;

export { newArrayStartToken, newArrayEndToken, newObjectStartToken, newObjectEndToken, colonToken, commaToken, desctructuringToken, functionArgStartToken, functionArgEndToken, optionalToken, semiColonToken } from '../helpers/punctuation.js';
import { newArrayStartToken, newArrayEndToken, newObjectStartToken, newObjectEndToken, colonToken, commaToken, desctructuringToken, functionArgStartToken, functionArgEndToken, optionalToken, semiColonToken } from '../helpers/punctuation.js';

/**
 * Plugin for parsing `new` expressions (constructor calls).
 * Syntax: new ClassName(arg1, arg2, ...)
 * 
 * Leverages CallPlugin-like logic to parse arguments.
 */
export class NewArrayPlugin<TNative = string> implements ParserPlugin<Located & NewExpression<any>, TNative>
{

    initializeParser(parser: Parser<TNative>): void
    {
        newArrayStartToken.registerKeyword(parser);
        newArrayEndToken.registerKeyword(parser);
        parser.registerDelimiterPair(newArrayStartToken.value, newArrayEndToken.value, 'delimiter', false);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite): boolean
    {
        // Only match in expression mode when we see `new` keyword and no previous expression
        if (context.currentMode !== 'expressions' && context.currentMode !== 'type' && context.currentMode !== 'parameter')
            return false;
        if (previous)
            return false;
        return context.currentMode === 'type' && ReadonlyToken.can_parse(source) || newArrayStartToken.can_parse(source);
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: Located & (ExpressionLite | Type<TNative>))
    {
        const start = source.getPosition();
        // Consume the `new` keyword
        if (!newArrayStartToken.parse(source))
            if (context.currentMode !== 'type' || !ReadonlyToken.parse(source))
                return context.reportUnrecoverableError(`Expected '${newArrayStartToken.value}' keyword`, source.getPosition());
            else
            {
                source.skipWhitespaceAndComments(context.tokens);
                const obj = parser.parseWithPostfix<MaybeLocated & Type<TNative>>(source, context, 0);
                if (!obj.success)
                    return obj;
                // `readonly T[]` / `readonly [A, B]`: read-only-ness is not tracked, the type is the array itself
                return obj;
            }

        if (context.currentMode === 'type' && newArrayEndToken.can_parse(source))
        {
            return context.pass<Type<TNative>>({ kind: 'typeRef', typeArgs: [previous as Type<TNative>], base: ArrayClassType });
        }
        const arrayMembers: MemberExpression<Array<ExpressionLite>, number, ExpressionLite>[] = [];
        source.skipWhitespaceAndComments(context.tokens);
        while (true)
        {
            if (newArrayEndToken.parse(source))
                break;

            const destructure = source.read('...');
            skipTupleLabel(source, context, parser);
            if (commaToken.parse(source))
            {
                arrayMembers.push(new MemberExpression<any, any, any>(new ConstantExpression(undefined), new ConstantExpression(arrayMembers.length), false))
                source.skipWhitespaceAndComments(context.tokens);
                continue;
            }

            const member = parser.parseWithPostfix(source, context, 1);
            augmentResults(context, member)
            if (!member.success || !member.output)
                return context;

            arrayMembers.push(new MemberExpression(destructure ? new SpreadExpression(member.output as any) : member.output as any, new ConstantExpression(arrayMembers.length), false));
            source.skipWhitespaceAndComments(context.tokens);
            if (commaToken.parse(source))
            {
                source.skipWhitespaceAndComments(context.tokens);
                if (newArrayEndToken.parse(source))
                    break;
            }
            else if (newArrayEndToken.parse(source))
                break;
        }
        if (context.currentMode !== 'type')
        {
            const array = new NewExpression(...arrayMembers);
            array.newType = '['
            return context.pass(Object.assign(array, { loc: { start, end: source.getPosition() } }));
        }
        else
        {
            return context.pass<Type<TNative>>({
                kind: 'tuple',
                elements: arrayMembers.map(m => ({
                    rest: (m.source as ExpressionLite).type === 'spread',
                    type: m.source as unknown as Type<TNative>
                }))
            })
        }
    }
}

/**
 * Plugin for parsing `new` expressions (constructor calls).
 * Syntax: new ClassName(arg1, arg2, ...)
 * 
 * Leverages CallPlugin-like logic to parse arguments.
 */
export class NewObjectPlugin<TNative = string> implements ParserPlugin<Located & NewExpression<any> | Located & ObjectType<TNative>, TNative>
{

    initializeParser(parser: Parser<TNative>): void
    {
        newObjectStartToken.registerKeyword(parser);
        newObjectEndToken.registerKeyword(parser);
        colonToken.registerKeyword(parser);
        parser.registerDelimiterPair(newObjectStartToken.value, newObjectEndToken.value, 'delimiter', false);
    }

    can_parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: ExpressionLite, minPrecedence?: number): boolean
    {
        // Only match in expression mode when we see `new` keyword and no previous expression
        if (context.currentMode !== 'expressions' && context.currentMode !== 'type' && context.currentMode !== 'parameter')
            return false;
        if (previous || context.currentMode === 'expressions' && minPrecedence === 0 || context.originalMode) return false;
        const view = source.freeze();
        if (!newObjectStartToken.parse(view))
            return false;
        view.skipWhitespaceAndComments(context.tokens);
        if (!newObjectEndToken.can_parse(view))
        {
            if (desctructuringToken.can_parse(view))
                return true;
            if (newArrayStartToken.can_parse(view))
                return true;
            // `{ *g() {} }`, `{ get x() {} }`: a generator method or an accessor
            if (context.currentMode === 'expressions' && objectMethodPrefix.test(view.string.slice(view.offset, view.offset + 200)))
                return true;
            context = context.clone();

            const identifier = parser.readIdentifier(view);
            if (!identifier)
            {
                const result = parser.parseExpression(view, context.clone(), minPrecedence);
                if (!result.success || result.output?.type != ExpressionType.ConstantExpression)
                    return false;
            }
            view.skipWhitespaceAndComments(context.tokens);
            if (!optionalToken.parse(view))
                if (identifier === 'readonly')
                {
                    view.skipWhitespaceAndComments(context.tokens);
                    if (!colonToken.can_parse(view))
                    {
                        const identifier = parser.readIdentifier(view);
                        view.skipWhitespaceAndComments(context.tokens);

                        optionalToken.parse(view);
                        // context.enterMode('expressions')
                        // const identifier = asExpression(parser.parse(view, context, parser), context);
                        // if (!context.exitMode('expressions').success)
                        //     return false;
                        if (!identifier)
                            return false;

                        view.skipWhitespaceAndComments(context.tokens);

                    }
                }
        }
        else
            return true;

        if (view.char === '(')
            return FunctionDeclarationPlugin.parseParams(view, context, parser).success;

        // `{ x = 5 } = o`: only a pattern when `=` follows the closing brace (`{ x = 5 }` alone is a block)
        if (view.char === '=' && /^=(?![=>])[^;{}]*\}\s*=(?![=>])/.test(view.string.slice(view.offset)))
            return true;

        return !!colonToken.parse(view) || !!commaToken.parse(view) || !!newObjectEndToken.parse(view) || view.char === '(';
    }

    parse(source: StringCursor, context: ParseContext, parser: Parser<TNative>, previous?: Located & ExpressionLite): PipelineRunResult<Located & NewExpression<any> | Located & ObjectType<TNative>>
    {
        const start = source.getPosition();
        const readMode = context.currentMode;
        // Consume the `new` keyword
        if (!newObjectStartToken.parse(source))
            return context.reportUnrecoverableError(`Expected 'new' keyword`, source.getPosition());

        const objectMembers: MemberExpression<any, any, any>[] = [];
        let indexSignature: { keyType: Type<TNative>; valueType: Type<TNative> } | undefined;
        while (true)
        {
            source.skipWhitespaceAndComments(context.tokens);
            if (newObjectEndToken.parse(source))
                break;
            if (desctructuringToken.parse(source))
            {
                const member = parser.parseWithPostfix<ExpressionLite>(source, context, 1);
                if (!member.success || !member.output)
                    return context.reportUnrecoverableError(`Expected expression`, source.getPosition());

                objectMembers.push(new MemberExpression(new SpreadExpression(member.output) as any, new ConstantExpression('...'), false));
            }
            else if (readMode === 'expressions' && objectMethodPrefix.test(source.string.slice(source.offset, source.offset + 200)))
            {
                // `*g() {}`, `async *g() {}`, `get x() {}`, `set [k](v) {}`
                const prefixStart = source.offset;
                const prefix = source.exec(/(get|set)|(async)?\s*\*/)!;
                context.tokens.push({ start: prefixStart, end: source.offset, type: 'keyword' });
                source.skipWhitespaceAndComments(context.tokens);
                const keyStart = source.getPosition();
                let key: string | undefined = parser.readIdentifier(source) ?? readLiteralMemberName(source);
                let computedKey: ExpressionLite | undefined;
                if (key === undefined && newArrayStartToken.parse(source))
                {
                    const keyResult = parser.parseWithPostfix<ExpressionLite>(source, context, 0);
                    if (!keyResult.success || !keyResult.output)
                        return asFailure(keyResult);
                    source.skipWhitespaceAndComments(context.tokens);
                    if (!newArrayEndToken.parse(source))
                        return context.reportUnrecoverableError(`Expected ']' after computed method name`, source.getPosition());
                    key = constantKeyOf(keyResult.output);
                    if (key === undefined)
                        computedKey = keyResult.output;
                }
                if (key === undefined && !computedKey)
                    return context.reportUnrecoverableError(`Expected a method name`, source.getPosition());
                const keyEnd = source.getPosition();
                const accessor = prefix[1] as 'get' | 'set' | undefined;
                const method = this.parseObjectMethod(source, context, parser, start, !!prefix[2], !accessor);
                if (!method.success || !method.output)
                    return asFailure(method);
                // an accessor takes the object read or written as its first parameter, `this` (object-runtime.tsn calls it so)
                if (accessor)
                {
                    const any = { kind: 'primitive', name: 'any' } as unknown as Type<TNative>;
                    const declared = method.output.parameters as unknown as { name: unknown; declaredType?: unknown }[];
                    for (const parameter of declared)
                        parameter.declaredType ??= any;
                    declared.unshift({ name: 'this', declaredType: any });
                }
                const memberKey = computedKey ?? { name: key!, type: ExpressionType.ParameterExpression, loc: { start: keyStart, end: keyEnd } } satisfies ParameterExpression<any>;
                objectMembers.push(Object.assign(new MemberExpression(method.output as any, memberKey as any, false), computedKey ? { computed: true } : {}, accessor ? { accessor } : {}));
            }
            else if (readMode === 'type' && /^\[\s*[A-Za-z_$][\w$]*\s+in\s/.test(source.string.slice(source.offset)))
            {
                // Mapped type `[key in K]?: V`: approximated by an index signature over `string` (members are looked up by name)
                newArrayStartToken.parse(source);
                parser.readIdentifier(source);
                source.skipWhitespaceAndComments(context.tokens);
                source.read('in');
                source.skipWhitespaceAndComments(context.tokens);
                const keyStart = source.offset;
                const keyType = parser.parseType(source, context);
                augmentResults(context, keyType);
                if (!keyType.success || !keyType.output)
                    return context;
                // `[key in `can_${P}`]`: the literal text before the first substitution tells which names the entry covers
                const keyText = source.string.slice(keyStart, source.offset).trim();
                const keyPrefix = keyText.startsWith('`') && keyText.includes('${') ? keyText.slice(1, keyText.indexOf('${')) : undefined;
                source.skipWhitespaceAndComments(context.tokens);
                if (!newArrayEndToken.parse(source))
                    return context.reportUnrecoverableError(`Expected ']' after mapped type key`, source.getPosition());
                source.skipWhitespaceAndComments(context.tokens);
                source.read('+?') || source.read('-?') || source.read('?');
                source.skipWhitespaceAndComments(context.tokens);
                if (!colonToken.parse(source))
                    return context.reportUnrecoverableError(`Expected ':' after mapped type key`, source.getPosition());
                source.skipWhitespaceAndComments(context.tokens);
                const valueType = parser.parseType(source, context);
                augmentResults(context, valueType);
                if (!valueType.success || !valueType.output)
                    return context;
                indexSignature = { keyType: stringType as Type<TNative>, valueType: valueType.output as Type<TNative>, ...(keyPrefix !== undefined ? { keyPrefix } : {}) };
            }
            else if (readMode === 'type' && /^\[\s*[A-Za-z_$][\w$]*\s*:/.test(source.string.slice(source.offset)))
            {
                // Index signature: `[key: K]: V`
                newArrayStartToken.parse(source);
                parser.readIdentifier(source);
                source.skipWhitespaceAndComments(context.tokens);
                colonToken.parse(source);
                source.skipWhitespaceAndComments(context.tokens);
                const keyType = parser.parseType(source, context);
                augmentResults(context, keyType);
                if (!keyType.success || !keyType.output)
                    return context;
                source.skipWhitespaceAndComments(context.tokens);
                if (!newArrayEndToken.parse(source))
                    return context.reportUnrecoverableError(`Expected ']' after index signature key type`, source.getPosition());
                source.skipWhitespaceAndComments(context.tokens);
                if (!colonToken.parse(source))
                    return context.reportUnrecoverableError(`Expected ':' after index signature`, source.getPosition());
                source.skipWhitespaceAndComments(context.tokens);
                const valueType = parser.parseType(source, context);
                augmentResults(context, valueType);
                if (!valueType.success || !valueType.output)
                    return context;
                indexSignature = { keyType: keyType.output as Type<TNative>, valueType: valueType.output as Type<TNative> };
            }
            else if (newArrayStartToken.parse(source))
            {
                const identifier = parser.parseWithPostfix(source, context, 0);
                if (!identifier.success || !identifier.output)
                    return asFailure(identifier);

                // if (identifier.output.type === 'comment')
                //     continue;

                if (!newArrayEndToken.parse(source))
                    return context.reportUnrecoverableError(`Expected ']' after complex object key`, source.getPosition());

                source.skipWhitespaceAndComments(context.tokens);
                // `[key]() {}`: a method with a computed name (named as written when the name is a constant)
                if (readMode === 'expressions' && (source.char === '(' || source.char === '<'))
                {
                    const method = this.parseObjectMethod(source, context, parser, start, false, false);
                    if (!method.success || !method.output)
                        return asFailure(method);
                    const key = constantKeyOf(identifier.output);
                    objectMembers.push(key === undefined
                        ? new MemberExpression(method.output as any, identifier.output as any, false)
                        : new MemberExpression(method.output as any, { name: key, type: ExpressionType.ParameterExpression, loc: identifier.output.loc } as any, false));
                    // `[k]` is the value of `k`, not the name `k`
                    if (key === undefined)
                        Object.assign(objectMembers[objectMembers.length - 1]!, { computed: true });
                    if (commaToken.parse(source))
                        source.skipWhitespaceAndComments(context.tokens);
                    continue;
                }
                let optional = false;
                if (optionalToken.parse(source))
                {
                    optional = true;
                    source.skipWhitespaceAndComments(context.tokens);
                }

                if (!colonToken.parse(source))
                    return context.reportUnrecoverableError(`Expected ':' after complex object key`, source.getPosition());


                source.skipWhitespaceAndComments(context.tokens);

                const memberResult = parser.parseWithPostfix(source, context, 1);
                // `[1 + 1]: v`: a constant key is the property it names (`"2"`), like a written one
                const constantKey = readMode === 'expressions' ? constantKeyOf(identifier.output) : undefined;
                objectMembers.push(new MemberExpression(memberResult.output as any, (constantKey === undefined ? identifier.output : { name: constantKey, type: ExpressionType.ParameterExpression, loc: identifier.output.loc }) as any, optional));
                if (readMode === 'expressions' && constantKey === undefined)
                    Object.assign(objectMembers[objectMembers.length - 1]!, { computed: true });

            }
            else
            {
                let keyStart = source.getPosition();
                let identifier = parser.readIdentifier(source);
                if (!identifier)
                {
                    const result = parser.parse<ExpressionLite>(source, context, parser, undefined, 1);
                    if (!result.success)
                        return asFailure(result);
                    if (result.output?.type !== ExpressionType.ConstantExpression)
                        return context.reportUnrecoverableError(`Expected identifier or string literal as object key`, source.getPosition());
                    const keyValue: unknown = (result.output as ConstantExpression<unknown>).value;
                    // `{ 0: a, 1.5: b, 0x10: c }`: a number key is the text of the number (`"0"`, `"1.5"`, `"16"`)
                    if (typeof keyValue === 'number')
                        identifier = String(keyValue);
                    else if (typeof keyValue !== 'string')
                        return context.reportUnrecoverableError(`Expected identifier, string or number literal as object key`, source.getPosition());
                    else
                        identifier = keyValue;
                }
                let keyEnd = source.getPosition();


                source.skipWhitespaceAndComments(context.tokens);
                let optional = false;
                let readonly = false;
                if (optionalToken.parse(source))
                {
                    optional = true;
                    source.skipWhitespaceAndComments(context.tokens);
                }
                else if (readMode === 'type' && identifier === 'readonly' &&
                    !colonToken.can_parse(source))
                {
                    readonly = true;
                    const realId = parser.readIdentifier(source)!;
                    identifier = realId;
                    source.skipWhitespaceAndComments(context.tokens);

                    if (optionalToken.parse(source))
                    {
                        optional = true;
                    }
                }
                // `{ x = 5 } = o`: a default, only meaningful in a destructuring pattern
                if (readMode === 'expressions' && !optional && source.exec(/=(?![=>])/))
                {
                    source.skipWhitespaceAndComments(context.tokens);
                    const fallback = parser.parseWithPostfix<ExpressionLite>(source, context, 2);
                    if (!fallback.success || !fallback.output)
                        return context.reportUnrecoverableError(`Expected a default value for ${identifier}`, source.getPosition());
                    const name = { name: identifier, type: ExpressionType.ParameterExpression, loc: { start: keyStart, end: keyEnd } } satisfies ParameterExpression<any>;
                    objectMembers.push(Object.assign(new MemberExpression(name as any, { ...name } as any, false),
                        { loc: { start: keyStart, end: source.getPosition() }, patternDefault: fallback.output }));
                }
                else if (!colonToken.parse(source))
                {
                    let isAsync = false;
                    if (identifier === 'async')
                    {
                        isAsync = true;
                        const realId = parser.readIdentifier(source)!;
                        identifier = realId;
                    }
                    if (newObjectEndToken.can_parse(source) || commaToken.can_parse(source))
                    {
                        if (optional)
                            return context.reportUnrecoverableError(`Unexpected '?' when no expression is specified for ${identifier} `);
                        objectMembers.push(Object.assign(new MemberExpression(
                            { name: identifier, type: ExpressionType.ParameterExpression, loc: { start: keyStart, end: keyEnd } } satisfies ParameterExpression<any> as any,
                            { name: identifier, type: ExpressionType.ParameterExpression, loc: { start: keyStart, end: keyEnd } } satisfies ParameterExpression<any> as any, false),
                            { loc: { start: keyStart, end: keyEnd } }));
                    }
                    else
                    {
                        const signature = FunctionDeclarationPlugin.parseFunctionSignature(source, context, parser, { name: identifier, parseReturnType: true });
                        if (!signature.success)
                            return asFailure(augmentResults(context, signature));
                        // Parse body
                        if (readMode === 'expressions')
                        {
                            const bodyResult = asStatement(parser.parseStatement(source, context, 1), context);
                            if (!bodyResult.success || !bodyResult.output)
                                return asFailure(bodyResult);

                            const body = bodyResult.output as Located & BlockStatement;

                            objectMembers.push(new MemberExpression({
                                type: 'function-declaration',
                                // a method shorthand `{ m(x) { .. } }` is a function value like `m: (x) => ..` (an anonymous declaration, as the lambda parser makes)
                                name: 'anonymous<' + crypto.randomUUID() + '>',
                                isAsync,
                                generic: signature.output?.typeParams,
                                parameters: signature.output!.parameters,
                                returnType: signature.output!.returnType,
                                body,
                                exported: false,
                                loc: { start, end: source.getPosition() }
                            } satisfies (Located & FunctionDeclaration<TNative>) as any, { name: identifier, type: ExpressionType.ParameterExpression, loc: { start: keyStart, end: keyEnd } } satisfies ParameterExpression<any> as any, optional));
                        }
                        else
                            objectMembers.push(new MemberExpression({
                                type: 'function-declaration',
                                name: identifier!,
                                isAsync,
                                generic: signature.output?.typeParams,
                                parameters: signature.output!.parameters,
                                returnType: signature.output!.returnType,
                                exported: false,
                                loc: { start, end: source.getPosition() }
                            } satisfies (Located & FunctionSignature<TNative>) as any, { name: identifier, type: ExpressionType.ParameterExpression, loc: { start: keyStart, end: keyEnd } } satisfies ParameterExpression<any> as any, optional));
                    }
                }
                else
                {
                    source.skipWhitespaceAndComments(context.tokens);

                    const memberResult = parser.parseWithPostfix(source, context, 1);
                    augmentResults(context, memberResult);
                    if (!memberResult.success)
                        return context;
                    objectMembers.push(new MemberExpression(memberResult.output as any, { name: identifier, type: ExpressionType.ParameterExpression, loc: { start: keyStart, end: keyEnd } } satisfies ParameterExpression<any> as any, optional));
                }
            }

            if (commaToken.parse(source) || readMode === 'type' && semiColonToken.parse(source))
            {
                source.skipWhitespaceAndComments(context.tokens);
            }
        }
        if (readMode === 'type')
            return context.pass(
                {
                    kind: 'object',
                    callSignatures: [],
                    loc: { start, end: source.getPosition() },
                    indexSignature,
                    properties: new Map(objectMembers.map(member => [propertyKeyName(member.member), { type: typeOfMember(member.source), optional: member.optional, readonly: false }] as const))
                } as Located & ObjectType<TNative>
            )
        const object = new NewExpression(...objectMembers);
        object.newType = '{';
        return context.pass(Object.assign(object, { loc: { start, end: source.getPosition() } }));
    }

    /** the signature and body of a method shorthand (`(x) { .. }`): a function value, like `(x) => ..` */
    private parseObjectMethod(source: StringCursor, context: ParseContext, parser: Parser<TNative>, start: ReturnType<StringCursor['getPosition']>, isAsync: boolean, isGenerator: boolean): PipelineRunResult<Located & FunctionDeclaration<TNative>>
    {
        source.skipWhitespaceAndComments(context.tokens);
        const signature = FunctionDeclarationPlugin.parseFunctionSignature(source, context, parser, { name: undefined, parseReturnType: true });
        if (!signature.success || !signature.output)
            return asFailure(augmentResults(context, signature));
        const bodyResult = asStatement(parser.parseStatement(source, context, 1), context);
        if (!bodyResult.success || !bodyResult.output)
            return asFailure(bodyResult);
        return context.pass({
            type: 'function-declaration',
            name: 'anonymous<' + crypto.randomUUID() + '>',
            isAsync,
            ...(isGenerator ? { isGenerator: true } : {}),
            generic: signature.output.typeParams,
            parameters: signature.output.parameters,
            returnType: signature.output.returnType,
            body: bodyResult.output as Located & BlockStatement,
            exported: false,
            loc: { start, end: source.getPosition() }
        } satisfies (Located & FunctionDeclaration<TNative>) as Located & FunctionDeclaration<TNative>);
    }
}



/** the name of a property key node (`a`, `'a'`, `a?`): its identifier or literal value rather than `[object Object]` */
function propertyKeyName(key: unknown): string
{
    const node = key as { name?: unknown; value?: unknown } | undefined;
    if (typeof node?.name === 'string')
        return node.name;
    if (typeof node?.value === 'string' || typeof node?.value === 'number')
        return String(node.value);
    return String(key);
}

/** a member's type: type plugins hand back the `Type` itself, a type-expression wraps it in `internalType` */
function typeOfMember<TNative>(source: unknown): Type<TNative>
{
    // a method signature (`has(key: string): boolean`) is a property holding a function
    const method = source as { type?: unknown; parameters?: { name: unknown; declaredType?: unknown; optional?: boolean; rest?: boolean }[]; returnType?: unknown };
    if (method.type === 'function-declaration')
        return {
            kind: 'function',
            parameters: (method.parameters ?? []).map(parameter => ({ name: String(parameter.name), optional: !!parameter.optional, rest: !!parameter.rest, type: parameter.declaredType ?? { kind: 'primitive', name: 'unknown' } })),
            returnType: method.returnType ?? { kind: 'primitive', name: 'void' },
        } as Type<TNative>;
    const wrapper = source as { internalType?: Type<TNative>; kind?: unknown };
    return (wrapper.internalType ?? (wrapper.kind !== undefined ? wrapper : undefined)) as Type<TNative>;
}
