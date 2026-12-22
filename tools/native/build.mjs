// Builds the native `psot` (`pnpm build:native`): the command line compiler, its built-in extensions linked in, compiled by
// the Node compiler from `src/cli-native.ts` with the collector. A few minutes; needs llc and clang.
// `-O` optimizes it (written to `build/psot-O`); `-o <path>` writes it elsewhere. Keep it under the repository: it finds
// the runtime sources (`src/`) from where it is.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const optimize = args.includes('-O');
const at = args.indexOf('-o');
const output = path.resolve(root, at >= 0 ? args[at + 1] : `build/psot${optimize ? '-O' : ''}`);
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

const result = spawnSync(process.execPath, ['dist/cli.js', 'src/cli-native.ts', '-c', 'compiler.config.json', '--arch', arch, ...(optimize ? ['-O'] : []), '-o', output],
    { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
if (result.status !== 0)
{
    process.stderr.write(result.stdout.split('\n').filter(line => !line.startsWith('starting phase')).join('\n') + result.stderr);
    process.exit(1);
}
console.log(`Generated: ${output}`);
