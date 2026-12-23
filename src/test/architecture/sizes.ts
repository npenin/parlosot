/**
 * What the file size rule of the architecture ratchet (`ratchet.test.ts`) counts: the lines of the source files, tests and
 * runtime classes (`.tsn`) included. `._ts` files are disabled code and are left out.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** a file with more lines than this is an error, unless the baseline lists it */
export const maxLines = 500;

export function lineCount(text: string): number
{
    const lines = text.split('\n').length;
    return text.endsWith('\n') || text === '' ? lines - 1 : lines;
}

/** the number of lines of each file under `directory` over the limit */
export function largeFiles(root: string, directory = 'src'): Record<string, number>
{
    const found: Record<string, number> = {};
    for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true }))
    {
        const file = `${directory}/${entry.name}`;
        if (entry.isDirectory())
            Object.assign(found, largeFiles(root, file));
        else if (/\.(ts|tsn)$/.test(entry.name))
        {
            const lines = lineCount(readFileSync(path.join(root, file), 'utf8'));
            if (lines > maxLines)
                found[file] = lines;
        }
    }
    return found;
}
