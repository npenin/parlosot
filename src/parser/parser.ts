import { lazyExports, loadImportedDeclaration } from '../compiler/semantic/plugins/type-inference/_declare.js';
import { PluginRegistry } from '../pipeline/plugin-registry.js';
import type { CompilationOptions } from '../compiler/types.js';
import { type PhaseName, type PhaseSupport, type PipelineContext, type PipelineRunResult } from '../pipeline/types.js';
import type { Located, LocatedASTNode, MaybeLocated } from '../shared/extensions.js';
import { describeMultipleMatches, type ParserPlugin, type PostfixPlugin } from '../shared/parser-plugin.js';
import type { ExpressionLite } from './expressions/expression.js';
import type { ExpressionStatement, Program, Statement } from './statements/index.js';
import { type SourcePosition, type TypeExpression } from './types.js';
import { augmentResults } from '../pipeline/runner.js';
import { DefaultPipelineContext } from '../pipeline/context.js';
import type { ExtensionLoader } from '../core/extension-loader/extension-loader.js';
import { OperatorRegistry } from '../shared/operator-registry.js';
import type { Type } from '../compiler/semantic/plugins/type-inference/_types.js';
import { ExpressionType } from './expressions/expression-type.js';
import type { CommentExpression } from './expressions/comment-expression.js';
import { Token } from './helpers/token.js';
import { escapeRegex } from './helpers/_uncategorized.js'
import type { Modifier, TokenType } from '../shared/token-type.js';


export type ParsedNode<TExpression extends ExpressionLite, TStatement extends Statement> = TStatement | TExpression | undefined;

export type ParserPluginConstructor<TPlugin extends ParserPlugin<any, any>> = new (...args: any[]) => TPlugin;

type ParsedNodeLike<TExpression extends ExpressionLite, TStatement extends Statement> =
    | ParsedNode<TExpression, TStatement>
    | PipelineRunResult<ParsedNode<TExpression, TStatement>>;

function isPipelineRunResult<TExpression extends ExpressionLite, TStatement extends Statement>(
    value: ParsedNodeLike<TExpression, TStatement>
): value is PipelineRunResult<ParsedNode<TExpression, TStatement>>
{
    return !!value
        && typeof value === 'object'
        && 'success' in value
        && 'diagnostics' in value
        && 'executedPhases' in value;
}

function unwrapParsedNode<TExpression extends ExpressionLite, TStatement extends Statement>(
    statement: ParsedNodeLike<TExpression, TStatement>
): PipelineRunResult<ParsedNode<TExpression, TStatement>>
{
    if (isPipelineRunResult(statement))
    {
        return statement;
    }

    return {
        success: true,
        canContinue: true,
        output: statement,
        diagnostics: [],
        executedPhases: {},
    };
}

// export function asCompilerType<TType, TExpression extends ExpressionLite, TStatement extends Statement>(statement: ParsedNodeLike<TExpression, TStatement>, context: PipelineContext<PhaseName>): PipelineRunResult<MaybeLocated & (TypeExpression<TType>)>
// {
//     const expressionResult = asExpression<TExpression, TStatement>(statement, context);
//     if (!expressionResult.success || !expressionResult.output)
//         return expressionResult as unknown as PipelineRunResult<Located & TypeExpression<TType>>;

//     if (expressionResult.output.type !== 'type-expression')
//         return context.reportUnrecoverableError(`Expression ${expressionResult.output.type} is not a type expression`);

//     return expressionResult as unknown as PipelineRunResult<Located & TypeExpression<TType>>;
// }
export function asExpression<TExpression extends ExpressionLite, TStatement extends Statement>(statement: ParsedNodeLike<TExpression, TStatement>, context?: PipelineContext<PhaseName>): PipelineRunResult<TExpression>
{
    const unwrapped = unwrapParsedNode(statement);
    if (!unwrapped.success || !unwrapped.output)
        return unwrapped as PipelineRunResult<TExpression>;

    if ('statementKind' in unwrapped.output)
        return context?.reportUnrecoverableError('Statement is not an expression') ?? {
            success: false, canContinue: false, executedPhases: {}, diagnostics: [{
                level: 'error', message: 'Statement is not an expression'
            }]
        };

    return unwrapped as PipelineRunResult<MaybeLocated & TExpression>;
}
export function asStatement<TExpression extends MaybeLocated & ExpressionLite, TStatement extends MaybeLocated & Statement>(statement: ParsedNodeLike<TExpression, TStatement>, context: PipelineContext<PhaseName>): PipelineRunResult<TStatement>
{
    const unwrapped = unwrapParsedNode(statement);
    if (!unwrapped.success || !unwrapped.output)
        return unwrapped as unknown as PipelineRunResult<TStatement>;

    if (!('statementKind' in unwrapped.output))
        return context.reportUnrecoverableError("Expression is not a statement", unwrapped.output.loc);

    return unwrapped as PipelineRunResult<TStatement>;
}

