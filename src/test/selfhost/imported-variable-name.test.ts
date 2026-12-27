/**
 * An imported variable is the one of the module it is imported from, whatever other modules of the program or of the runtime call theirs.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/imported-variable-name.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { runProgram } from './run-program.js';

const counter = (name: string): string => `
export let ${name} = 0;
export const count = (): void => { ${name} = ${name} + 1; };
`;

const reader = (name: string, others = ''): string => `
${others}
import { count, ${name} } from './counter.js';
export function main(): i32
{
    console.log(${name});
    count();
    count();
    console.log(${name});
    return 0 as i32;
}
`;

describe('an imported variable named as one of another module', () =>
{
    // (js-object.tsn has a private `keyCopies`, foreign-members.tsn a `hasHook`, changed-methods.tsn a `calls`)
    for (const name of ['keyCopies', 'hasHook', 'calls'])
        it(`a private one of the runtime: ${name}`, () =>
            assert.deepStrictEqual(runProgram(reader(name), { 'counter.ts': counter(name) }).trimEnd().split('\n'), ['0', '2']));

    it('a private one of the program', () => assert.deepStrictEqual(runProgram(
        reader('total', `import { label } from './label.js';\nconsole.log(label());`),
        { 'counter.ts': counter('total'), 'label.ts': `let total = "text";\nexport function label(): string { total = total + "!"; return total; }\n` },
    ).trimEnd().split('\n').sort(), ['0', '2', 'text!']));
});
