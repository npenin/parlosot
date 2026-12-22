/** The parser plugins of the Rust subset. Infix and prefix operators are parsed by the generic plugins, from `operators.ts`. */
import type { ParseContext, Parser, StringCursor } from '../../parser/parser.js';
import type { SourceSpan } from '../../parser/types.js';
import type { PipelineRunResult } from '../../pipeline/types.js';
import { type Block, type Expression, type ExpressionStatement, type FunctionItem, type ImplItem, type LetStatement, type Pattern, type RustItem, startOf, type StructItem, type UseItem, type Visibility } from './ast.js';
import { derivable, namedTypes, neverType, type RustType, tupleType, unitType } from './types.js';

type Result = PipelineRunResult<any>;

const identifier = /[A-Za-z_][A-Za-z0-9_]*/y;
const numeric = /0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|[0-9][0-9_]*(?:(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9_]+)|\.[0-9][0-9_]*|\.(?![.\w]))?/y;
const suffix = /[iu](?:8|16|32|64|128|size)\b|f(?:32|64)\b/y;
const character = /'(?:\\(?:u\{([0-9a-fA-F][0-9a-fA-F_]{0,7})\}|x([0-7][0-9a-fA-F])|([nrt\\0'"]))|([^\\'\n\r\t]))'/uy;
const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', '\\': '\\', '0': '\0', "'": "'", '"': '"' };
/** attributes that change nothing in what is generated */
const lintName = String.raw`(?:(?:clippy|rustdoc)::)?[a-z_][a-z0-9_]*`;
/** attributes about warnings: they change nothing in what is generated (`deny` can refuse a program: not supported) */
const lintAttribute = new RegExp(String.raw`(?:allow|warn|expect)\s*\(\s*(?:${lintName}\s*,\s*)*${lintName}\s*(?:,\s*reason\s*=\s*"[^"\\]*"\s*)?,?\s*\)`, 'y');
/** how an item can start (in a block, where an expression can too) */
const itemWord = /(?:pub|fn|static|mod|use|extern|struct|impl)\b|const\s+(?!\{)|unsafe\s+(?:fn|extern)\b|type\s+\w/y;

/** conditions stable Rust refuses */
export const gatedConfiguration = new Set(['overflow_checks', 'ub_checks', 'sanitize', 'sanitizer_cfi_generalize_pointers', 'sanitizer_cfi_normalize_integers', 'relocation_model',
    'target_thread_local', 'target_has_atomic_equal_alignment', 'target_has_atomic_load_store', 'target_has_reliable_f16', 'target_has_reliable_f128', 'target_object_format', 'version', 'emscripten_wasm_eh', 'contract_checks', 'fmt_debug', 'rustfmt', 'clippy', 'bootstrap']);

/** what the command line and the attributes of the file say about the crate */
export interface CrateOptions
{
    edition: number;
    cfg: Set<string>;
    crateType?: string;
}

interface Attributes
{
    /** `cfg` keeps what they are on */
    present: boolean;
    /** one of them is about the kind of item it is on */
    effect?: boolean;
    inline?: 'hint' | 'never';
    cold?: boolean;
    mustUse?: boolean;
    derives?: string[];
}

/** what the expression being read is part of */
interface Surroundings { /** in the condition of an `if` or a `while`, `a {` starts the block */ condition: boolean }

/** expressions that end a statement without `;` */
const blockLike = /(?:if|while|loop|unsafe)\b|\{|'[A-Za-z_][A-Za-z0-9_]*\s*:/y;
const reserved = new Set(('as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self '
    + 'static struct super trait true type unsafe use where while abstract become box do final macro override priv typeof unsized virtual yield _').split(' '));
/** words that became one in a later edition */
const reservedSince = new Map([['async', 2018], ['await', 2018], ['dyn', 2018], ['try', 2018], ['gen', 2024]]);
const isReserved = (name: string, edition: number): boolean => reserved.has(name) || edition >= (reservedSince.get(name) ?? Infinity);

/** words of the language the subset has no plugin for, as the start of an expression */
const unsupported = /(?:match|for|move|async|await|let|fn|struct|enum|impl|trait|mod|static|type|ref|dyn|box|yield)\b/y;

/** text of the language at the cursor, after blanks and comments */
class Reader
{
    constructor(readonly source: StringCursor, readonly context: ParseContext, readonly parser: Parser<any>, readonly crate: CrateOptions, private readonly around: Surroundings) { }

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

    /** `a::b`; the first segment is empty for `::a` */
    path(): string[]
    {
        const path = this.read('::') ? ['', this.name()] : [this.name()];
        if (!path[0] && /^(?:self|super|crate|Self)$/.test(path[1]!))
            this.fail(`a path that starts with '::' cannot go on with '${path[1]}'`);
        while (this.source.read('::'))
            path.push(this.name());
        return path;
    }

    /** a name the program gives to something */
    binding(): string
    {
        const at = this.position();
        const name = this.name();
        return isReserved(name, this.crate.edition) ? this.fail(`'${name}' is a word of the language, not a name`, at) : name;
    }

    /** reads something in its own brackets (or, for a condition, up to its block) */
    within<T>(condition: boolean, read: () => T): T
    {
        const outer = this.around.condition;
        this.around.condition = condition;
        try
        {
            return read();
        }
        finally
        {
            this.around.condition = outer;
        }
    }

    condition(): Expression
    {
        return this.within(true, () => this.expression());
    }

    /** can `a {` be the value of a struct here? */
    get structs(): boolean
    {
        return !this.around.condition;
    }

    /** what is between brackets, separated by commas; `one` reads each */
    list(end: string, one: () => void): /** ends with a comma */ boolean
    {
        return this.within(false, () =>
        {
            for (let comma = false; ; comma = true)
            {
                if (this.read(end))
                    return comma;
                one();
                if (!this.read(','))
                {
                    this.expect(end);
                    return false;
                }
            }
        });
    }

    args(): Expression[]
    {
        const args: Expression[] = [];
        this.expect('(');
        this.list(')', () => void args.push(this.expression()));
        return args;
    }

    /** the name of a field: `a`, or `0` in a tuple */
    field(): string
    {
        return this.exec(/(?:0|[1-9][0-9]*)(?![A-Za-z0-9_])/y)?.[0] ?? this.binding();
    }

    pattern(): Pattern
    {
        const start = this.position();
        const elements: Pattern[] = [];
        let rest: number | undefined;
        const element = (): void =>
        {
            if (this.read('..'))
            {
                if (rest !== undefined || this.matches(/[=.]/y))
                    this.fail("'..' can be here only once");
                rest = elements.length;
            }
            else
                elements.push(this.pattern());
        };
        if (this.read('('))
        {
            const comma = this.list(')', element);
            if (elements.length === 1 && !comma && rest === undefined)
                return elements[0]!;
            return { pattern: 'tuple', elements, ...(rest === undefined ? {} : { rest }), loc: this.span(start) };
        }
        if (this.word('mut'))
            return { pattern: 'name', name: this.binding(), mutable: true, loc: this.span(start) };
        if (this.word('_'))
            return { pattern: 'any', loc: this.span(start) };
        const path = this.matches(/\w+\s*(?:::|\(|\{)/y) || this.matches(/::/y) ? this.path() : [this.binding()];
        if (this.read('('))
        {
            this.list(')', element);
            return { pattern: 'tuple', path, elements, ...(rest === undefined ? {} : { rest }), loc: this.span(start) };
        }
        if (this.read('{'))
        {
            const names: string[] = [];
            let open = false;
            this.list('}', () =>
            {
                if (open)
                    this.fail("expected '}'");
                if (this.read('..'))
                {
                    open = true;
                    if (!this.matches(/\}/y))
                        this.fail("expected '}'");
                    return;
                }
                const at = this.position();
                const mutable = this.word('mut');
                const name = this.field();
                names.push(name);
                if (!mutable && this.read(':'))
                    elements.push(this.pattern());
                else if (/^[0-9]/.test(name))
                    this.fail("expected ':'");
                else
                    elements.push({ pattern: 'name', name, mutable, loc: this.span(at) });
            });
            return { pattern: 'struct', path, names, elements, open, loc: this.span(start) };
        }
        if (path.length !== 1)
            this.fail('this pattern is not supported', start);
        return { pattern: 'name', name: path[0]!, mutable: false, loc: this.span(start) };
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
        return this.within(false, () => this.blockBody(unsafe));
    }

    private blockBody(unsafe: boolean): Block
    {
        const start = this.position();
        this.expect('{');
        const statements: Block['statements'] = [];
        const items: RustItem[] = [];
        let tail: Expression | undefined;
        while (!this.read('}'))
        {
            if (this.source.eof)
                this.fail("expected '}'");
            if (tail)
                this.fail("expected ';' or '}'");
            if (this.read(';'))
                continue;
            const attributes = this.attributes();
            const at = this.position();
            if (this.matches(itemWord))
            {
                items.push(...this.item(attributes));
                continue;
            }
            if (attributes.effect || !attributes.present)
                this.fail('this attribute is not supported on a statement', at);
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
        return { type: 'rust-block', statements, ...(items.length ? { items } : {}), ...(tail ? { tail } : {}), ...(unsafe ? { unsafe } : {}), loc: this.span(start) };
    }

    private letStatement(start: SourceSpan['start']): LetStatement
    {
        const pattern = this.pattern();
        const type = this.read(':') ? this.type() : undefined;
        const init = this.read('=') ? this.expression() : undefined;
        this.expect(';');
        return { statementKind: 'rust-let', pattern, ...(type ? { type } : {}), ...(init ? { init } : {}), loc: this.span(start) };
    }

    /** the attributes in front of something, `cfg` already decided */
    attributes(inner = false): Attributes
    {
        const result: Attributes = { present: true };
        for (;;)
        {
            const at = this.position();
            const head = this.source.freeze().exec(inner ? /#!\s*\[/y : /#\s*\[/y);
            if (!head)
                return result;
            this.exec(inner ? /#!\s*\[/y : /#\s*\[/y);
            this.attribute(result, at, inner);
            this.expect(']');
        }
    }

    private attribute(into: Attributes, at: SourceSpan['start'], inner: boolean): void
    {
        const rest = this.source.freeze();
        rest.skipWhitespaceAndComments([]);
        const lint = rest.exec(lintAttribute) as RegExpExecArray | null;
        if (lint)
        {
            this.exec(lintAttribute);
            return;
        }
        const name = this.name();
        switch (name)
        {
            case 'cfg':
                this.expect('(');
                into.present = this.configuration() && into.present;
                this.read(',');
                return this.expect(')');
            case 'cfg_attr':
            {
                this.expect('(');
                const applies = this.configuration();
                this.expect(',');
                while (!this.read(')'))
                {
                    this.attribute(applies ? into : { present: true }, at, inner);
                    if (!this.read(',') && !this.matches(/\)/y))
                        this.fail("expected ')'");
                }
                return;
            }
            case 'crate_type':
                if (inner && this.read('='))
                {
                    const type = this.exec(/"(\w+)"/y)?.[1];
                    if (type === 'lib' || type === 'rlib' || type === 'bin')
                    {
                        // (the command line wins)
                        this.crate.crateType ??= type;
                        return;
                    }
                }
                break;
            case 'inline':
                if (!inner && !this.matches(/\(/y))
                {
                    into.inline = 'hint';
                    into.effect = true;
                    return;
                }
                if (!inner && this.exec(/\(\s*never\s*\)/y))
                {
                    into.inline = 'never';
                    into.effect = true;
                    return;
                }
                break;
            case 'cold':
                if (!inner && this.matches(/\]/y))
                {
                    into.cold = into.effect = true;
                    return;
                }
                break;
            case 'must_use':
                if (!inner && (this.matches(/\]/y) || this.exec(/=\s*"[^"\\]*"/y)))
                {
                    into.effect = into.mustUse = true;
                    return;
                }
                break;
            case 'derive':
                if (!inner && this.read('('))
                {
                    into.effect = true;
                    into.derives ??= [];
                    this.list(')', () =>
                    {
                        const trait = this.name();
                        if (!derivable.has(trait) || into.derives!.includes(trait))
                            this.fail(`deriving '${trait}' is not supported here`, at);
                        into.derives!.push(trait);
                    });
                    return;
                }
                break;
        }
        this.fail(`attribute '${name}' is not supported`, at);
    }

    /** a condition of `cfg` */
    private configuration(): boolean
    {
        const name = this.name();
        if ((name === 'all' || name === 'any' || name === 'not') && this.read('('))
        {
            const parts: boolean[] = [];
            while (!this.read(')'))
            {
                parts.push(this.configuration());
                if (!this.read(',') && !this.matches(/\)/y))
                    this.fail("expected ')'");
            }
            if (name === 'not' && parts.length !== 1)
                this.fail("'not' takes one condition");
            return name === 'all' ? parts.every(Boolean) : name === 'any' ? parts.some(Boolean) : !parts[0];
        }
        if (gatedConfiguration.has(name) || ['crate', 'self', 'super', 'Self'].includes(name))
            this.fail(`the condition '${name}' is not supported`);
        if (this.matches(/\(/y))
            this.fail(`the condition '${name}(…)' is not supported`);
        if (name === 'true' || name === 'false')
            return name === 'true';
        if (this.read('='))
        {
            const value = this.exec(/"([^"\\]*)"/y)?.[1] ?? this.fail('expected a text');
            return this.crate.cfg.has(`${name}="${value}"`);
        }
        return this.crate.cfg.has(name);
    }

    private visibility(): Visibility
    {
        if (!this.word('pub'))
            return undefined;
        const scope = this.exec(/\(\s*(?:(crate|self|super)|in\s+(\w+(?:::\w+)*))\s*\)/y);
        return scope ? (scope[1] ?? scope[2]!).split('::') : 'pub';
    }

    /** the items one declaration makes: none when `cfg` leaves it out, several for `use a::{b, c}` and `extern "C" { … }` */
    item(attributes = this.attributes(), inImpl = false): RustItem[]
    {
        if (!attributes.present)
        {
            // (it is not part of the program, but has to be written correctly)
            this.item({ present: true }, inImpl);
            return [];
        }
        const start = this.position();
        const visibility = this.visibility();
        const common = visibility ? { visibility } : {};
        const plain = (): void => void (attributes.effect && this.fail('this attribute is not supported on this item', start));
        const isConst = this.matches(/const\s+(?:unsafe\s+)?fn\b/y) && this.word('const');
        const unsafe = this.matches(/unsafe\s+(?:fn|extern)\b/y) && this.word('unsafe');
        if (attributes.derives && !this.matches(/struct\b/y))
            this.fail('only a struct can derive a trait here', start);
        if (this.word('fn'))
            return [{
                ...this.functionItem(start, false, inImpl), ...common, ...(unsafe ? { unsafe } : {}), ...(isConst ? { constant: true } : {}),
                ...(attributes.inline ? { inline: attributes.inline } : {}), ...(attributes.cold ? { cold: true } : {}),
            }];
        if (isConst)
            this.fail('expected a function');
        if (!unsafe && !inImpl && this.word('struct'))
        {
            if (attributes.inline || attributes.cold)
                plain();
            return [{ ...this.structItem(start), ...common, derives: attributes.derives ?? [] }];
        }
        plain();
        if (!unsafe && !inImpl && !visibility && this.word('impl'))
            return [this.implItem(start)];
        if (this.word('extern'))
        {
            if (visibility || !this.exec(/"C"/y) && !this.matches(/\{/y))
                this.fail('only `extern "C"` blocks are supported');
            if (this.crate.edition >= 2024 && !unsafe)
                this.fail('extern blocks must be unsafe', start);
            this.expect('{');
            const functions: RustItem[] = [];
            while (!this.read('}'))
            {
                const own = this.attributes();
                if (own.effect || !own.present)
                    this.fail('this attribute is not supported here');
                const at = this.position();
                const seen = this.visibility();
                const safe = unsafe && this.word('safe');
                if (unsafe && !safe)
                    this.word('unsafe');
                if (!this.word('fn'))
                    this.fail('expected a function');
                functions.push({ ...this.functionItem(at, true), ...(seen ? { visibility: seen } : {}), ...(safe ? {} : { unsafe: true }) });
            }
            return functions;
        }
        if (unsafe)
            this.fail('expected a function');
        if (this.word('const') || this.word('static'))
        {
            const isStatic = this.source.string.slice(start.offset, this.source.offset).endsWith('static');
            const mutable = isStatic && this.word('mut');
            const name = !isStatic && this.word('_') ? '_' : this.binding();
            this.expect(':');
            const type = this.type();
            this.expect('=');
            const value = this.expression();
            this.expect(';');
            return [isStatic ? { statementKind: 'rust-static', name, mutable, type, value, ...common, loc: this.span(start) }
                : { statementKind: 'rust-const', name, type, value, ...common, loc: this.span(start) }];
        }
        if (this.word('type'))
        {
            const name = this.binding();
            if (this.read('<'))
                this.fail('generic types are not supported');
            this.expect('=');
            const type = this.type();
            this.expect(';');
            return [{ statementKind: 'rust-type', name, type, ...common, loc: this.span(start) }];
        }
        if (this.word('mod'))
        {
            const name = this.binding();
            if (this.read(';'))
                this.fail('modules in files of their own are not supported', start);
            this.expect('{');
            const inner = this.attributes(true);
            if (inner.effect || !inner.present)
                this.fail('this attribute is not supported here');
            const items: RustItem[] = [];
            while (!this.read('}'))
                items.push(...this.item());
            return [{ statementKind: 'rust-mod', name, items, ...common, loc: this.span(start) }];
        }
        if (this.word('use'))
        {
            const global = this.read('::');
            if (global && this.matches(/(?:self|super|crate)\b/y))
                this.fail("a path that starts with '::' cannot go on with this");
            const uses = this.useTree([], start).map(use => ({ ...use, ...common, ...(global ? { global } : {}) }));
            this.expect(';');
            return uses;
        }
        return this.fail('this item is not supported: only functions, constants, statics, type aliases, modules, `use` and `extern "C"` are', start);
    }

    private useTree(prefix: string[], start: SourceSpan['start']): UseItem[]
    {
        if (this.read('*'))
            return [{ statementKind: 'rust-use', name: '*', path: prefix, glob: true, loc: this.span(start) }];
        if (this.read('{'))
        {
            const uses: UseItem[] = [];
            if (this.read('}'))
                return prefix.length ? [{ statementKind: 'rust-use', name: '', path: prefix, glob: true, empty: true, loc: this.span(start) }] : [];
            while (!this.read('}'))
            {
                uses.push(...this.useTree(prefix, this.position()));
                if (!this.read(',') && !this.matches(/\}/y))
                    this.fail("expected ',' or '}'");
            }
            return uses;
        }
        const at = this.position();
        const segment = this.name();
        if (isReserved(segment, this.crate.edition) && !(segment === 'self' || !prefix.length && segment === 'crate' || segment === 'super' && prefix.every(part => part === 'super' || part === 'self')))
            this.fail(`'${segment}' is not a name`, at);
        if (this.read('::'))
            return this.useTree([...prefix, segment], start);
        const last = segment === 'self' && prefix.length ? prefix : [...prefix, segment];
        const alias = this.word('as') ? this.word('_') ? '_' : this.binding() : undefined;
        if (!alias && ['self', 'super', 'crate'].includes(last.at(-1)!))
            this.fail('this import needs a name of its own', at);
        return [{ statementKind: 'rust-use', name: alias ?? last.at(-1)!, path: last, loc: this.span(start), ...(segment === 'self' && prefix.length ? { moduleOnly: true } : {}) }];
    }

    private structItem(start: SourceSpan['start']): StructItem
    {
        const name = this.binding();
        if (this.matches(/<|where\b/y))
            this.fail('generic types are not supported');
        const fields: StructItem['fields'] = [];
        /** a field, unless `cfg` leaves it out */
        const field = (named: boolean): void =>
        {
            const { effect, present } = this.attributes();
            if (effect)
                this.fail('this attribute is not supported on a field');
            const visibility = this.visibility();
            const own = named ? this.binding() : String(fields.length);
            if (named)
                this.expect(':');
            const type = this.type();
            if (present)
                fields.push({ name: own, type, ...(visibility ? { visibility } : {}) });
        };
        let form: StructItem['form'] = 'unit';
        if (this.read('{'))
        {
            form = 'named';
            this.list('}', () => field(true));
        }
        else
        {
            if (this.read('('))
            {
                form = 'tuple';
                this.list(')', () => field(false));
            }
            this.expect(';');
        }
        return { statementKind: 'rust-struct', name, form, fields, derives: [], loc: this.span(start) };
    }

    private implItem(start: SourceSpan['start']): ImplItem
    {
        if (this.matches(/<|!/y))
            this.fail('generic types are not supported');
        const type = this.type();
        if (this.matches(/for\b|where\b|</y))
            this.fail('traits are not supported');
        this.expect('{');
        const inner = this.attributes(true);
        if (inner.effect || !inner.present)
            this.fail('this attribute is not supported here');
        const items: ImplItem['items'] = [];
        while (!this.read('}'))
            for (const item of this.item(undefined, true))
            {
                if (item.statementKind !== 'rust-fn' && item.statementKind !== 'rust-const' || !item.name || item.name === '_')
                    this.fail('only functions and constants can be in an `impl`', start);
                items.push(item);
            }
        return { statementKind: 'rust-impl', name: '', type, items, loc: this.span(start) };
    }

    functionItem(start: SourceSpan['start'], foreign: boolean, inImpl = false): FunctionItem
    {
        const name = this.binding();
        if (this.read('<'))
            this.fail('generic functions are not supported');
        this.expect('(');
        const parameters: FunctionItem['parameters'] = [];
        let method = false;
        this.list(')', () =>
        {
            const at = this.position();
            if (this.read('...'))
                this.fail('variadic functions are not supported');
            if (inImpl && !parameters.length)
            {
                const self = this.exec(/(?:(mut)\s+)?self\b(?!\s*::)/y);
                if (self)
                {
                    method = true;
                    const pattern: Pattern = { pattern: 'name', name: 'self', mutable: !!self[1], loc: this.span(at) };
                    const type: RustType = this.read(':') ? this.type() : { kind: 'path', name: 'Self', path: ['Self'], loc: this.span(at) };
                    parameters.push({ pattern, type });
                    return;
                }
            }
            const pattern = this.pattern();
            if (foreign && (pattern.pattern !== 'name' || pattern.mutable) && pattern.pattern !== 'any')
                this.fail('patterns are not allowed in functions without a body', at);
            this.expect(':');
            parameters.push({ pattern, type: this.type() });
        });
        const returnType = this.read('->') ? this.type() : unitType;
        if (foreign)
            this.expect(';');
        const body = foreign ? undefined : this.block();
        return { statementKind: 'rust-fn', name, parameters, returnType, ...(method ? { method } : {}), ...(body ? { body } : {}), loc: this.span(start) };
    }
}

const checkedTexts = new WeakMap<object, true>();
const docComment = /\/\/\/(?!\/)[^\n]*|\/\/![^\n]*|\/\*\*(?![*\/])[\s\S]*?\*\/|\/\*![\s\S]*?\*\/|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\\n])'|[{}]/g;
const itemStart = /^\s*(?:(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|#!?\[[^\]]*\])\s*)*(?:pub\b|fn\b|const\b|extern\b|unsafe\b|static\b|struct\b|enum\b|union\b|type\b|trait\b|impl\b|mod\b|use\b)/;
const fieldStart = /^\s*(?:(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/|#\[[^\]]*\])\s*)*(?:pub\b|\w+\s*:)/;

/**
 * Doc comments are attributes of what follows them: only an item can have one here (`//!` only at the start of the file).
 * Elsewhere `rustc` refuses some (a doc comment before `}` documents nothing) and warns about others: all are refused.
 */
function checkDocComments(reader: Reader): void
{
    const text = reader.source.string;
    const bidirectional = text.search(/[\u202a-\u202e\u2066-\u2069]/);
    if (bidirectional >= 0)
        reader.fail('a character here changes the direction text is shown in');
    // (once per text: the parser asks this plugin for each item)
    const key = reader.source as unknown as { string: string };
    if (checkedTexts.has(key) || reader.source.offset > 0 && /\S/.test(text.slice(0, reader.source.offset).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')))
        return;
    checkedTexts.set(key, true);
    // the brace levels that hold items: the file, and the blocks of `extern`
    const holdsItems: (boolean | 'fields')[] = [true];
    let innerAllowed = true;
    for (const match of text.matchAll(docComment))
    {
        const token = match[0];
        const at = match.index;
        if (token === '{')
        {
            const before = text.slice(Math.max(0, at - 80), at);
            holdsItems.push(/\bstruct\s+\w+\s*$/.test(before) ? 'fields' : /(?:extern\s*(?:"C")?|\bmod\s+\w+|^\s*impl\s+[\w:]+)\s*$/m.test(before));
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
        if (inner ? !innerAllowed : !holdsItems.at(-1) || !(holdsItems.at(-1) === 'fields' ? fieldStart : itemStart).test(text.slice(at + token.length)))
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
function syntax(crate: CrateOptions, around: Surroundings, mode: string, starts: RegExp | undefined, parse: (reader: Reader, start: SourceSpan['start'], previous?: any) => unknown, extra: object = {})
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
            const reader = new Reader(source, context, parser, crate, around);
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

function integer(text: string): bigint
{
    return BigInt(text.replaceAll('_', ''));
}

function labelled(reader: Reader): string | undefined
{
    const at = reader.position();
    const label = reader.exec(/'([A-Za-z_][A-Za-z0-9_]*)(?!')/y)?.[1];
    if (label && (isReserved(label, reader.crate.edition) || label === 'static'))
        reader.fail(`labels cannot use keyword names ('${label})`, at);
    return label;
}

const breakEnds = /[;})\],]/y;

export function createSyntaxPlugins(crate: CrateOptions): object[]
{
    const around: Surroundings = { condition: false };
    const own = (mode: string, starts: RegExp | undefined, parse: (reader: Reader, start: SourceSpan['start'], previous?: any) => unknown, extra: object = {}) => syntax(crate, around, mode, starts, parse, extra);
    const expression = (starts: RegExp, parse: (reader: Reader, start: SourceSpan['start']) => unknown) => own('expressions', starts, parse);
    return [
    // the comments of the language
    { initializeParser(parser: Parser<any>): void { parser.setComments(['//'], [['/*', '*/']]); } },

    own('declaration', undefined, (reader, start) =>
    {
        checkDocComments(reader);
        if (!/\S/.test(reader.source.string.slice(0, start.offset).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')))
        {
            const inner = reader.attributes(true);
            if (!inner.present)
                reader.fail('the whole crate is left out by `cfg`', start);
        }
        // (the parser adds the statements of such a group to the program one by one)
        return { statementKind: 'block', variableDeclarationGroup: true, statements: reader.source.eof ? [] : reader.item(), loc: reader.span(start) };
    }),

    own('type', undefined, reader =>
    {
        if (reader.read('!'))
            return neverType;
        if (reader.read('('))
        {
            const elements: RustType[] = [];
            const comma = reader.list(')', () => void elements.push(reader.type()));
            return elements.length === 1 && !comma ? elements[0] : tupleType(elements);
        }
        const start = reader.position();
        const path = reader.path();
        return { kind: 'path', name: path.join('::'), path, loc: reader.span(start) } satisfies RustType;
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

    own('expressions', /[A-Za-z_]|::/y, (reader, start) =>
    {
        if (reader.matches(unsupported))
            reader.fail(`'${reader.name()}' is not supported here`, start);
        const path = reader.path();
        if (path.length === 1 && (path[0] === 'true' || path[0] === 'false'))
            return { type: 'rust-literal', literal: 'bool', value: path[0] === 'true', loc: reader.span(start) };
        if (reader.source.char === '!' && reader.source.string[reader.source.offset + 1] !== '=')
            reader.fail(`macros are not supported ('${path.join('::')}!')`, start);
        if (reader.structs && reader.source.char !== '(' && reader.read('{'))
        {
            const names: string[] = [];
            const values: Expression[] = [];
            let base: Expression | undefined;
            reader.list('}', () =>
            {
                if (base)
                    reader.fail("expected '}'");
                if (reader.read('..'))
                {
                    base = reader.expression();
                    if (!reader.matches(/\}/y))
                        reader.fail("expected '}'");
                    return;
                }
                const at = reader.position();
                const name = reader.field();
                names.push(name);
                if (reader.read(':'))
                    values.push(reader.expression());
                else if (/^[0-9]/.test(name))
                    reader.fail("expected ':'");
                else
                    values.push({ type: 'rust-path', path: [name], loc: reader.span(at) });
            });
            return { type: 'rust-struct-value', path, names, values, ...(base ? { base } : {}), loc: reader.span(start) };
        }
        return { type: 'rust-path', path, loc: reader.span(start) };
    }, { precedence: -1 }),

    expression(/\(/y, (reader, start) =>
    {
        reader.expect('(');
        if (reader.read(')'))
            return { type: 'rust-unit', loc: reader.span(start) };
        const elements: Expression[] = [];
        const comma = reader.list(')', () => void elements.push(reader.expression()));
        if (elements.length > 1 || comma)
            return { type: 'rust-tuple', elements, loc: reader.span(start) };
        const inner = elements[0]!;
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
        const condition = reader.condition();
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
        const condition = reader.condition();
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
        ...own('expressions', undefined, (reader, _start, callee: Expression) =>
        {
            const args = reader.args();
            return { type: 'rust-call', callee, args, loc: reader.span(startOf(callee)) };
        }),
        isPostfix: true,
        can_parse(source: StringCursor, context: ParseContext, _parser: unknown, previous?: Expression): boolean
        {
            return context.currentMode === 'expressions' && previous?.type === 'rust-path' && source.char === '(';
        },
    },

    // a field or a method follows its value
    {
        ...own('expressions', undefined, (reader, _start, value: Expression) =>
        {
            reader.expect('.');
            const name = reader.field();
            const from = startOf(value);
            if (reader.matches(/::/y))
                reader.fail('generic functions are not supported');
            if (!/^[0-9]/.test(name) && reader.matches(/\(/y))
                return { type: 'rust-method', receiver: value, name, args: reader.args(), loc: reader.span(from) };
            return { type: 'rust-field', of: value, name, loc: reader.span(from) };
        }),
        isPostfix: true,
        can_parse(source: StringCursor, context: ParseContext, _parser: unknown, previous?: Expression): boolean
        {
            if (context.currentMode !== 'expressions' || !previous || !('type' in previous))
                return false;
            const view = source.freeze();
            view.skipWhitespaceAndComments([]);
            return !!view.exec(/\.(?!\.)/y);
        },
    },
];
}
