/**
 * `||=` and `&&=` follow JavaScript: they keep the value of an operand, evaluate the right one only when it is
 * assigned, and evaluate the object / index of the target once.
 * Run with: pnpm build && pnpm test-specific dist/test/logical-assign.test.js
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

/** compiles the program to an executable, runs it and returns the printed lines */
function run(source: string): string[]
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logical-assign-'));
    try
    {
        const input = path.join(dir, 'main.tsn'), executable = path.join(dir, 'out');
        fs.writeFileSync(input, source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), input, '--arch', arch, '-o', executable, '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: repoRoot, encoding: 'utf8' });
        assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`.slice(-3000));
        const result = spawnSync(executable, { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trimEnd().split('\n');
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

const main = (body: string, declarations = '') => `${declarations}
export function main(): i32
{
    ${body}
    return 0 as i32;
}`;

describe('logical assignment', () =>
{
    it('keeps numbers on a variable', () =>
    {
        assert.deepEqual(run(main(`
            let a = 0; a ||= 3; console.log(a);
            let b = 5; b ||= 3; console.log(b);
            let c = 0; c &&= 3; console.log(c);
            let d = 5; d &&= 3; console.log(d);
            let e = 0;
            console.log(e ||= 7);
            console.log(e);
            let flag = false; flag ||= true; console.log(flag);
        `)), ['3', '5', '0', '3', '7', '7', 'true']);
    });

    it('keeps strings, undefined and null', () =>
    {
        assert.deepEqual(run(main(`
            let a = ""; a ||= "x"; console.log(a);
            let b = "y"; b ||= "x"; console.log(b);
            let c = ""; c &&= "x"; console.log(c + "|");
            let d = "y"; d &&= "x"; console.log(d);
            let e: string | undefined = undefined; e ||= "u"; console.log(e);
            let f: string | null = null; f ||= "n"; console.log(f);
            let g: string | undefined = undefined; g &&= "no"; console.log(g === undefined);
        `)), ['x', 'y', '|', 'x', 'u', 'n', 'true']);
    });

    it('evaluates the right operand only when it is assigned', () =>
    {
        assert.deepEqual(run(main(`
            let a = 1; a ||= next(2); console.log(a);
            let b = 0; b &&= next(3); console.log(b);
            let c = 0; c ||= next(4); console.log(c);
        `, `function next(value: number): number { console.log("evaluated"); return value; }`)), ['1', '0', 'evaluated', '4']);
    });

    it('assigns properties and elements', () =>
    {
        assert.deepEqual(run(main(`
            const o = { n: 0, s: "a" };
            o.n ||= 3; o.s &&= "b";
            console.log(o.n);
            console.log(o.s);
            const list = [0, 5];
            list[0] ||= 8; list[1] &&= 9;
            console.log(list[0]);
            console.log(list[1]);
            const c = new Counter();
            c.count ||= 2;
            console.log(c.count);
        `, `class Counter { count: number = 0; }`)), ['3', 'b', '8', '9', '2']);
    });

    it('evaluates the object and the index of the target once', () =>
    {
        assert.deepEqual(run(main(`
            const list = [0, 5];
            list[index(0)] ||= 8;
            list[index(1)] &&= 9;
            list[index(1)] ||= 4;
            console.log(list[0]);
            console.log(list[1]);
            const c = new Counter();
            holder(c).count ||= 2;
            console.log(c.count);
            let i = 0;
            list[i] &&= ++i;
            console.log(list[0]);
            console.log(list[1]);
        `, `class Counter { count: number = 0; }
function index(value: number): number { console.log("index"); return value; }
function holder(c: Counter): Counter { console.log("holder"); return c; }`)), ['index', 'index', 'index', '8', '9', 'holder', '2', '1', '9']);
    });

    it('gives the value of an operand to `a || b` and `a && b`', () =>
    {
        assert.deepEqual(run(main(`
            const zero = num(0), one = num(1);
            const literal = 0;
            console.log(literal || 7);
            console.log(zero || 7);
            console.log(one || 7);
            console.log(zero && 7);
            console.log(one && 7);
            show(zero || 7);
            const text = "t";
            console.log(zero || text);
            console.log(one && text);
            const i: i32 = 0 as i32;
            console.log(i || (5 as i32));
        `, `function num(v: number): number { return v; }
function show(v: number): void { console.log(v); }`)), ['7', '7', '1', '0', '7', '7', 't', 't', '5']);
    });

    it('tests the value of `a || b` and `a && b` in conditions', () =>
    {
        assert.deepEqual(run(main(`
            const zero = num(0), one = num(1);
            const empty = "";
            const flag = false;
            if (zero || one) console.log("a"); else console.log("no");
            if (zero && one) console.log("no"); else console.log("b");
            if (flag || one) console.log("c"); else console.log("no");
            if (flag || zero) console.log("no"); else console.log("d");
            if (one && empty) console.log("no"); else console.log("e");
            console.log(!(zero || one));
            console.log((zero && one) ? "no" : "f");
            let n = 3;
            while (n && !flag) n = n - 1;
            console.log(n);
        `, `function num(v: number): number { return v; }`)), ['a', 'b', 'c', 'd', 'e', 'false', 'f', '0']);
    });
});
