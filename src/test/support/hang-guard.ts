/**
 * Preloaded by the test scripts (`--import`) so that a hung test fails instead of blocking the suite.
 *
 * `--test-timeout` covers asynchronous hangs only: its timer cannot fire while the thread is blocked.
 * This file covers the two cases it misses:
 *  - a child process run synchronously (`spawnSync`, `execFileSync`, `execSync`) gets a time limit;
 *  - a test file that still runs after its own limit (endless loop, `Atomics.wait`, ...) is killed by
 *    a watchdog thread.
 */
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { isMainThread, Worker } from 'node:worker_threads';

const childLimit = Number(process.env.PSOT_TEST_CHILD_TIMEOUT ?? 300_000);
const fileLimit = Number(process.env.PSOT_TEST_FILE_TIMEOUT ?? 900_000);

function timedOut(command: string, args: unknown): Error
{
    const line = [command, ...(Array.isArray(args) ? args : [])].join(' ');
    return new Error(`hang guard: child process still running after ${childLimit}ms, killed: ${line}`);
}

/** Adds the time limit to the options of a `(command, args?, options?)` call, unless it sets its own */
function limited(rest: any[]): { rest: any[], guarded: boolean }
{
    const args = Array.isArray(rest[0]) ? rest[0] : undefined;
    const options = rest[args ? 1 : 0];
    if (options?.timeout !== undefined)
        return { rest, guarded: false };
    const withLimit = { ...options, timeout: childLimit, killSignal: 'SIGKILL' };
    return { rest: args ? [args, withLimit] : [withLimit], guarded: true };
}

const { spawnSync, execFileSync, execSync } = childProcess;

childProcess.spawnSync = ((command: string, ...rest: any[]) =>
{
    const call = limited(rest);
    const result = (spawnSync as Function)(command, ...call.rest);
    if (call.guarded && result.error?.code === 'ETIMEDOUT')
        throw timedOut(command, rest[0]);
    return result;
}) as typeof spawnSync;

function throwing(run: Function): any
{
    return (command: string, ...rest: any[]) =>
    {
        const call = limited(rest);
        try
        {
            return run(command, ...call.rest);
        }
        catch (error: any)
        {
            if (call.guarded && error.code === 'ETIMEDOUT')
                throw timedOut(command, rest[0]);
            throw error;
        }
    };
}

childProcess.execFileSync = throwing(execFileSync);
childProcess.execSync = throwing(execSync);
// make `import { spawnSync } from 'node:child_process'` see the wrappers
syncBuiltinESMExports();

// Only in the process of a test file: the runner's own process lives as long as the whole suite.
if (isMainThread && process.env.NODE_TEST_CONTEXT)
{
    const message = `hang guard: ${process.argv[1]} still running after ${fileLimit}ms, killed\n`;
    new Worker(`
        const { workerData } = require('node:worker_threads');
        setTimeout(() =>
        {
            require('node:fs').writeSync(2, workerData.message);
            process.kill(process.pid, 'SIGKILL');
        }, workerData.fileLimit);
    `, { eval: true, execArgv: [], workerData: { message, fileLimit } }).unref();
}
