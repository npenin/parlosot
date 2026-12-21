/** The parser plugins of the Rust subset. Infix and prefix operators are parsed by the generic plugins, from `operators.ts`. */
import type { ParseContext, Parser, StringCursor } from '../../parser/parser.js';
import type { SourceSpan } from '../../parser/types.js';
import type { PipelineRunResult } from '../../pipeline/types.js';
import { type Block, type Expression, type ExpressionStatement, type FunctionItem, type LetStatement, startOf } from './ast.js';
import { namedTypes, neverType, type RustType, unitType } from './types.js';

type Result = PipelineRunResult<any>;

const identifier = /[A-Za-z_][A-Za-z0-9_]*/y;
const numeric = /0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|[0-9][0-9_]*(?:(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9_]+)|\.[0-9][0-9_]*|\.(?![.\w]))?/y;
const suffix = /[iu](?:8|16|32|64|128|size)\b|f(?:32|64)\b/y;
const character = /'(?:\\(?:u\{([0-9a-fA-F][0-9a-fA-F_]{0,7})\}|x([0-7][0-9a-fA-F])|([nrt\\0'"]))|([^\\'\n\r\t]))'/uy;
const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', '\\': '\\', '0': '\0', "'": "'", '"': '"' };
/** attributes that change nothing in what is generated */
const lintName = String.raw`(?:(?:clippy|rustdoc)::)?[a-z_][a-z0-9_]*`;
const harmlessAttribute = new RegExp(String.raw`#!?\[\s*(?:allow|warn|expect)\s*\(\s*(?:${lintName}\s*,\s*)*${lintName}\s*(?:,\s*reason\s*=\s*"[^"\\]*"\s*)?,?\s*\)\s*\]`, 'y');
/** expressions that end a statement without `;` */
const blockLike = /(?:if|while|loop|unsafe)\b|\{|'[A-Za-z_][A-Za-z0-9_]*\s*:/y;
const reserved = new Set(('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self '
    + 'static struct super trait true type unsafe use where while abstract become box do final gen macro override priv try typeof unsized virtual yield _').split(' '));
/** words of the language the subset has no plugin for, as the start of an expression */
const unsupported = /(?:match|for|move|async|await|let|fn|struct|enum|impl|trait|mod|static|type|ref|dyn|box|yield)\b/y;

/** text of the language at the cursor, after blanks and comments */
class Reader
{
    constructor(readonly source: StringCursor, readonly context: ParseContext, readonly parser: Parser<any>) { }

    skip(): void
    {
        this.source.skipWhitespaceAndComments(this.context.tokens);
    }

    position()
    {
        this.skip();
        return this.source.getPosition();
    }

    matches(pattern: RegExp): boolean
    {
        this.skip();
        return this.source.freeze().exec(pattern) !== null && this.source.freeze().exec(pattern) !== undefined;
    }

    exec(pattern: RegExp): RegExpExecArray | undefined
    {
        this.skip();
        return (this.source.exec(pattern) as RegExpExecArray | null) ?? undefined;
    }

    read(symbol: string): boolean
    {
        this.skip();
        return this.source.read(symbol);
    }

    word(text: string): boolean
    {
        const view = this.source.freeze();
        view.skipWhitespaceAndComments([]);
        if (view.exec(identifier)?.[0] !== text)
            return false;
        this.exec(identifier);
        return true;
    }

    /** throws what `parsed` turns into the diagnostic of the parse */
    fail(message: string, at = this.position()): never
    {
        throw new SyntaxFailure(message, at);
    }

    expect(symbol: string): void
    {
        if (!this.read(symbol))
            this.fail(`expected '${symbol}'`);
    }

    name(): string
    {
        return this.exec(identifier)?.[0] ?? this.fail('expected a name');
    }

    /** a name the program gives to something */
    binding(): string
    {
        const at = this.position();
        const name = this.name();
        return reserved.has(name) ? this.fail(`'${name}' is a word of the language, not a name`, at) : name;
    }

    type(): RustType
    {
        this.skip();
        return this.output(this.parser.parseType(this.source, this.context));
    }

    expression(): Expression
    {
        this.skip();
        return this.output(this.parser.parseExpression(this.source, this.context, 1));
    }

    /** an expression that ends where its own syntax does: no operator is read after it */
    blockLike(): Expression
    {
        this.skip();
        return this.output(this.parser.parseInMode('expressions', this.source, this.context, undefined, 0));
    }

    private output<T>(result: Result): T
    {
        if (!result.success || !result.output)
            throw new SyntaxFailure();
        return result.output as T;
    }

    span(start: SourceSpan['start']): SourceSpan
    {
        return { start, end: this.source.getPosition() };
    }

    block(unsafe = false): Block
    {
        const start = this.position();
        this.expect('{');
        const statements: Block['statements'] = [];
        let tail: Expression | undefined;
        while (!this.read('}'))
        {
            if (this.source.eof)
                this.fail("expected '}'");
            if (tail)
                this.fail("expected ';' or '}'");
            if (this.read(';'))
                continue;
            this.exec(harmlessAttribute);
            const at = this.position();
            if (this.word('let'))
            {
                statements.push(this.letStatement(at));
                continue;
            }
            const endsItself = this.matches(blockLike);
            const expression = endsItself ? this.blockLike() : this.expression();
            if (this.read(';'))
                statements.push({ statementKind: 'rust-expression', expression, semicolon: true, loc: this.span(at) });
            else if (this.source.char === '}' || !endsItself)
                tail = expression;
            else
                statements.push({ statementKind: 'rust-expression', expression, semicolon: false, loc: this.span(at) } satisfies ExpressionStatement);
        }
        return { type: 'rust-block', statements, ...(tail ? { tail } : {}), ...(unsafe ? { unsafe } : {}), loc: this.span(start) };
    }

    private letStatement(start: SourceSpan['start']): LetStatement
    {
        const mutable = this.word('mut');
        const name = this.binding();
        const type = this.read(':') ? this.type() : undefined;
        const init = this.read('=') ? this.expression() : undefined;
        this.expect(';');
        return { statementKind: 'rust-let', name, mutable, ...(type ? { type } : {}), ...(init ? { init } : {}), loc: this.span(start) };
    }

    functionItem(start: SourceSpan['start'], foreign: boolean): FunctionItem
    {
        const name = this.binding();
        if (this.read('<'))
            this.fail('generic functions are not supported');
        this.expect('(');
        const parameters: FunctionItem['parameters'] = [];
        while (!this.read(')'))
        {
            if (this.read('...'))
                this.fail('variadic functions are not supported');
            const mutable = this.word('mut');
            const parameter = this.binding();
            this.expect(':');
            parameters.push({ name: parameter, mutable, type: this.type() });
            if (!this.read(','))
            {
                this.expect(')');
                break;
            }
        }
        const returnType = this.read('->') ? this.type() : unitType;
        if (foreign)
            this.expect(';');
        const body = foreign ? undefined : this.block();
        return { statementKind: 'rust-fn', name, parameters, returnType, ...(body ? { body } : {}), loc: this.span(start) };
    }
}

const checkedTexts = new WeakMap<object, true>();
const docComment = /\/\/\/(?!\/)[^\n]*|\/\/![^\n]*|\/\*\*(?![*\/])[\s\S]*?\*\/|\/\*![\s\S]*?\*\/|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\\n])'|[{}]/g;
const itemStart = /^\s*(?:(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|#!?\[[^\]]*\])\s*)*(?:pub\b|fn\b|const\b|extern\b|unsafe\b|static\b|struct\b|enum\b|union\b|type\b|trait\b|impl\b|mod\b|use\b)/;

/**
 * Doc comments are attributes of what follows them: only an item can have one here (`//!` only at the start of the file).
 * Elsewhere `rustc` refuses some (a doc comment before `}` documents nothing) and warns about others: all are refused.
 */
function checkDocComments(reader: Reader): void
{
    const text = reader.source.string;
    // (once per text: the parser asks this plugin for each item)
    const key = reader.source as unknown as { string: string };
    if (checkedTexts.has(key) || reader.source.offset > 0 && /\S/.test(text.slice(0, reader.source.offset).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')))
        return;
    checkedTexts.set(key, true);
    // the brace levels that hold items: the file, and the blocks of `extern`
    const holdsItems: boolean[] = [true];
    let innerAllowed = true;
    for (const match of text.matchAll(docComment))
    {
        const token = match[0];
        const at = match.index;
        if (token === '{')
        {
            holdsItems.push(/extern\s*"C"\s*$/.test(text.slice(Math.max(0, at - 40), at)));
            innerAllowed = false;
            continue;
        }
        if (token === '}')
        {
            holdsItems.pop();
            continue;
        }
        const inner = token.startsWith('//!') || token.startsWith('/*!');
        const outer = token.startsWith('///') && !token.startsWith('////') || token.startsWith('/**') && token !== '/**/' && !token.startsWith('/***');
        if (!inner && !outer)
        {
            if (!token.startsWith('/') && !token.startsWith('"') && !token.startsWith("'"))
                innerAllowed = false;
            continue;
        }
        const position = { ...reader.source.getPosition(), offset: at };
        if (token.includes('\r'))
            reader.fail('bare CR not allowed in doc-comment', position);
        if (inner ? !innerAllowed : !holdsItems.at(-1) || !itemStart.test(text.slice(at + token.length)))
            reader.fail('this doc comment documents nothing an item of this subset can be', position);
    }
}

/** without a message: what went wrong is already reported */
class SyntaxFailure extends Error
{
    constructor(readonly reason?: string, readonly at?: SourceSpan['start'])
    {
        super(reason);
    }
}

/** a plugin for what starts at the cursor in one parser mode */
function syntax(mode: string, starts: RegExp | undefined, parse: (reader: Reader, start: SourceSpan['start'], previous?: any) => unknown, extra: object = {})
{
    return {
        can_parse(source: StringCursor, context: ParseContext, _parser: unknown, previous?: unknown): boolean
        {
            if (context.currentMode !== mode || previous)
                return false;
            const view = source.freeze();
            view.skipWhitespaceAndComments([]);
            return !starts || !!view.exec(starts);
        },
        parse(source: StringCursor, context: ParseContext, parser: Parser<any>, previous?: unknown): Result
        {
            const reader = new Reader(source, context, parser);
            try
            {
                return context.pass(parse(reader, reader.position(), previous));
            }
            catch (error)
            {
                if (!(error instanceof SyntaxFailure))
                    throw error;
                return error.reason ? context.reportUnrecoverableError(error.reason, error.at) : context;
            }
        },
        ...extra,
    };
}

const expression = (starts: RegExp, parse: (reader: Reader, start: SourceSpan['start']) => unknown) => syntax('expressions', starts, parse);

function integer(text: string): bigint
{
    return BigInt(text.replaceAll('_', ''));
}

function labelled(reader: Reader): string | undefined
{
    const at = reader.position();
    const label = reader.exec(/'([A-Za-z_][A-Za-z0-9_]*)(?!')/y)?.[1];
    if (label && (reserved.has(label) || label === 'static'))
        reader.fail(`labels cannot use keyword names ('${label})`, at);
    return label;
}

const breakEnds = /[;})\],]/y;

