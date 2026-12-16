import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ownError } from './test262/errors.js';

const main = '/repo/tmp-test262-ab12/main.tsn';
const module = (i: number) => `/repo/tmp-test262-ab12/t${i}.js`;

describe('test262 runner: each test gets its own compile error', () =>
{
    const log = [
        'starting phase parse',
        `Could not infer type for 'eval' ${module(1)}:3:6`,
        `Could not infer type for 'Temporal' ${module(0)}:2:4`,
        `Unable to infer return type for call expression f ${main}:12:1`,
        `Failed to compile ${main}`,
    ].join('\n');

    it('the first error in the test\'s own module, not the batch\'s first', () =>
    {
        assert.equal(ownError(log, main, module(0), [5, 8]), 'Could not infer type for \'Temporal\'');
        assert.equal(ownError(log, main, module(1), [9, 10]), 'Could not infer type for \'eval\'');
    });

    it('an error in the lines of the test\'s runner in main.tsn', () =>
    {
        assert.equal(ownError(log, main, module(2), [11, 14]), 'Unable to infer return type for call expression f');
    });

    it('a location on a line of its own takes the message above it', () =>
    {
        const split = ['Fatal error: Error: Failed to find overload', `    ${module(3)}:1:1`].join('\n');
        assert.equal(ownError(split, main, module(3), [1, 2]), 'Fatal error: Error: Failed to find overload');
    });

    it('nothing of the test\'s own: undefined', () =>
    {
        assert.equal(ownError(log, main, module(7), [100, 101]), undefined);
    });
});
