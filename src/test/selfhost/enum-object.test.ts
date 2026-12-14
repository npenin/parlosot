import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('an enum given to Object.keys / values / entries natively', () =>
{
    it('is the object TypeScript makes of it, imported ones included', () =>
    {
        const out = runProgram(`import { Target } from './targets.js';
enum Level { Low, High = 5 }
export function main(): i32
{
    const wanted = 'llvm' as Target;
    console.log(Object.values(Target).join(', '), Object.values(Target).includes(wanted), wanted === Target.LLVM);
    console.log(Object.keys(Target).join(','), Object.keys(Level).join(','), Object.values(Level).join(','));
    for (const [name, value] of Object.entries(Target))
        console.log(name, value);
    return 0 as i32;
}
`, { 'targets.ts': `export enum Target { LLVM = 'llvm', JavaScript = 'js' }\n` });
        assert.equal(out.trim(), 'llvm, js true true\nLLVM,JavaScript 0,5,Low,High Low,High,0,5\nLLVM llvm\nJavaScript js');
    });
});
