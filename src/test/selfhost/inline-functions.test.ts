import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProgram } from './run-program.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** the output of compiling `source` to IR, which must fail */
function compileFails(source: string): string
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-selfhost-run-'));
    try
    {
        const file = path.join(dir, 'main.tsn');
        fs.writeFileSync(file, source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), file, '-c', path.join(repoRoot, 'compiler.config.json'), '-o', path.join(dir, 'out.ll')], { cwd: dir, encoding: 'utf8' });
        assert.notStrictEqual(build.status, 0, 'compiling should fail');
        return build.stdout + build.stderr;
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// `inline function` / `static inline`: pure functions the LLVM backend copies into the modules that call them, where LLVM inlines them
// (inline-check.ts). `bitcast<T>(x)` and 64 bit integers are what such a function reads bits with.
describe('inline functions', () =>
{
    it('an inline function and an inline static method, called from another module', () =>
    {
        const output = runProgram(`
import { printf } from 'std:libc';
import { hypot2, Bits } from './math.js';

export function main(): i32
{
    let sum = 0;
    for (let i = 0; i < 10; i++)
        sum = sum + hypot2(i, 1);
    printf("%g %llx\\n", sum, Bits.high(1.5));
    return 0 as i32;
}
`, {
            'math.tsn': `
export inline function square(x: number): number
{
    return x * x;
}

export inline function hypot2(a: number, b: number): number
{
    let total = square(a);
    total = total + square(b);
    return total;
}

export native class Bits
{
    static inline high(x: number): u64
    {
        return bitcast<u64>(x) / (4294967296 as u64);
    }
}
`,
        });
        assert.strictEqual(output, '295 3ff80000\n');
    });

    it('bitcast keeps the bits, and 64 bit integers add, subtract and compare', () =>
    {
        const output = runProgram(`
import { printf } from 'std:libc';

export function main(): i32
{
    const bits = bitcast<u64>(1.5);
    const shifted = bits + (562949953421312 as u64);
    printf("%llx %llx %g\\n", bits, shifted, bitcast<number>(shifted - (562949953421312 as u64)));
    const word = bitcast<ptr>(shifted);
    printf("%d %d\\n", bitcast<u64>(word) === shifted ? 1 : 0, shifted >= bits ? 1 : 0);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '3ff8000000000000 3ffa000000000000 1.5\n1 1\n');
    });

    it('numbers through any keep their value, NaN and the booleans included', () =>
    {
        const output = runProgram(`
export function main(): i32
{
    const values: any[] = [1.5, -0.25, 0 / 0, 1e300, true, false];
    // (each read typed: \`values[0] + values[1]\` on \`any\` gives a wrong sum today, a separate bug)
    const a: number = values[0], b: number = values[1];
    console.log(a + b, values[2], values[3], values[4], values[5]);
    const n: number = values[0];
    console.log(n * 2);
    return 0 as i32;
}
`);
        assert.strictEqual(output, '1.25 NaN 1e+300 true false\n3\n');
    });

    it('an inline function that is not pure is an error, which says why', () =>
    {
        const output = compileFails(`
import { puts } from 'std:libc';

let counter = 0;

inline function reads(): number
{
    return counter;
}

inline function calls(x: number): number
{
    puts("hi");
    return x;
}

class Box
{
    v: number = 1;
}

inline function field(b: Box): number
{
    return b.v;
}

function plain(x: number): number
{
    return x;
}

inline function notInline(x: number): number
{
    return plain(x);
}

export function main(): i32
{
    return (reads() + calls(1) + field(new Box()) + notInline(2)) as i32;
}
`);
        assert.match(output, /inline function 'reads' is not pure: it uses 'counter', which belongs to its module/);
        assert.match(output, /inline function 'calls' is not pure: it uses a string literal/);
        assert.match(output, /inline function 'field' is not pure: it uses a property of an object/);
        assert.match(output, /inline function 'notInline' is not pure: it calls 'plain', which is not inline/);
    });

    it('bitcast between types of different sizes is an error', () =>
    {
        const output = compileFails(`
export function main(): i32
{
    const x = bitcast<u32>(1.5);
    return 0 as i32;
}
`);
        assert.match(output, /bitcast sees bits as a type of the same size: 64 bits cannot become 32 bits/);
    });
});
