import { describeMultipleMatches } from "../shared/parser-plugin.js";
import type { ParseContext, Parser, StringCursor } from "../parser/parser.js";
import type { PhaseName, PhaseSupport, PipelineContext, PipelineRunResult } from "./types.js";
import type { Located } from "../shared/extensions.js";

export class PluginRegistry<TPhase extends PhaseName,
    TContext extends PipelineContext<TPhase> = PipelineContext<TPhase>,
    TAnyInput = unknown,
    TAnyOutput = unknown,
    TOutput extends TAnyOutput = TAnyOutput,
    TPrevious = TAnyInput,
    TRoot extends PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TAnyOutput, TPrevious, TRoot> = PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TAnyOutput, TPrevious, any>>
{
    // (a `string`, not `TPhase`: a field typed by a class type parameter that is constrained to a string union has two representations in the native dialect)
    constructor(private readonly phase: string)
    {
        this.canKey = `can_${phase}`;
    }

    // (the name of the method a plugin answers `can_walk` with: built once, not at every parse step)
    private readonly canKey: string;


    can_walk<T extends TAnyInput>(expression: T, parser: TContext, composer: TRoot, previous?: TPrevious, minPrecedence?: number | undefined): PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TOutput, TPrevious, TRoot>[]
    {
        // (a loop over the registered plugins: dynamic calls by name, no iterator helpers: the natively compiled dialect has neither)
        // (the list is made at the first match: at most steps of the parser nothing matches)
        let matches: PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TOutput, TPrevious, TRoot>[] | undefined;
        const key = this.canKey;
        const walkKey = 'can_walk';
        const phaseName: string = this.phase;
        const isParsePhase = phaseName === 'parse';
        const registered = this.walkers();
        for (let pluginIndex = 0; pluginIndex < registered.length; pluginIndex++)
        {
            const plugin = registered[pluginIndex] as Record<string, any>;
            if (plugin === (composer as unknown as Record<string, any>))
                continue;
            let matched = false;
            if (plugin[key]?.(expression, parser, composer, previous, minPrecedence))
                matched = true;
            // (a generic walker is asked about a source cursor in the parse phase only through `can_parse`: its `can_walk` takes AST nodes, and
            // an `in` test of a node by the natively compiled dialect needs a plain object)
            else if (!isParsePhase && plugin[walkKey]?.(expression, parser, composer, previous, minPrecedence))
                matched = true;
            if (matched)
            {
                if (!matches)
                    matches = [];
                matches.push(plugin as never);
            }
        }
        return matches ?? this.noMatches;
    }

    walker<T extends TAnyInput>(expression: T, context: TContext, composer: TRoot, previous?: TPrevious, minPrecedence?: number | undefined): PipelineRunResult<PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TOutput, TPrevious, TRoot>> 
    {
        const matches = this.can_walk(expression, context, composer, previous, minPrecedence);

        if (matches.length > 1)
        {
            const prioritizedMatches = matches as Array<typeof matches[number] & { precedence?: number }>;
            const highestPrecedence = prioritizedMatches.reduce((highest: number, match) => Math.max(highest, match.precedence ?? 0), 0);
            const preferredMatches = prioritizedMatches.filter(match => (match.precedence ?? 0) === highestPrecedence);

            if (preferredMatches.length === 1)
                return context.pass(preferredMatches[0]!);

            if (matches.length > 2 ||
                (`can_${this.phase}` in matches[0]! && `can_${this.phase}` in matches[1]!))
            {
                // (a cursor, in the parse phase. A natively compiled cursor is a struct that holds no member by name: it takes the short message)
                if (context.currentPhase === 'parse' && typeof expression === 'object' && expression !== null && 'getPosition' in expression)
                    return context.reportUnrecoverableError(describeMultipleMatches(
                        matches,
                        expression as unknown as StringCursor,
                        context as unknown as ParseContext,
                        composer as unknown as Parser<any>,
                        previous as unknown,
                        minPrecedence));
                return context.reportUnrecoverableError('Multiple plugins matched:' + matches.map(m => m.constructor.name).join(', '));
            }
            return context.pass(matches.find(m => `can_${this.phase}` in m) || matches.find(m => 'can_walk' in m)!);
        }

        if (matches.length === 0)
            if (context.currentPhase === 'parse')
            {
                const source = expression as StringCursor;
                const position = source.getPosition();
                let line = source.getLine();
                // line = line.split('\n')[0]!;
                return context.reportUnrecoverableError(`${line}
${caretAt(position.column)}
No plugin handled the input (${source.char}) at phase ${this.phase}`, position);
            }
            else if (typeof expression == 'object' && expression && 'type' in expression)
                return context.reportUnrecoverableError(`No plugin handled the expression (${expression.type}) at phase ${this.phase}`, expression && typeof expression == 'object' && 'loc' in expression ? (expression as Located).loc : undefined);
            else if (typeof expression == 'object' && expression && 'statementKind' in expression)
                return context.reportUnrecoverableError(`No plugin handled the statement (${expression.statementKind}) at phase ${this.phase}`, expression && typeof expression == 'object' && 'loc' in expression ? (expression as Located).loc : undefined);
            else
                return context.reportUnrecoverableError(`No plugin handled the input (${describeNode(expression)}) at phase ${this.phase}`, expression && typeof expression == 'object' && 'loc' in expression ? (expression as Located).loc : undefined);

        return context.pass(matches[0]!);
    }

    public readonly plugins: Set<PhaseSupport<TPhase | 'walk', TContext, TAnyInput, TAnyInput, TAnyOutput, TOutput, TPrevious, any>> = new Set();
    public roots: Set<PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TAnyOutput, TPrevious, TRoot>> = new Set();

    public registerPlugin<TInput extends TAnyInput>(plugin: PhaseSupport<TPhase, TContext, TAnyInput, TInput, TAnyOutput, TOutput, TPrevious, TRoot>): void
    {
        this.plugins.add(plugin as any);
        this.listed = undefined;
        // (read through `any`: natively a read typed by the interface does not find the field of the class)
        const declared: any = plugin;
        if ('phaseRoot' in declared && declared.phaseRoot === this.phase)
            this.roots.add(plugin as any);
    }

    /** the registered plugins as an array (a `Set` read through a loosely typed registry has no shape the native dialect can iterate) */
    public pluginList(): object[]
    {
        // (kept until a plugin is added or removed: every parse step asks for it)
        if (this.listed && this.listedSize === this.plugins.size)
            return this.listed;
        const list: object[] = [];
        for (const plugin of this.plugins)
            list.push(plugin);
        this.listed = list;
        this.listedSize = this.plugins.size;
        return list;
    }

    /** the plugins that can be asked at all in this phase: looking a missing method up by name is what costs most natively */
    private walkers(): object[]
    {
        const list = this.pluginList();
        if (this.askedOf === list)
            return this.asked!;
        const asked: object[] = [];
        for (let index = 0; index < list.length; index++)
        {
            const plugin = list[index] as Record<string, any>;
            if (plugin[this.canKey] || plugin['can_walk'])
                asked.push(plugin);
        }
        this.asked = asked;
        this.askedOf = list;
        return asked;
    }

    private asked: object[] | undefined;
    private askedOf: object[] | undefined;

    // (what `can_walk` answers when nothing matches: shared, its callers only read it)
    private readonly noMatches: any[] = [];

    private listed: object[] | undefined;
    private listedSize: number = 0;

    public registerPlugins(plugins: Iterable<PhaseSupport<TPhase, TContext, TAnyInput, TAnyInput, TAnyOutput, TOutput, TPrevious, TRoot>> | undefined): void
    {
        if (plugins)
            for (const plugin of plugins)
                this.registerPlugin(plugin);
    }

    public resetPlugins(): void
    {
        this.plugins.clear();
        this.listed = undefined;
    }
}


/** a short description of an AST node / type object for diagnostics (`[object Object]` says nothing) */
function describeNode(node: unknown): string
{
    if (typeof node !== 'object' || node === null)
        return String(node);
    const candidate = node as { type?: unknown; statementKind?: unknown; kind?: unknown; name?: unknown; operator?: unknown };
    const parts = [candidate.statementKind, candidate.type, candidate.kind, candidate.operator, candidate.name].filter(part => typeof part === 'string');
    return parts.length ? parts.join(':') : `{${Object.keys(node).slice(0, 6).join(',')}}`;
}

/** `^` preceded by `column - 1` spaces (a loop: the natively compiled string runtime has no `padStart` that tolerates a missing column) */
function caretAt(column: number | undefined): string
{
    let text = '';
    const count = column === undefined || column !== column ? 1 : column;
    for (let i = 1; i < count; i++)
        text = text + ' ';
    return text + '^';
}
