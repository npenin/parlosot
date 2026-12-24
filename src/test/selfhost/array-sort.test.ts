/**
 * `Array.sort`, of typed arrays (`ECMAScriptArray.sort`) and of arrays held as `any` (`AnyMembers.sort`): a stable merge sort.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/array-sort.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { runProgram } from './run-program.js';

function onNode(source: string, inputType: string): string
{
    const result = spawnSync(process.execPath, [`--input-type=${inputType}`, '--no-warnings', '-'], { input: source, encoding: 'utf8' });
    assert.strictEqual(result.status, 0, result.stderr);
    return result.stdout;
}

const lines = (text: string) => text.trim().split('\n');

/** a plain JavaScript program (its arrays are `any`) prints here what it prints on Node */
function sameInJavaScript(source: string): void
{
    assert.deepStrictEqual(lines(runProgram(source, {}, 'main.js')), lines(onNode(source, 'commonjs')));
}

/** the same for a typed program: `body` is that of `main` */
function sameWhenTyped(body: string, declarations = ''): void
{
    const main = (result: string) => `${declarations}\nexport function main(): ${result}\n{\n${body}\n    return 0 as ${result};\n}\n`;
    assert.deepStrictEqual(lines(runProgram(main('i32'))), lines(onNode(`${main('number')}main();`, 'module-typescript')));
}

describe('sort of a typed array', () =>
{
    it('sorts numbers in place with a comparator', () => sameWhenTyped(`
    const xs: number[] = [3, 1, 2, 5, 4, 1];
    xs.sort((a, b) => a - b);
    console.log(xs.join(","));
    const ys: number[] = [1, 3, 2];
    const zs = ys.sort((a, b) => b - a);
    console.log(zs.join(","));
    console.log(ys.join(","));`));

    it('takes O(n log n) comparisons, and about n when nothing has to move', () => sameWhenTyped(`
    let calls = 0;
    const reversed: number[] = [];
    const sorted: number[] = [];
    const equal: number[] = [];
    const mixed: number[] = [];
    let seed = 7;
    for (let i = 0; i < 2000; i++)
    {
        reversed.push(2000 - i);
        sorted.push(i);
        equal.push(5);
        seed = (seed * 1103 + 12345) % 1000003;
        mixed.push(seed);
    }
    const lists: number[][] = [reversed, mixed, sorted, equal];
    const most: number[] = [30000, 30000, 4000, 4000];
    for (let l = 0; l < 4; l++)
    {
        calls = 0;
        const list = lists[l];
        list.sort((a: number, b: number) => { calls++; return a - b; });
        let ordered = list.length === 2000;
        for (let i = 1; i < 2000; i++)
            if (list[i - 1] > list[i])
                ordered = false;
        console.log(ordered, calls >= 1999, calls < most[l]);
    }`));

    it('sorts every length around the ends of the runs, and keeps equal elements in order', () => sameWhenTyped(`
    let seed = 11;
    for (let n = 0; n < 101; n++)
    {
        const items: Item[] = [];
        for (let i = 0; i < n; i++)
        {
            seed = (seed * 1103 + 12345) % 1000003;
            items.push(new Item(seed % 7, i));
        }
        items.sort((a, b) => a.key - b.key);
        let text = "";
        for (const item of items)
            text = text + item.key + ":" + item.at + " ";
        console.log(n, text);
    }`, `
class Item
{
    key: number;
    at: number;
    constructor(key: number, at: number) { this.key = key; this.at = at; }
}`));

    it('sorts strings, with undefined last and never compared', () => sameWhenTyped(`
    const words: (string | undefined)[] = [];
    for (let i = 0; i < 40; i++)
    {
        words.push("w" + ((i * 17) % 40));
        if (i % 9 === 0)
            words.push(undefined);
    }
    let absent = 0;
    words.sort((a, b) =>
    {
        if (a === undefined || b === undefined)
            absent++;
        return a! < b! ? -1 : a! > b! ? 1 : 0;
    });
    let text = "";
    for (const word of words)
        text = text + (word === undefined ? "-" : word) + " ";
    console.log(text, absent);`));

    it('leaves the array as it was when the comparator throws', () => sameWhenTyped(`
    const xs: number[] = [];
    for (let i = 0; i < 50; i++)
        xs.push((i * 13) % 50);
    let calls = 0;
    try
    {
        xs.sort((a, b) => { calls++; if (calls === 60) throw new Error("stop"); return a - b; });
    }
    catch (error)
    {
        console.log("caught", calls);
    }
    console.log(xs.join(","));`));

    it('loses no element to an inconsistent comparator, nor to one that writes to the array', () => sameWhenTyped(`
    const xs: number[] = [];
    for (let i = 0; i < 200; i++)
        xs.push((i * 13) % 200);
    let seed = 3;
    xs.sort((a, b) => { seed = (seed * 1103 + 12345) % 1000003; return seed % 3 - 1; });
    let sum = 0;
    for (const x of xs)
        sum += x;
    console.log(xs.length, sum);
    xs.sort((a, b) => NaN);
    xs.sort((a, b) => { xs[a] = -1; xs.push(5000); return a - b; });
    console.log(xs.slice(0, 200).join(","));`));

    it('keeps what it sorts alive when only the sort holds it', () => sameWhenTyped(`
    const items: Item[] = [];
    for (let i = 0; i < 3000; i++)
        items.push(new Item("n" + ((i * 7) % 3000)));
    let calls = 0;
    let made = 0;
    items.sort((a, b) =>
    {
        calls++;
        if (calls === 1)
            while (items.length > 0)
                items.pop();
        // enough garbage for the collector to run many times
        const filler: string[] = [];
        for (let i = 0; i < 40; i++)
            filler.push("filler " + calls + " " + i);
        made = made + filler.length;
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    let ordered = items.length === 3000;
    for (let i = 1; i < items.length; i++)
        if (!(items[i - 1].name < items[i].name))
            ordered = false;
    console.log(ordered, items.length, made > 0);`, `
class Item
{
    name: string;
    constructor(name: string) { this.name = name; }
}`));
});

