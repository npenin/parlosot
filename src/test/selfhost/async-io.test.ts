import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('native `node:fs/promises` and `spawn`', () =>
{
    it('writes, reads, lists and removes files without blocking the program', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
import { readFile, writeFile, mkdir, mkdtemp, readdir, rm, access } from 'node:fs/promises';

async function run(): Promise<void>
{
    const root = (await mkdtemp('d-')) as string;
    await mkdir(root + '/a/b', { recursive: true });
    await mkdir(root + '/a', { recursive: true });
    await writeFile(root + '/a/b/f.txt', 'hello');
    puts('read ' + ((await readFile(root + '/a/b/f.txt', 'utf8')) as string));
    puts(((await readdir(root, { recursive: true })) as string[]).join(','));
    await rm(root, { recursive: true, force: true });
    await rm(root, { force: true });
    try
    {
        await access(root);
        puts('still there');
    }
    catch (e)
    {
        puts((e as Error).message.slice(0, 6));
    }
}

export function main(): i32
{
    run();
    puts('started');
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'started\nread hello\na,a/b,a/b/f.txt\nENOENT');
    });

    it('runs more file operations at once than there are workers and slots', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';

async function one(root: string, i: number): Promise<string>
{
    const file = root + '/' + i;
    await writeFile(file, 'n' + i);
    return (await readFile(file)) as string;
}

async function run(): Promise<void>
{
    const root = (await mkdtemp('d-')) as string;
    const pending: Promise<string>[] = [];
    for (let i = 0; i < 200; i++)
        pending.push(one(root, i));
    const texts = (await Promise.all(pending)) as string[];
    puts(texts.length + ' ' + texts[0] + ' ' + texts[199]);
    await rm(root, { recursive: true });
}

export function main(): i32
{
    run();
    return 0 as i32;
}
`);
        assert.equal(out.trim(), '200 n0 n199');
    });

    it('reports the end of children that run at the same time, a timer firing meanwhile', () =>
    {
        const out = runProgram(`
import { puts } from 'std:libc';
import { spawn } from 'node:child_process';

function run(command: string): void
{
    const child = spawn(command, { shell: true, stdio: 'inherit' });
    child.on('exit', (code) =>
    {
        const line: string = 'ended ' + (code as number) + ' ' + command;
        puts(line);
    });
}

export function main(): i32
{
    run('sleep 1; echo slow');
    run('sleep 0.5; echo fast; exit 3');
    setTimeout(() => puts('timer'), 50);
    puts('started');
    return 0 as i32;
}
`);
        assert.deepEqual(out.trim().split('\n'), ['started', 'timer', 'fast', 'ended 3 sleep 0.5; echo fast; exit 3', 'slow', 'ended 0 sleep 1; echo slow']);
    });
});
