///<reference path="./llvm.d.ts" />
/**
 * The entry point of the native `tsn` (`pnpm build:native`): the command line compiler with the built-in extensions
 * linked in (`StaticExtensionLoader`).
 */
import { reportFatal, runCli } from './cli/driver.js';
import { StaticExtensionLoader } from './cli/static-extension-loader.js';

export function main(): i32
{
    // (a native program's `argv` starts with the program: there is no script name before the arguments)
    runCli(process.argv.slice(1), () => new StaticExtensionLoader()).catch(reportFatal);
    return 0 as i32;
}
