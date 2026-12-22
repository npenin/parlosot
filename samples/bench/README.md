# Benchmarks: native psot against Node

`pnpm bench` runs every `*.tsn` workload here as a native executable of this compiler (`psot`, and `psot-O` with `-O`) and on Node, checks that
each prints the checksum in its `.expected` file, and prints the shortest time of `--runs` runs (default 5). Node runs the same text with the
types stripped and `main();` added. `pnpm bench -- --engines node,psot fib objects` restricts engines and workloads.
Needs `pnpm build` first and `llc` + `clang` (see AGENTS.md).

A workload is one file with `export function main(): i32` that prints its checksum with `console.log`. Integer arithmetic only, so every
engine prints the same text. Add the expected output as `<name>.expected` (take it from Node).

The numbers are whole-process times, start-up included; the ratio columns subtract the start-up of an empty program (Node ~48 ms, native ~2 ms).
Not a J8 / V8 comparison: only the workload names follow J8's `samples/benchv8`.
