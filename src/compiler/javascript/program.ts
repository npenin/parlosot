import type { Program, Statement } from '../../parser/statements/index.js';
import type { JavaScriptCodeGenerator } from './code-generator.js';
import { commentsBeforeStatement, fileLeadingComments, leadingComments } from './comments.js';
import type { JavaScriptContext } from './context.js';
import { createSourceMap, sourceMapCommentEntries, sourceMapEntry, type JavaScriptOutput, type SourceMapEntry } from './source-map.js';

/** one of the two files being written, with its source map */
class OutputFile
{
    private readonly chunks: string[] = [];
    private readonly mappings: SourceMapEntry[] = [];
    private line = 0;
    /** the comments of the source already written to this file */
    readonly emittedComments = new Set<string>();

    constructor(private readonly context: JavaScriptContext) { }

    mapComments(comments: string[], start: number, source: string): void
    {
        this.mappings.push(...sourceMapCommentEntries(comments, this.context.sourceText, this.context.tokens, start, this.line, 0, source));
    }

    appendComments(comments: string[]): void
    {
        if (comments.length)
            this.appendText(comments.join('\n'));
    }

    /** the line the next text is written at */
    get nextLine(): number
    {
        return this.line;
    }

    append(text: string, statement: Statement, mappings: SourceMapEntry[] | undefined): void
    {
        if (mappings)
            this.mappings.push(...mappings);
        else
        {
            const mapping = sourceMapEntry(statement, this.line);
            if (mapping)
                this.mappings.push(mapping);
        }
        this.appendText(text);
    }

    appendText(text: string): void
    {
        this.chunks.push(text);
        this.line += (text.match(/\n/g)?.length ?? 0) + 1;
    }

    get text(): string
    {
        return this.chunks.length ? `${this.chunks.join('\n')}\n` : '';
    }

    sourceMap(file?: string)
    {
        return createSourceMap(this.mappings, file);
    }
}

/** writes the code and the declarations of a module, one top level statement at a time */
export function emitProgram(program: Program, root: JavaScriptCodeGenerator, context: JavaScriptContext): JavaScriptOutput
{
    const { sourceText, tokens } = context;
    const start = program.statements[0]?.loc;
    const file = start?.start.source ?? start?.source;
    context.hasExports = program.statements.some(statement => statement.statementKind === 'export-declaration');
    const isModule = program.statements.some(statement =>
        statement.statementKind === 'import-declaration' || statement.statementKind === 'export-declaration');
    context.declarationText = program.statements
        .filter(statement => statement.statementKind === 'export-declaration')
        .map(statement =>
        {
            const exported = statement as unknown as { declaration?: Statement };
            return exported.declaration && exported.declaration.statementKind !== 'import-declaration'
                ? root.declaration(exported.declaration, context)
                : '';
        })
        .join('\n');

    const code = new OutputFile(context);
    const declarations = new OutputFile(context);

    const firstStatementStart = program.statements[0]?.loc?.start.offset ?? 0;
    const sourcePath = program.statements[0]?.loc?.start.source ?? program.statements[0]?.loc?.source;
    const fileCodeComments = fileLeadingComments(sourceText, tokens, code.emittedComments);
    const fileDeclarationComments = fileLeadingComments(sourceText, tokens, declarations.emittedComments)
        .filter(comment => comment.startsWith('/**'));
    if (sourcePath)
    {
        code.mapComments(fileCodeComments, 0, sourcePath);
        declarations.mapComments(fileDeclarationComments, 0, sourcePath);
    }
    code.appendComments(fileCodeComments);
    declarations.appendComments(fileDeclarationComments);

    let previousStatementEnd = firstStatementStart;
    for (const statement of program.statements)
    {
        const statementStart = statement.loc?.start.offset ?? previousStatementEnd;
        const statementEnd = statement.loc?.end.offset ?? statementStart;
        const codeComments = commentsBeforeStatement(sourceText, tokens, previousStatementEnd, statementStart, code.emittedComments);
        const declarationComments = commentsBeforeStatement(sourceText, tokens, previousStatementEnd, statementStart, declarations.emittedComments, false);

        const emitted = root.statement(statement, context);
        if (emitted)
        {
            const plugin = root.statementPlugin(statement, context);
            const source = plugin?.commentSource(statement);
            if (source)
                code.mapComments(codeComments, previousStatementEnd, source);
            code.appendComments(codeComments);
            code.append(emitted, statement, plugin?.sourceMappings(statement, statement, emitted, code.nextLine, context, root));
        }

        const declarationPlugin = root.declarationPlugin(statement, context);
        if (declarationPlugin && (statement.statementKind === 'export-declaration' || declarationPlugin.declaresWithoutExport()))
        {
            const declaration = root.declaration(statement, context);
            if (declaration)
            {
                const source = declarationPlugin.commentSource(statement);
                if (source)
                    declarations.mapComments(declarationComments, previousStatementEnd, source);
                declarations.appendComments(declarationComments);
                declarations.append(declaration, statement, declarationPlugin.sourceMappings(statement, statement, declaration, declarations.nextLine, context, root));
            }
        }
        previousStatementEnd = Math.max(previousStatementEnd, statementEnd);
    }

    const trailingCodeComments = leadingComments(sourceText, tokens, previousStatementEnd, sourceText?.length ?? previousStatementEnd, code.emittedComments);
    if (sourcePath)
        code.mapComments(trailingCodeComments, previousStatementEnd, sourcePath);
    code.appendComments(trailingCodeComments);
    if (!context.hasExports && isModule)
        declarations.appendText('export {};');

    return {
        code: code.text,
        declaration: declarations.text,
        sourceMap: code.sourceMap(file),
        declarationMap: declarations.sourceMap(file),
    };
}
