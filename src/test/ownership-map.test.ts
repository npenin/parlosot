/**
 * `OwnedMap<K, V>`: owned values under keys known at run time (OwnershipExtension, stage 5e).
 * Run with: pnpm build && node --enable-source-maps --test dist/test/ownership-map.test.js
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const cli = path.resolve(here, '../cli.js');
const hasToolchain = spawnSync('llc', ['--version']).status === 0 && spawnSync('clang', ['--version']).status === 0;

let dir: string;
before(() => { dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-ownership-map-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const prelude = `import { puts } from 'std:libc';
owned native class Item { n: i32; constructor(n: i32) { this.n = n; } public drop(): void { puts("drop"); } }
owned class Entry { n: i32; constructor() { this.n = 3 as i32; } }
native class Loose { n: i32; }
owned function eat(i: Item): i32 { return i.n; }
`;
const main = 'function main(): i32 { return 0 as i32; }\n';

function build(source: string, ...args: string[]): { ok: boolean, output: string, out: string }
{
    const input = path.join(dir, 'input.tsn');
    const out = path.join(dir, 'out');
    fs.writeFileSync(input, source);
    fs.rmSync(out, { force: true });
    const result = spawnSync(process.execPath, [cli, input, '-o', out, ...args], { encoding: 'utf8', cwd: repoRoot });
    return { ok: result.status === 0, output: (result.stdout ?? '') + (result.stderr ?? ''), out };
}

const owned = (body: string) => `${prelude}owned function f(): i32\n{\n    let m = new OwnedMap<string, Item>();\n    ${body}\n}\n${main}`;

describe('OwnedMap, refused', () =>
{
    for (const [what, body, message] of [
        ['using a value after giving it to the map', 'let v = new Item(1 as i32); m.set("a", move v); return v.n;', /moved value 'v'/],
        ['giving it a borrow', 'let v = new Item(1 as i32); m.set("a", borrow v); return 0 as i32;', /Cannot move out of a borrow/],
        ['putting a borrowed value back in', 'm.set("a", m.get("b")); return 0 as i32;', /Cannot move out of a borrow/],
        ['using a borrow of a value after the map changed', 'let v = m.get("a"); m.remove("a"); return v.n;', /borrows 'm'/],
        ['moving a value out of a borrow', 'let v = m.get("a"); return eat(v);', /Cannot move out of a borrow/],
        ['changing a value read with get()', 'let v = m.get("a"); v.n = 2 as i32; return 0 as i32;', /readonly borrow/],
        ['dropping what take() gives on the floor', 'm.take("a"); return 0 as i32;', /exactly one owner/],
        ['a use after an array took the map', 'let list = [m]; return m.size();', /moved value 'm'/],
        ['cloning the map', 'let n = clone m; return 0 as i32;', /give it a 'clone\(\)'/],
        ['calling drop()', 'm.drop(); return 0 as i32;', /runs by itself/],
        ['reaching its arrays', 'let v = m.values; return 0 as i32;', /'values' is private to OwnedMap/],
        ['values that are not objects', 'let n = new OwnedMap<string, i32>(); return 0 as i32;', /holds instances of an owned class/],
        ['values of a class that is not owned', 'let n = new OwnedMap<string, Loose>(); return 0 as i32;', /'Loose' is not one/],
    ] as const)
        it(what, () =>
        {
            const result = build(owned(body));
            assert.ok(!result.ok, 'expected a compile error');
            assert.match(result.output, message);
        });

    it('code that is not owned cannot make one', () =>
    {
        const result = build(`${prelude}function f(): i32 { let m = new OwnedMap<string, Item>(); return 0 as i32; }\n${main}`);
        assert.ok(!result.ok, 'expected a compile error');
        assert.match(result.output, /is an owned class/);
    });
});

describe('OwnedMap, native run', { skip: !hasToolchain }, () =>
{
    it('destroys each value once: overwritten, removed, taken or left in the map', () =>
    {
        const result = build(`${prelude}owned class Registry { items: OwnedMap<string, Item>; constructor() { this.items = new OwnedMap<string, Item>(); } }
owned function fill(m: borrow OwnedMap<string, Item>): void { let a = new Item(1 as i32); m.set("a", move a); }
owned function f(): i32
{
    let m = new OwnedMap<string, Item>();
    fill(borrow m);
    let b = new Item(2 as i32);
    m.set("b", move b);
    puts("overwrite");
    let c = new Item(5 as i32);
    let key = "a" + "";
    m.set(key, move c);
    let t = m.take("b");
    let view = m.get("a");
    let x = view.n + t.n + m.size() * (100 as i32);
    let w = m.getMut("a");
    w.n = w.n + (1 as i32);
    x = x + m.get("a").n;
    puts("remove");
    m.remove("a");
    let d = new Item(3 as i32);
    m.set("d", move d);
    let r = new Registry();
    let e = new Item(4 as i32);
    r.items.set("e", move e);
    let plain = new OwnedMap<i32, Entry>();
    let entry = new Entry();
    plain.set(7 as i32, move entry);
    x = x + plain.get(7 as i32).n;
    puts("end");
    return x;
}
owned function main(): i32 { return f(); }
`, '--arch', process.arch === 'arm64' ? 'arm64' : 'x64');
        assert.ok(result.ok, result.output);
        const run = spawnSync(result.out, { encoding: 'utf8' });
        // 5 + 2 + 100, + 6 after the change, + 3
        assert.equal(run.status, 116, run.stderr);
        assert.equal(run.stdout, 'overwrite\ndrop\nremove\ndrop\nend\ndrop\ndrop\ndrop\n');
    });
});