export function asFailure<T = any>(result: PipelineRunResult<unknown>): PipelineRunResult<T>
{
    return result as PipelineRunResult<T>;
}

import { StringCursor, type Cursor } from './string-cursor.js';
export { StringCursor, NATIVE_DIRECTIVE, type Cursor } from './string-cursor.js';

/**
 * The tokens read so far, for highlighting. (Declared before its users: the natively compiled dialect does not resolve
 * `ParseContext['tokens']` written ahead of the class, and then calls `push` on it without packing the rest arguments.)
 */
export type TokenList = ({ start: number, end: number } & { type: keyof typeof TokenType; modifiers?: string[] })[];


export class ParseContext extends DefaultPipelineContext<'parse'> implements PipelineContext<'parse'>
{
    /** the options of the compilation, when its module scheduler runs this parse (`scheduledParse`) */
    compilationOptions?: CompilationOptions<any> | undefined;

    constructor(public sourceFileName?: string | undefined, executedPhases: { [key in PhaseName]?: PipelineContext<key> } = {})
    {
        super('parse', executedPhases);
    }

    originalMode?: string | undefined;
    public tokens: TokenList = [];
    public sourceText?: string | undefined;
    private modes: string[] = ['program'];
    public enterMode(mode: string): void
    {
        this.modes.push(mode);
        // context.currentMode = mode;
        // if (this.options.debug)
        //     console.log(`ENTER mode (${context.sourceFileName}): ${mode}`);
    }
    exitMode(expectedMode: string): PipelineRunResult<string | undefined>
    {
        const mode = this.modes.pop();

        if (!mode)
            return this.reportUnrecoverableError("No mode to exit");

        if (mode !== expectedMode)
            return this.reportUnrecoverableError(`Expected to exit mode '${expectedMode}', but exited mode '${mode}'`);

        // context.currentMode = this.currentMode!;

        // if (this.options.debug)
        //     console.log(`LEAVE mode (${context.sourceFileName}): ${mode}`);

        return this.pass(this.output ?? this.currentMode);
    }

    get currentMode(): string 
    {
        return this.modes.at(-1)!;
    }

    public clone(startMode?: string, originalMode?: string): ParseContext
    {
        const result = new ParseContext(this.sourceFileName);
        if (startMode)
            result.modes[0] = startMode;
        else
            result.modes[0] = this.currentMode;
        result.originalMode = originalMode;
        return result;
    }
}

export function readWhitespaceDelimitedToken(source: StringCursor, value: string, tokenTypes: TokenList): boolean
{
    const startOffset = source.offset;
    const tokens = value.trim().split(/\s+/);
    for (const [index, token] of tokens.entries())
    {
        if (index > 0)
            source.skipWhitespaceAndComments(tokenTypes);
        if (!source.read(token))
        {
            source.offset = startOffset;
            return false;
        }
    }
    return true;
}

export function canReadDelimitedToken(source: StringCursor, delimiter: string): boolean
{
    return /\s/.test(delimiter)
        ? readWhitespaceDelimitedToken(source, delimiter, [])
        : source.read(delimiter);
}

export function createDelimitedEventPattern(delimiter: string, pairs: ReadonlyMap<string, { end: string, exclusive: boolean }>, endOfStatement: RegExp): RegExp
{
    const tokens = new Set<string>();
    tokens.add(escapeRegex(delimiter));

    for (const e of pairs.entries())
    {
        if (e[1].exclusive)
        {
            tokens.add('(?:' + escapeRegex(e[0]) + `((?:(?:\\\\[^${escapeRegex(e[1].end)}])|(?:\\\\${escapeRegex(e[1].end)})|[^${escapeRegex(e[1].end)}])*)` + escapeRegex(e[1].end) + ')');
        }
        else
        {
            tokens.add(escapeRegex(e[0]));
            tokens.add(escapeRegex(e[1].end));
        }
    }
    for (const token of delimiter.trim().split(/\s+/))
        tokens.add(escapeRegex(token));
    const tokenPattern = Array.from(tokens)
        .sort((left, right) => right.length - left.length)
        // .map(escapeRegex)
        .join('|');
    // const modePattern = modes.map(pattern => `(?:${pattern.source})`).join('|');
    const source = `(?:\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|${endOfStatement.source}|${tokenPattern})`;
    return new RegExp(source, 'g');
}

function isIgnoredLexicalEvent(value: string, pairs: ReadonlyMap<string, { end: string, exclusive: boolean }>): boolean
{
    if (value.startsWith('//') || value.startsWith('/*'))
        return true;
    return !pairs.has(value) && !pairsHasClose(pairs, value);
}

