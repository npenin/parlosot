import { DefaultPipelineContext } from '../../pipeline/context.js';
import { PhaseHolder, type PhaseName } from '../../pipeline/types.js';

/**
 * The root of a phase whose work is done by one plugin per kind of node (`on`). `createContext` gives the phase a context
 * with `state`, the plugins share it.
 */
export class RustPhaseRoot<TPhase extends PhaseName, TState> extends PhaseHolder<any, TPhase>
{
    readonly phaseRoot: TPhase;

    constructor(phase: TPhase, private readonly createState: (executed: Record<string, any>, options: any) => TState, transforms = true)
    {
        super(phase);
        this.phaseRoot = phase;
        // (the runner calls the root by the name of its phase)
        (this as any)[phase] = (node: unknown, context: any) =>
        {
            const result = this.walk(node, context, this);
            // (the output of a phase replaces the program for the next one: a phase that only looks at it has none)
            return transforms ? result : context;
        };
    }

    createContext(previous: DefaultPipelineContext<any>, _loader: unknown, options: unknown): RustContext<TState>
    {
        return new RustContext(this.phase, this.createState(previous.executedPhases, options), previous.executedPhases);
    }
}

export class RustContext<TState> extends DefaultPipelineContext<any>
{
    constructor(phase: PhaseName, readonly state: TState, executed: object)
    {
        super(phase, executed);
    }
}

export type Visit<TState, TResult> = (node: any, state: TState, visit: (child: unknown) => TResult, context: RustContext<TState>) => TResult;

/** the plugin of a phase for nodes of one kind (`type` of an expression, `statementKind` of a statement) */
export function on<TState, TResult>(phase: PhaseName, kind: string, handle: Visit<TState, TResult>): object
{
    return {
        [`can_${phase}`]: (node: any): boolean => node.statementKind === kind || node.type === kind,
        [phase]: (node: unknown, context: RustContext<TState>, root: any): unknown =>
            context.pass(handle(node, context.state, child => root.walk(child, context, root).output as TResult, context)),
    };
}
