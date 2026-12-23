import assert from 'node:assert/strict';
import { runProgram } from '../selfhost/run-program.js';
import type { PatternCase } from './random-patterns.js';

/** what a program sees of `cases`, one line per subject: `exec` three times over, `test` from `lastIndex` 1, `replace`, `match` and `search` */
const program = (cases: PatternCase[]): string =>
{
    const calls = cases.map(({ pattern, flags, subjects }) => `    run(${JSON.stringify(pattern)}, ${JSON.stringify(flags)}, [${subjects.map(text => JSON.stringify(text)).join(', ')}]);`);
    // (many small functions: one with every call takes long to compile)
    const parts: string[] = [];
    for (let i = 0; i < calls.length; i += 50)
        parts.push(`function part${parts.length}(): void\n{\n${calls.slice(i, i + 50).join('\n')}\n}\n`);
    return `
function groupsOf(groups: string[] | undefined): string
{
    if (!groups)
        return 'none';
    let out = '';
    for (let i = 0; i < groups.length; i++)
    {
        const group = groups[i];
        out = out + (group === undefined ? '/' : '<' + group + '>');
    }
    return out;
}
function run(pattern: string, flags: string, subjects: string[]): void
{
    const re = new RegExp(pattern, flags);
    for (let i = 0; i < subjects.length; i++)
    {
        const text = subjects[i]!;
        let out = '';
        re.lastIndex = 0;
        for (let k = 0; k < 3; k++)
        {
            const found = re.exec(text);
            out = out + groupsOf(found) + (found ? found.index : -1) + ' ' + re.lastIndex + ' ';
        }
        re.lastIndex = 1;
        out = out + (re.test(text) ? 'yes ' : 'no ') + re.lastIndex;
        re.lastIndex = 0;
        out = out + ' ' + text.replace(re, '[$&$1]');
        re.lastIndex = 0;
        out = out + ' ' + groupsOf(text.match(re));
        if (!re.sticky)
            out = out + ' ' + text.search(re);
        console.log(out.split('\\n').join('~'));
    }
}
${parts.join('')}export function main(): i32
{
${parts.map((_, i) => `    part${i}();`).join('\n')}
    return 0 as i32;
}
`;
};

const groupsOf = (groups: RegExpMatchArray | null): string =>
    groups ? [...groups].map(group => group === undefined ? '/' : `<${group}>`).join('') : 'none';

/** the lines `program` prints, by Node's own `RegExp` (`search` is left out with the `y` flag, which the runtime ignores there: ROADMAP.md) */
function expected(cases: PatternCase[]): string[]
{
    const lines: string[] = [];
    for (const { pattern, flags, subjects } of cases)
    {
        const re = new RegExp(pattern, flags);
        for (const text of subjects)
        {
            let out = '';
            re.lastIndex = 0;
            for (let k = 0; k < 3; k++)
            {
                const found = re.exec(text);
                out += `${groupsOf(found)}${found ? found.index : -1} ${re.lastIndex} `;
            }
            re.lastIndex = 1;
            out += `${re.test(text) ? 'yes' : 'no'} ${re.lastIndex}`;
            re.lastIndex = 0;
            out += ` ${text.replace(re, '[$&$1]')}`;
            re.lastIndex = 0;
            out += ` ${groupsOf(text.match(re))}`;
            if (!re.sticky)
                out += ` ${text.search(re)}`;
            lines.push(out.replaceAll('\n', '~'));
        }
    }
    return lines;
}

/** runs `cases` natively and compares every line with Node's; a failure names the pattern and the text */
export function assertSameAsNode(cases: PatternCase[]): void
{
    const actual = runProgram(program(cases)).split('\n');
    const wanted = expected(cases);
    const named = (lines: string[]): string[] => cases.flatMap(({ pattern, flags, subjects }, i) =>
        subjects.map((text, k) => `/${pattern}/${flags} on ${JSON.stringify(text)}: ${lines[cases.slice(0, i).reduce((sum, item) => sum + item.subjects.length, 0) + k]}`));
    const seen = named(actual);
    const differing = named(wanted).map((line, i) => [seen[i], line]).filter(([left, right]) => left !== right);
    assert.deepEqual(differing.map(([left]) => left), differing.map(([, right]) => right), `${differing.length} of ${wanted.length} differ`);
}
