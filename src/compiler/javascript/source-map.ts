import type { Statement } from '../../parser/statements/index.js';

export interface JavaScriptOutput
{
    code: string;
    declaration: string;
    sourceMap: JavaScriptSourceMap;
    declarationMap: JavaScriptSourceMap;
}

export interface JavaScriptSourceMap
{
    version: number;
    sources: string[];
    names: string[];
    mappings: string;
}

export interface SourceMapEntry
{
    generatedLine: number;
    generatedColumn: number;
    source: string;
    originalLine: number;
    originalColumn: number;
}

export interface SourceCommentToken
{
    start: number;
    end: number;
    type: string;
}

const sourceMapBase64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeSourceMapVlq(value: number): string
{
    let remaining = Math.abs(value) * 2 + (value < 0 ? 1 : 0);
    let encoded = '';
    do
    {
        let digit = remaining % 32;
        remaining = Math.floor(remaining / 32);
        if (remaining > 0)
            digit |= 32;
        encoded += sourceMapBase64[digit]!;
    } while (remaining > 0);
    return encoded;
}

/** `file`: the module's source, which `tsc` lists even when nothing of it is mapped (a `.d.ts` of `export {}`) */
export function createSourceMap(entries: SourceMapEntry[], file?: string): JavaScriptSourceMap
{
    const uniqueEntries = Array.from(new Map(entries.map(entry =>
        [`${entry.generatedLine}:${entry.generatedColumn}:${entry.source}:${entry.originalLine}:${entry.originalColumn}`, entry])).values())
        .sort((left, right) => left.generatedLine - right.generatedLine || left.generatedColumn - right.generatedColumn);
    const sources: string[] = [];
    const sourceIndexes = new Map<string, number>();
    for (const entry of uniqueEntries)
        if (!sourceIndexes.has(entry.source))
        {
            sourceIndexes.set(entry.source, sources.length);
            sources.push(entry.source);
        }

    if (!sources.length && file)
        sources.push(file);

    const lines: SourceMapEntry[][] = [];
    for (const entry of uniqueEntries)
    {
        while (lines.length <= entry.generatedLine)
            lines.push([]);
        lines[entry.generatedLine]!.push(entry);
    }

    let previousSource = 0;
    let previousOriginalLine = 0;
    let previousOriginalColumn = 0;
    const mappings = lines.map(line =>
    {
        let previousGeneratedColumn = 0;
        return line.map(entry =>
        {
            const sourceIndex = sourceIndexes.get(entry.source)!;
            const segment = encodeSourceMapVlq(entry.generatedColumn - previousGeneratedColumn)
                + encodeSourceMapVlq(sourceIndex - previousSource)
                + encodeSourceMapVlq(entry.originalLine - previousOriginalLine)
                + encodeSourceMapVlq(entry.originalColumn - previousOriginalColumn);
            previousGeneratedColumn = entry.generatedColumn;
            previousSource = sourceIndex;
            previousOriginalLine = entry.originalLine;
            previousOriginalColumn = entry.originalColumn;
            return segment;
        }).join(',');
    }).join(';');

    return { version: 3, sources, names: [], mappings };
}

export function sourceMapEntry(statement: Statement, generatedLine: number): SourceMapEntry | undefined
{
    const start = statement.loc?.start;
    const source = start?.source ?? statement.loc?.source;
    if (!source || start?.line === undefined || start.column === undefined)
        return undefined;
    return {
        generatedLine,
        generatedColumn: 0,
        source,
        originalLine: start.line - 1,
        originalColumn: start.column,
    };
}

export function sourceMapEntryAt(sourceText: string, generatedLine: number, generatedColumn: number, source: string, sourceOffset: number): SourceMapEntry
{
    const original = sourceText.slice(0, sourceOffset);
    const originalLine = (original.match(/\n/g) ?? []).length;
    return {
        generatedLine,
        generatedColumn,
        source,
        originalLine,
        originalColumn: sourceOffset - original.lastIndexOf('\n') - 1,
    };
}

export function sourceMapCommentEntries(comments: string[], sourceText: string | undefined, tokens: readonly SourceCommentToken[], start: number, generatedLine: number, generatedColumn: number, source: string): SourceMapEntry[]
{
    if (sourceText === undefined)
        return [];
    const entries: SourceMapEntry[] = [];
    let sourceOffset = start;
    let outputLine = generatedLine;
    for (const comment of comments)
    {
        const token = tokens.find(candidate =>
            candidate.type === 'comment'
            && candidate.start >= sourceOffset
            && sourceText.slice(candidate.start, candidate.end).replace(/[ \t]+(?=\r?$)/gm, '') === comment);
        if (!token)
            continue;
        const lines = comment.split('\n');
        entries.push(sourceMapEntryAt(sourceText, outputLine, generatedColumn, source, token.start));
        entries.push(sourceMapEntryAt(sourceText, outputLine + lines.length - 1, generatedColumn + lines.at(-1)!.length, source, token.end));
        sourceOffset = token.end;
        outputLine += lines.length;
    }
    return entries;
}

export function sourceMapEntriesForText(statement: Statement, text: string, generatedLine: number, sourceText: string | undefined, tokens: readonly SourceCommentToken[], excludedTokens: ReadonlySet<string> = new Set()): SourceMapEntry[] | undefined
{
    const start = statement.loc?.start;
    const end = statement.loc?.end;
    const source = start?.source ?? statement.loc?.source;
    if (!sourceText || !source || start?.offset === undefined || end?.offset === undefined)
        return undefined;

    const entries: SourceMapEntry[] = [];
    const add = (generatedOffset: number, sourceOffset: number) =>
    {
        const generatedBefore = text.slice(0, generatedOffset);
        const generatedLineOffset = (generatedBefore.match(/\n/g) ?? []).length;
        const generatedColumn = generatedOffset - generatedBefore.lastIndexOf('\n') - 1;
        entries.push(sourceMapEntryAt(sourceText, generatedLine + generatedLineOffset, generatedColumn, source, sourceOffset));
    };

    add(0, start.offset);
    let generatedOffset = 0;
    for (const token of [...tokens].sort((left, right) => left.start - right.start))
    {
        if (token.start < start.offset || token.end > end.offset)
            continue;
        const tokenText = sourceText.slice(token.start, token.end).replace(/[ \t]+(?=\r?$)/gm, '');
        if (excludedTokens.has(tokenText) || ['import', 'from', 'type', 'interface', 'enum', '|', ':', '?', '=', '<', '>', '{', '}', ',', '(', ')', '.'].includes(tokenText))
            continue;
        const emittedOffset = text.indexOf(tokenText, generatedOffset);
        if (!tokenText || emittedOffset < 0)
            continue;
        add(emittedOffset, token.start);
        add(emittedOffset + tokenText.length, token.end);
        generatedOffset = emittedOffset + tokenText.length;
    }
    add(text.length, end.offset);
    return entries;
}
