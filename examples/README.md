# Examples

Run them from the repository root, after `pnpm build`:

```bash
node dist/cli.js examples/hello-world.tsn -r      # build and run
```

Native output needs `llc` and `clang`. `src/test/examples.test.ts` builds and runs everything here.

| File | Shows |
|---|---|
| `hello-world.tsn` | `puts` from `std:libc`, string concatenation |
| `hello-libc.tsn` | more C functions (`printf`, `snprintf`), and a typed array as the buffer C writes into |
| `simple-hello.ts` | a `.ts` file, and a `main` that returns a `number` |
| `main.tsn`, `math.tsn`, `matrix.tsn` | a program of several files, see below |
| `ownership.tsn` | `owned` code: moves, borrows, drops (LLVM only) |
| [`../extensions/int-divide.js`](../extensions/int-divide.js), `int-divide.tsn` | an operator added from outside the compiler, and a program that uses it |

`compiler.config.json` is the configuration used when you run the CLI from this directory.

## Several files

`main.tsn` imports from `math.tsn` and `matrix.tsn`, which both export a function called `add`:

```ts
import { add as mathAdd } from './math';
import { multiply } from './math';
import { add as matrixAdd } from './matrix';
```

Compile the main file only. The compiler finds the imported files, compiles them, and links everything:

```bash
node dist/cli.js examples/main.tsn --arch arm64 -o main     # or x64
./main; echo $?                                             # 32
```

The program prints nothing; its result, `((5 + 3) * 2) * 2`, is its exit code.

Without `--arch` you get the LLVM IR, one file per module: `out.ll`, `examples_math.ll`, `examples_matrix.ll`, and the
runtime modules the program uses.

```bash
mkdir -p build/example
node dist/cli.js examples/main.tsn -o build/example/out.ll
```

An exported function is named `<module file name>_<name>` in the IR, so the two `add` do not collide:

```llvm
; examples_math.ll
define i32 @math_add(i32 %a, i32 %b) {

; examples_matrix.ll
define i32 @matrix_add(i32 %scale) {

; out.ll
declare i32 @math_add(i32 %a, i32 %b);
declare i32 @matrix_add(i32 %scale);
```

`node dist/cli.js examples/main.tsn --import-tree` prints which file imports which.
