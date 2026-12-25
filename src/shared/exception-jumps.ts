/**
 * The jumps behind `try` and `throw` in native programs. `setjmp` / `longjmp` save and restore the signal mask on macOS (and with
 * glibc), which takes a system call for each `try`; `_setjmp` / `_longjmp` do not. WebAssembly has only the plain names.
 */
import fs from 'node:fs/promises';

/** the module's text with the pair that leaves the signal mask alone */
export function masklessJumps(llvm: string): string
{
    // (a line holding a string constant is data, whatever it says)
    return llvm.split('\n').map(line => line.includes(' c"') ? line : line.replace(/@(setjmp|longjmp)(?=\()/g, '@_$1')).join('\n');
}

/** rewrites the modules of a native program, all of them: a buffer filled by one pair must not be used by the other */
export async function useMasklessJumps(files: string[]): Promise<void>
{
    for (const file of files)
    {
        const llvm = await fs.readFile(file, 'utf8');
        const rewritten = masklessJumps(llvm);
        if (rewritten !== llvm)
            await fs.writeFile(file, rewritten);
    }
}
