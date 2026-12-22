/**
 * Rust as an extension (`src/extensions/rust/`, RUST_PLAN.md): the programs of `programs/` give the same executable as
 * `rustc`, byte for byte, and what is not in the subset, or not Rust, is an error.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildRust, compileRust, cratePath, findToolchain, type Toolchain } from '../../extensions/rust/index.js';

// (this file runs from `dist/test/rust/`)
const programs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/test/rust/programs');

/** enough of a toolchain to write IR: no Rust has to be installed */
const toolchain: Toolchain = { version: '1.97.1 (8bab26f4f 2026-07-14) (Homebrew)', std: 'Cs1_3std', core: 'Cs2_4core', rustc: 'Cs3_7___rustc', libraries: [] };
const compile = (source: string): string => compileRust(source, 'test.rs', toolchain).program;

/** why the bytes cannot be compared here: they need the same LLVM on both sides */
function cannotCompare(): string | false
{
    if (process.platform !== 'darwin' || process.arch !== 'arm64')
        return 'only aarch64-apple-darwin is supported';
    const version = (program: string, ...args: string[]): string | undefined =>
        /LLVM version:? (\d+\.\d+\.\d+)/.exec(spawnSync(program, args, { encoding: 'utf8' }).stdout ?? '')?.[1];
    const [rust, llc] = [version('rustc', '-vV'), version('llc', '--version')];
    return !rust ? 'rustc is not installed' : rust !== llc ? `rustc has LLVM ${rust}, llc is ${llc}` : false;
}

