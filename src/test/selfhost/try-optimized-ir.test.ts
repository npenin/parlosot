/** What LLVM makes of a function with a `try`: the stores before a call that throws, and the reads after the jump, are still there. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const skip = spawnSync('clang', ['--version']).status !== 0 && 'needs clang';

/** `inlined` calls a function small enough for LLVM to put it in the `try`; `called` one it only knows by name */
const source = `import { usleep } from 'std:libc';
function small(n: i32): void { if (n > (2 as i32)) { throw "x"; } }
export function inlined(n: i32): i32 { let x = 1111 as i32; try { x = 2222 as i32; small(n); x = 3333 as i32; } catch (e) { return x; } return 0 as i32; }
export function called(n: i32): i32 { let x = 1111 as i32; try { x = 2222 as i32; usleep(n); x = 3333 as i32; } catch (e) { return x; } return 0 as i32; }
export function main(): i32 { return inlined(5 as i32) + called(0 as i32); }
`;

let dir = '';
let written = '';
let optimized = '';
/** the text of a function, by the name it was declared with */
const bodyOf = (llvm: string, name: string): string =>
{
    const body = new RegExp(`^define [^\\n]*@\\w*${name}\\([\\s\\S]*?^}`, 'm').exec(llvm)?.[0];
    assert.ok(body, `no function ${name}`);
    return body;
};

describe('the optimized code of a try', { skip }, () =>
{
    before(() =>
    {
        dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-try-ir-'));
        fs.writeFileSync(path.join(dir, 'main.tsn'), source);
        const build = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), 'main.tsn', '-o', 'out.ll', '-c', path.join(repoRoot, 'compiler.config.json')], { cwd: dir, encoding: 'utf8' });
        assert.equal(build.status, 0, build.stdout + build.stderr);
        // (the runtime's modules too: they hold what raises)
        written = fs.readdirSync(dir).filter(name => name.endsWith('.ll')).map(name => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
        const clang = spawnSync('clang', ['-O2', '-Wno-override-module', '-S', '-emit-llvm', 'out.ll', '-o', '-'], { cwd: dir, encoding: 'utf8' });
        assert.equal(clang.status, 0, clang.stderr);
        optimized = clang.stdout;
    });
    after(() => fs.rmSync(dir, { recursive: true, force: true }));

    for (const name of ['inlined', 'called'])
        it(`${name}: the store before the call and the read after the jump`, () =>
        {
            const body = bodyOf(optimized, name);
            const slot = /store i32 2222, ptr (%[\w.]+)/.exec(body)?.[1];
            assert.ok(slot, body);
            // what may throw comes after the store, and before the next one
            const between = body.slice(body.indexOf('store i32 2222'));
            assert.match(between, name === 'inlined' ? /ExceptionRuntime\.raise\(/ : /@usleep\(/, body);
            assert.doesNotMatch(body, /@\w*small\(/, 'small was not inlined');
            const jump = body.slice(body.indexOf('@setjmp('));
            assert.match(jump, new RegExp(`load i32, ptr ${slot.replace('.', '\\.')}\\b`), body);
        });

    it('no function says what memory it touches', () =>
    {
        const attributes = [...written.matchAll(/^(?:declare|define) [^\n]*\)([^)\n]*?)[;{]?$/gm)].flatMap(match => match[1]!.trim().split(/\s+/)).filter(Boolean);
        assert.ok(attributes.includes('returns_twice'), 'no attribute found');
        assert.deepEqual([...new Set(attributes)].filter(attribute => !['returns_twice', 'alwaysinline'].includes(attribute)), []);
    });
});
