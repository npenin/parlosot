import { describe, it } from 'node:test';
import { assertSameAsNode } from '../support/regexp-against-node.js';
import { randomPatterns } from '../support/random-patterns.js';

/** `[pattern, flags, ...subjects]` */
const table = (...rows: [string, string, ...string[]][]) => rows.map(([pattern, flags, ...subjects]) => ({ pattern, flags, subjects }));

describe('RegExp gives what Node gives', () =>
{
    it('for groups, repetitions, choices and empty matches', () => assertSameAsNode(table(
        // the groups of a repeated part start each round empty
        ['(?:(a)|b)*', '', 'ab', 'aba', 'bb'],
        ['(z)((a+)?(b+)?(c))*', '', 'zaacbbbcac'],
        ['(?:(a)|(b)|(c))+', 'g', 'abcab', 'ca'],
        ['(?=(a))?b|(a)c', '', 'ac', 'b'],
        ['(?:(?=(a))ab|(a)c)', '', 'ac', 'ab'],
        ['(?!(a)b)\\w+', '', 'ac', 'ab'],
        // a round that consumes nothing is refused, past the required ones
        ['(a*)*', '', 'b', 'aab', ''],
        ['(a*)+', '', 'b', 'aab', ''],
        ['(?:|a)+', '', 'aaa', 'b'],
        ['(?:a?b??)*', '', 'abab', 'ba'],
        ['(b\\W|)?|', '', 'c-', 'b-'],
        ['(\\b)*a', '', 'ba', ' a'],
        ['(?:a*?)*$', '', 'aab', 'aa'],
        ['((a*)*b)*c', '', 'aabaac', 'aaaaaa'],
        // counts
        ['(a|ab){2,}?c', '', 'aababc', 'abc'],
        ['(\\D[\\w-]){2,}?', '', 'éab_2aA'],
        ['(ab){0}c', '', 'abc', 'c'],
        ['a{0}b', '', 'ab'],
        ['(a){0,2}b', '', 'aaab', 'b'],
        ['(a?){3}b', '', 'aab', 'aaaab'],
        ['a{2,3}a', '', 'aa', 'aaa', 'aaaaa'],
        ['a{2,3}?a', '', 'aa', 'aaa', 'aaaaa'],
        // repetitions of one character give back what follows needs, across characters of several bytes
        ['\\d+1', '', '1213121', '1', '222'],
        ['.*é', '', 'éaéb', 'ab€'],
        ['[^é]*€', '', '€a€bé€', 'é'],
        ['.*?€(.)', 'g', 'é€a€€b'],
        ['é*éa', '', 'éééa', 'a'],
        ['(\\w+)@(\\w+)\\.com', '', 'to some@example.com, x', '@.com'],
        ['x*', 'g', 'axxb', 'é€'],
        ['a|b*|c', 'g', 'bbca'],
        ['b|a*', '', 'aab', 'c'],
        ['[a-c]+\\b', 'i', 'xAbC d', 'abcd'],
        ['^a.*$', 'm', 'b\nac\nd', 'a\n'],
        ['', 'g', 'aé', ''],
        ['(?:)', 'y', 'ab'],
    )));

    it('for long repetitions, which the stack of the matcher must hold', () => assertSameAsNode(table(
        // (anchored: tried from every start, a text without a match takes quadratic time, in Node too)
        ['^(?:a|b)*c', '', 'ab'.repeat(20000), `${'ab'.repeat(20000)}c`],
        ['(a|b)*$', '', 'ab'.repeat(20000)],
    )));

    for (const seed of [1, 2])
        it(`for 300 random patterns (seed ${seed})`, () => assertSameAsNode(randomPatterns(seed, 300)));
});
