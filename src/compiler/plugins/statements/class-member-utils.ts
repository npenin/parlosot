/**
 * Class member parsing utilities.
 * Provides common tokens and helpers for parsing class members.
 */

import type { ParseContext, Parser, StringCursor } from '../../../parser/parser.js';
import type { Statement } from '../../../parser/statements/index.js';
import type { Expression } from '../../../parser/expressions/expression.js';
import { Token } from '../../../parser/helpers/token.js';

/**
 * Visibility modifier keywords as tokens.
 */
export const PrivateToken = new Token('private');
export const ProtectedToken = new Token('protected');
export const PublicToken = new Token('public');
export const StaticToken = new Token('static');
export const ReadonlyToken = new Token('readonly');
export const GetToken = new Token('get');
export const SetToken = new Token('set');
export const ConstructorToken = new Token('constructor');
export const AbstractToken = new Token('abstract');
export const AsyncToken = new Token('async');
export const AwaitToken = new Token('await');

/**
 * A member name, `#private` ones included. Privacy is not enforced at run time, so `#name` is an ordinary
 * member whose name cannot be mistaken for a public one.
 */
export function readMemberName<TType>(parser: Parser<TType>, source: StringCursor, context?: ParseContext): string | undefined
{
    // `[Symbol.iterator]` is the dialect's iteration protocol method; every well-known symbol names its key that way (`__name`)
    const wellKnown = source.exec(/\[\s*Symbol\.([A-Za-z]+)\s*\]/);
    if (wellKnown)
        return `__${wellKnown[1]}`;
    const hash = source.read('#');
    const name = parser.readIdentifier(source);
    if (name || hash)
        return name && hash ? `__private_${name}` : name;
    return readLiteralMemberName(source) ?? (context ? readComputedMemberName(parser, source, context) : undefined);
}

