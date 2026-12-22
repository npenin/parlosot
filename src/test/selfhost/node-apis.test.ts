import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runProgram } from './run-program.js';

describe('the Node APIs the compiler itself uses, natively', () =>
{
    it('lists, copies, stats, renames and removes files', () =>
    {
        const out = runProgram(`import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
export function main(): i32
{
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-fs-'));
    fs.mkdirSync(path.join(root, 'a/b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a/b/one'), 'hello');
    fs.copyFileSync(path.join(root, 'a/b/one'), path.join(root, 'two'));
    fs.renameSync(path.join(root, 'two'), path.join(root, 'three'));
    console.log(fs.readdirSync(root, { recursive: true }).sort().join(','));
    const stats = fs.statSync(path.join(root, 'three'));
    console.log(stats.size, stats.mtimeMs > 1700000000000, stats.isFile(), fs.statSync(root).isFile());
    const log = fs.openSync(path.join(root, 'log'), 'w');
    fs.writeSync(log, 'written');
    fs.closeSync(log);
    console.log(fs.readFileSync(path.join(root, 'log'), 'utf8'), path.basename(fs.realpathSync(root)) === path.basename(root));
    fs.rmSync(root, { recursive: true, force: true });
    console.log(fs.existsSync(path.join(root, 'three')), path.delimiter, path.parse('x/y.tsn').name, path.parse('x/y.tsn').dir);
    return 0 as i32;
}
`);
        assert.equal(out.trim(), 'a,a/b,a/b/one,three\n5 true true false\nwritten true\nfalse : y x');
    });

    it('reads the environment and hashes as Node does', () =>
    {
        const long = 'abcdefgh'.repeat(20);
        const out = runProgram(`import { createHash } from 'node:crypto';
import process from 'node:process';
export function main(): i32
{
    process.env['PSOT_NEW'] = 'set';
    console.log((process.env.HOME ?? '').length > 0, process.env['PSOT_NEW'], process.env['PSOT_MISSING'] ?? 'unset', process.pid > 0);
    console.log(createHash('sha256').digest('hex'));
    const hash = createHash('sha256');
    hash.update('abc');
    hash.update('${long}');
    console.log(hash.digest('hex'));
    return 0 as i32;
}
`);
        assert.equal(out.trim(), ['true set unset true', createHash('sha256').digest('hex'), createHash('sha256').update('abc').update(long).digest('hex')].join('\n'));
    });
});
