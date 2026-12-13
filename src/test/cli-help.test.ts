import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.js', import.meta.url));

it('--help marks `none`, the real default, as the default preset', () =>
{
    const { status, stdout } = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
    assert.equal(status, 0);
    const presets = stdout.slice(stdout.indexOf('Extension Presets:'), stdout.indexOf('Examples:'));
    assert.match(presets, /^ +none +- .*\(default\)/m);
    assert.doesNotMatch(presets, /^ +full +- .*\(default\)/m);
});
