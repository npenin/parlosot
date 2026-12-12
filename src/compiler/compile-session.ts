import { restoreCompilationState, saveCompilationState, type SavedCompilationState } from '../pipeline/compilation-state.js';
import { ModuleScheduler, type ModuleRecord } from './module-scheduler.js';
import type { CompilationOptions } from './types.js';

/** one program compiled by a session: the entry module's record and the table of every module the program is made of */
export interface SessionCompilation<TNative>
{
    result: ModuleRecord<TNative>;
    /** the options the program was compiled with; `compiledModules` holds its modules */
    options: CompilationOptions<TNative>;
}

/**
 * Compiles several programs in one process, compiling once the modules they share (the runtime).
 *
 * The shared modules live in a module table of their own, compiled through every phase. Each `compile` starts from the
 * state the compilation keeps outside module tables as it was after those modules (`compilation-state.ts`), and from a new
 * table, which adopts a shared module, with what compiling it brought in, the first time the program asks for it
 * (`ModuleScheduler.adoptFrom`). A program thus gets the modules and the state it would have had in a process of its own,
 * without compiling the shared modules again.
 *
 * The shared table grows as programs need more: a shareable module that no program needed yet is compiled by the program
 * that needs it, as in a process of its own; before the next program, it is compiled again in the shared table, in the order
 * that program loaded them. What a module compiles to may depend on the modules compiled before it, so the shared modules are
 * compiled in the order a program loads them, as a program on its own does.
 *
 * Programs must not change the shared modules: what a program's phases add goes to its own records.
 */
export class CompileSession<TNative>
{
    private readonly shared: CompilationOptions<TNative>;
    private saved: SavedCompilationState | undefined;
    /** shareable modules the last program compiled itself, in the order it loaded them */
    private pending: string[] = [];

    /**
     * `options`: a compiler's options, with its phases and loader (`new Compiler(...).options`).
     * `shareable`: whether a module is the same for every program (the runtime), and may be compiled once for all.
     */
    constructor(private readonly options: CompilationOptions<TNative>, private readonly shareable: (modulePath: string) => boolean)
    {
        this.shared = { ...options, compiledModules: new Map() };
    }

    /** the shared modules' table (read only) */
    get sharedModules(): Map<string, ModuleRecord<TNative>>
    {
        return this.shared.compiledModules as Map<string, ModuleRecord<TNative>>;
    }

    /** compiles the program whose entry module is `source` (an absolute path) */
    compile(source: string, overrides?: Partial<CompilationOptions<TNative>>): SessionCompilation<TNative>
    {
        this.share();
        restoreCompilationState(this.saved!);
        const options: CompilationOptions<TNative> = { ...this.options, ...overrides, source, compiledModules: new Map() };
        const scheduler = ModuleScheduler.of(options);
        scheduler.adoptFrom(ModuleScheduler.of(this.shared));
        const result = scheduler.advance(source, 'last', options);

        for (const [modulePath, record] of options.compiledModules!)
            if (record.success && modulePath !== source && this.shareable(modulePath) && !this.sharedModules.has(modulePath))
                this.pending.push(modulePath);
        return { result, options };
    }

    /** compiles in the shared table what the last program compiled itself; then saves the state every program starts from */
    private share(): void
    {
        if (this.saved && !this.pending.length)
            return;
        if (this.saved)
            restoreCompilationState(this.saved);
        const scheduler = ModuleScheduler.of(this.shared);
        for (const modulePath of this.pending)
            scheduler.advance(modulePath, 'last', this.shared);
        this.pending = [];
        this.saved = saveCompilationState();
    }
}