/** `'name'() {}`, `0x10 = 1`: a string literal names the member as written, a number by its text (`"16"`) */
export function readLiteralMemberName(source: StringCursor): string | undefined
{
    const text = source.exec(/(['"])((?:[^\\]|\\[\s\S])*?)\1/);
    if (text)
        return unescapeString(text[2]!);
    const number = source.exec(/(?:0[xX][\da-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)(?![\w$])/);
    return number ? String(Number(number[0].replace(/_/g, ''))) : undefined;
}

function unescapeString(text: string): string
{
    return text.replace(/\\(?:x([\da-fA-F]{2})|u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|(\r\n|[\s\S]))/g, (whole, hex: string | undefined, codePoint: string | undefined, unit: string | undefined, other: string | undefined) =>
    {
        if (hex || unit)
            return String.fromCharCode(parseInt((hex ?? unit)!, 16));
        if (codePoint)
            return String.fromCodePoint(parseInt(codePoint, 16));
        switch (other)
        {
            case 'n': return '\n';
            case 't': return '\t';
            case 'r': return '\r';
            case 'b': return '\b';
            case 'f': return '\f';
            case 'v': return '\v';
            case '0': return '\0';
            case '\n': case '\r\n': case ' ': case ' ': return '';
            default: return other!;
        }
    });
}

/**
 * `[expression]`: a computed member name, when the expression is a constant (`['a' + 1]`, `[0x10]`). A name only known
 * at run time cannot name a member of a class whose shape is static.
 */
export function readComputedMemberName<TType>(parser: Parser<TType>, source: StringCursor, context: ParseContext): string | undefined
{
    const view = source.freeze();
    if (!view.read('['))
        return undefined;
    const inner = context.clone();
    inner.enterMode('expressions');
    const expression = parser.parseExpression(view, inner, 0);
    inner.exitMode('expressions');
    view.skipWhitespaceAndComments(inner.tokens);
    if (!expression.success || !expression.output || !view.read(']'))
        return undefined;
    const value = constantKeyOf(expression.output);
    if (value === undefined)
        return undefined;
    source.offset = view.offset;
    return value;
}

/** the property key a constant expression names (`'a' + 1` → `"a1"`), as `ToPropertyKey` would give it */
export function constantKeyOf(expression: unknown): string | undefined
{
    const value = constantValueOf(expression);
    return value === undefined ? undefined : String(value);
}

function constantValueOf(expression: unknown): string | number | boolean | null | undefined
{
    const node = expression as { type?: string; value?: unknown; operator?: string; left?: unknown; right?: unknown } | undefined;
    if (node?.type === 'const')
        return typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean' || node.value === null ? node.value : undefined;
    // `Symbol.iterator`: a well-known symbol is the key `__iterator`
    const member = expression as { type?: string; source?: { type?: string; name?: unknown }; member?: { type?: string; value?: unknown } } | undefined;
    if (member?.type === 'member' && member.source?.type === 'param' && member.source.name === 'Symbol' && member.member?.type === 'const' && typeof member.member.value === 'string')
        return `__${member.member.value}`;
    if (node?.type === 'binary' && node.operator === '+')
    {
        const left = constantValueOf(node.left);
        const right = constantValueOf(node.right);
        if (left === undefined || right === undefined)
            return undefined;
        return typeof left === 'string' || typeof right === 'string' ? String(left) + String(right) : Number(left) + Number(right);
    }
    return undefined;
}

/**
 * Initialize class member tokens with the parser.
 */
export function initializeClassMemberTokens<TType>(parser: Parser<TType>): void
{
    PrivateToken.registerKeyword(parser, true);
    ProtectedToken.registerKeyword(parser, true);
    PublicToken.registerKeyword(parser, true);
    StaticToken.registerKeyword(parser, true);
    ReadonlyToken.registerKeyword(parser, true);
    GetToken.registerKeyword(parser, true);
    SetToken.registerKeyword(parser, true);
    ConstructorToken.registerKeyword(parser, true);
    AbstractToken.registerKeyword(parser);
    AsyncToken.registerKeyword(parser, true);
    AwaitToken.registerKeyword(parser);
}

type ModifierKey<T extends string> = `is${T}`;

export type ExtendableModifiers<TModifiers extends string = string> = { [key in ModifierKey<TModifiers>]?: boolean | undefined }
/**
 * Result of parsing visibility modifiers.
 */
export type Modifiers<TModifiers extends string = string> = ExtendableModifiers<TModifiers> &
{
    visibility?: 'public' | 'private' | 'protected' | undefined;
    // isStatic: boolean | undefined;
    // isReadonly: boolean | undefined;
    // isAbstract: boolean | undefined;
    // isAsync: boolean | undefined;
}

/**
 * Parse visibility, static, and readonly modifiers.
 * Consumes whitespace before and after each modifier.
 *
 * @param source - The source cursor
 * @returns The parsed modifiers
 */
export function parseModifiers<TModifier extends string>(source: StringCursor, context: ParseContext, options?: { visibility?: boolean, customModifiers?: Map<TModifier, Token> | undefined }): Modifiers<TModifier>
{
    const result: Modifiers<TModifier> = {};
    // let visibility: 'public' | 'private' | 'protected' | undefined = undefined;

    let start = source.offset;

    if (options?.visibility)
    {
        // Try to parse visibility
        if (PrivateToken.parse(source, /\s/))
        {
            result.visibility = 'private';
            source.skipWhitespaceAndComments(context.tokens);
            context.tokens.push({ start: start, end: source.offset, type: 'keyword' })
            start = source.offset;
        }
        else if (ProtectedToken.parse(source, /\s/))
        {
            result.visibility = 'protected';
            source.skipWhitespaceAndComments(context.tokens);
            context.tokens.push({ start: start, end: source.offset, type: 'keyword' })
            start = source.offset;
        }
        else if (PublicToken.parse(source, /\s/))
        {
            result.visibility = 'public';
            context.tokens.push({ start: start, end: source.offset, type: 'keyword' })
            source.skipWhitespaceAndComments(context.tokens);
            start = source.offset;
        }
    }


    let progressed = true;
    while (progressed)
    {
        progressed = false;
        source.skipWhitespaceAndComments(context.tokens);
        for (const [name, token] of options?.customModifiers?.entries() ?? [])
        {
            if (token.parse(source, /\s/))
            {
                (result as ExtendableModifiers<TModifier>)[`is${name}`] = true;
                context.tokens.push({ start: start, end: source.offset, type: 'keyword' })
                progressed = true;
                start = source.offset;
                break;
            }
        }
    }

    return result;
}
