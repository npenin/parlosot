import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** A toy extension: `@tag("ok")` is accepted on functions only, anything else is refused with a message. */
const toyExtension = `
import { decoratorRegistry } from ${JSON.stringify(path.join(repoRoot, 'dist/extensions/decorators.js'))};
export default {
    metadata: { name: 'toy-decorator', version: '1.0.0' },
    plugins: [{
        can_parse() { return false; },
        parse() { throw new Error('unreachable'); },
        initializeParser(parser) {
            decoratorRegistry(parser).register({
                name: 'tag',
                appliesTo: ['function'],
                check(node, args) {
                    return args[0] === 'ok' ? undefined : "tag expects 'ok', got " + JSON.stringify(args[0]);
                },
            });
        },
    }],
};
`;

function compile(source: string, withDecorators = true): { status: number | null; output: string }
{
    const dir = fs.mkdtempSync(path.join(repoRoot, 'tmp-decorators-'));
    try
    {
        fs.writeFileSync(path.join(dir, 'mod.tsn'), source);
        fs.writeFileSync(path.join(dir, 'toy.mjs'), toyExtension);
        const args = ['mod.tsn', '--freestanding', '-o', 'mod.o', '-c', path.join(repoRoot, 'compiler.config.json')];
        if (withDecorators)
            args.push('-e', path.join(repoRoot, 'dist/extensions/decorators.js'), '-e', path.join(dir, 'toy.mjs'));
        const result = spawnSync(process.execPath, [path.join(repoRoot, 'dist/cli.js'), ...args], { cwd: dir, encoding: 'utf8' });
        return { status: result.status, output: result.stdout + result.stderr };
    }
    finally
    {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('decorators', () =>
{
    it('are parsed before a declaration and handed to their handler with constant arguments', () =>
    {
        const ok = compile(`@tag("ok")\nexport function f(): i32 { return 1 as i32; }\n@tag("ok") export function g(): i32 { return 2 as i32; }`);
        assert.equal(ok.status, 0, ok.output);
    });

    it('reach the handler, which can refuse them', () =>
    {
        const bad = compile(`@tag("nope")\nexport function f(): i32 { return 1 as i32; }`);
        assert.notEqual(bad.status, 0);
        assert.match(bad.output, /tag expects 'ok', got "nope"/);
    });

    it('are refused on a declaration the handler does not apply to', () =>
    {
        const bad = compile(`@tag("ok")\nenum E { A }\nexport function f(): i32 { return 1 as i32; }`);
        assert.notEqual(bad.status, 0);
        assert.match(bad.output, /@tag. applies to function/);
    });

    it('are an error when no extension handles them', () =>
    {
        const bad = compile(`@tag("ok")\nexport function f(): i32 { return 1 as i32; }`, false);
        assert.notEqual(bad.status, 0);
        assert.match(bad.output, /decorator|@tag/i);
    });
});
