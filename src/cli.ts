import { reportFatal, runCli } from './cli/driver.js';
import { DynamicExtensionLoader } from './core/extension-loader/extension-loader-node.js';

/**
 * The Node entry point of the command line compiler (`cli/driver.ts`): extensions named by `-c` and `-e` are
 * `import()`ed at run time.
 */
// (the code is set, not exited with: the process ends once nothing is left to do)
runCli(process.argv.slice(2), () => new DynamicExtensionLoader())
    .catch(reportFatal)
    .then(code => { process.exitCode = code; });