/** a whole string, regex literal or comment; not a lone bracket, delimiter or end of statement */
function isLiteralOrComment(value: string, pairs: ReadonlyMap<string, { end: string, exclusive: boolean }>): boolean
{
    if (value.startsWith('//') || value.startsWith('/*'))
        return true;
    for (const [start, close] of pairs.entries())
        if (close.exclusive && value.length >= start.length + close.end.length && value.startsWith(start) && value.endsWith(close.end))
            return true;
    return false;
}

function pairsHasClose(pairs: ReadonlyMap<string, { end: string, exclusive: boolean }>, character: string): boolean
{
    for (const close of pairs.values())
        if (close.end === character)
            return true;
    return false;
}

// shared by the cursor, parser and plugins
export interface HighlightSink { emit(start: number, end: number, type: TokenType): void }

export class Parser<TNative = string> extends PluginRegistry<'parse', ParseContext, StringCursor, MaybeLocated, MaybeLocated, MaybeLocated, Parser<TNative>>
{
    public initialize(): void
    {
        // this.plugins.forEach(plugin => (plugin as ParserPlugin<any, TNative>).initializeParser?.(this));
        this.options.operators!.initializeParser(this);
    }

    public commentTokens: { line: string[], block: [string, string][] } = { line: ['//'], block: [['/*', '*/']] };
    public stringDelimiters: { open: string; close: string; escape?: string }[] = [];

    public setComments(line: string[], block: [string, string][])
    {
        this.commentTokens = { line, block };
    }


    public createContext(context: PipelineContext<'parse'>, _loader: ExtensionLoader<TNative>, options: CompilationOptions<TNative>): ParseContext
    {
        this.initialize();
        for (const plugin of this.plugins.values())
            (plugin as { clearCache?: () => void }).clearCache?.();
        const parseContext = new ParseContext(options.source, context.executedPhases);
        // (a process compiling several programs gives each its own module table: the parse records in the table it parses for)
        if (options.scheduledParse)
            parseContext.compilationOptions = options;
        return parseContext;
    }

    canParseKeyword(source: StringCursor, options?: { onlyReserved?: boolean })
    {
        if (!this.identifier)
            return false;

        const view = source.freeze();
        const id = this.readIdentifier(view);
        if (id && this.reservedKeywords.has(id))// || !id && this.reservedKeywords.has(source.char!))
            return true;
        if (id && !options?.onlyReserved && this.nonReservedKeywords.has(id))// || !id && this.reservedKeywords.has(source.char!))
            return true;
        return false;
    }

    canParseNonKeyword(source: StringCursor, tokens: TokenList, options?: { allowTrailingWhiteSpace?: boolean, onlyReserved?: boolean })
    {
        if (!this.identifier)
            return false;

        const view = source.freeze();
        return !!this.parseNonKeyword(view, tokens, options);
    }

    parseNonKeyword(source: StringCursor, tokens: TokenList, options?: { allowTrailingWhiteSpace?: boolean, onlyReserved?: boolean }): undefined | string
    {
        if (!this.identifier)
            return undefined;

        const id = this.readIdentifier(source);

        if (id && !this.reservedKeywords.has(id) && (options?.onlyReserved || !this.nonReservedKeywords.has(id)))
        {
            if (options && !options.allowTrailingWhiteSpace)
            {
                const offset = source.offset;
                source.skipWhitespaceAndComments(tokens);
                return offset === source.offset ? id : undefined;
            }
            return id;
        }
        return undefined;
    }

    parseWithPostfix<T>(source: StringCursor, context: ParseContext, minPrecedence: number, previous?: MaybeLocated & T): PipelineRunResult<MaybeLocated & T>
    {
        context.originalMode = undefined;
        // First, parse a prefix expression (atom or prefix operator)
        let result = this.parse(source, context, this, previous, minPrecedence);
        if (!result.success)
            return result as unknown as PipelineRunResult<MaybeLocated & T>;

        // the slot holds a boxed value (written through the generic PipelineContext): read it as `any`
        const resultAny: any = result;
        const output: any = resultAny.output;
        if (output && 'type' in output && output.type === 'comment')
            return result as unknown as PipelineRunResult<MaybeLocated & T>;

        return this.parsePostFix(source, context, minPrecedence, output as MaybeLocated & T);
    }

    /** the registered plugin of this class (a class given by value: host only) */
    private findRegisteredByClass<TOutput extends MaybeLocated>(plugin: ParserPluginConstructor<ParserPlugin<TOutput, TNative>>): ParserPlugin<TOutput, TNative> | undefined
    {
        return Array.from(this.plugins).find(candidate => candidate.constructor === plugin) as ParserPlugin<TOutput, TNative> | undefined;
    }

    /** the registered plugin that is `plugin` (a loop with plain pointer comparison: the natively compiled dialect has no iterator helpers) */
    private findRegisteredInstance(plugin: object): object | undefined
    {
        const registered = this.pluginList();
        for (let index = 0; index < registered.length; index++)
        {
            const candidate = registered[index]!;
            if (candidate === plugin)
                return candidate;
        }
        return undefined;
    }

