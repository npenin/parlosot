/** What `rustc`'s borrow checker says about values: each is there when it is read, and a variable that is not `mut` gets only one. */
import { type BasicBlock, type Local, type MirFunction, type Operand, operandsOf, reachable, successors } from './mir.js';

/**
 * What may be wrong at some point, on some way there: `gone` has the places without a value (never given one, or moved
 * out), as `local.field.field`; `set` has the locals that had one.
 */
interface State { gone: Set<string>; set: Set<Local> }

const keyOf = (local: Local, path: number[] = []): string => [local, ...path].join('.');
const isIn = (inner: string, outer: string): boolean => inner === outer || inner.startsWith(`${outer}.`);

/** what is wrong in a function, if anything is */
export function checkMoves(mir: MirFunction): string | undefined
{
    const { blocks, locals, item } = mir;
    let problem: string | undefined;

    const run = (block: BasicBlock, before: State): State =>
    {
        const gone = new Set(before.gone);
        const set = new Set(before.set);
        const read = (operand: Operand): void =>
        {
            if (operand.kind === 'constant')
                return;
            if (operand.kind === 'static')
            {
                if (operand.move)
                    problem ??= `cannot move out of the static '${operand.item.name}'`;
                return;
            }
            const key = keyOf(operand.local, operand.path);
            for (const missing of gone)
                if (isIn(missing, key) || isIn(key, missing))
                    problem ??= 'a variable is used before it has a value, or after its value was moved';
            // (nothing reads a temporary twice)
            if (operand.move && locals[operand.local]!.variable)
                gone.add(key);
        };
        const write = (local: Local, path?: number[]): void =>
        {
            const key = keyOf(local, path);
            for (const missing of gone)
                if (isIn(missing, key))
                    gone.delete(missing);
                else if (isIn(key, missing))
                    problem ??= 'a field is assigned in a variable without a value';
            if (locals[local]!.once && !path && set.has(local))
                problem ??= 'cannot assign twice to an immutable variable';
            set.add(local);
        };
        for (const { target, value, path, static: to, declares } of block.statements)
        {
            if (declares)
            {
                gone.add(keyOf(target));
                set.delete(target);
                continue;
            }
            operandsOf(value).forEach(read);
            if (!to)
                write(target, path);
        }
        const end = block.end!;
        if (end.kind === 'switch' || end.kind === 'assert')
            read(end.condition);
        else if (end.kind === 'call')
        {
            end.args.forEach(read);
            if (end.target !== undefined)
                write(end.result);
        }
        return { gone, set };
    };

    const states = new Map<number, State>([[0, { gone: new Set(), set: new Set(item.parameters.map((_, index) => index + 1)) }]]);
    const order = reachable(blocks);
    for (let changed = true; changed && !problem;)
    {
        changed = false;
        for (const index of order)
        {
            const before = states.get(index);
            if (!before)
                continue;
            const after = run(blocks[index]!, before);
            for (const next of successors(blocks[index]!))
            {
                const known = states.get(next);
                if (!known)
                {
                    states.set(next, after);
                    changed = true;
                    continue;
                }
                const gone = new Set([...known.gone, ...after.gone]);
                const set = new Set([...known.set, ...after.set]);
                if (gone.size !== known.gone.size || set.size !== known.set.size)
                {
                    states.set(next, { gone, set });
                    changed = true;
                }
            }
        }
    }
    return problem;
}
