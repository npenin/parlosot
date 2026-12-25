import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runProgram } from './run-program.js';

describe('a catch body that throws or leaves', () =>
{
    it('runs its finally once, then the exception goes on', () =>
    {
        const out = runProgram(`import { puts } from 'std:libc';
function fails(message: string): void { throw new Error(message); }
function rethrows(): void
{
    try { fails("first"); }
    catch (e) { puts("caught " + e.message); fails("second"); }
    finally { puts("cleanup"); }
    puts("not reached");
}
function finallyThrows(): void
{
    try { fails("a"); } catch (e) { fails("b"); } finally { fails("c"); }
}
function returns(): number
{
    try { fails("x"); } catch (e) { return 1; } finally { puts("after return"); }
    return 2;
}
function overrides(): number
{
    try { fails("x"); } catch (e) { fails("y"); } finally { return 3; }
}
function overridesWithoutCatch(): number
{
    try { fails("x"); } finally { return 4; }
}
function continues(): number
{
    let turns = 0;
    for (let i = 0; i < 3; i++)
    {
        try { fails("x"); } catch (e) { if (i === 1) { continue; } turns += 1; } finally { turns += 10; }
    }
    return turns;
}
function nested(): void
{
    try
    {
        try { fails("in"); } catch (e) { try { fails("deep"); } catch (f) { fails(e.message + " " + f.message); } finally { puts("inner"); } } finally { puts("middle"); }
    }
    catch (e) { puts(e.message); }
    finally { puts("outer"); }
}
export function main(): i32
{
    try { rethrows(); } catch (e) { puts(e.message); }
    try { finallyThrows(); } catch (e) { puts(e.message); }
    puts(returns().toString());
    puts(overrides().toString());
    puts(overridesWithoutCatch().toString());
    puts(continues().toString());
    nested();
    // a handler left behind would take this one
    try { fails("last"); } catch (e) { puts(e.message); }
    return 0 as i32;
}
`);
        assert.equal(out, 'caught first\ncleanup\nsecond\nc\nafter return\n1\n3\n4\n32\ninner\nmiddle\nin deep\nouter\nlast\n');
    });
});