export const syntaxPlugins = [
    // the comments of the language
    { initializeParser(parser: Parser<any>): void { parser.setComments(['//'], [['/*', '*/']]); } },

    syntax('declaration', undefined, (reader, start) =>
    {
        checkDocComments(reader);
        while (reader.exec(harmlessAttribute));
        const at = reader.position();
        if (reader.word('fn'))
            return reader.functionItem(at, false);
        if (reader.word('const'))
        {
            const name = reader.binding();
            reader.expect(':');
            const type = reader.type();
            reader.expect('=');
            const value = reader.expression();
            reader.expect(';');
            return { statementKind: 'rust-const', name, type, value, loc: reader.span(start) };
        }
        reader.word('unsafe');
        if (reader.word('extern'))
        {
            if (!reader.exec(/"C"/y))
                reader.fail('only `extern "C"` blocks are supported');
            reader.expect('{');
            const statements: FunctionItem[] = [];
            while (!reader.read('}'))
            {
                const item = reader.position();
                if (!reader.word('fn'))
                    reader.fail('expected a function');
                statements.push(reader.functionItem(item, true));
            }
            // (the parser adds the statements of such a group to the program one by one)
            return { statementKind: 'block', variableDeclarationGroup: true, statements, loc: reader.span(start) };
        }
        return reader.fail('this item is not supported: only `fn`, `const` and `extern "C"` are', at);
    }),

    syntax('type', undefined, reader =>
    {
        if (reader.read('!'))
            return neverType;
        if (reader.read('('))
        {
            reader.expect(')');
            return unitType;
        }
        const at = reader.position();
        const name = reader.exec(identifier)?.[0];
        return name && namedTypes.get(name) || reader.fail(`type ${name ? `'${name}' ` : ''}is not supported`, at);
    }),

    expression(/[0-9]/y, (reader, start) =>
    {
        const text = reader.exec(numeric)![0];
        const decimal = !/^0[xob]/.test(text);
        const name = reader.source.exec(suffix)?.[0];
        if (reader.source.char && /[A-Za-z0-9_]/.test(reader.source.char))
            reader.fail('invalid suffix for a number literal');
        const type = name ? namedTypes.get(name) : undefined;
        const float = decimal && /[.eE]/.test(text) || type?.kind === 'float';
        return {
            type: 'rust-literal', literal: float ? 'float' : 'int', value: float ? Number(text.replaceAll('_', '')) : integer(text),
            ...(type ? { suffix: type } : {}), loc: reader.span(start),
        };
    }),

    expression(character, (reader, start) =>
    {
        const [, unicode, hexadecimal, escape, plain] = reader.exec(character)!;
        const code = unicode || hexadecimal ? parseInt((unicode ?? hexadecimal)!.replaceAll('_', ''), 16) : (escape ? escapes[escape]! : plain!).codePointAt(0)!;
        if (code > 0x10ffff || code >= 0xd800 && code <= 0xdfff || (unicode ?? '').replaceAll('_', '').length > 6)
            reader.fail('invalid unicode character escape', start);
        return { type: 'rust-literal', literal: 'char', value: BigInt(code), loc: reader.span(start) };
    }),

    syntax('expressions', /[A-Za-z_]/y, (reader, start) =>
    {
        if (reader.matches(unsupported))
            reader.fail(`'${reader.name()}' is not supported here`, start);
        const path = [reader.name()];
        if (path[0] === 'true' || path[0] === 'false')
            return { type: 'rust-literal', literal: 'bool', value: path[0] === 'true', loc: reader.span(start) };
        while (reader.source.read('::'))
            path.push(reader.name());
        if (reader.source.char === '!' && reader.source.string[reader.source.offset + 1] !== '=')
            reader.fail(`macros are not supported ('${path.join('::')}!')`, start);
        return { type: 'rust-path', path, loc: reader.span(start) };
    }, { precedence: -1 }),

    expression(/\(/y, (reader, start) =>
    {
        reader.expect('(');
        if (reader.read(')'))
            return { type: 'rust-unit', loc: reader.span(start) };
        const inner = reader.expression();
        if (reader.read(','))
            reader.fail('tuples are not supported', start);
        reader.expect(')');
        // (`rustc` keeps no node for the parentheses, but says the expression starts at the first one)
        return Object.assign(inner, { parenthesis: start });
    }),

    expression(/\{/y, reader => reader.block()),
    expression(/unsafe\b/y, reader =>
    {
        reader.word('unsafe');
        return reader.block(true);
    }),

    expression(/if\b/y, function parseIf(reader, start): unknown
    {
        reader.word('if');
        const condition = reader.expression();
        const then = reader.block();
        const otherwise = reader.word('else') ? reader.matches(/if\b/y) ? parseIf(reader, reader.position()) : reader.block() : undefined;
        return { type: 'rust-if', condition, then, ...(otherwise ? { else: otherwise } : {}), loc: reader.span(start) };
    }),

    expression(/(?:'[A-Za-z_][A-Za-z0-9_]*\s*:\s*)?(?:while|loop)\b/y, (reader, start) =>
    {
        const label = labelled(reader);
        if (label)
            reader.expect(':');
        const named = label ? { label } : {};
        if (reader.word('loop'))
            return { type: 'rust-loop', body: reader.block(), ...named, loc: reader.span(start) };
        reader.word('while');
        const condition = reader.expression();
        return { type: 'rust-while', condition, body: reader.block(), ...named, loc: reader.span(start) };
    }),

    expression(/(?:break|continue|return)\b/y, (reader, start) =>
    {
        const keyword = reader.name();
        const label = keyword !== 'return' ? labelled(reader) : undefined;
        const value = keyword !== 'continue' && !reader.matches(breakEnds) ? reader.expression() : undefined;
        return { type: `rust-${keyword}`, ...(label ? { label } : {}), ...(value ? { value } : {}), loc: reader.span(start) };
    }),

    // a call follows its callee
    {
        ...syntax('expressions', undefined, (reader, _start, callee: Expression) =>
        {
            reader.expect('(');
            const args: Expression[] = [];
            while (!reader.read(')'))
            {
                args.push(reader.expression());
                if (!reader.read(','))
                {
                    reader.expect(')');
                    break;
                }
            }
            return { type: 'rust-call', callee, args, loc: reader.span(startOf(callee)) };
        }),
        isPostfix: true,
        can_parse(source: StringCursor, context: ParseContext, _parser: unknown, previous?: Expression): boolean
        {
            return context.currentMode === 'expressions' && previous?.type === 'rust-path' && source.char === '(';
        },
    },
];
