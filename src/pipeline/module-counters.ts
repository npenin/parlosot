/**
 * Counters that number what a compile makes up inside one module: labels, temporaries, initialiser priorities.
 * Each module counts from zero, whatever was compiled before it or in between, so what a module compiles to depends on that
 * module alone: two builds of it give the same text, and its output can be reused by another build (`module-cache.ts`).
 *
 * The owner of the modules (`ModuleScheduler`) enters a module's counters while one of its phases runs. A pipeline that runs
 * outside any module (a test compiling a string) counts in one set of counters shared by everything, as before.
 */
export type ModuleCounters = Map<string, number>;

const shared: ModuleCounters = new Map();
const entered: ModuleCounters[] = [];

/** the next number of the counter `name` in the module being compiled */
export function nextInModule(name: string): number
{
    const counters = entered.length > 0 ? entered[entered.length - 1]! : shared;
    const value = counters.get(name) ?? 0;
    counters.set(name, value + 1);
    return value;
}

/** the counters of a module become the current ones (a module's phase may run another module's phases: they nest) */
export function enterModuleCounters(counters: ModuleCounters): void
{
    entered.push(counters);
}

export function exitModuleCounters(counters: ModuleCounters): void
{
    if (entered[entered.length - 1] !== counters)
        throw new Error('Module counters exited out of order');
    entered.pop();
}
