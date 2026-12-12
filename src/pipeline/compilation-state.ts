/**
 * State a compilation keeps outside its module table: registries filled while modules are inferred and emitted (the classes
 * known by name, specialisations, foreign functions, ...).
 *
 * A process that compiles several programs against modules it compiled once (`CompileSession`) saves this state after those
 * modules, and puts it back before each program, so that a program sees what it would have seen in a process of its own:
 * the shared modules' entries, nothing of the programs compiled before it.
 *
 * Whoever holds such state registers it here, once, when its module loads. Counters that number things inside a module are
 * not state of this kind: see `module-counters.ts`.
 */
export interface CompilationState
{
    /** a copy of the state as it is now */
    save(): unknown;
    /** puts back a copy `save` returned (it may be put back again later: do not keep it as the live state) */
    restore(saved: unknown): void;
}

const states: CompilationState[] = [];

export function registerCompilationState(state: CompilationState): void
{
    states.push(state);
}

export type SavedCompilationState = unknown[];

export function saveCompilationState(): SavedCompilationState
{
    const saved: unknown[] = [];
    for (const state of states)
        saved.push(state.save());
    return saved;
}

export function restoreCompilationState(saved: SavedCompilationState): void
{
    // (a state registered after the save, by a module loaded since, was empty then)
    for (let index = 0; index < states.length && index < saved.length; index++)
        states[index]!.restore(saved[index]);
}

/** a `Map` whose entries are the state */
export function mapState<K, V>(map: Map<K, V>): CompilationState
{
    return {
        save: () => new Map(map),
        restore(saved)
        {
            map.clear();
            for (const [key, value] of saved as Map<K, V>)
                map.set(key, value);
        },
    };
}

/** a `Map` of `Map`s (a cache per key): the inner maps are copied too */
export function nestedMapState<K, K2, V>(map: Map<K, Map<K2, V>>): CompilationState
{
    const copy = (source: Map<K, Map<K2, V>>): Map<K, Map<K2, V>> =>
    {
        const result = new Map<K, Map<K2, V>>();
        for (const [key, inner] of source)
            result.set(key, new Map(inner));
        return result;
    };
    return {
        save: () => copy(map),
        restore(saved)
        {
            map.clear();
            for (const [key, inner] of copy(saved as Map<K, Map<K2, V>>))
                map.set(key, inner);
        },
    };
}

/** a `Set` whose members are the state */
export function setState<T>(set: Set<T>): CompilationState
{
    return {
        save: () => new Set(set),
        restore(saved)
        {
            set.clear();
            for (const value of saved as Set<T>)
                set.add(value);
        },
    };
}

/** a value read and written through `get` / `set` (a module's `let`) */
export function valueState<T>(get: () => T, set: (value: T) => void): CompilationState
{
    return {
        save: () => get(),
        restore: saved => set(saved as T),
    };
}

/**
 * State whose changes can be written down as data and made again: what a module's late phases add to it is kept with the
 * module's cached code (`ModuleCache`), and added again when a later compilation takes the code from the cache.
 */
export interface PersistentState
{
    /** names the state in what is written down */
    readonly name: string;
    /** a copy of the state as it is now */
    snapshot(): unknown;
    /** what was added since `before` (a `snapshot`), as JSON data; `undefined`: nothing */
    changes(before: unknown): unknown;
    /** adds again what `changes` returned */
    replay(changes: unknown): void;
}

const persistent: PersistentState[] = [];

export function registerPersistentState(state: PersistentState): void
{
    persistent.push(state);
}

export type PersistentSnapshot = Map<string, unknown>;

export function snapshotPersistentState(): PersistentSnapshot
{
    const snapshot = new Map<string, unknown>();
    for (const state of persistent)
        snapshot.set(state.name, state.snapshot());
    return snapshot;
}

/** what every persistent state gained since `before`, by name (JSON data) */
export function persistentChanges(before: PersistentSnapshot): Record<string, unknown>
{
    const changes: Record<string, unknown> = {};
    for (const state of persistent)
    {
        const change = state.changes(before.get(state.name));
        if (change !== undefined)
            changes[state.name] = change;
    }
    return changes;
}

export function replayPersistentChanges(changes: Record<string, unknown>): void
{
    for (const state of persistent)
        if (changes[state.name] !== undefined)
            state.replay(changes[state.name]);
}

/** a `Set` of strings that only grows */
export function persistentStringSet(name: string, set: Set<string>): PersistentState
{
    return {
        name,
        snapshot: () => new Set(set),
        changes(before)
        {
            const added: string[] = [];
            for (const value of set)
                if (!(before as Set<string>).has(value))
                    added.push(value);
            return added.length ? added : undefined;
        },
        replay(changes)
        {
            for (const value of changes as string[])
                set.add(value);
        },
    };
}
