import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shimModules } from '../compiler/semantic/plugins/resolve-import/root.js';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** the `node:` modules an entry file reaches through its relative imports (type-only imports are erased and do not count) */
function nodeImports(entry: string): Map<string, string[]>
{
    const found = new Map<string, string[]>();
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length)
    {
        const file = queue.pop()!;
        if (seen.has(file))
            continue;
        seen.add(file);
        const text = readFileSync(file, 'utf8');
        for (const match of text.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'"\n;]*?\sfrom\s+)?['"]([^'"]+)['"]/gm))
        {
            if (match[1])
                continue;
            const specifier = match[2]!;
            if (specifier.startsWith('node:'))
                found.set(specifier, [...(found.get(specifier) ?? []), file.slice(root.length)]);
            else if (specifier.startsWith('.'))
            {
                const target = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
                if (existsSync(target))
                    queue.push(target);
            }
        }
    }
    return found;
}

describe('the native psot', () =>
{
    it('imports only node: modules the language implements itself (a missing one fails `pnpm build:native` with "No module found for import")', () =>
    {
        const missing = [...nodeImports(join(root, 'src/cli-native.ts'))].filter(([specifier]) => !(specifier in shimModules));
        assert.deepEqual(missing, [], `no native implementation: ${missing.map(([specifier, files]) => `${specifier} (${files.join(', ')})`).join('; ')}`);
    });

    it('the check sees the imports of the driver (a guard that finds nothing would pass for the wrong reason)', () =>
    {
        const found = nodeImports(join(root, 'src/cli-native.ts'));
        assert.ok(found.has('node:fs'), [...found.keys()].join(' '));
        assert.ok(found.has('node:path'));
    });
});
