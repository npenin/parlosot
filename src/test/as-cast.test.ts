/**
 * `x as T` types that expression as `T`; `x` keeps its own type everywhere else.
 * Run with: pnpm build && node --enable-source-maps --test dist/test/as-cast.test.js
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** compiles `source` to an executable, runs it and returns what it printed */
function run(source: string): string
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-cast-'));
    try
    {
        const input = path.join(dir, 'input.tsn');
        const executable = path.join(dir, 'out');
        fs.writeFileSync(input, source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), input, '--arch', process.arch === 'arm64' ? 'arm64' : 'x64', '-o', executable,
            '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: repoRoot, encoding: 'utf8' });
        assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`.slice(-3000));
        const result = spawnSync(executable, { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const prelude = `
import { puts, printf } from 'std:libc';
class P { x: i32; constructor() { this.x = 1 as i32; } }
function kind(v: any): void
{
    if (typeof v === 'number') puts("number");
    else if (typeof v === 'string') puts("string");
    else if (typeof v === 'boolean') puts("boolean");
    else puts("object");
}
`;

describe('`as`', () =>
{
    it('makes a member access on `x as any` dynamic, and leaves `x` typed by its class', () =>
    {
        const output = run(`${prelude}
export function main(): i32
{
    const p = new P();
    printf("%d\\n", (p as any).y === undefined ? 1 as i32 : 0 as i32);
    (p as any).y = 5;
    printf("%d %d\\n", (p as any).y === 5 ? 1 as i32 : 0 as i32, p.x);
    const q = p as any;
    q.z = "s";
    printf("%d %d\\n", q.z === "s" ? 1 as i32 : 0 as i32, (p as unknown as P).x);
    return 0 as i32;
}`);
        assert.equal(output, '1\n1 1\n1 1\n');
    });

    it('keeps what a value is when it is cast to `any` or `unknown`', () =>
    {
        const output = run(`${prelude}
export function main(): i32
{
    const n = 3;
    const i = 4 as i32;
    const s = "abc";
    const b = true;
    kind(n as any);
    kind(i as unknown);
    kind(s as any);
    kind(b as unknown);
    kind(new P() as any);
    printf("%d %d\\n", i as any as i32, i + (1 as i32));
    return 0 as i32;
}`);
        assert.equal(output, 'number\nnumber\nstring\nboolean\nobject\n4 5\n');
    });

    it('still reads `x!` as a non-null assertion', () =>
    {
        const output = run(`${prelude}
function find(found: boolean): P | undefined { return found ? new P() : undefined; }
export function main(): i32
{
    const p = find(true);
    printf("%d %d\\n", p!.x, (find(true) as any)!.x === 1 ? 1 as i32 : 0 as i32);
    return 0 as i32;
}`);
        assert.equal(output, '1 1\n');
    });
});
