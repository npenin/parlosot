/**
 * ECMAScript conformance cases. Each one is compiled to a native executable and its stdout is compared
 * with what Node prints for the SAME source, so no expected output is written by hand.
 *
 * `known` records how a case fails today. When you fix one, the suite fails until you delete its `known`
 * (and it fails too if a case starts failing in another way). Keep one feature per case: use a feature
 * with its own case (a boolean in a template, `**`, ...) only in that case.
 */
export type Failure = 'compile-error' | 'crash' | 'wrong-output';

export interface ConformanceCase
{
    name: string;
    /** body of `main()` */
    main: string;
    /** module-level declarations */
    decls?: string;
    known?: Failure;
}

export const cases: Record<string, ConformanceCase[]> = {
    'operators and coercion': [
        { name: 'division and remainder', main: 'const a = 7; const b = 2; console.log(`${a / b} ${-7 % 3}`);' },
        { name: 'exponentiation', main: 'const a = 5; console.log(`${a ** 2}`);' },
        { name: 'left shift', main: 'console.log(`${1 << 4}`);' },
        { name: 'signed right shift', main: 'console.log(`${-16 >> 2}`);' },
        { name: 'unsigned right shift', main: 'console.log(`${-1 >>> 28}`);' },
        { name: 'bitwise and, or, not', main: 'console.log(`${(6 & 3) | 8} ${~5}`);' },
        { name: 'empty string is falsy', main: 'const s: string = ""; console.log(s ? "truthy" : "falsy");' },
        { name: 'boolean in a template', main: 'const n = 1; console.log(`${n > 0}`);' },
        { name: 'runtime typeof', decls: 'function f(x: unknown) { return typeof x; }', main: 'console.log(`${f(1)} ${f("a")} ${f({})}`);' },
        { name: 'optional chain and nullish coalescing', main: 'const o: { p?: { q?: number } } = {}; console.log(`${o.p?.q ?? 9}`);' },
    ],
    'statements': [
        { name: 'labelled continue and break', main: 'let n = 0; outer: for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) { if (j === 1) continue outer; if (i === 2) break outer; n += 1; } } console.log(`${n}`);' },
        { name: 'for-in over an object', main: 'const o = { a: 1, b: 2 }; for (const k in o) console.log(k);' },
        { name: 'try, catch and finally', main: 'try { throw new Error("boom"); } catch (e) { console.log(e.message); } finally { console.log("fin"); }' },
    ],
    'destructuring and spread': [
        { name: 'object destructuring', main: 'const o = { a: 1, b: 2 }; const { a, b } = o; console.log(`${a + b}`);' },
        { name: 'destructuring default', main: 'const o: { x?: number } = {}; const { x = 5 } = o; console.log(`${x}`);' },
        { name: 'object rest', main: 'const o = { a: 1, b: 2 }; const { a, ...rest } = o; console.log(`${a} ${rest.b}`);' },
        { name: 'array spread', main: 'const x = [1, 2]; const y = [...x, 3]; console.log(`${y.length}`);' },
        { name: 'call spread', decls: 'function f(a: number, b: number) { return a + b; }', main: 'const x: [number, number] = [1, 2]; console.log(`${f(...x)}`);' },
    ],
    'functions': [
        { name: 'closure over a mutated local', decls: 'function make() { let n = 0; return () => { n += 1; return n; }; }', main: 'const f = make(); f(); console.log(`${f()}`);' },
        { name: 'module-level const read by a function', decls: 'const n = 3;\nfunction f() { return n; }', main: 'console.log(`${f()}`);' },
        { name: 'Function.prototype.call', decls: 'function f(x: number) { return x; }', main: 'console.log(`${f.call(null, 3)}`);' },
        { name: 'Function.prototype.bind', decls: 'class A { v: number = 4; m(): number { return this.v; } }', main: 'const a = new A(); const f = a.m.bind(a); console.log(`${f()}`);' },
        { name: 'call and bind on methods', decls: 'class A { v: number = 4; add(a: number, b: number) { return this.v + a + b; } later() { return this.add.bind(this, 1); } static twice(x: number) { return x * 2; } }', main: 'const a = new A(); const b = new A(); b.v = 10; const g = a.later(); a.v = 100; console.log(`${a.add.call(b, 1, 2)} ${g(2)} ${A.twice.call(null, 4)} ${A.twice.bind(null, 5)()}`);' },
        { name: 'call and bind on functions', decls: 'function f(x: number, y: number) { return x * y; }', main: 'const g = f.bind(null, 3); console.log(`${g(4)} ${f.call(null, 2, 5)}`);' },
        { name: 'arrow parameters typed by what holds the arrow', decls: 'class P { cb: (x: number) => number = x => x + 100; other: (x: number) => number; constructor() { this.other = x => x + 200; } }\ninterface O { f: (x: number) => number }', main: 'let g: (x: number) => number = x => x + 1; const o: O = { f: x => x + 2 }; const p = new P(); console.log(`${g(1)} ${o.f(1)} ${p.cb(1)} ${p.other(1)}`); g = x => x + 3; console.log(`${g(1)}`);' },
        { name: 'calling what a call gives', decls: 'function mk(): (x: number) => number { return (x: number) => x + 300; }\nfunction two() { return () => (x: number) => x + 1; }\nclass A { make() { return (a: number, b: number) => a * b; } }', main: 'console.log(`${mk()(1)} ${two()()(4)} ${new A().make()(6, 7)}`); const r = mk()(2); console.log(`${r}`);' },
        { name: 'calling a function held by an array', decls: 'function mk() { return [(x: number) => x + 1]; }', main: 'const fs = [1,2].map(x => () => x); for (let i = 0; i < 2; i++) console.log(`${fs[i]()} ${fs[1 - i]()} ${fs[0]()}`); const t: [(x: number) => number] = [x => x * 3]; console.log(`${t[0](2)} ${mk()[0](5)}`);' },
        { name: 'arrays as text', main: 'const a = [1,2].map(x => x * 2); const n: number[][] = [[1,2],[3]]; const w = ["x","y"]; console.log(`${a} ${n} [${w}]`); console.log("" + a); console.log(a.toString()); console.log(String(w)); console.log(n.join(";"));' },
        { name: 'static members as values', decls: 'class C { static k = 10; static s: (x: number) => number = x => x + 7; static twice(x: number) { return x * 2; } static hi() { console.log("hi"); } static add(a: number, b: number) { return a + b + C.k; } }\nfunction apply(f: (x: number) => number) { return f(5); }', main: 'const g = C.twice; console.log(`${g(5)} ${apply(C.twice)}`); const h = C.hi; h(); console.log(`${C.add.bind(null, 1)(2)}`); console.log(`${C.s(1)} ${C.k} ${C.twice(2)}`); const f = C.s; console.log(`${f(2)}`); C.s = x => x * 100; console.log(`${C.s(2)}`);' },
        { name: 'arrays and objects seen as any', main: 'const xs = [1,2]; const m: any = xs.map(x => x * 2); console.log(m); console.log(`${m[0]} ${m.length}`); const o: any = { a: 1, b: "x" }; console.log(Object.keys(o)); for (const [n, v] of Object.entries(o)) console.log(`${n}=${v}`); for (const v of Object.values(o)) console.log(`${v}`);' },
        { name: 'instances printed with their class', decls: 'class Point { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } }\nclass Origin extends Point { constructor() { super(0, 0); } }\nclass Empty {}', main: 'console.log(new Point(1, 2)); console.log([new Origin()], { e: new Empty() }); console.log({ a: { b: { c: new Point(1, 1) } } });' },
        { name: 'maps and sets printed', decls: 'class Holder { names = new Set<string>(); count: number = 0; }', main: 'const m = new Map<string, number>(); m.set("a", 1); m.set("b", 2.5); console.log(m); console.log(new Set([1,2,3]), new Set<string>()); console.log(new Map<number, string[]>([[1, ["x"]]])); const h = new Holder(); h.names.add("n"); console.log([m], h); console.log({ a: { b: { c: m, d: new Set([1]) } } }); console.log(`${m} ${new Set<number>()}`); const w: any = new Map<string, number>(); const u: unknown = new Set<boolean>([true]); console.log(w, u, typeof w);' },
        { name: 'array methods on any', main: 'const a: any = [1]; a.push(2, 3); console.log(a, a.length, a.pop(), a.includes(1), a.indexOf(2), a.join("-"), a.slice(1), a.at(-1)); const t = [5,6]; const b: any = t; b.push(7); console.log(t, b.reverse(), b.concat([8], 9));' },
        { name: 'string methods on any', main: 'const s: any = "  Abc  "; console.log(s.trim().toUpperCase(), s.toLowerCase(), s.indexOf("b"), s.indexOf("z"), s.includes("bc"), s.slice(-4), s.charAt(2), s.trim().split(""), s.length);' },
        { name: 'map and set methods on any', main: 'const w: any = new Map<string, number>(); w.set("a", 1); w.set("a", 2); w.set("b", 3); console.log(w, w.size, w.get("a"), w.get("zz"), w.has("b"), w.delete("b")); w.clear(); console.log(w); const u: any = new Set<number>([1]); u.add(2); u.add(2); console.log(u, u.size, u.has(2), u.delete(1));' },
        { name: 'members of any', decls: 'class C { k = 3; hi() { return this.k; } }', main: 'const n: any = 5; console.log(n.toString(), n.x); const o: any = { a: 1, f: (x: number) => x + 1, g: () => 4 }; console.log(o.f(2), o.g(), o.a, o.zz); const c: any = new C(); console.log(c.hi(), c.k); try { o.nope(); } catch (e) { console.log("nope failed"); } const v: any = undefined; try { v.x; } catch (e) { console.log((e as Error).message); }' },
        { name: 'calling any values', decls: 'function call(f: any): void { const r: any = f(2); console.log(r, f(3)); }\nfunction both(f: any): void { console.log(f("a"), f(1), f()); }', main: 'call((x: number) => x + 1); both((s: any) => typeof s); const f: any = (a: number, b: string) => `${a}${b}`; console.log(f(1, "z"), f(2)); const n: any = 5; try { n(); } catch (e) { console.log((e as Error).message) }' },
        { name: 'callbacks on any arrays', main: 'const a: any = [3,1,2,10]; a.forEach((x: number, i: number) => console.log(i, x)); console.log(a.map((x: number) => x * 2), a.filter((x: any) => x > 1), a.some((x: number) => x > 5), a.every((x: number) => x > 5), a.find((x: number) => x > 2), a.findIndex((x: number) => x === 2), a.reduce((s: number, x: number) => s + x, 0)); console.log(a.sort()); console.log(a.sort((x: number, y: number) => x - y)); const w: any = ["b","a"]; console.log(w.map((s: string) => s.toUpperCase()), w.sort());' },
        { name: 'untyped collections printed', main: 'const m = new Map(); m.set("a", 1); m.set("b", "x"); console.log(m); const w: any = new Map(); w.set(1, true); console.log(w, w.get(1), w.size);' },
        { name: 'arguments object', decls: 'function f(a: number, b: number) { return arguments.length; }', main: 'console.log(`${f(1, 2)}`);', known: 'compile-error' },
    ],
    'classes': [
        { name: 'inheritance and super', decls: 'class A { hi() { return "a"; } }\nclass B extends A { hi() { return super.hi() + "b"; } }', main: 'console.log(new B().hi());' },
        { name: 'instanceof', decls: 'class A {}', main: 'const a = new A(); if (a instanceof A) console.log("yes");' },
        { name: 'annotated getter', decls: 'class A { v: number = 2; get d(): number { return this.v * 2; } }', main: 'const a = new A(); console.log(`${a.d}`);' },
        { name: 'unannotated getter', decls: 'class A { private v = 2; get d() { return this.v * 2; } }', main: 'console.log(`${new A().d}`);' },
        { name: 'static members', decls: 'class A { static n = 3; static f() { return A.n; } }', main: 'console.log(`${A.f()}`);' },
        { name: '#private field', decls: 'class A { #v = 7; get() { return this.#v; } }', main: 'console.log(`${new A().get()}`);' },
        { name: 'this in an arrow inside a method', decls: 'class A { v = 4; m() { return [1].map(x => x + this.v)[0]; } }', main: 'console.log(`${new A().m()}`);' },
    ],
    'iteration and async': [
        { name: 'generator', decls: 'function* g() { yield 1; yield 2; }', main: 'for (const v of g()) console.log(`${v}`);' },
        { name: 'custom Symbol.iterator', decls: 'class R { [Symbol.iterator]() { let i = 0; return { next: () => ({ done: i >= 2, value: i++ }) }; } }', main: 'for (const v of new R()) console.log(`${v}`);' },
        { name: 'async and await', decls: 'async function one() { return 1; }\nasync function run() { console.log(`${await one()}`); }', main: 'run();' },
        { name: 'Promise.then', main: 'Promise.resolve(1).then(v => console.log(`${v}`));' },
        { name: 'setTimeout', main: 'setTimeout(() => console.log("t"), 1);' },
        { name: 'await inside try and finally', decls: 'async function fail(): Promise<number> { await 0; throw new Error("boom"); }\nasync function run() { for (let i = 0; i < 2; i++) { try { try { await fail(); } finally { await 0; console.log(`fin ${i}`); } } catch (e) { console.log(e.message); continue; } } return 1; }', main: 'run().then(v => console.log("done"));' },
        { name: 'rejection, catch, finally and Promise.all', decls: 'async function one() { return 1; }', main: 'Promise.reject(new Error("r")).catch(e => console.log("caught")).finally(() => console.log("fin")); Promise.all([one(), one()]).then(v => console.log(`${v.length}`));' },
    ],
    'dynamic values': [
        { name: 'read a number property of any', main: 'const o: any = { b: 1 }; console.log(`${o.b}`);' },
        { name: 'read a nested property of any', main: 'const o: any = { a: { b: 1 } }; console.log(`${o.a.b + 1}`);' },
        { name: 'object literal assigned to an any variable', main: 'let o: any = 0; o = { b: 4 }; console.log(`${o.b}`);' },
        { name: 'object literal passed or returned as any', decls: 'function show(v: any): void { console.log(`${v.a}`); }\nfunction make(): any { return { r: 2 }; }', main: 'show({ a: 1 }); console.log(`${make().r}`);' },
        { name: 'typed object viewed as any', main: 'const t = { b: 1 }; const o: any = t; console.log(`${o.b}`);' },
        { name: 'array inside an any object', main: 'const o: any = { a: [1, 2] }; console.log(`${o.a[1]}`);' },
        { name: 'typed arrays viewed as any', main: 'const n = [1, 2.5]; const nn = [[1], [2]]; const o: any = { n: n, nn: nn, s: ["a"] }; console.log(`${o.n[1]} ${o.nn[1][0]} ${o.s[0]}`); console.log(o); console.log(JSON.stringify(o));' },
        { name: 'typed object spread into any', main: 'const t = { b: 1 }; const o: any = { ...t }; console.log(`${o.b}`);' },
        { name: 'any object cast back to its type', main: 'const o: any = { s: "b" }; const t = o as { s: string }; console.log(t.s);' },
        { name: 'numbers and booleans through any', main: 'const o: any = { n: -1.5, z: 0, t: true, f: false }; console.log(`${o.n} ${o.z} ${o.t} ${o.f} ${typeof o.z} ${typeof o.f} ${typeof o.missing}`);' },
        { name: 'typed properties round-trip', main: 'const o = { n: -2.5, z: 0, s: "text" }; o.z += 4; console.log(`${o.n} ${o.z} ${o.s}`);' },
        { name: 'null is not undefined in any', decls: 'function y(b: boolean): string { return b ? "y" : "n"; }', main: 'const a: any = null; const b: any = undefined; console.log(y(a === b) + y(a == b) + y(a === null) + y(b === null) + y(a === undefined) + y(b === undefined) + y(a !== b) + y(a != null));' },
        { name: 'typeof and text of null', main: 'const a: any = null; console.log(`${typeof a} ${a}`);' },
        { name: 'literal null and undefined in a template', main: 'console.log(`${null} ${undefined}`);' },
        { name: 'null property of an object', decls: 'function y(b: boolean): string { return b ? "y" : "n"; }', main: 'const o: any = { p: null }; console.log(y(o.p === null) + y(o.p === undefined) + y(o.q === undefined) + y(o.p == null) + y(o.q != null));' },
        { name: 'null is absent for ?? ?. and conditions', decls: 'function show(v: any): void { console.log(`${v ?? "gone"} ${v?.x ?? "no x"}`); if (v) console.log("truthy"); else console.log("falsy"); }', main: 'show(null); show(undefined); show(0);' },
        { name: 'null assigned and passed as any', decls: 'function kind(v: any): string { return v === null ? "null" : v === undefined ? "undefined" : "other"; }\nfunction nothing(): any { return null; }', main: 'let a: any = 1; a = null; console.log(`${kind(a)} ${kind(null)} ${kind(undefined)} ${kind(nothing())}`);' },
        { name: 'null held in a typed variable viewed as any', decls: 'function y(b: boolean): string { return b ? "y" : "n"; }', main: 'const s: string | null = null; const a: any = s; console.log(y(a === null));', known: 'wrong-output' },
    ],
    'arrays, strings and collections': [
        { name: 'map, filter, join', main: 'const a: number[] = [3, 1, 2]; console.log(a.map(x => x * 2).filter(x => x > 2).join(","));' },
        { name: 'splice and reverse', main: 'const a = [1, 2, 3]; a.splice(1, 1); console.log(a.reverse().join(","));' },
        { name: 'default sort', main: 'const a = [10, 9, 1]; a.sort(); console.log(a.join(","));' },
        { name: 'sort with a comparator', main: 'const a = [10, 9, 1]; a.sort((x, y) => x - y); console.log(a.join(","));' },
        { name: 'sort of strings with a comparator returning literals', main: 'const a = ["c", "a", "b"]; a.sort((x, y) => x < y ? -1 : 1); console.log(a.join()); a.sort((x, y) => { if (x < y) return 1; if (x > y) return -1; return 0; }); console.log(a.join()); const b = ["z", "B", "a"]; console.log(b.sort().join());' },
        { name: 'sort with a comparator of i32 operands', main: 'const a = [{ n: 3 as i32 }, { n: 1 as i32 }, { n: 2 as i32 }]; a.sort((x, y) => x.n - y.n); console.log(a.map(v => v.n).join());', decls: 'type i32 = number;' },
        { name: 'sort with any operands', main: 'const a: any = ["c", "a", "b"]; a.sort((x: any, y: any) => x < y ? -1 : 1); console.log(a.join()); const b: any[] = ["c", "a", "b"]; b.sort((x, y) => x > y ? 1 : -1); console.log(b.join());' },
        { name: 'sort puts undefined last and never compares it', main: 'const a: any[] = [undefined, 2, "z", undefined, 1]; a.sort(); console.log(a.length, a[0], a[1], a[2], a[3], a[4]); const b: any[] = [undefined, 2, undefined, 1]; b.sort((x, y) => { console.log("compare", x !== undefined, y !== undefined); return x - y; }); console.log(b[0], b[1], b[2], b[3]); const c: any = ["b", undefined, "a"]; c.sort(); console.log(c[0], c[1], c[2]);' },
        { name: 'relations between any values', main: 'const u: any = "c"; const v: any = "a"; const n: any = 10; const m: any = 9; console.log(u < v, u > v, u <= v, u >= v, n < m, n > m, u < n, u > n);' },
        { name: 'trim, case, pad, repeat', main: 'console.log("  Ab ".trim().toUpperCase().padStart(4, "-") + "xyz".repeat(2));' },
        { name: 'length of a non-ASCII string', main: 'console.log(`${"é€".length}`);' },
        { name: 'Map and Set', main: 'const m = new Map<string, number>(); m.set("a", 1); const s = new Set<number>(); s.add(1); s.add(1); console.log(`${m.get("a")} ${s.size}`);' },
    ],
    'numbers': [
        { name: 'Math functions', main: 'console.log(`${Math.floor(1.5)} ${Math.max(1, 2)} ${Math.sqrt(16)} ${Math.sin(0)}`);' },
        { name: 'shortest round-trip number formatting', main: 'console.log(`${0.1 + 0.2} ${1 / 3}`);' },
        { name: 'NaN is not equal to itself', main: 'const z = 0; const x = z / z; console.log(x !== x ? "yes" : "no");' },
        { name: 'NaN and Infinity formatting', main: 'const z = 0; console.log(`${1 / z} ${z / z}`);' },
        { name: 'parseFloat', main: 'console.log(`${parseFloat("1.5")}`);' },
        { name: 'Number(string)', main: 'console.log(`${Number("2.5")}`);' },
    ],
    'built-ins': [
        { name: 'console.log of several values', main: 'console.log("a", 1, true);' },
        { name: 'console.log of an object', main: 'console.log({ a: 1 });' },
        { name: 'JSON.stringify', main: 'console.log(JSON.stringify({ a: 1 }));' },
        { name: 'JSON.parse', main: 'const o: any = JSON.parse("{\\"a\\":1}"); console.log(`${o.a}`);' },
        { name: 'Symbol', main: 'const s = Symbol("a"); console.log(s.toString());' },
        { name: 'BigInt', main: 'const b = 10n; console.log(`${b}`);' },
        { name: 'Date', main: 'console.log(`${new Date(0).getUTCFullYear()}`);' },
        { name: 'Float64Array', main: 'const a = new Float64Array(2); a[0] = 1.5; console.log(`${a[0]}`);' },
        { name: 'WeakRef', main: 'const o = { a: 1 }; const r = new WeakRef(o); console.log(`${r.deref()!.a}`);' },
    ],
    // failures listed in DYNAMIC_CALL_PLAN.md
    'dynamic call plan': [
        { name: 'calling an any value', decls: 'function call(f: any) { const r: any = f(2); console.log(`${r}`); }', main: 'call((x: number) => x + 1);' },
        { name: 'calling a function member of an any object', main: 'const o: any = { g: (n: number) => n + 1 }; console.log(`${o.g(7)}`);' },
        { name: 'map and filter on an array held as any', main: 'const a: any = [1, 2, 3]; console.log(a.map((x: number) => x * 2).filter((x: number) => x > 2).join(","));' },
        { name: 'forEach on an array held as any', main: 'const a: any = [1, 2]; a.forEach((x: number) => console.log(`${x}`));' },
        { name: 'sort on an array held as any', main: 'const a: any = [3, 1, 2]; a.sort((x: number, y: number) => x - y); console.log(a.join(","));' },
        { name: 'element of a mixed array', main: 'const a = [1, "a"]; console.log(`${a[0]} ${a[1]}`);' },
        { name: 'Map holding undefined', main: 'const m = new Map<string, number | undefined>(); m.set("a", undefined); console.log(m.get("a"));' },
        { name: 'Map holding undefined in a template', main: 'const m = new Map<string, number | undefined>(); m.set("a", undefined); console.log(`${m.get("a")}`);' },
        { name: 'push of undefined', main: 'const a: (number | undefined)[] = []; a.push(undefined); a.push(2); console.log(`${a[0]} ${a[1]}`);' },
        { name: 'array literal with undefined', main: 'const a = [1, undefined, 3]; console.log(`${a[0]} ${a[1]} ${a[2]}`);' },
        { name: 'null in a Set and a Map', decls: 'type Z = number | null;', main: 'const m: Map<string, Z> = new Map<string, Z>(); m.set("n", null); const s: Set<Z> = new Set<Z>(); s.add(null); console.log(`${m.get("n")}`); console.log(s.has(null)); console.log(s);' },
        { name: 'result of a function that reaches its end', decls: 'function f(c: boolean) { if (c) return 1; }', main: 'console.log(`${f(true)} ${f(false)}`);' },
        { name: 'pop and shift of an empty array', main: 'const a: number[] = [1]; console.log(`${a.pop()} ${a.pop()} ${a.shift()}`);' },
        { name: 'non-null assertion inside a template', main: 'const m = new Map<string, number>(); m.set("a", 4); const a = [4]; console.log(`${m.get("a")! + 1} ${a.pop()! + 1}`);' },
        { name: 'optional class fields', decls: 'class A { n?: number; b?: boolean; }', main: 'const a = new A(); console.log(a.n, a.b); a.n = 1; a.b = false; console.log(a.n, a.b); a.n = undefined; console.log(a.n);' },
        { name: 'optional properties', decls: 'interface O { n?: number; b?: boolean }', main: 'const o: O = {}; console.log(o.n, o.b === undefined, o.n ?? 7, o.b ?? true);' },
        { name: 'math on an optional field', decls: 'class A { n?: number; }', main: 'const a = new A(); console.log(a.n! * 2, a.n! < 1, a.n! > 1); a.n = 2; console.log(a.n + 1); if (a.n) console.log(a.n * 3); a.n++; a.n += 2; console.log(a.n);' },
        { name: 'negation of a variable', decls: 'function f() { return 2; }', main: 'const a = 5; console.log(-a, -(a + 1), -f(), - -a);' },
    ],
    'reported bugs': [
        { name: 'adding a Map value to a number', main: 'const m = new Map<string, number>(); m.set("a", 2); let sum = 0; sum = sum + m.get("a")!; console.log(`${sum}`);' },
        { name: 'compound add of a Map value', main: 'const m = new Map<string, number>(); m.set("a", 2); let sum = 0; sum += m.get("a")!; console.log(`${sum}`);' },
        { name: 'toString of a comparison', main: 'const a = 1; const b = 2; console.log((a === b).toString());' },
        { name: 'regex dot on a non-ASCII character', main: 'console.log(`${/^.$/.test("é")}`);' },
        { name: 'regex class on non-ASCII text', main: 'console.log("aé€b".replace(/[é€]/g, "_"));' },
    ],
    'memory': [
        { name: '3 million short-lived strings', main: 'let t = 0; for (let i = 0; i < 3000000; i++) { const s = "x" + i; t += 1; } console.log(`${t}`);' },
    ],
};
