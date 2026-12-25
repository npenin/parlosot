import { runProgram } from './run-program.js';

/** what `body` prints as a function of a plain JavaScript module, by line: `id` hides the type of a value, `report` prints what a call gives or throws */
export function runJavaScript(body: string): string[]
{
    return runProgram(`
import { run } from './lib.js';
export function main(): i32
{
    run();
    return 0 as i32;
}
`, { 'lib.js': `function id(x) { return x; }
export function run() {
function report(f) { try { console.log(f()); } catch (e) { console.log(e instanceof TypeError, e.message); } }
${body}
}
` }).trimEnd().split('\n');
}
