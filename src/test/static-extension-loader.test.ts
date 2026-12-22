import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinExtension, StaticExtensionLoader } from '../cli/static-extension-loader.js';

const root = path.resolve(import.meta.dirname, '../..');

/** the CLI as the native entry runs it (built-in extensions only), under Node */
function cli(args: string[])
{
    const script = `const { runCli, reportFatal } = await import('./dist/cli/driver.js');
const { StaticExtensionLoader } = await import('./dist/cli/static-extension-loader.js');
runCli(process.argv.slice(1), () => new StaticExtensionLoader()).catch(reportFatal).then(code => { process.exitCode = code; });`;
    return spawnSync(process.execPath, ['--input-type=module', '-e', script, '--', ...args], { cwd: root, encoding: 'utf8' });
}

describe('built-in extensions linked in (native psot)', () =>
{
    it('knows every extension of the default config', () =>
    {
        const config = JSON.parse(fs.readFileSync(path.join(root, 'compiler.config.json'), 'utf8')) as { extensions: string[] };
        for (const name of [...config.extensions, 'compiler/llvm'])
            assert.ok(builtinExtension(name), name);
    });

    it('refuses an extension that is not built in', async () =>
    {
        const loader = new StaticExtensionLoader();
        await assert.rejects(loader.loadExtension('./my-extension.js'), /only has its built-in extensions/);
    });

    it('says the JavaScript target is not there, and does not link it in', () =>
    {
        const result = cli(['examples/hello-world.tsn', '-t', 'compiler/javascript']);
        assert.notEqual(result.status, 0);
        assert.match(result.stdout + result.stderr, /does not have the JavaScript target yet/);

        // (values only: a type import links nothing)
        const imported = new Set<string>();
        const visit = (file: string) =>
        {
            if (imported.has(file))
                return;
            imported.add(file);
            const code = fs.readFileSync(file, 'utf8');
            for (const [, specifier] of code.matchAll(/^(?:import|export)\b[^;'"]*?from '(\.[^']+)'|^import '(\.[^']+)'/gm))
                if (specifier)
                    visit(path.resolve(path.dirname(file), specifier));
        };
        visit(path.join(root, 'dist/cli-native.js'));
        assert.deepEqual([...imported].filter(file => file.includes(`${path.sep}javascript`)), []);
    });

    it('writes the IR the Node CLI writes, and fails for -e and for a config naming another extension', () =>
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psot-static-'));
        try
        {
            const own = path.join(dir, 'static', 'out.ll');
            const node = path.join(dir, 'node', 'out.ll');
            fs.mkdirSync(path.dirname(own));
            fs.mkdirSync(path.dirname(node));
            assert.equal(cli(['examples/hello-world.tsn', '-o', own]).status, 0);
            execFileSync(process.execPath, ['dist/cli.js', 'examples/hello-world.tsn', '-o', node], { cwd: root });
            assert.equal(fs.readFileSync(own, 'utf8'), fs.readFileSync(node, 'utf8'));

            const external = cli(['examples/hello-world.tsn', '-e', './my-extension.js', '-o', own]);
            assert.notEqual(external.status, 0);
            assert.match(external.stderr, /Cannot load the extension '\.\/my-extension\.js'/);

            const config = path.join(dir, 'config.json');
            fs.writeFileSync(config, JSON.stringify({ extensions: ['compiler/base', 'other/thing'] }));
            const configured = cli(['examples/hello-world.tsn', '-c', config, '-o', own]);
            assert.notEqual(configured.status, 0);
            assert.match(configured.stderr, /Cannot load the extension 'other\/thing'/);
        }
        finally
        {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
