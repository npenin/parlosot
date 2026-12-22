/**
 * A compiler process that stays alive between programs: `node dist/cli.js --batch -` reads one JSON array of arguments
 * per line from its standard input and answers each with a `psot-batch {...}` line. The extensions are loaded and the
 * runtime is compiled once per process (agent-guide/architecture.md 5.4), not once per program.
 *
 * Programs are compiled one at a time (a queue). A program that runs past its timeout, or a process that dies, is
 * reported as such and the process is replaced for the next program.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CompileOutcome
{
    /** the compiler said it compiled the program */
    ok: boolean;
    timedOut: boolean;
    /** the compiler's messages for this program (its `--log` file), or what the process wrote when it died */
    log: string;
    /** milliseconds the program took, as the compiler measured them (the wait, for a timeout) */
    ms: number;
}

interface Pending
{
    resolve: (line: string | undefined) => void;
}

export class CompileService
{
    private child: ChildProcessWithoutNullStreams | undefined;
    private buffer = '';
    private stderr = '';
    private waiting: Pending | undefined;
    private lines: string[] = [];
    private queue: Promise<unknown> = Promise.resolve();
    /** how many compiler processes were started (1 when nothing hung or died) */
    starts = 0;
    private logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-service-'));
    private jobs = 0;

    /** `compilerArguments`: what goes before each program's own arguments on the command line (`--arch`, `-c`, ...) */
    constructor(private cli: string, private compilerArguments: string[], private cwd: string) { }

    compile(source: string, output: string, timeoutMs: number): Promise<CompileOutcome>
    {
        const run = this.queue.then(() => this.compileNow(source, output, timeoutMs));
        this.queue = run.catch(() => undefined);
        return run;
    }

    private start(): ChildProcessWithoutNullStreams
    {
        this.starts++;
        this.buffer = '';
        this.stderr = '';
        this.lines = [];
        const child = spawn(process.execPath, [this.cli, '--batch', '-', ...this.compilerArguments], { cwd: this.cwd, env: { ...process.env, FORCE_COLOR: '0' } });
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) =>
        {
            this.buffer += chunk;
            let newline: number;
            while ((newline = this.buffer.indexOf('\n')) >= 0)
            {
                this.deliver(this.buffer.slice(0, newline));
                this.buffer = this.buffer.slice(newline + 1);
            }
        });
        child.stderr.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-20_000); });
        // a process that ends answers the program it was working on with nothing
        child.on('close', () => { if (this.child === child) { this.child = undefined; this.deliver(undefined); } });
        child.on('error', () => { if (this.child === child) { this.child = undefined; this.deliver(undefined); } });
        child.stdin.on('error', () => { });
        this.child = child;
        return child;
    }

    private deliver(line: string | undefined)
    {
        if (line !== undefined && !line.startsWith('psot-batch '))
            return;
        if (this.waiting)
        {
            const { resolve } = this.waiting;
            this.waiting = undefined;
            resolve(line);
        }
        else if (line !== undefined)
            this.lines.push(line);
    }

    private async compileNow(source: string, output: string, timeoutMs: number): Promise<CompileOutcome>
    {
        const child = this.child ?? this.start();
        const logFile = path.join(this.logDir, `job-${this.jobs++}.log`);
        const began = Date.now();
        const answer = new Promise<string | undefined>(resolve =>
        {
            const queued = this.lines.shift();
            if (queued !== undefined)
                resolve(queued);
            else
                this.waiting = { resolve };
        });
        child.stdin.write(JSON.stringify([path.resolve(source), '-o', path.resolve(output), '--log', logFile]) + '\n');
        let timer: NodeJS.Timeout | undefined;
        const line = await Promise.race([answer, new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs); })]);
        clearTimeout(timer);
        const readLog = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
        try
        {
            if (line === 'timeout')
            {
                this.waiting = undefined;
                this.kill();
                return { ok: false, timedOut: true, log: readLog(), ms: Date.now() - began };
            }
            if (line === undefined)
                return { ok: false, timedOut: false, log: `${readLog()}\ncompiler process ended\n${this.stderr}`, ms: Date.now() - began };
            const info = JSON.parse(line.slice('psot-batch '.length)) as { success: boolean; ms: number };
            return { ok: info.success, timedOut: false, log: readLog(), ms: info.ms };
        }
        finally
        {
            fs.rmSync(logFile, { force: true });
        }
    }

    private kill()
    {
        const child = this.child;
        this.child = undefined;
        child?.kill('SIGKILL');
    }

    /** ends the compiler process; the service starts a new one if it is used again */
    async close(): Promise<void>
    {
        await this.queue;
        const child = this.child;
        this.child = undefined;
        if (child)
        {
            child.stdin.end();
            await new Promise<void>(resolve => { child.on('close', () => resolve()); setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000).unref(); });
        }
        fs.rmSync(this.logDir, { recursive: true, force: true });
    }
}
