/** Reading the compiler's log of a failed test262 batch: which errors are whose. */

const errorWords = /error|could not|unable|cannot|expected|failed|no plugin|not supported/i;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** compile errors that point into `file`, as the line numbers they name */
export function errorLines(log: string, file: string): number[]
{
    return [...log.matchAll(new RegExp(`${escape(file)}:(\\d+):\\d+`, 'g'))].map(m => Number(m[1]));
}

/** a message without the positions in the batch's temporary files */
export function withoutPosition(line: string): string
{
    return line.replace(/\s*\S*tmp-test262-\w+\/(?:main\.tsn|t\d+\.js|harness\.tsn):\d+:\d+/g, '').trim().slice(0, 300);
}

/** the first error that names a position in the test's module, or in its runner's lines `span` of `main` */
export function ownError(log: string, main: string, module: string, span: [number, number]): string | undefined
{
    const lines = log.split('\n').filter(line => !line.startsWith('starting phase'));
    const own = (line: string) => errorLines(line, module).length > 0
        || errorLines(line, main).some(n => n >= span[0] && n <= span[1]);
    const index = lines.findIndex(line => own(line) && errorWords.test(withoutPosition(line)));
    if (index >= 0)
        return withoutPosition(lines[index]!);
    const at = lines.findIndex(own);
    if (at < 0)
        return undefined;
    return withoutPosition(lines[at]!) || withoutPosition(lines.slice(0, at).reverse().find(line => errorWords.test(line)) ?? '') || undefined;
}
