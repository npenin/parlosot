/**
 * Architecture: three rules the code does not follow yet, held by a ratchet. The committed baselines list what breaks them
 * today; they may only shrink. A violation that is not listed fails, and so does a listed one that is gone (update the
 * baseline, so it cannot come back).
 *
 *     pnpm architecture:shrink   # after removing violations: lowers the baselines, never adds to them
 *     pnpm architecture:reset    # writes what the sources hold now (merges, a changed rule): review the diff
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { layerOf, root, scan, sourceFiles, type Violations } from './scan.js';
import { largeFiles, maxLines } from './sizes.js';

/** what each rule finds: a violation and its count, or a file and its number of lines */
type Found = Violations & { sizes: Record<string, number> };

const baselineFile = (rule: keyof Found) => path.join(root, 'src/test/architecture', `${rule}.baseline.json`);
const read = (rule: keyof Found): Record<string, number> => JSON.parse(readFileSync(baselineFile(rule), 'utf8'));
const write = (rule: keyof Found, entries: Record<string, number>) =>
    writeFileSync(baselineFile(rule), JSON.stringify(Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a < b ? -1 : 1)), null, 1) + '\n');

/** the entries of `left` above their count in `right` */
const above = (left: Record<string, number>, right: Record<string, number>) =>
    Object.entries(left).filter(([key, count]) => count > (right[key] ?? 0)).map(([key, count]) => `  ${key}: ${right[key] ?? 0} -> ${count}`);

const rules: [keyof Found, string, string][] = [
    ['imports', 'core code imports no plugin, extension or runtime module', 'Have the plugin register itself with the core, or move the shared declaration into the core.'],
    ['names', 'core and generic code names no runtime type, method or operator', 'Put it in the extension, operator declaration or dialect class that owns the name (AGENTS.md rules 4, 5 and 13).'],
    ['sizes', `no source file has more than ${maxLines} lines`, 'Put the new code in a file of its own, named after what it does (AGENTS.md rule 15). A listed file may not grow.'],
];

describe('architecture ratchet', () =>
{
    const mode = process.env['PSOT_ARCH_BASELINE'];
    let found: Found;

    before(() =>
    {
        found = { ...scan(), sizes: largeFiles(root) };
        for (const [rule] of rules)
        {
            if (mode === 'reset')
                write(rule, found[rule]);
            else if (mode === 'shrink')
            {
                const kept = Object.entries(read(rule)).map(([key, count]) => [key, Math.min(count, found[rule][key] ?? 0)] as const);
                write(rule, Object.fromEntries(kept.filter(([, count]) => count > 0)));
            }
        }
    });

    it('every source file has a layer', () =>
    {
        assert.deepEqual(sourceFiles().filter(file => !layerOf(file)), [], 'classify the new folder in src/test/architecture/scan.ts');
    });

    for (const [rule, title, remedy] of rules)
    {
        it(`${title}: nothing new`, () =>
        {
            const added = above(found[rule], read(rule));
            assert.equal(added.length, 0, `new violations (baseline -> now):\n${added.join('\n')}\n${remedy}`);
        });

        it(`${title}: the baseline lists only what is left`, () =>
        {
            const gone = above(read(rule), found[rule]);
            assert.equal(gone.length, 0, `violations removed (now -> baseline):\n${gone.join('\n')}\nrun \`pnpm architecture:shrink\` and commit the baseline`);
        });
    }
});