describe('Rust extension', () =>
{
    it('gives a crate the hash rustc gives it', () =>
    {
        assert.equal(cratePath('t', toolchain.version), 'Cs4LDiVsrbEjz_1t');
        assert.equal(cratePath('n', toolchain.version), 'CshcjMnJMxTQ7_1n');
    });

    it('reads `||` after an operand of a tighter operator as one symbol, not as `|`', () =>
    {
        assert.match(compile('fn f(x: i32) -> i32 { if x > 0 || x < -5 { 1 } else { 2 } } fn main() { f(1); }'), /icmp sgt i32/);
    });

    it('reads a prefix operator after an infix one of the same symbol', () =>
    {
        assert.match(compile('fn f(x: i32) -> i32 { 1 + -x } fn main() { f(1); }'), /sub i32 0, %/);
    });

    const invalid: [string, string, RegExp][] = [
        ['a wrong type', 'let x: i32 = true;', /mismatched types: expected 'i32', found 'bool'/],
        ['an unknown name', 'y;', /cannot find 'y'/],
        ['a second value for an immutable variable', 'let x = 1; x = 2;', /cannot assign twice/],
        ['an unsigned negation', 'let x: u32 = -1;', /cannot apply unary operator '-'/],
        ['a literal out of range', 'let x: u8 = 300;', /literal out of range/],
        ['a variable read before it has a value', 'let mut x: i32; let y = x;', /used before it has a value/],
        ['a variable that has a value on one way only', 'let mut x: i32; if 1 < 2 { x = 1; } let y = x;', /used before it has a value/],
        ['chained comparisons', 'let a = 1; a < 2 == true;', /cannot be chained/],
        ['a keyword as a name', 'let fn = 1;', /word of the language/],
        ['two integer types', '1i32 + 1i64;', /no implementation for 'i32 \+ i64'/],
        ['a condition that is no bool', 'if 1 { }', /expected 'bool'/],
        ['a use of a moved value', 'struct A(i32); let a = A(1); let b = a; let c = a;', /after its value was moved/],
        ['a use of a partly moved value', 'struct A(i32); struct B { a: A, b: A } let b = B { a: A(1), b: A(2) }; let c = b.a; let d = b;', /after its value was moved/],
        ['a move in a loop', 'struct A(i32); let a = A(1); loop { let b = a; }', /after its value was moved/],
        ['a move out of a static', 'struct A(i32); static S: A = A(1); let a = S;', /cannot move out of the static/],
        ['a missing field', 'struct A { a: i32, b: i32 } let a = A { a: 1 };', /missing fields: b/],
        ['an unknown field', 'let a = (1, 2); a.2;', /no field '2'/],
        ['a private field', 'mod m { pub struct A { a: i32 } impl A { pub fn new() -> A { A { a: 1 } } } } m::A::new().a;', /field 'a' of 'A' is private/],
        ['a value of a private type', 'mod m { struct A; pub type B = A; } let a: m::B;', /the type 'A' is private/],
        ['a field of an immutable variable', 'let a = (1, 2); a.0 = 3;', /not declared as mutable/],
        ['a struct that contains itself', 'struct A { a: (i32, A) }', /infinite size/],
        ['Copy with a field that is not', 'struct A; #[derive(Clone, Copy)] struct B(A);', /cannot derive '(Clone|Copy)'/],
        ['a pattern without every field', 'struct A { a: i32, b: i32 } let A { a } = A { a: 1, b: 2 };', /does not mention every field/],
        ['a struct value in a condition', 'struct A { a: bool } if A { a: true }.a { }', /expected|cannot/],
        ['a macro', 'println!("hi");', /macros are not supported/],
        ['match', 'match 1 { _ => {} }', /'match' is not supported/],
    ];
    for (const [name, body, message] of invalid)
        it(`refuses ${name}`, () => assert.throws(() => compile(`fn main() { ${body} }`), message));

    const invalidCrates: [string, string, RegExp][] = [
        ['a private function', 'mod a { fn f() {} } fn main() { a::f(); }', /'f' is private/],
        ['a private module on the way', 'mod a { mod b { pub fn f() {} } } fn main() { a::b::f(); }', /cannot find|private/],
        ['an import of nothing', 'use a::b; mod a {} fn main() {}', /unresolved import 'a::b'/],
        ['two items of one name', 'fn f() {} fn f() {} fn main() {}', /defined multiple times/],
        ['a name two globs give', 'mod a { pub fn f() {} } mod b { pub fn f() {} } use a::*; use b::*; fn main() { f(); }', /ambiguous/],
        ['a mutable static in safe code', 'static mut S: i32 = 1; fn main() { S = 2; }', /needs an 'unsafe' block/],
        ['an unsafe function in safe code', 'unsafe fn f() {} fn main() { f(); }', /needs an 'unsafe' block/],
        ['a call in a constant function', 'fn f() -> i32 { 1 } const fn g() -> i32 { f() } fn main() { g(); }', /can only call constant functions/],
        ['a type alias of itself', 'type A = B; type B = A; fn main() {}', /cycle/],
        ['code `cfg` leaves out that is not Rust', '#[cfg(windows)] fn f( {} fn main() {}', /expected/],
    ];
    for (const [name, source, message] of invalidCrates)
        it(`refuses ${name}`, () => assert.throws(() => compile(source), message));

    it('knows the flags of rustc, and refuses the others', () =>
    {
        const withFlags = (source: string, ...flags: string[]): string => compileRust(source, 'test.rs', toolchain, flags).program;
        withFlags('fn main() { f(); } #[cfg(fast)] fn f() {}', '--cfg', 'fast', '--edition=2021');
        // (a word since 2018)
        withFlags('fn main() { let async = 1; }', '--edition=2015');
        assert.throws(() => withFlags('fn main() { let async = 1; }', '--edition=2018'), /word of the language/);
        assert.throws(() => withFlags('fn main() {}', '-O'), /flag '-O' is not supported/);
    });

    it('accepts a variable that has a value on every way', () =>
    {
        compile('fn f(c: bool) -> i32 { let mut x: i32; if c { x = 1; } else { x = 2; } x } fn main() { f(true); }');
    });

    describe('executables are byte-identical to those of rustc', { skip: cannotCompare() }, () =>
    {
        for (const file of readdirSync(programs))
            it(file, () =>
            {
                const directory = mkdtempSync(path.join(tmpdir(), 'psot-rust-test-'));
                const start = process.cwd();
                try
                {
                    const name = path.basename(file, '.rs');
                    for (const side of ['rustc', 'ours'])
                    {
                        mkdirSync(path.join(directory, side));
                        copyFileSync(path.join(programs, file), path.join(directory, side, file));
                    }
                    execFileSync('rustc', ['-Awarnings', file, '-o', name], { cwd: path.join(directory, 'rustc'), stdio: 'pipe' });
                    // (the path of the source is in the program: both are built from its folder)
                    process.chdir(path.join(directory, 'ours'));
                    buildRust(file, name, findToolchain());
                    const [expected, actual] = ['rustc', 'ours'].map(side => readFileSync(path.join(directory, side, name)));
                    assert.ok(expected!.equals(actual!), `${file}: the executables differ`);
                }
                finally
                {
                    process.chdir(start);
                    rmSync(directory, { recursive: true, force: true });
                }
            });
    });
});
