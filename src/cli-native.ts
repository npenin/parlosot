///<reference path="./llvm.d.ts" />
/**
 * The entry point of the native `psot` (`pnpm build:native`): the command line compiler with the built-in extensions
 * linked in (`StaticExtensionLoader`).
 */
import { reportFatal, runCli } from './cli/driver.js';
import { StaticExtensionLoader } from './cli/static-extension-loader.js';

export function main(): i32
{
    // (a native program's `argv` starts with the program: there is no script name before the arguments)
    // (the native runtime has no `process.exitCode`, and no deadlock in `exit`: it ends with the code once the compile is over)
    runCli(process.argv.slice(1), () => new StaticExtensionLoader())
        .catch(reportFatal)
        .then(code => { process.exit(code); });
    return 0 as i32;
}
