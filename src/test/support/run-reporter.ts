/**
 * The reporter of one test file run by `run-tests.ts`: the `spec` output without its totals and list of failures, and one
 * JSON line per result in the file named by `PSOT_TEST_RESULT`. Each line is written at once, so the
 * results known so far survive a test process that crashes or is killed.
 */
import { appendFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { spec } from 'node:test/reporters';
import { inspect } from 'node:util';

export type Outcome = 'pass' | 'fail' | 'cancelled' | 'skipped' | 'todo';

export type Result =
    { suite: boolean, outcome: Outcome, name: string, location: string, error?: string } |
    /** the last line: the file ran to its end */
    { end: true };

/** the diagnostics the harness ends a file with */
const total = /^(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [\d.]+$/;
const cancelled = ['cancelledByParent', 'testAborted', 'testTimeoutFailure'];
const target = process.env.PSOT_TEST_RESULT!;

function write(result: Result): void
{
    appendFileSync(target, JSON.stringify(result) + '\n');
}

function outcome(passed: boolean, data: any): Outcome
{
    if (data.skip !== undefined)
        return 'skipped';
    if (data.todo !== undefined)
        return 'todo';
    if (passed)
        return 'pass';
    return cancelled.includes(data.details.error.failureType) ? 'cancelled' : 'fail';
}

async function* record(events: AsyncIterable<any>)
{
    /** the names of the enclosing suites, by nesting level */
    const names: string[] = [];
    for await (const event of events)
    {
        const { type, data } = event;
        if (type === 'test:start')
            names[data.nesting] = data.name;
        if (type === 'test:pass' || type === 'test:fail')
        {
            const error = type === 'test:fail' ? data.details.error : undefined;
            write({
                suite: data.details.type === 'suite',
                outcome: outcome(type === 'test:pass', data),
                name: [...names.slice(0, data.nesting), data.name].join(' > '),
                location: `${data.file}:${data.line}:${data.column}`,
                // a suite that fails because its tests did adds nothing to their own lines
                ...(error && error.failureType !== 'subtestsFailed' ? { error: inspect(error.cause ?? error) } : {}),
            });
        }
        // the totals of this file alone: the runner prints those of all files
        if (type === 'test:summary' || (type === 'test:diagnostic' && data.nesting === 0 && total.test(data.message)))
            continue;
        yield event;
    }
    write({ end: true });
}

export default async function* report(events: AsyncIterable<any>)
{
    // not `stream.compose`, which ends with an `AbortError` under `--test-force-exit`
    for await (const chunk of Readable.from(record(events)).pipe(new (spec as any)()))
    {
        // the list of this file's failures: the runner prints that of all files
        if (!/^(\s|\x1b\[\d+m)*✖ failing tests:/.test(String(chunk)))
            yield chunk;
    }
}