    canParseWith<TOutput extends MaybeLocated>(
        plugin: ParserPlugin<TOutput, TNative> | ParserPluginConstructor<ParserPlugin<TOutput, TNative>>,
        source: StringCursor,
        context: ParseContext,
        minPrecedence: number = 0,
        previous?: TOutput
    ): PipelineRunResult<ParserPlugin<TOutput, TNative> | undefined>
    {
        if (typeof plugin === 'function')
        {
            const byClass = this.findRegisteredByClass<TOutput>(plugin);
            if (!byClass)
                return context.reportUnrecoverableError(`Parser plugin '${plugin.name}' is not registered`, source.getPosition());
            return this.canParseInstance<TOutput>(byClass, source, context, minPrecedence, previous);
        }
        return this.canParseInstance<TOutput>(plugin as ParserPlugin<TOutput, TNative>, source, context, minPrecedence, previous);
    }

    /** `canParseWith` for a plugin given as the registered instance (what the natively compiled dialect passes: a class is not a value there) */
    canParseInstance<TOutput extends MaybeLocated>(
        plugin: ParserPlugin<TOutput, TNative>,
        source: StringCursor,
        context: ParseContext,
        minPrecedence: number = 0,
        previous?: TOutput
    ): PipelineRunResult<ParserPlugin<TOutput, TNative> | undefined>
    {
        const registeredPlugin = this.findRegisteredInstance(plugin) as ParserPlugin<TOutput, TNative> | undefined;

        if (!registeredPlugin)
            return context.reportUnrecoverableError(`Parser plugin is not registered`, source.getPosition());

        if (!('parse' in (registeredPlugin as object)))
            return context.reportUnrecoverableError(`Parser plugin cannot parse input`, source.getPosition());

        return context.pass(registeredPlugin.can_parse(source, context, this, previous, minPrecedence) ? registeredPlugin as ParserPlugin<TOutput, TNative> : undefined);
    }

    parseWith<TOutput extends MaybeLocated>(
        plugin: ParserPlugin<TOutput, TNative> | ParserPluginConstructor<ParserPlugin<TOutput, TNative>>,
        source: StringCursor,
        context: ParseContext,
        minPrecedence: number = 0,
        previous?: TOutput
    ): PipelineRunResult<TOutput>
    {
        if (typeof plugin === 'function')
        {
            const byClass = this.findRegisteredByClass<TOutput>(plugin);
            if (!byClass)
                return context.reportUnrecoverableError(`Parser plugin '${plugin.name}' is not registered`, source.getPosition()) as unknown as PipelineRunResult<TOutput>;
            return this.parseInstance<TOutput>(byClass, source, context, minPrecedence, previous);
        }
        return this.parseInstance<TOutput>(plugin as ParserPlugin<TOutput, TNative>, source, context, minPrecedence, previous);
    }

    /** `parseWith` for a plugin given as the registered instance */
    parseInstance<TOutput extends MaybeLocated>(
        plugin: ParserPlugin<TOutput, TNative>,
        source: StringCursor,
        context: ParseContext,
        minPrecedence: number = 0,
        previous?: TOutput
    ): PipelineRunResult<TOutput>
    {
        // forced dispatch: the plugin must be registered, but its can_parse is deliberately not consulted
        const registeredPlugin = this.findRegisteredInstance(plugin) as ParserPlugin<TOutput, TNative> | undefined;

        if (!registeredPlugin)
            return context.reportUnrecoverableError(`Parser plugin is not registered`, source.getPosition()) as unknown as PipelineRunResult<TOutput>;

        if (!('parse' in (registeredPlugin as object)))
            return context.reportUnrecoverableError(`Parser plugin cannot parse input`, source.getPosition()) as unknown as PipelineRunResult<TOutput>;

        return registeredPlugin.parse(source, context, this, previous, minPrecedence) as PipelineRunResult<TOutput>;
    }

    parsePostFix<T extends MaybeLocated>(source: StringCursor, context: ParseContext, minPrecedence: number, left: T): PipelineRunResult<T>
    {
        // Then, parse infix operators with Pratt parsing
        while (!source.eof)
        {
            source.skipWhitespaceAndComments(context.tokens);
            // Find a postfix operator that can parse here
            const postfixPlugin = this.findPostfixPlugin(source, context, minPrecedence, left);
            // (the `output` slots hold tagged boxes, written through the generic `pass`: read as `any`)
            const postfixHolder: any = postfixPlugin;
            const postfixOutput: any = postfixHolder.output;
            if (!postfixPlugin.success || !postfixOutput)
                break;

            const parsed = postfixOutput.parse(source, context, this, left, minPrecedence) as PipelineRunResult<any>;
            if (!parsed.success)
                return context;
            const parsedHolder: any = parsed;
            const parsedOutput: any = parsedHolder.output;
            if (!parsedOutput)
                return context;

            if (!('kind' in parsedOutput) || parsedOutput !== 'comment')
                left = parsedOutput as T;
        }
        return context.pass(left);
    }
    tryReadEndOfStatement(source: StringCursor, context?: ParseContext)
    {
        const result = !!source.exec(this.endOfStatement);
        if (!result && context)
            context.reportUnrecoverableError(`Expected end of statement but found '${source.char}'`, source.getPosition());
        return result;
    }

