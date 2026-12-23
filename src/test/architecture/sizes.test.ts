/**
 * Architecture: what the file size rule counts (`sizes.ts`). The rule itself is held by `ratchet.test.ts`.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { largeFiles, lineCount, maxLines } from './sizes.js';

describe('file size rule', () =>
{
    it('counts lines with or without a last line break', () =>
    {
        assert.deepEqual(['', 'a', 'a\n', 'a\nb', 'a\n\n'].map(lineCount), [0, 1, 1, 2, 2]);
    });

    it('finds the files over the limit, in every folder', () =>
    {
        const root = mkdtempSync(path.join(tmpdir(), 'psot-sizes-'));
        try
        {
            const write = (name: string, lines: number) => writeFileSync(path.join(root, 'src', name), 'x\n'.repeat(lines));
            mkdirSync(path.join(root, 'src/test/deep'), { recursive: true });
            write('at-limit.ts', maxLines);
            write('over.ts', maxLines + 1);
            write('runtime.tsn', maxLines + 2);
            write('test/deep/some.test.ts', maxLines + 3);
            write('disabled._ts', maxLines + 4);
            write('data.json', maxLines + 5);
            assert.deepEqual(largeFiles(root), {
                'src/over.ts': maxLines + 1,
                'src/runtime.tsn': maxLines + 2,
                'src/test/deep/some.test.ts': maxLines + 3,
            });
        }
        finally
        {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
