/**
 * The Node entry point of the command line compiler (`cli/driver.ts`): extensions named by `-c` and `-e` are
 * `import()`ed at run time.
 */
import { reportFatal, runCli } from './cli/driver.js';
import { DynamicExtensionLoader } from './shared/extension-loader-node.js';

runCli(process.argv.slice(2), () => new DynamicExtensionLoader()).catch(reportFatal);