    public fastForwardToClosingPair(
        source: StringCursor,
        delimiter: string,
    ): boolean
    {
        const nesting: string[] = [];
        // const maxOffset = Math.min(source.length, offset + 10000);
        const eventPattern = createDelimitedEventPattern(delimiter, this.delimiterPairs, this.endOfStatement);
        // whole-event match, no /g state: a string such as "a;b" must not count as a terminator
        const statementEnd = new RegExp(`^(?:${this.endOfStatement.source})$`);

        // source.offset = offset;
        while (true)
        {
            const event = source.readUntil(eventPattern);
            if (!event)// || source.offset > maxOffset - 1)
                break;

            const value = event[0]!;
            // if (isLexicalModeEvent(value, parser.lexicalModes))
            // {
            //     source.offset += value.length;
            //     continue;
            // }

            // `a ~/ b`: what looks like a regex literal or a comment is neither when it starts inside the symbol of a
            // registered operator
            if (isLiteralOrComment(value, this.delimiterPairs))
            {
                const symbolEnd = this.options.operators ? this.options.operators.endOfSymbolAround(source.string, source.offset) : -1;
                if (symbolEnd > source.offset)
                {
                    source.offset = symbolEnd;
                    continue;
                }
            }

            // `a / b`: a '/' after an operand is a division, not the start of a regex literal (which would swallow
            // everything up to the next '/', including the closing ')')
            if (value.length > 1 && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/*')
                && /[\w$)\]]\s*$/.test(source.string.slice(Math.max(0, source.offset - 64), source.offset)))
            {
                source.offset += 1;
                continue;
            }

            if (nesting.length === 0 && statementEnd.test(value) && !value.startsWith('//') && !value.startsWith('/*'))
                return false;

            if (nesting.length === 0 && (/\s/.test(delimiter)
                ? canReadDelimitedToken(source.freeze(), delimiter)
                : value === delimiter))
                return true;

            if (isIgnoredLexicalEvent(value, this.delimiterPairs))
            {
                source.offset += value.length;
                continue;
            }

            const close = this.delimiterPairs.get(value);
            if (close)
            {
                if (!close.exclusive)
                    if (close.end === value && nesting.at(-1) === value)
                        nesting.pop();
                    else
                        nesting.push(close.end);
                source.offset += value.length;
                continue;
            }

            if (pairsHasClose(this.delimiterPairs, value))
            {
                if (nesting.at(-1) !== value)
                    return false;
                nesting.pop();
                source.offset += value.length;
                continue;
            }

            source.offset += value.length;
        }

        return false;
    }

    parseType(source: StringCursor, context: ParseContext, minPrecedence: number = 0, previous?: MaybeLocated & Type<TNative>): PipelineRunResult<MaybeLocated & Type<TNative>>
    {
        context.enterMode('type');
        const start = source.offset;
        const tokensLength = context.tokens.length;
        try
        {
            const result = this.parseWithPostfix<Type<TNative>>(source, context, minPrecedence, previous);
            if (result.canContinue && context.tokens.length === tokensLength)
                context.tokens.push({ start, end: source.offset, type: 'type' });
            return result;
        }
        finally
        {
            context.exitMode('type');
        }
    }

    public canHandle(source: StringCursor, context: ParseContext, mode?: string, previous?: MaybeLocated & (ExpressionLite), minPrecedence?: number): boolean
    {
        const originalMode = context.currentMode;
        if (mode)
        {
            context.enterMode(mode);
            // context.currentMode = mode;
        }
        try
        {
            const walker = this.walker(source, context.clone(mode, originalMode), this, previous, minPrecedence);
            return !!walker?.success && !!walker.output;
        }
        finally
        {
            if (mode)
                context.exitMode(mode);

            // context.currentMode = this.currentMode!;
        }
    }

    public parseInMode<T extends MaybeLocated>(mode: string, source: StringCursor, context: ParseContext, previous?: T, minPrecedence?: number): PipelineRunResult<T>
    {
        try
        {
            context.enterMode(mode);
            return this.parse<T>(source, context, this, previous, minPrecedence);
        }
        finally
        {
            context.exitMode(mode);
        }
    }

    parseProgram(source: StringCursor, context: ParseContext): PipelineRunResult<MaybeLocated & Program<Statement>>
    {
        const statements: Statement[] = [];
        context.sourceText = source.string;
        source.singleLineComment = new RegExp(`(?:${this.commentTokens.line.map(escapeRegex).join('|')})([^\\n]*)`);
        source.multiLineComment = new RegExp(this.commentTokens.block.map(([o, c]) => `${escapeRegex(o)}([\\s\\S]*?)${escapeRegex(c)}`).join('|'));

        // (through its own binding: the self-compiled compiler keeps a narrowed `context` for what follows, and then calls its methods as properties)
        const pipeline: unknown = context;
        if (pipeline instanceof DefaultPipelineContext && !pipeline.defaultSpan)
            pipeline.defaultSpan = () => ({ start: source.getPosition(), end: source.getPosition() });

        while (!source.eof)
        {
            source.skipWhitespaceAndComments(context.tokens);
            if (source.eof) break;

            let statement: PipelineRunResult<Statement>;
            try
            {
                statement = this.parseInMode<Statement>('declaration', source, context, undefined, 0);
            }
            catch (error)
            {
                // (diagnostics are reported, not thrown: what is thrown here is a bug of the compiler)
                const at = source.getPosition();
                const failure = new Error(`Internal compiler error while parsing ${context.sourceFileName}:${at.line}:${at.column} (a bug in the compiler, not in your code): ${(error as Error).message}`);
                const dynamic: any = failure;
                dynamic.cause = error;
                throw failure;
            }
            augmentResults(context, statement);
            if (!statement.success)
                return context;
            if (statement.output!.statementKind === 'block' && 'variableDeclarationGroup' in statement.output! && statement.output!.variableDeclarationGroup)
                statements.push(...(statement.output! as import('./statements/index.js').BlockStatement).statements);
            else
                statements.push(statement.output!);

            source.skipWhitespaceAndComments(context.tokens);
        }

        const pgm = {
            statementKind: 'program',
            statements,
            loc: { start: { line: 0, column: 0, offset: 0 }, end: source.getPosition() }
        } as Located & Program<MaybeLocated & Statement>;

        // a standalone parse (no Compiler / resolveImport) has no registered module to record the program in
        const options = context.compilationOptions ?? this.options;
        const compiledModule = options.compiledModules?.get(context.sourceFileName!);
        if (compiledModule)
        {
            // a base class of another module: found through the imports this module recorded (`resolveImport`) and the exports of the target
            const modules = options.compiledModules!;
            const importerSource = context.sourceFileName!;
            const imported = (importedName: string, reexportFrom?: string) =>
            {
                if (reexportFrom)
                    return loadImportedDeclaration(options, importerSource, reexportFrom, importedName);
                for (const info of Object.values(modules.get(importerSource)?.output?.imports ?? {}) as { resolvedPath: string; imports: { name: string; alias?: string }[] }[])
                    for (const specifier of info.imports)
                        if ((specifier.alias ?? specifier.name) === importedName)
                            return modules.get(info.resolvedPath)?.output?.exports[specifier.name];
                // a module that was only parsed (reached through type-only imports) has recorded nothing: read its import statements
                for (const statement of statements as unknown as { statementKind?: string; from?: string; imports?: { name: string; alias?: string }[] }[])
                    if (statement.statementKind === 'import-declaration' && statement.from)
                        for (const specifier of statement.imports ?? [])
                            if ((specifier.alias ?? specifier.name) === importedName)
                                return loadImportedDeclaration(options, importerSource, statement.from, specifier.name);
                return undefined;
            };
            compiledModule.output = { program: pgm, exports: lazyExports({}, () => pgm, imported), imports: {} };
        }
        return context.pass(pgm);
    }

    parseStatement(source: StringCursor, context: ParseContext, minPrecedence: number): PipelineRunResult<MaybeLocated & Statement>
    {
        context.enterMode('statements');

        const result = this.parse(source, context, this, undefined, minPrecedence);
        if (!result.success)
            return result as unknown as PipelineRunResult<MaybeLocated & Statement>;
        const statementResult = asStatement<MaybeLocated & (ExpressionLite), MaybeLocated & Statement>(result.output!, context);
        if (!statementResult.success || !statementResult.output)
            return statementResult// as unknown as PipelineRunResult<Located & Statement>;

        const statement = statementResult.output;

        context.exitMode('statements');

        return context.pass(statement);
    }

    constructor(public readonly options: Partial<CompilationOptions<TNative>> = {}, public readonly identifier: RegExp | null = /(?:[a-zA-Z_$]|\\u[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]|\\u\{[0-9a-fA-F]+\})(?:[\w$]|\\u[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]|\\u\{[0-9a-fA-F]+\})*/g, public readonly endOfStatement: RegExp = /;/g)
    {
        super('parse');
        if (options && !options.compiledModules)
            (options as Partial<CompilationOptions<TNative>>).compiledModules = new Map();
        if (options?.loader && !options.operators)
        {
            // standalone parser (no Compiler): own the operator registry and let the loader's option plugins fill it
            (options as Partial<CompilationOptions<TNative>>).operators = new OperatorRegistry<TNative>('=');
            options.loader.initializeOptions(options as CompilationOptions<TNative>);
        }
        if (options?.loader)
        {
            // (a plain loop over `pluginList()`: a `Set` read as an array has no shape the natively compiled dialect can iterate)
            const loaderRegistry = options.loader.phasedRegistries.parse;
            const loaderPlugins = loaderRegistry ? loaderRegistry.pluginList() : [];
            for (let pluginIndex = 0; pluginIndex < loaderPlugins.length; pluginIndex++)
                this.registerPlugin(loaderPlugins[pluginIndex] as unknown as ParserPlugin<LocatedASTNode, TNative>);
        }
        if (this.identifier && !this.identifier.global)
            this.identifier = new RegExp(this.identifier, 'g' + this.identifier.flags);
        if (!this.endOfStatement.global)
            this.endOfStatement = new RegExp(this.endOfStatement, 'g' + this.endOfStatement.flags);
    }

    readIdentifier(source: StringCursor): string | undefined
    {
        if (!this.identifier)
            throw new Error("Parser was not configured with an identifier regex");

        const match = source.exec(this.identifier);
        if (!match)
            return undefined;
        // `\u0065lse` is the name `else` (an identifier may spell its characters as escapes)
        return match[0].includes('\\') ? decodeIdentifierEscapes(match[0]) : match[0];
    }

    parseComments(source: StringCursor, context: ParseContext): string | undefined
    {
        context.enterMode('comments');
        try
        {
            const result = this.parse(source, context, this);
            if (result.success)
                return (result.output as CommentExpression).comment;
        }
        finally
        {
            context.exitMode('comments');
        }
    }

    readEndOfStatement(source: StringCursor, context: ParseContext)
    {
        return this.tryReadEndOfStatement(source, context);
    }

    public registerPlugin(plugin: ParserPlugin<MaybeLocated & (ExpressionLite | Statement), TNative>): void
    {
        super.registerPlugin(plugin);
        plugin.initializeParser?.(this);
    }

    public registerPlugins(plugins: Array<ParserPlugin<MaybeLocated & (ExpressionLite | Statement), TNative>>): void
    {
        for (const plugin of plugins)
        {
            this.registerPlugin(plugin);
        }
    }

    public resetPlugins(): void
    {
        super.resetPlugins();
    }

    public registerScopedModifier(modifier: string, ...scopes: string[]): void
    public registerScopedModifier(modifier: { modifier: string, token: Token }, ...scopes: string[]): void
    public registerScopedModifier(modifier: string | { modifier: string, token: Token }, ...scopes: string[]): void
    {
        const token = typeof modifier === 'string' ? new Token(modifier) : modifier.token;
        if (typeof modifier !== 'string')
            modifier = modifier.modifier;
        for (const scope of scopes)
        {
            if (!this.modifiersByScope.has(scope))
                this.modifiersByScope.set(scope, new Map());
            this.modifiersByScope.get(scope)!.set(modifier, token);
        }
    }

    public readonly reservedKeywords: Set<string> = new Set();
    public readonly nonReservedKeywords: Set<string> = new Set();
    /** Extra modifiers accepted before `class` (e.g. `native class`). Extensions add to this in `initializeParser`. */
    public readonly modifiersByScope: Map<string, Map<string, Token>> = new Map();
    public readonly delimiterPairs: Map<string, { end: string, exclusive: boolean, type: string }> = new Map();
    public readonly lexicalModes: RegExp[] = [];

    public registerDelimiterPair(open: string, close: string, type: string, exclusive: boolean): void
    {
        this.delimiterPairs.set(open, { end: close, exclusive, type });
    }


    // /** Reference to the compiler for context during parsing */
    // public compiler?: Compiler<TType, unknown>;

    /**
     * Parse an expression using Pratt parsing with operator precedence.
     * @param source - The source cursor
     * @param minPrecedence - Minimum precedence level (default 0 for top-level)
     * @returns The parsed expression
     */
    public parseExpression(source: StringCursor, context: ParseContext, minPrecedence: number = 1): PipelineRunResult<Located & ExpressionLite>
    {
        context.enterMode('expressions');
        const result = this.parseWithPostfix<Located & (ExpressionLite)>(source, context, minPrecedence);

        const modeResult = context.exitMode('expressions');
        if (!modeResult.success)
            return context;
        return result;
    }

    /**
     * Find an infix plugin that can parse at current position with sufficient precedence.
     */
    private findPostfixPlugin(source: StringCursor, context: ParseContext, minPrecedence: number, previous: MaybeLocated | undefined): PipelineRunResult<PostfixPlugin<any, TNative> | undefined>
    {
        const plugin: PostfixPlugin<any, TNative>[] = this.can_walk(source, context, this, previous as any, minPrecedence).filter(p => this.isPostfixPlugin(p));

        if (plugin.length <= 1)
            return context.pass(plugin[0]);

        if (!plugin.every(p => p.getMatches))
            return context.reportUnrecoverableError(describeMultipleMatches(plugin, source, context, this, previous, minPrecedence));

        const pluginByPrecedence = plugin.map(p => ({
            plugin: p, precedence: p.getMatches!(context.sourceFileName, source.offset, context.currentMode)?.reduce((previous, current) =>
            {
                const opsPrecedence = current.operators.reduce((previous, op) => previous <= op.precedence ? previous : op.precedence, 1000);
                if (opsPrecedence > previous)
                    return previous;
                return opsPrecedence;
            }
                , 1000)
        })).sort((a, b) =>
        {
            return (b.precedence ?? -1) - (a.precedence ?? -1);
        })

        if (pluginByPrecedence[0]?.precedence == pluginByPrecedence[1]?.precedence)
            return context.reportUnrecoverableError(describeMultipleMatches(pluginByPrecedence.map(p => p.plugin), source, context, this, previous, minPrecedence, 'Multiple plugins matched with same precedence'));

        return context.pass(pluginByPrecedence[0]?.plugin);
        // return context.reportUnrecoverableError('Multiple postfix plugins matched the source at the same position. This is not allowed. Please ensure that only one plugin can match a given source position.', source.getPosition())


        // for (const plugin of postfixPlugins)
        // {
        //     if ((plugin as PostfixPlugin<any, TType>).can_parse(source, context, this, previous, minPrecedence))
        //         return plugin;
        // }

    }

    /**
     * Check if a plugin is a postfix plugin (has precedence property).
     */
    public isPostfixPlugin(plugin: ParserPlugin<any, TNative>): plugin is PostfixPlugin<any, TNative>
    {
        return typeof plugin === 'object' && plugin !== null && (plugin.isPostfix ?? false);
    }

    private parser(source: StringCursor, context: ParseContext, walker: Parser<TNative>, previous?: MaybeLocated, minPrecedence?: number): PipelineRunResult<any>
    {
        const plugin = this.walker(source, context, walker, previous, minPrecedence) as PipelineRunResult<any>;

        // if (!plugin?.success || !plugin.output)
        // {
        //     if (plugin?.success)
        //         return context.reportUnrecoverableError(`No prefix plugins matched the source in mode '${context.currentMode}'.`, source.getPosition());
        // }

        return plugin;
    }
    public can_parse(source: StringCursor, context: ParseContext, walker: Parser<TNative>, previous?: MaybeLocated, minPrecedence?: number): boolean
    {
        return this.parser(source, context, walker, previous, minPrecedence)?.success ?? false;
    }

    readonly phaseRoot = 'parse';


    public parse<T extends MaybeLocated = LocatedASTNode>(source: StringCursor, context: ParseContext, walker: Parser<TNative>, previous?: MaybeLocated, minPrecedence?: number): PipelineRunResult<T>
    {
        if (context.currentMode === 'program')
            return this.parseProgram(source, context) as unknown as PipelineRunResult<T>;
        const plugin = this.parser(source, context, walker ?? this, previous, minPrecedence);

        if (!plugin?.success)
            return asFailure(augmentResults(context, plugin));

        // const span = source.getPosition();
        // (typed: a property of an `any` value is a tagged box, the result object's own fields are not)
        const parseResult = plugin.output!.parse(source, context, walker ?? this, previous) as PipelineRunResult<any>;
        if (!parseResult.success || !parseResult.output)
            return context//.reportUnrecoverableError(`Plugin ${plugin.output!.constructor.name} failed to parse`, source.getPosition());

        // const result = parseResult.output;
        // if (result && !result.loc)
        // {
        //     (result as Located).loc = { start: span, end: source.getPosition() };
        // }
        return parseResult as PipelineRunResult<T>;
    }
}


// EmitPlugin moved to compiler/codegen/emit-plugin.ts

/** the name an identifier spells with `\uXXXX` / `\u{X…}` escapes */
function decodeIdentifierEscapes(text: string): string
{
    let result = '';
    let i = 0;
    while (i < text.length)
    {
        if (text[i] === '\\' && text[i + 1] === 'u')
        {
            if (text[i + 2] === '{')
            {
                const end = text.indexOf('}', i + 3);
                result += String.fromCodePoint(parseInt(text.slice(i + 3, end), 16));
                i = end + 1;
            }
            else
            {
                result += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
                i += 6;
            }
        }
        else
        {
            result += text[i];
            i++;
        }
    }
    return result;
}
