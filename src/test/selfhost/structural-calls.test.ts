import { describe, it } from 'node:test';
import assert from 'node:assert';
import { compileAll } from './compile-all.js';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const source = `
function make(): Set<string> { return new Set<string>(['a']); }
function opt(): Set<string> | undefined { return make(); }
function id<T>(t: T): T { return t; }
async function later(): Promise<Set<string>> { return make(); }
class Maker { make(): Set<string> { return make(); } static make(): Set<string> { return make(); } field = (): Set<string> => make(); }
const top: Shape = make();
function show(name: string, s: Shape | undefined): void { console.log(name, s?.has('a'), s?.has('b')); }
async function awaited(): Promise<void> { const s: Shape = await later(); show('awaited', s); }
export function main(): number
{
    show('module', top);
    const direct: Shape = make();
    show('function', direct);
    const method: Shape = new Maker().make();
    show('method', method);
    const fixed: Shape = Maker.make();
    show('static', fixed);
    const field: Shape = new Maker().field();
    show('field', field);
    const local = (): Set<string> => make();
    const closure: Shape = local();
    show('closure', closure);
    const map = new Map<string, Set<string>>([['k', make()]]);
    const got: Shape = map.get('k')!;
    show('map', got);
    const generic: Shape = id(make());
    show('generic', generic);
    const cast = make() as Shape;
    show('cast', cast);
    const maybe: Shape | undefined = opt();
    show('optional', maybe);
    const other: Shape = opt() ?? make();
    show('or', other);
    const branch: Shape = map.size ? make() : make();
    show('ternary', branch);
    const list: { length: number } = [1, 2].map(n => n + 1);
    const text: { length: number } = 'ab'.concat('c');
    console.log(list.length, text.length);
    awaited();
    return 0;
}
interface Shape { has(name: string): boolean }
`;

describe('the native result of a call stored as an object type declared further down', () =>
{
    it('is held as that type, as in Node', () =>
    {
        assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());
    });

    it('is refused where nothing converts it, or no object can hold it', () =>
    {
        const program = (body: string, below: string) => `function sets(): Set<string>[] { return []; }\nfunction count(): number { return 1; }\nfunction show(l: Shape[]): void {}\nfunction run(): void {\n${body}\n}\nexport function main(): i32 { run(); return 0 as i32; }\n${below}`;
        const logs = compileAll([
            program('show(sets());', 'interface Shape { has(name: string): boolean }'),
            program('show(sets());', 'type Shape = { has(name: string): boolean };'),
            program('const l: Later = sets(); show(l);', 'interface Shape { has(name: string): boolean }\ntype Later = Set<string>[];'),
            program('const s: Shape = count();', 'interface Shape { toFixed(digits: number): string }'),
        ]);
        logs.forEach((log, index) =>
        {
            assert.match(log, index === 3 ? /A primitive value cannot be used as 'Shape'/ : /cannot stand for 'Shape'/, String(index));
            assert.match(log, /program\d+\.tsn:5:\d+/, String(index));
        });
    });
});
