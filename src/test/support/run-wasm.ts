import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** false, or why programs cannot be built for WebAssembly here (the `skip` of a test) */
export const noWasmToolchain = ['llc', 'wasm-ld'].every(tool => spawnSync(tool, ['--version']).status === 0) ? false : 'needs llc and wasm-ld';

/** the C functions a program imports, on its own memory: only what the runtime needs to allocate and to handle text */
function hostFunctions(memory: () => { buffer: ArrayBuffer; grow(pages: bigint): unknown }): Record<string, (...args: any[]) => unknown>
{
    const page = 65536;
    const sizes = new Map<number, number>();
    const bytes = () => new Uint8Array(memory().buffer);
    let top = 0;
    const allocate = (size: number): bigint =>
    {
        top ||= memory().buffer.byteLength;
        const start = top;
        top += Math.max(16, size + 15 & ~15);
        if (top > memory().buffer.byteLength)
            memory().grow(BigInt(Math.ceil((top - memory().buffer.byteLength) / page)));
        sizes.set(start, size);
        return BigInt(start);
    };
    const copy = (target: bigint, source: bigint, count: number) =>
    {
        bytes().copyWithin(Number(target), Number(source), Number(source) + count);
        return target;
    };
    return {
        calloc: (count: number, size: number) => allocate((count >>> 0) * (size >>> 0)),
        realloc: (block: bigint, size: number) => copy(allocate(size >>> 0), block, Math.min(sizes.get(Number(block)) ?? 0, size >>> 0)),
        free: () => undefined,
        memcpy: (target: bigint, source: bigint, count: number | bigint) => copy(target, source, Number(count)),
        strlen: (text: bigint) => bytes().indexOf(0, Number(text)) - Number(text),
        strcmp: (left: bigint, right: bigint) =>
        {
            const text = bytes();
            let a = Number(left), b = Number(right);
            while (text[a] && text[a] === text[b])
                a++, b++;
            return text[a]! - text[b]!;
        },
        fmod: (a: number, b: number) => a % b,
    };
}

/** Compiles a `.tsn` program to WebAssembly, runs its `main` and returns the result. An import with no stand-in throws when it is called. */
export function runWasm(source: string): number
{
    const directory = fs.mkdtempSync(path.join(repoRoot, 'tmp-wasm-run-'));
    try
    {
        const file = path.join(directory, 'main.tsn');
        const output = path.join(directory, 'out.wasm');
        fs.writeFileSync(file, source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), file, '--arch', 'any', '-o', output, '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: directory, encoding: 'utf8' });
        if (build.status !== 0)
            throw new Error(`compile failed (${build.status})\n${build.stdout}\n${build.stderr}`);
        // (typed loosely: the DOM library, which declares `WebAssembly`, is not loaded)
        const wasm = (globalThis as any).WebAssembly;
        const module = new wasm.Module(fs.readFileSync(output));
        const host = hostFunctions(() => instance.exports.memory);
        const env = Object.fromEntries(wasm.Module.imports(module).map(({ name }: { name: string }) =>
            [name, host[name] ?? (() => { throw new Error(`the program called ${name}, which has no stand-in`); })]));
        const instance = new wasm.Instance(module, { env });
        return instance.exports.main(0, 0n);
    }
    finally
    {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}
