import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

const refused = (declarations: string, message: RegExp) =>
    assert.throws(() => runProgram(`${declarations}\nexport function main(): i32 { console.log(B.m(1)); return 0 as i32; }\n`), message);

describe('`super` that stands for no class in a static member', () =>
{
    it('is refused in a class that extends nothing', () =>
    {
        refused('class B { static m(a: number): number { return super.m(a); } }', /'super' used outside of a derived class/);
        refused('class B { static m(a: number): number { return super.x; } }', /'super' used outside of a derived class/);
    });

    it('is refused as a constructor call', () =>
        refused('class A { }\nclass B extends A { static m(a: number): number { super(); return a; } }', /'super' call outside of a derived class constructor/));

    it('is refused when the parent only has an instance member of the name', () =>
        refused('class A { m(a: number): number { return a; } }\nclass B extends A { static m(a: number): number { return super.m(a); } }', /'m' is an instance member of A/));

    // JavaScript writes the property of the class the member runs for, not the parent's
    it('is refused as the target of an assignment', () =>
    {
        for (const write of ['super.x = a', 'super.x += a', 'super.x++'])
            refused(`class A { static x: number = 1; }\nclass B extends A { static m(a: number): number { ${write}; return a; } }`, /Cannot assign through 'super'/);
    });

    it('is refused where a parameter or a variable has the name of the parent', () =>
    {
        refused('class A { static m(a: number): number { return a; } }\nclass B extends A { static m(A: number): number { return super.m(A); } }', /'A' names something else/);
        refused('class A { static m(a: number): number { return a; } }\nclass B extends A { static m(a: number): number { const A = a; return super.m(A); } }', /'A' names something else/);
    });
});
