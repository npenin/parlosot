import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

/** the compiled `.js` prints what Node prints for it */
function sameAsNode(source: string): void
{
    const node = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' });
    assert.equal(node.status, 0, node.stderr);
    assert.equal(runProgram(source, {}, 'main.js'), node.stdout);
}

describe('`super` in a static member of a `.js` class', () =>
{
    it('prints what Node prints', () => sameAsNode(`
class G {
    static g(a, b = 2) { return a + b; }
    static get acc() { return 'acc'; }
    static f = [1, 2];
}
class A extends G {
    static m(x) { return 'A' + x; }
    m() { return 'inst'; }
}
class B extends A {
    static q = super.m(8);
    static m(x) { return super.m(x) + super.g(1) + super.g(1, 5) + super.acc + super.f.length; }
    static arrow() { return [1, 2].map(x => super.m(x)).join(); }
    static spread() { return super.m(...[1]); }
    static #p() { return super.m('p'); }
    static usesPrivate() { return B.#p(); }
    static held() { const f = super.m; return f(4); }
    static *gen() { yield super.m('gen'); }
    static async later() { return super.m('later'); }
    static get getter() { return super.acc + 1; }
    m() { return super.m() + '!'; }
}
console.log(B.m(3), B.q, B.arrow(), B.spread(), B.usesPrivate(), B.held(), B.getter, new B().m());
for (const x of B.gen()) console.log(x);
const C = B;
console.log(C.m(1));
B.later().then(v => console.log(v));
`));
});
