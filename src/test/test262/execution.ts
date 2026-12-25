/** Running a batch program: what each of its tests did, restarting the program after a test that ended it. */

/** the `main` of a batch program: runs `__run0` ... `__run<count - 1>`, from the index given on the command line on.
 * The program ends after a test of `ending`: `runProgram` starts the next one in a new process.
 * The last argument, not `argv[2]`: a compiled program's `argv` has no script name, so its first argument is `argv[1]`. */
export function programEntry(count: number, ending: ReadonlySet<number> = new Set()): string[]
{
    return ['export function main(): i32 {', 'const start = process.argv.length > 1 ? Number(process.argv[process.argv.length - 1]) : 0;',
        ...Array.from({ length: count }, (_, i) => `if (start <= ${i})${ending.has(i) ? ` { __run${i}(); process.exit(0); }` : ` __run${i}();`}`),
        'return 0 as i32;', '}'];
}

/** whether the test changes the prototype of a built-in, which the tests after it in the same process would see (each test is written for a realm of its own) */
export function changesBuiltinPrototype(body: string): boolean
{
    const prototype = /\b(?:Object|Function|Array|String|Number|Boolean|Symbol|BigInt|RegExp|Date|Map|Set|WeakMap|WeakSet|Promise|\w*Error|\w*Array|ArrayBuffer)\.prototype\b/.source;
    return new RegExp(`${prototype}(?:\\.\\w+|\\[[^\\]]*\\])?\\s*=(?!=)|(?:definePropert(?:y|ies)|assign|setPrototypeOf|freeze|seal|preventExtensions)\\(\\s*${prototype}\\s*[,)]`).test(body);
}

export interface Execution { ok: boolean; timedOut: boolean; stdout: string; stderr: string }

export interface Report { outcome: 'pass' | 'fail' | 'crash' | 'timeout'; detail: string }

/**
 * Runs a program of `count` tests (`execute(start)` runs the tests from index `start` on) and returns their reports by
 * index. `firstError` reads the message of a crash from what the program wrote.
 *
 * A program that dies leaves tests without a report: the next process starts at the first of them, and a test is only
 * blamed when it ended a process in which it was the first to run (an earlier test may have corrupted the memory). A
 * test without a report in the result is one the program died before reaching, though it was the first to run: the
 * caller runs it in a program of its own.
 */
export async function runProgram(count: number, execute: (start: number) => Promise<Execution>, firstError: (log: string) => string): Promise<(Report | undefined)[]>
{
    const reports: (Report | undefined)[] = new Array(count).fill(undefined);
    let start = 0;
    while (start < count)
    {
        const execution = await execute(start);
        let started = -1;
        for (const line of execution.stderr.split('\n'))
        {
            const s = line.match(/^S (\d+)$/);
            if (s) { started = Number(s[1]); continue; }
            // `s`: a message may hold \r, U+2028 or U+2029, which `.` does not match
            const r = line.match(/^R (\d+) (pass|fail)\s?(.*)$/s);
            if (r) reports[Number(r[1])] = { outcome: r[2] as Report['outcome'], detail: r[3]!.replace(/[\r\u2028\u2029]/g, ' ') };
        }
        let first = start;
        while (first < count && reports[first])
            first++;
        if (first === count)
            break;
        if (first > start)
        {
            start = first;
            continue;
        }
        if (execution.ok)
            reports[start] = { outcome: 'crash', detail: 'no result printed' };
        else if (started === start || count === 1)
            reports[start] = { outcome: execution.timedOut ? 'timeout' : 'crash', detail: execution.timedOut ? '' : firstError(execution.stderr) };
        start++;
    }
    return reports;
}
