/**
 * What a typed program with a `Map` or a `RegExp` links: not the support of `any`, which is far larger than the class.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/typed-native-links.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** the runtime modules compiled for a program, by their IR files */
function modulesOf(body: string): string[]
{
    const dir = fs.mkdtempSync(path.join(root, 'tmp-typed-link-'));
    try
    {
        fs.writeFileSync(path.join(dir, 'main.tsn'), `import { puts } from 'std:libc';\nexport function main(): i32\n{\n${body}\n    return 0 as i32;\n}\n`);
        const build = spawnSync(process.execPath, [path.join(root, 'dist/cli.js'), path.join(dir, 'main.tsn'), '-c', path.join(root, 'compiler.config.json'), '-o', path.join(dir, 'out.ll')], { cwd: dir, encoding: 'utf8' });
        assert.strictEqual(build.status, 0, build.stdout + build.stderr);
        return fs.readdirSync(dir).filter(name => name.endsWith('.ll'));
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('a typed program', () =>
{
    for (const [name, own, body] of [
        ['Map', 'collections', 'const m = new Map<string, string>();\nm.set("a", "b");\nputs(m.get("a")!);'],
        ['RegExp', 'regexp', 'puts(/a(b)?/.test("xab") ? "yes" : "no");'],
    ] as const)
        it(`with a ${name} links no support of any`, () =>
        {
            const modules = modulesOf(body);
            assert.ok(modules.some(file => file.includes(own)), modules.join());
            for (const heavy of ['any-members', 'object-runtime', 'function-members', 'native-calls'])
                assert.deepStrictEqual(modules.filter(file => file.includes(heavy)), []);
        });
});
