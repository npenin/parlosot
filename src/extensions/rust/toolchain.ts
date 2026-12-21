/** The installed Rust: its version (part of every symbol) and the compiled standard library programs link with. */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface Toolchain
{
    /** as in `rustc --version`, without the name of the program */
    version: string;
    /** the paths of these crates in a symbol */
    std: string;
    core: string;
    rustc: string;
    /** the crates of the standard library, in link order */
    libraries: string[];
}

const crates = ['std', 'panic_unwind', 'object', 'memchr', 'addr2line', 'gimli', 'cfg_if', 'rustc_demangle', 'std_detect', 'hashbrown', 'rustc_std_workspace_alloc',
    'miniz_oxide', 'adler2', 'unwind', 'libc', 'rustc_std_workspace_core', 'alloc', 'core', 'compiler_builtins'];

/** asks `rustc` where it is and what it is; it compiles nothing */
export function findToolchain(rustc = 'rustc'): Toolchain
{
    const run = (program: string, ...args: string[]): string => execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const directory = path.join(run(rustc, '--print', 'sysroot').trim(), 'lib/rustlib/aarch64-apple-darwin/lib');
    const files = readdirSync(directory);
    const libraries = crates.map(crate =>
    {
        const file = files.find(name => name.startsWith(`lib${crate}-`) && name.endsWith('.rlib'));
        if (!file)
            throw new Error(`the Rust toolchain has no '${crate}' library in ${directory}`);
        return path.join(directory, file);
    });
    // (the symbol names are in the file as they are)
    const symbols = readFileSync(libraries[0]!, 'latin1');
    const crate = (pattern: RegExp): string => pattern.exec(symbols)?.[1] ?? (() => { throw new Error(`the Rust standard library has no symbol like ${pattern}`); })();
    return {
        version: run(rustc, '--version').trim().replace(/^rustc /, ''),
        std: crate(/__RNvNt(Cs[0-9A-Za-z]+_3std)2rt19lang_start_internal/),
        core: crate(/__RNvNtNt(Cs[0-9A-Za-z]+_4core)9panicking/),
        rustc: crate(/__RNv(Cs[0-9A-Za-z]+_7___rustc)/),
        libraries,
    };
}
