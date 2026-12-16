import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// `push` converts what it is given to the array's element type: an integer pushed into a `number[]` is that number
describe('Array.push of another numeric type', () =>
{
    it('stores a `u8` or an `i32` as a number, for one value and for several, and `indexOf` finds it', () =>
    {
        const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-array-push-'));
        try
        {
            fs.writeFileSync(path.join(dir, 'main.tsn'), `class Bag<T>
{
    items: T[] = [];
    add(item: T): void { this.items.push(item); }
}
export function main(): i32
{
    const chunk = new Uint8Array(3);
    chunk[0] = 1; chunk[1] = 10; chunk[2] = 3;
    const one: number[] = [];
    for (let i = 0; i < 3; i++)
        one.push(chunk[i]!);
    console.log(one.indexOf(10), one.includes(3), one.join(','));
    const several: number[] = [];
    several.push(chunk[1]!, chunk[2]!);
    const whole: i32 = 7 as i32;
    several.push(whole);
    console.log(several.join(','), several.indexOf(7));
    const maybe: (number | undefined)[] = [];
    maybe.push(chunk[1]!);
    console.log(maybe[0], maybe.indexOf(10));
    const any: any[] = [];
    any.push(chunk[1]!);
    console.log(any[0] === 10, any.indexOf(10));
    const bag = new Bag<number>();
    bag.add(chunk[1]!);
    console.log(bag.items[0]!, bag.items.indexOf(10));
    return 0 as i32;
}
`);
            const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'main.tsn', '-c', path.join(repoRoot, 'compiler.config.json'), '--arch', process.arch === 'arm64' ? 'arm64' : 'x64', '-o', 'main.exe'], { cwd: dir, encoding: 'utf8' });
            assert.strictEqual(build.status, 0, build.stdout + build.stderr);
            const run = spawnSync(path.join(dir, 'main.exe'), [], { encoding: 'utf8' });
            assert.strictEqual(run.stdout.trim(), '1 true 1,10,3\n10,3,7 2\n10 0\ntrue 0\n10 0');
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