describe('sort of an array held as any', () =>
{
    it('takes O(n log n) comparisons, and about n when nothing has to move', () => sameInJavaScript(`
var calls = 0;
function count(name, make, most) {
    var list = [];
    for (var i = 0; i < 2000; i++) list.push(make(i));
    calls = 0;
    list.sort(function (a, b) { calls++; return a - b; });
    var ordered = list.length === 2000;
    for (var j = 1; j < 2000; j++) if (list[j - 1] > list[j]) ordered = false;
    console.log(name, ordered, calls >= 1999, calls < most);
}
count('reversed', function (i) { return 2000 - i; }, 30000);
count('mixed', function (i) { return (i * 1103) % 2003; }, 30000);
count('sorted', function (i) { return i; }, 4000);
count('equal', function (i) { return 5; }, 4000);`));

    it('sorts every length around the ends of the runs, and keeps equal elements in order', () => sameInJavaScript(`
for (var n = 0; n < 60; n++) {
    var items = [];
    for (var i = 0; i < n; i++) items.push({ key: (i * 31) % 7, at: i });
    var result = items.sort(function (a, b) { return a.key - b.key; });
    var text = '';
    for (var j = 0; j < items.length; j++) text += items[j].key + ':' + items[j].at + ' ';
    console.log(n, result === items, text);
}`));

    it('sorts by text without a comparator, each element converted, undefined last', () => sameInJavaScript(`
var numbers = [];
for (var i = 0; i < 40; i++) numbers.push((i * 17) % 40);
numbers.sort();
console.log(numbers.join());
function named(text, at) { return { at: at, toString: function () { return text; } }; }
var list = [];
for (var k = 0; k < 40; k++) list.push(k % 10 === 3 ? undefined : named('t' + (k * 7) % 5, k));
list.sort();
var text = '';
for (var j = 0; j < list.length; j++) text += list[j] === undefined ? '- ' : list[j] + ':' + list[j].at + ' ';
console.log(text);
var mixed = ['b', 10, 9, true, null, undefined, 'a', 1];
mixed.sort();
console.log(mixed.join('|'));
mixed.sort(undefined);
console.log(mixed.join('|'));`));

    it('converts each element to text once', () =>
    {
        // (JavaScript allows any number of times: no comparison with Node)
        assert.deepStrictEqual(lines(runProgram(`
var conversions = 0;
function named(text) { return { toString: function () { conversions++; return text; } }; }
var list = [];
for (var i = 0; i < 100; i++) list.push(named('t' + (i * 7) % 100));
list.sort();
console.log(conversions, String(list[0]), String(list[99]));`, {}, 'main.js')), ['100 t0 t99']);
    });

    it('never gives undefined to the comparator', () => sameInJavaScript(`
var list = [3, undefined, 1, undefined, 2];
var absent = 0;
list.sort(function (a, b) { if (a === undefined || b === undefined) absent++; return b - a; });
console.log(list.join(), list.length, absent);`));

    it('takes fractions, and what is no number, from the comparator', () => sameInJavaScript(`
var fractions = [];
for (var i = 0; i < 30; i++) fractions.push(((i * 7) % 30) / 100);
fractions.sort(function (a, b) { return a - b; });
console.log(fractions.join());
// always "equal": nothing moves
var kept = [];
for (var k = 0; k < 30; k++) kept.push((k * 7) % 30);
kept.sort(function (a, b) { return NaN; });
console.log(kept.join());
kept.sort(function (a, b) { });
console.log(kept.join());
// a boolean is no consistent order: only that every element is still there, once
kept.sort(function (a, b) { return a > b; });
console.log(kept.length, kept.sort(function (a, b) { return a - b; }).join());`));

    it('leaves the array as it was when the comparator or a conversion throws', () => sameInJavaScript(`
var list = [];
for (var i = 0; i < 50; i++) list.push((i * 13) % 50);
var calls = 0;
try { list.sort(function (a, b) { calls++; if (calls === 60) throw new Error('stop'); return a - b; }); }
catch (error) { console.log('caught', error.message); }
console.log(list.join());
var bad = { toString: function () { throw new Error('no text'); } };
var held = ['c', bad, 'a'];
try { held.sort(); }
catch (error) { console.log('caught', error.message); }
console.log(held.length, held[0], held[1] === bad, held[2]);`));

    it('survives a comparator that changes the length', () => sameInJavaScript(`
function filled() { var list = []; for (var i = 0; i < 50; i++) list.push((i * 13) % 50); return list; }
var shorter = filled();
shorter.sort(function (a, b) { if (shorter.length > 5) shorter.pop(); return a - b; });
console.log(shorter.length, shorter.join());
var longer = filled();
var added = 0;
longer.sort(function (a, b) { if (added < 200) { longer.push(1000 + added); added++; } return a - b; });
console.log(longer.length, longer.slice(0, 50).join());
var emptied = filled();
emptied.push(undefined);
emptied.sort(function (a, b) { while (emptied.length > 0) emptied.pop(); return a - b; });
console.log(emptied.length, emptied.join());`));

    it('survives a comparator that puts a value of another type in the array', () => sameInJavaScript(`
function numbers() { var list = []; for (var i = 0; i < 30; i++) list.push((i * 13) % 30); return list; }
function booleans() { var list = []; for (var i = 0; i < 30; i++) list.push(i % 3 === 0); return list; }
function run(name, list, act) {
    var done = false;
    list.sort(function (a, b) { if (!done) { done = true; act(list); } return a - b; });
    var text = '';
    for (var i = 0; i < list.length; i++) text += typeof list[i] + ':' + String(list[i]) + ' ';
    console.log(name, list.length, text);
}
function push(list) { list.push('x'); }
function pushObject(list) { list.push({ a: 1 }); }
function write(list) { list[0] = 'x'; }
function refill(list) { while (list.length > 0) list.pop(); list.push('x'); }
run('push', numbers(), push);
run('object', numbers(), pushObject);
run('write', numbers(), write);
run('refill', numbers(), refill);
run('booleans, push', booleans(), push);
run('booleans, write', booleans(), write);`));

    it('sorts an array built as boolean[], which refuses a value of another type from the comparator', () =>
    {
        // (its slots are no values: the array keeps its kind, or the slots written back would be read wrong. Node takes the string)
        assert.deepStrictEqual(lines(runProgram(`
export function main(): i32
{
    const flags: boolean[] = [];
    for (let i = 0; i < 30; i++)
        flags.push(i % 3 === 0);
    const held: any = flags;
    let refused = 0;
    let done = false;
    held.sort((a: any, b: any) =>
    {
        if (!done)
        {
            done = true;
            try { held.push('x'); } catch (error) { refused++; }
            try { held[0] = 'x'; } catch (error) { refused++; }
        }
        return a === b ? 0 : a ? 1 : -1;
    });
    let text = '';
    for (const flag of flags)
        text += flag ? '1' : '0';
    console.log(refused, held.length, typeof held[0], text);
    return 0 as i32;
}`)), ['2 30 boolean ' + '0'.repeat(20) + '1'.repeat(10)]);
    });
});
