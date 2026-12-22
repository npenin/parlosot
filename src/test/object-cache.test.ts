import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileCached } from '../shared/object-cache.js';

describe('object cache', () =>
{
    it('compiles again only when the input or the options change', async () =>
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-cache-test-'));
        try
        {
            const input = path.join(dir, 'in.ll');
            const output = path.join(dir, 'out.o');
            let compilations = 0;
            const build = async (content: string, options = '-O0'): Promise<[boolean, string]> =>
            {
                fs.writeFileSync(input, content);
                fs.rmSync(output, { force: true });
                // `node` only stands for a tool found in PATH
                const hit = await compileCached({
                    tool: 'node', options, inputs: [input], output, directory: path.join(dir, 'cache'),
                    compile: async () => { compilations++; fs.writeFileSync(output, `${options} ${content}`); },
                });
                return [hit, fs.readFileSync(output, 'utf8')];
            };

            assert.deepEqual(await build('a'), [false, '-O0 a']);
            assert.deepEqual(await build('a'), [true, '-O0 a']);
            assert.deepEqual(await build('b'), [false, '-O0 b']);
            assert.deepEqual(await build('a', '-O2'), [false, '-O2 a']);
            assert.equal(compilations, 3);
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
