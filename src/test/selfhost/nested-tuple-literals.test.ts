/**
 * A `[key, value]` literal inside another literal, where tuples are declared: each position is stored as it is read, a native object
 * (`Set`, `RegExp`) as itself where it is declared, and as a value that says what it is where `any` or a union is.
 * Run with: pnpm build && node dist/test/support/run-tests.js dist/test/selfhost/nested-tuple-literals.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nodeOutput } from './node-output.js';
import { runProgram } from './run-program.js';

const program = (body: string, below = '') => `
function made(): Set<string> { return new Set<string>(["a"]); }
${below}
export function main(): number
{
${body}
    return 0;
}
`;

const asInNode = (source: string) => assert.strictEqual(runProgram(source).trim(), nodeOutput(source).trim());

describe('a tuple literal inside an array literal', () =>
{
    it('gives a map its native values', () => asInNode(program(`
    const a = new Map<string, Set<string>>([["k", made()], ["l", new Set<string>(["b"])]]);
    console.log(a.get("k")!.has("a"), a.get("l")!.has("a"), a.size);
    const b = new Map<string, RegExp>([["k", /a/]]);
    console.log(b.get("k")!.test("xa"));
    const c = new Map<string, Map<string, RegExp>>([["k", new Map<string, RegExp>([["l", /b/]])]]);
    console.log(c.get("k")!.get("l")!.test("b"));
    const d: Map<string, RegExp> = new Map([["k", /c/]]);
    console.log(d.get("k")!.test("c"));
    const e = new Map<string, string[]>([["k", ["x", "y"]]]);
    console.log(e.get("k")!.join());`)));

    it('is read as the tuple it is declared, wherever that is', () => asInNode(program(`
    const declared: [string, Set<string>][] = [["k", made()]];
    for (const [k, s] of declared) console.log("declared", k, s.has("a"));
    let assigned: [RegExp, string][] = [];
    assigned = [[/a/, "x"]];
    for (const [r, x] of assigned) console.log("assigned", r.test("a"), x);
    const maybe: [string, Set<string>][] | undefined = [["k", made()]];
    if (maybe) console.log("maybe", maybe[0]![1].has("a"));
    taken([["k", made()]]);
    console.log("returned", returned()[0]![1].has("a"));
    const o: Holder = { pairs: [["k", made()]] };
    console.log("property", o.pairs[0]![1].has("a"));
    const kept = new Kept();
    console.log("field", kept.pairs[0]![1].has("a"));
    for (const [k, s] of [["k", made()]] as [string, Set<string>][]) console.log("cast", k, s.has("a"));
    const pushed: [string, Set<string>][] = [];
    pushed.push(["k", made()]);
    console.log("pushed", pushed[0]![1].has("a"));
    const deep: [string, [RegExp, number]][] = [["k", [/a/, 1]]];
    console.log("deep", deep[0]![1][0].test("a"), deep[0]![1][1] + 1);`, `
interface Holder { pairs: [string, Set<string>][] }
class Kept { pairs: [string, Set<string>][] = [["k", made()]]; }
function taken(pairs: [string, Set<string>][]): void { console.log("taken", pairs[0]![1].has("a")); }
function returned(): [string, Set<string>][] { return [["k", made()]]; }`)));

    it('is a default value, an element of `Array<T>`, a branch and what `concat`, `unshift` and `splice` add', () => asInNode(program(`
    defaulted();
    defaulted([["k", made()]]);
    const long: Array<[string, Set<string>]> = [["k", made()]];
    console.log("Array<T>", long[0]![1].has("a"));
    const chosen: [string, Set<string>][] = long.length ? [["k", made()]] : [["l", made()], ["m", made()]];
    console.log("ternary", chosen.length, chosen[0]![1].has("a"));
    const short: [string, Set<string>][] = [["k", made()]];
    const one = short.concat([["l", made()]]);
    const two = short.concat([["m", made()], ["n", made()]]);
    console.log("concat", one.length, one[1]![1].has("a"), two.length, two[2]![0], two[2]![1].has("a"));
    long.unshift(["u", made()]);
    long.splice(0, 0, ["s", made()]);
    console.log("added", long[0]![0], long[0]![1].has("a"), long[1]![0], long[1]![1].has("a"));
    console.log("generic", first([["k", made()]]).has("a"));`, `
function defaulted(pairs: [string, Set<string>][] = [["d", made()]]): void { console.log("default", pairs[0]![0], pairs[0]![1].has("a")); }
function first<V>(pairs: [string, V][]): V { return pairs[0]![1]; }`)));

    it('says what each value is where that is declared open', () => asInNode(program(`
    const open: [string, any][] = [["r", /a/], ["n", 1], ["s", "t"], ["m", made()]];
    for (const [k, v] of open) console.log(k, kind(v));
    const either: [string, string | RegExp][] = [["r", /a/], ["s", "t"]];
    for (const [k, v] of either) console.log(k, v instanceof RegExp ? v.test("a") : v);
    const m = new Map<string, any>([["r", /a/], ["n", 1]]);
    console.log(kind(m.get("r")), kind(m.get("n")));
    const single: [string, any] = ["k", made()];
    console.log(kind(single[1]));`, `
function kind(x: any): string { return x instanceof RegExp ? "RegExp" : x instanceof Set ? "Set" : typeof x; }`)));
});
