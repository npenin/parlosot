/** one regular expression and the texts it is run on */
export interface PatternCase
{
    pattern: string;
    flags: string;
    subjects: string[];
}

/** `count` valid patterns with their subjects, always the same ones for a `seed`; what the runtime does not support is not in them */
export function randomPatterns(seed: number, count: number): PatternCase[]
{
    let state = seed;
    const random = (below: number): number =>
    {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor(state / 65536) % below;
    };
    const pick = <T>(items: T[]): T => items[random(items.length)]!;

    const atom = (depth: number): string =>
    {
        const kind = random(depth > 0 ? 14 : 9);
        if (kind < 4) return pick(['a', 'b', 'c', '1', '-', 'A']);
        if (kind === 4) return '.';
        if (kind === 5) return pick(['\\d', '\\w', '\\s', '\\D', '\\W', '\\S']);
        if (kind === 6) return pick(['[ab]', '[^a]', '[a-c]', '[^\\d]', '[\\w-]', '[é€]', '[^é]', '[1-3b]']);
        if (kind === 7) return pick(['\\b', '\\B', '^', '$', 'é', '€']);
        if (kind === 8) return pick(['ab', 'bc', 'a1']);
        if (kind < 12) return `(${alternatives(depth - 1)})`;
        if (kind === 12) return `(?:${alternatives(depth - 1)})`;
        return `${pick(['(?=', '(?!'])}${alternatives(depth - 1)})`;
    };
    const sequence = (depth: number): string =>
    {
        let text = '';
        for (let left = 1 + random(3); left > 0; left--)
        {
            const part = atom(depth);
            const repeatable = (part.length === 1 && !'^$'.includes(part)) || /^\\[dDwWsS]$/.test(part) || /^[[(]/.test(part) && !/^\(\?[=!]/.test(part);
            text += part;
            if (repeatable && random(5) < 2)
                text += pick(['*', '+', '?', '*?', '+?', '??', '{2}', '{1,2}', '{0,2}', '{1,}', '{2,3}?', '{0,1}', '{0,}', '{2,}?', '{0}']);
        }
        return text;
    };
    const alternatives = (depth: number): string =>
    {
        let text = sequence(depth);
        while (random(4) === 0)
            text += `|${random(12) === 0 ? '' : sequence(depth)}`;
        return text;
    };
    const subject = (): string =>
    {
        let text = '';
        for (let left = random(9); left > 0; left--)
            text += pick(['a', 'b', 'c', '1', '2', '-', 'a', 'b', 'A', 'é', '€', ' ', '\n', 'ab', '_']);
        return text;
    };

    const cases: PatternCase[] = [];
    while (cases.length < count)
    {
        const pattern = alternatives(2);
        const flags = pick(['', '', 'g', 'y', 'i', 'm', 'gi', 'gy', 'gm']);
        try
        {
            new RegExp(pattern, flags);
        }
        catch
        {
            continue;
        }
        cases.push({ pattern, flags, subjects: [subject(), subject(), subject()] });
    }
    return cases;
}
